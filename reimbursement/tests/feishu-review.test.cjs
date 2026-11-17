const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { RequestStore } = require('../dist/application/travel-requests');
const { ReviewService } = require('../dist/application/review-service');
const { requestPatch, assembleTravellers, buildTravelInput, requestProblems } = require('../dist/domain/travel-request');
const { buildItinerary } = require('../dist/domain/itinerary');
const { createApp } = require('../dist/server/app');
const { OaApi } = require('../dist/server/oa-api');

const REVIEWER = 'ou_reviewer0001';
const ZHANG = { name: '张三', code: '1990000000000001', kind: 'staff' };
const LI = { name: '李四', code: '2023100000000002', kind: 'student' };

const train = (file, date, from, to, fare, invoiceNumber, passenger = '张三') => ({ type: 'train', file, passenger, number: 'G1', date, time: '08:00',
  from, to, fromStation: `${from}虹桥`, toStation: `${to}南`, fare, seat: '二等座', invoiceNumber, refund: false });
/** 票据 as the parser would read them, by file name. */
const PARSED = {
  'go.pdf': [train('go.pdf', '2026-11-01', '上海', '北京', '553.00', '26310000000000000001')],
  'back.pdf': [train('back.pdf', '2026-11-03', '北京', '上海', '553.00', '26310000000000000002')],
  'notice.docx': [{ type: 'document', file: 'notice.docx', title: '关于召开 2026 年测试学术会议的通知', meeting: '2026 年测试学术会议' }],
  'li.pdf': [train('li.pdf', '2026-11-01', '上海', '北京', '553.00', '26310000000000000003', '李四')],
};

function fakeChannel() {
  const channel = { cards: [], updates: [], texts: [], images: 0, handlers: null, next: 0 };
  Object.assign(channel, {
    start(handlers) { channel.handlers = handlers; },
    async sendCard(card) { channel.cards.push(card); return `om_${++channel.next}`; },
    async updateCard(messageId, card) { channel.updates.push({ messageId, card }); },
    async sendText(text) { channel.texts.push(text); },
    async uploadImage() { channel.images++; return 'img_v2_test'; },
  });
  return channel;
}

/** The school login: the .env account asks for a 验证码 once (ab12), then everything answers from memory. */
function fakeOa() {
  const oa = { loggedIn: false, signIns: [], invoices: [] };
  const travel = {
    started: null, run: null,
    async budgets() { return { subjects: [{ name: '办公费', balance: '100.00' }, { name: '国内差旅费', balance: '5000.00' }] }; },
    async borrows() { return { borrows: [] }; },
    async prepaidBorrows() { return { borrows: [] }; },
    start(body, documentNumber, invoices, action) {
      travel.started = { body, documentNumber, invoices, action };
      travel.run = { id: 'run1', status: 'running', events: [{ message: '正在新建境内差旅单。' }] };
      setTimeout(() => {
        travel.run = { id: 'run1', status: action === 'submit' ? 'submitted' : 'completed', documentNumber: 'D209900000052',
          events: [{ message: '报销单查询显示 D209900000052 状态“提交”。' }] };
      }, 20);
      return { run: travel.run };
    },
    status() { return { run: travel.run }; },
  };
  const image = { image: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')}` };
  return Object.assign(oa, {
    travel,
    status() { return { loggedIn: oa.loggedIn }; },
    async signIn(body) {
      oa.signIns.push(body);
      if (body.useSaved) return { loggedIn: false, captcha: image };
      if (body.captcha === 'ab12') { oa.loggedIn = true; return { loggedIn: true }; }
      return { loggedIn: false, captcha: image };
    },
    async funds(params) { return { items: params.get('kind') === 'authorized' ? [{ code: 'F001', label: 'F001-测试经费' }] : [] }; },
    async pageInvoices(uploads) {
      oa.invoices = uploads;
      return uploads.map((upload, index) => ({ fileName: upload.name, number: `2631000000000000000${index + 1}`, bytes: Buffer.from('%PDF-') }));
    },
    async ownerStatus() { return { status: '提交', amount: '1106.00' }; },
    session() { return {}; },
    serial(task) { return task(); },
  });
}

function setup(t, { liveEnabled = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-review-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const channel = fakeChannel(), oa = fakeOa();
  const service = new ReviewService({ store: new RequestStore(dir), channel, reviewerId: REVIEWER, oa: () => oa, liveEnabled,
    parse: async name => PARSED[name] ?? [{ type: 'unknown', file: name, reason: '无法识别。' }],
    split: async upload => ({ parts: [{ name: upload.name, base64: upload.base64 }] }), pollMs: 5 });
  service.start();
  return { service, channel, oa, dir };
}

const file = name => ({ name, base64: Buffer.from(`%PDF-1.7 ${name}`).toString('base64') });
const buttons = card => JSON.stringify(card).match(/"value":\{"r":"[^}]+\}|"value":\{"a":"captcha"\}/g) ?? [];
const valueOf = (card, action) => {
  const found = JSON.stringify(card).match(new RegExp(`\\{"r":"[^"]+","f":"[^"]+","a":"${action}"(?:,"fund":"[^"]+")?\\}`));
  assert.ok(found, `card has a ${action} button`);
  return JSON.parse(found[0]);
};
async function until(check, what) {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

async function readyRequest(service, user = 'ou_applicant01') {
  const { request } = service.create({ id: user, name: '张三' });
  await service.addFile(request.id, user, file('go.pdf'));
  await service.addFile(request.id, user, file('back.pdf'));
  await service.addFile(request.id, user, file('notice.docx'));
  service.update(request.id, user, { reason: '参加 2026 年测试学术会议', travellers: [ZHANG], payees: [{ name: '张三', code: ZHANG.code }] });
  return request.id;
}

test('applicant: 票据 and fields make a request; what is missing is said; another applicant sees nothing', async t => {
  const { service } = setup(t);
  const { request, problems } = service.create({ id: 'ou_applicant01', name: '张三' });
  assert.match(request.id, /^R\d{6}-[0-9a-f]{4}$/);
  assert.ok(problems.some(item => /票据/.test(item)) && problems.some(item => /事由/.test(item)) && problems.some(item => /收款人/.test(item)));
  const added = await service.addFile(request.id, 'ou_applicant01', file('go.pdf'));
  assert.match(added.file, /go\.pdf：火车票/);
  await service.addFile(request.id, 'ou_applicant01', file('back.pdf'));
  await service.addFile(request.id, 'ou_applicant01', file('notice.docx'));
  await assert.rejects(service.addFile(request.id, 'ou_applicant01', file('go.pdf')), /内容相同/);
  await assert.rejects(service.addFile(request.id, 'ou_applicant01', { name: '../x.pdf', base64: 'AAAA' }), /文件名/);
  const view = service.update(request.id, 'ou_applicant01', { reason: '参加 2026 年测试学术会议', travellers: [ZHANG],
    payees: [{ name: '张三', code: ZHANG.code }] });
  assert.deepEqual(view.problems, []);
  assert.equal(view.ready, true);
  assert.match(view.summary, /2026-11-01 上海→北京 火车，3 天，交通 553\.00/);
  assert.match(view.summary, /票据合计 1106\.00 元/);
  assert.match(view.summary, /收款人：张三（1990000000000001） 剩余金额/);
  assert.match(view.suggestedReason, /测试学术会议/, 'the notice gives a 事由 candidate');
  await assert.rejects(service.get(request.id, 'ou_someone_else'), /申请不存在/);
  assert.throws(() => service.update(request.id, 'ou_someone_else', { reason: 'x' }), /申请不存在/);
  assert.deepEqual(service.list('ou_someone_else'), []);
  assert.equal(service.list('ou_applicant01').length, 1);
});

test('request fields: names, codes, amounts and one blank payee are checked', () => {
  assert.throws(() => requestPatch({ payees: [{ name: '张三', code: '1' }] }), /学号\/工号无效/);
  assert.throws(() => requestPatch({ payees: [{ name: '张三', code: '1990000000000001' }, { name: '李四', code: '2023100000000002' }] }), /最多一位/);
  assert.throws(() => requestPatch({ payees: [{ name: '张三', code: '1990000000000001', amount: '-5' }] }), /金额/);
  assert.throws(() => requestPatch({ travellers: [{ name: '张三', code: '1990000000000001', kind: 'boss' }] }), /类别/);
  assert.throws(() => requestPatch({ prepaidOrders: ['abc def'] }), /预付借款单号/);
  assert.deepEqual(requestPatch({ payees: [{ name: '张三', code: '1990000000000001', amount: '100' }, { name: '李四', code: '2023100000000002' }] }).payees,
    [{ name: '张三', code: '1990000000000001', amount: '100' }, { name: '李四', code: '2023100000000002' }]);
});

test('travellers: a ticket goes to the traveller of its name; others go to the first, with a note', () => {
  const items = [...PARSED['go.pdf'], ...PARSED['li.pdf']];
  const request = { travellers: [LI, ZHANG], files: [], reason: 'x', explain: '', payees: [], prepaidOrders: [] };
  const assembly = assembleTravellers(request, buildItinerary(items));
  assert.equal(assembly.travellers.find(item => item.name === '张三').legs.length, 1);
  assert.equal(assembly.travellers.find(item => item.name === '李四').legs.length, 1);
  const pinyin = assembleTravellers(request, buildItinerary([train('p.pdf', '2026-11-01', '上海', '北京', '553.00', '26310000000000000009', 'WANG WU')]));
  assert.equal(pinyin.travellers[0].legs.length, 1);
  assert.ok(pinyin.warnings.some(item => /WANG WU.*第一位出差人 李四/.test(item)));
});

test('the 差旅单 input: 携程 orders found among the fund\'s loans are written off, a missing 预付借款单 stops it', () => {
  const flight = { type: 'flight', file: 'f.pdf', order: '1234567890123', number: 'MU5101', date: '2026-11-01', time: '08:00', arriveDate: '2026-11-01',
    arriveTime: '10:00', from: '上海', to: '北京', fromCode: 'SHA', toCode: 'PEK', total: '1000.00' };
  const request = { id: 'R261117-0001', travellers: [ZHANG], reason: '参加会议', explain: '', payees: [{ name: '张三', code: ZHANG.code }],
    prepaidOrders: ['YF2026001'], files: [{ name: 'f.pdf', items: [flight] }] };
  const itinerary = buildItinerary([flight]);
  const found = buildTravelInput(request, itinerary, { fundingKind: 'authorized', fundingCode: 'F001', budgetName: '国内差旅费', action: 'save',
    ctripLoans: [{ order: '1234567890123', outstanding: '1000.00' }], prepaidLoans: [{ order: 'YF2026001', outstanding: '300.00' }], invoiceCount: 1 });
  assert.deepEqual(found.blockers, []);
  assert.deepEqual(found.ctripOrders, ['1234567890123']);
  assert.equal(found.input.attachmentCount, 3, 'one invoice, one 携程借款单, one 预付借款单');
  assert.deepEqual(found.input.lines, [{ budgetName: '国内差旅费', purpose: '参加会议' }]);
  assert.ok(found.notes.some(item => /冲借款合计 1300\.00 元/.test(item)));
  const lost = buildTravelInput(request, itinerary, { fundingKind: 'authorized', fundingCode: 'F001', budgetName: '国内差旅费', action: 'save',
    ctripLoans: [], prepaidLoans: [], invoiceCount: 0 });
  assert.ok(lost.notes.some(item => /1234567890123 不在所选经费/.test(item)));
  assert.ok(lost.blockers.some(item => /YF2026001/.test(item)));
  // A leg the OA rules refuse (arrival before start) is a problem for the applicant already.
  const bad = { ...request, prepaidOrders: [], files: [{ name: 'go.pdf', items: PARSED['go.pdf'] }] };
  const assembly = { travellers: [{ ...ZHANG, legs: [{ startDate: '2026-11-03', arriveDate: '2026-11-01', startAddress: '上海', arriveAddress: '北京',
    vehicle: 'train', trafficExpense: '1', travelDays: 1, hotelExpense: '', meetingAmount: '', otherAmount: '', source: '' }] }], warnings: [] };
  assert.ok(requestProblems(bad, assembly).some(item => /行程不符合 OA 规则/.test(item)));
});

test('review: only the reviewer\'s clicks count; 验证码 on Feishu; 经费 → 预算科目 → 提交; the applicant sees the OA number', async t => {
  const { service, channel, oa } = setup(t);
  const id = await readyRequest(service);
  await service.submit(id, 'ou_applicant01');
  assert.equal(channel.cards.length, 1, 'the review card went to the reviewer');
  const card = channel.cards[0];
  assert.match(JSON.stringify(card), /待审核：境内差旅/);
  assert.doesNotMatch(JSON.stringify(card), /"tag":"markdown"/, 'applicant text is never markdown');
  const open = valueOf(card, 'open');
  assert.throws(() => service.update(id, 'ou_applicant01', { reason: 'x' }), /等待审核/);

  // Someone else clicking the reviewer's card (or a forged event) does nothing.
  const stranger = await channel.handlers.action({ operatorId: 'ou_applicant01', messageId: 'om_1', value: { ...open, a: 'submit', fund: 'authorized|F001' },
    form: { budget: '国内差旅费' } });
  assert.match(stranger.toast, /只有审核人/);
  assert.equal(oa.travel.started, null);

  // 开始审核: the login asks for a 验证码, shown on Feishu; answered, the funds follow.
  await channel.handlers.action({ operatorId: REVIEWER, messageId: 'om_1', value: open, form: {} });
  await until(() => channel.cards.length === 2, 'the captcha card');
  assert.equal(channel.images, 1);
  assert.deepEqual(oa.signIns[0], { useSaved: true }, 'the .env account, never a password from Feishu');
  const wrong = await channel.handlers.action({ operatorId: REVIEWER, messageId: 'om_2', value: { a: 'captcha' }, form: { code: 'zz99' } });
  assert.match(wrong.toast, /验证码不对/);
  const right = await channel.handlers.action({ operatorId: REVIEWER, messageId: 'om_3', value: { a: 'captcha' }, form: { code: 'ab12' } });
  assert.match(right.toast, /已登录/);
  const fundCard = (await until(() => channel.updates.find(item => item.messageId === 'om_1'), 'the fund card')).card;
  assert.match(JSON.stringify(fundCard), /F001-测试经费（被授权）/);

  await channel.handlers.action({ operatorId: REVIEWER, messageId: 'om_1', value: valueOf(fundCard, 'fund'), form: { fund: 'authorized|F001' } });
  const budgetCard = (await until(() => channel.updates.filter(item => item.messageId === 'om_1')[1], 'the budget card')).card;
  assert.match(JSON.stringify(budgetCard), /"initial_option":"国内差旅费"/, 'the 差旅 subject is preselected');

  const go = await channel.handlers.action({ operatorId: REVIEWER, messageId: 'om_1', value: valueOf(budgetCard, 'submit'), form: { budget: '国内差旅费' } });
  assert.match(go.toast, /已开始办理/);
  await until(() => service.list('ou_applicant01')[0].status === 'submitted', 'the run to end');
  const { body, invoices, action, documentNumber } = oa.travel.started;
  assert.equal(action, 'submit');
  assert.equal(documentNumber, null, 'a new form');
  assert.equal(body.fundingCode, 'F001');
  assert.deepEqual(body.lines, [{ budgetName: '国内差旅费', purpose: '参加 2026 年测试学术会议' }]);
  assert.deepEqual(body.payees, [{ kind: 'card', code: ZHANG.code }]);
  assert.equal(body.travellers[0].legs.length, 2);
  assert.equal(body.attachmentCount, 2, 'two rail e-tickets; the notice is no invoice');
  assert.deepEqual(oa.invoices.map(item => item.name), ['go.pdf', 'back.pdf']);
  assert.equal(invoices.length, 2);
  const closed = channel.updates.at(-1).card;
  assert.match(JSON.stringify(closed), /已提交：境内差旅/);
  assert.match(JSON.stringify(closed), /D209900000052/);

  // The old card's buttons do nothing now.
  const again = await channel.handlers.action({ operatorId: REVIEWER, messageId: 'om_1', value: valueOf(budgetCard, 'submit'), form: { budget: '国内差旅费' } });
  assert.match(again.toast, /已处理或已修改/);

  const seen = await service.get(id, 'ou_applicant01');
  assert.equal(seen.request.documentNumber, 'D209900000052');
  assert.equal(seen.request.oaStatus.status, '提交', '报销单查询 read for the applicant');
  assert.equal(service.list('ou_applicant01')[0].statusText, '已提交');
});

test('review: 退回 with a reason the applicant sees; a changed request voids its old card', async t => {
  const { service, channel } = setup(t);
  const id = await readyRequest(service);
  await service.submit(id, 'ou_applicant01');
  const first = valueOf(channel.cards[0], 'return');
  const noReason = await channel.handlers.action({ operatorId: REVIEWER, messageId: 'om_1', value: first, form: { reason: ' ' } });
  assert.match(noReason.toast, /退回原因/);
  await channel.handlers.action({ operatorId: REVIEWER, messageId: 'om_1', value: first, form: { reason: '缺少住宿发票' } });
  const [listed] = service.list('ou_applicant01');
  assert.equal(listed.status, 'returned');
  assert.equal(listed.returnReason, '缺少住宿发票');

  // Changed and sent again: the first card is stale, the second one works.
  service.update(id, 'ou_applicant01', { explain: '住宿由会议统一安排' });
  await service.submit(id, 'ou_applicant01');
  const stale = await channel.handlers.action({ operatorId: REVIEWER, messageId: 'om_1', value: first, form: { reason: '再退一次' } });
  assert.match(stale.toast, /已处理或已修改/);
  assert.equal(service.list('ou_applicant01')[0].status, 'pending');
  // Withdrawn, its card closes.
  await service.withdraw(id, 'ou_applicant01');
  assert.match(JSON.stringify(channel.updates.at(-1).card), /已撤回/);
  assert.equal(service.list('ou_applicant01')[0].status, 'draft');
});

test('review: incomplete requests are not sent; without the review bot nothing is sent', async t => {
  const { service, channel } = setup(t);
  const { request } = service.create({ id: 'ou_applicant01', name: '张三' });
  await assert.rejects(service.submit(request.id, 'ou_applicant01'), /还不能提交审核/);
  assert.equal(channel.cards.length, 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-review-none-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bare = new ReviewService({ store: new RequestStore(dir), oa: () => undefined, liveEnabled: true,
    parse: async name => PARSED[name], split: async upload => ({ parts: [upload] }) });
  const id = await readyRequest(bare);
  await assert.rejects(bare.submit(id, 'ou_applicant01'), /审核机器人未配置/);
  assert.equal(bare.list('ou_applicant01')[0].status, 'draft');
});

test('/api/bot/: the token is required, the client works end to end, and the routes are absent without a token', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-bot-api-'));
  const token = 'x'.repeat(40);
  const app = createApp({ dataDir, oaApi: new OaApi(async () => { throw new Error('no OA'); }, null), botToken: token });
  const none = createApp({ dataDir: path.join(dataDir, 'none'), oaApi: new OaApi(async () => { throw new Error('no OA'); }, null) });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  await new Promise(resolve => none.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.server.close(resolve));
    await new Promise(resolve => none.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  assert.equal((await fetch(`${base}/api/bot/requests?user=ou_a`)).status, 401);
  assert.equal((await fetch(`${base}/api/bot/requests?user=ou_a`, { headers: { Authorization: `Bearer ${'y'.repeat(40)}` } })).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${none.server.address().port}/api/bot/requests?user=ou_a`,
    { headers: { Authorization: `Bearer ${token}` } })).status, 404);

  const client = path.join(__dirname, '..', 'skills', 'reim', 'scripts', 'reim.mjs');
  const run = (...args) => new Promise(resolve => execFile(process.execPath, [client, ...args],
    { env: { ...process.env, REIM_URL: base, REIM_BOT_TOKEN: token } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));
  const created = await run('new', '--user', 'ou_applicant01', '--name', '张三');
  assert.equal(created.code, 0, created.stderr);
  const id = created.stdout.match(/R\d{6}-[0-9a-f]{4}/)[0];
  assert.match(created.stdout, /还缺少/);
  const set = await run('set', id, '--user', 'ou_applicant01', '--reason', '参加 2026 年测试学术会议', '--traveller', '张三,1990000000000001,教工',
    '--payee', '张三,1990000000000001');
  assert.equal(set.code, 0, set.stderr);
  assert.match(set.stdout, /出差人：张三（教工 1990000000000001）/);
  const bad = await run('set', id, '--user', 'ou_applicant01', '--traveller', '张三,1990000000000001,老板');
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /教工\|学生/);
  const other = await run('show', id, '--user', 'ou_someone_else');
  assert.notEqual(other.code, 0);
  assert.match(other.stderr, /申请不存在/);
  const listed = await run('list', '--user', 'ou_applicant01');
  assert.match(listed.stdout, new RegExp(`${id}  填写中`));
  const early = await run('submit', id, '--user', 'ou_applicant01');
  assert.notEqual(early.code, 0);
  assert.match(early.stderr, /还不能提交审核/);
});
