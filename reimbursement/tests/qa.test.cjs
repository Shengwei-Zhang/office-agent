const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const { cleanQuestion, maskNumbers, QaIndex, citedSources, buildMessages, entriesFromFaq, MIN_SCORE, NOTICE_TOPIC } = require('../dist/domain/qa');
const { importWorkbook, saveKnowledge, KnowledgeStore } = require('../dist/infrastructure/qa-knowledge');
const { ChatCompletions } = require('../dist/infrastructure/llm-client');
const { createApp } = require('../dist/server/app');
const { QaVisitors } = require('../dist/server/qa-api');

/** A made-up mobile number, built at run time so no phone number appears in the source (scripts/export-deploy.mjs scans for them). */
const PHONE = ['138', '1234', '5678'].join('');

// ---- a workbook like SIST FIN Q&A.xlsx, written as a stored (uncompressed) zip ----

function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), nameBytes = Buffer.from(name), crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const sheetXml = (rows, drawing) => `<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData>${
  rows.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => value ? `<c r="${String.fromCharCode(65 + c)}${r + 1}" t="inlineStr"><is><t>${escape(value)}</t></is></c>` : '').join('')}</row>`).join('')
}</sheetData>${drawing ? '<drawing r:id="rId9"/>' : ''}</worksheet>`;
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

const QA_ROWS = [
  ['', '', '', '', '', '# 这是一个【互助】【共享】平台'],
  ['序号', '', '请描述你的问题', '提问人姓名', '经费负责人姓名', '内部答复', '备注', '分类01', '分类02', '分类03', '分类04'],
  ['1', '', '如何填写结题经费使用表', '••', '••', '填写执行率只取【支出列】数据，冻结列、预付列不能计入。', '', '经费结题', '经费管理', '报销单提交后', '不适用NA'],
  ['2', '', '张老师您好，我是刘某老师课题组的研究生王某某，请问出租车费怎么报销？谢谢老师！', '••', '••', '只能报销今日校园APP打车功能产生的上海市内打车费用，超过3个月不予报销。', '', '打车费', '报销案例', '报销单提交前', '用款申请单'],
  ['3', '', '学生出国开会的伙食费和公杂费标准\n\n祝工作顺利！\n\n某某', '••', '••', '系统已嵌入各城市标准，选择城市后会提示；学生按教职工标准的60%。', '', '因公出国（境）', '报销案例', '报销单提交前', '因公出国（境）单'],
  ['4', '', '只有问题没有答复', '••', '••', '', '', '', '', '', ''],
];
const GUIDE_ROWS = [['', '国内差旅(校内人员)', 'Step1：进入境内差旅单填制界面\nEgate系统——财务服务——报销单创建——境内差旅单'], ['', '招待费']];

function workbook() {
  return zip({
    'xl/workbook.xml': '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="问&amp;答" sheetId="1" r:id="rId1"/><sheet name="工作表1" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheetXml(QA_ROWS, true),
    'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="rId9" Target="../drawings/drawing1.xml"/></Relationships>',
    // A picture in the 备注 column of 序号 1 (sheet row 3, 0-based 2).
    'xl/drawings/drawing1.xml': '<xdr:wsDr><xdr:twoCellAnchor><xdr:from><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row></xdr:from><xdr:pic><a:blip r:embed="rId1"/></xdr:pic></xdr:twoCellAnchor></xdr:wsDr>',
    'xl/drawings/_rels/drawing1.xml.rels': '<Relationships><Relationship Id="rId1" Target="../media/image1.png"/></Relationships>',
    'xl/media/image1.png': PNG,
    'xl/worksheets/sheet2.xml': sheetXml(GUIDE_ROWS),
  });
}

function knowledgeDir(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  saveKnowledge(path.join(dir, 'qa'), importWorkbook(workbook(), 'test.xlsx', options));
  return dir;
}

test('a question loses the greeting, self-introduction, thanks and signature; numbers are masked', () => {
  assert.equal(cleanQuestion('张老师您好，我是刘某老师课题组的研究生王某某，请问出租车费怎么报销？谢谢老师！'), '请问出租车费怎么报销？');
  assert.equal(cleanQuestion('尊敬的张老师：\n\n您好！\n\n我是某老师的学生，想咨询注册费。\n\n祝工作顺利！\n\n某某某'), '想咨询注册费。');
  assert.equal(cleanQuestion(' @SIST-Finance 老师您好，请问会费大于500元怎么办'), '请问会费大于500元怎么办');
  assert.equal(cleanQuestion('我和图信的某老师沟通后'), '我和图信的某老师沟通后', 'a department is not a name: names in the text are left to overrides.json');
  assert.equal(cleanQuestion('学号2023231008，没有权限创建报销单'), '学号[已隐去]，没有权限创建报销单');
  assert.equal(maskNumbers(`电话${PHONE}，卡号6222021234567890123`), '电话[手机号]，卡号[卡号]');
  assert.equal(cleanQuestion('关于邀请外籍教授访问的事项'), '关于邀请外籍教授访问的事项', 'a plain question is unchanged');
});

test('the workbook becomes entries: cleaned questions, tags, pictures by row, guides with steps only', () => {
  const { kb, media } = importWorkbook(workbook(), 'test.xlsx');
  assert.deepEqual(kb.entries.map(entry => entry.id), ['q1', 'q2', 'q3', 'g1'], 'no answer, no entry; a guide title without steps is left out');
  const [first, taxi, abroad, guide] = kb.entries;
  assert.deepEqual(first.tags, { topic: '经费结题', nature: '经费管理', stage: '报销单提交后', forms: [] }, '不适用NA is no form');
  assert.equal(taxi.question, '请问出租车费怎么报销？');
  assert.equal(abroad.question, '学生出国开会的伙食费和公杂费标准');
  assert.deepEqual(abroad.tags.forms, ['因公出国（境）单']);
  assert.deepEqual(first.images, ['qa-q1-1.png']);
  assert.deepEqual(media.get('qa-q1-1.png'), PNG);
  assert.equal(guide.kind, 'guide');
  assert.equal(guide.question, '国内差旅(校内人员)');
  assert.match(guide.answer, /境内差旅单/);
  assert.equal(importWorkbook(workbook(), 'x', { images: false }).media.size, 0);
  const fixed = importWorkbook(workbook(), 'x', { overrides: { q2: { question: '出租车费怎么报销？' }, q1: { hidden: true } } });
  assert.deepEqual(fixed.kb.entries.map(entry => entry.id), ['q2', 'q3', 'g1']);
  assert.equal(fixed.kb.entries[0].question, '出租车费怎么报销？');
  assert.equal(fixed.media.size, 0, 'a hidden entry takes its pictures along');
});

test('search finds the entry by its words; an unrelated question has nothing above MIN_SCORE', () => {
  const index = new QaIndex(importWorkbook(workbook(), 'x').kb.entries);
  assert.equal(index.search('打车费怎么报销')[0].entry.id, 'q2');
  assert.equal(index.search('结题经费使用表怎么填')[0].entry.id, 'q1');
  assert.equal(index.search('学生出国公杂费标准')[0].entry.id, 'q3');
  assert.ok((index.search('食堂几点开门')[0]?.score ?? 0) < MIN_SCORE);
  assert.deepEqual(index.search('帮我写一首诗'), []);
});

test('only the sources that were given count as citations', () => {
  assert.deepEqual(citedSources('用用款申请单[2]，材料见[1][2]，以及[1, 3]和[7]', 3), [2, 1, 3]);
  assert.deepEqual(citedSources('没有依据', 3), []);
  const messages = buildMessages('打车费？', importWorkbook(workbook(), 'x').kb.entries.slice(1, 2), [{ role: 'user', content: '之前的问题' }]);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].content, '之前的问题');
  assert.match(messages[2].content, /<资料>\n\[1\] 问：请问出租车费怎么报销？/);
});

// ---- the model ----

const stream = (...events) => new Response(events.map(event => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join(''),
  { status: 200, headers: { 'content-type': 'text/event-stream' } });
const delta = (content, finish = null) => ({ choices: [{ delta: { content }, finish_reason: finish }] });

test('the answer streams piece by piece; a reasoning model’s thinking is not shown', async () => {
  const calls = [];
  const chat = new ChatCompletions('https://gw.test/api/v1/start', 'k', ['deepseek-pro'], async (url, init) => {
    calls.push(JSON.parse(init.body));
    return stream({ choices: [{ delta: { reasoning_content: '思考中' } }] }, delta('用用款'), delta('申请单[1]', 'stop'), '[DONE]');
  });
  const pieces = [];
  const reply = await chat.stream([{ role: 'user', content: '问' }], text => pieces.push(text));
  assert.deepEqual(pieces, ['用用款', '申请单[1]']);
  assert.deepEqual(reply, { model: 'deepseek-pro', text: '用用款申请单[1]', truncated: false });
  assert.equal(calls[0].stream, true);
  assert.equal(calls[0].model, 'deepseek-pro');
});

test('the fallback model answers when the first fails before answering, not after it started', async () => {
  const models = [];
  const failing = new ChatCompletions('https://gw.test', 'k', ['a', 'b'], async (url, init) => {
    const { model } = JSON.parse(init.body);
    models.push(model);
    return model === 'a' ? new Response('busy', { status: 503 }) : stream(delta('好', 'length'));
  });
  const reply = await failing.stream([], () => {});
  assert.deepEqual(models, ['a', 'b']);
  assert.equal(reply.model, 'b');
  assert.equal(reply.truncated, true);

  models.length = 0;
  const broken = new ChatCompletions('https://gw.test', 'k', ['a', 'b'], async (url, init) => {
    models.push(JSON.parse(init.body).model);
    let reads = 0;
    const body = new ReadableStream({ pull(controller) {
      if (reads++) controller.error(new Error('reset'));
      else controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta('半'))}\n\n`));
    } });
    return new Response(body, { status: 200 });
  });
  await assert.rejects(broken.stream([], () => {}));
  assert.deepEqual(models, ['a'], 'part of the answer was shown: not answered again by another model');

  const denied = new ChatCompletions('https://gw.test', 'k', ['a'], async () => new Response('', { status: 401 }));
  await assert.rejects(denied.stream([], () => {}), /密钥无效/);
});

// ---- the page's routes ----

function request(port, method, pathname, { cookie, csrf, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: { Host: `127.0.0.1:${port}`,
      ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        const events = res.headers['content-type']?.startsWith('text/event-stream')
          ? text.split('\n\n').filter(Boolean).map(block => JSON.parse(block.replace(/^data: /, ''))) : undefined;
        resolve({ status: res.statusCode, headers: res.headers, data: json, events, raw: Buffer.concat(chunks) });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

/** A model that answers from what it is given and records each request. */
function fakeChat() {
  const requests = [];
  return { requests, model: 'fake-model', async stream(messages, onDelta) {
    requests.push(messages);
    for (const piece of ['只能报销', '上海市内打车[1]']) onDelta(piece);
    return { model: 'fake-model', text: '只能报销上海市内打车[1]', truncated: false };
  } };
}

async function qaApp(t, options = {}) {
  const dataDir = options.dataDir ?? knowledgeDir(t);
  // The workbook alone unless a test asks for the FAQ: its size changes with docs/faq.md.
  const app = createApp({ dataDir, qaFaqFile: path.join(dataDir, 'no-faq.md'), ...options });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const port = app.server.address().port;
  const session = await request(port, 'GET', '/api/qa/session');
  const cookie = session.headers['set-cookie'][0].split(';')[0];
  return { port, dataDir, cookie, csrf: session.data.csrfToken,
    call: (method, pathname, body, extra = {}) => request(port, method, pathname, { cookie, csrf: session.data.csrfToken, body, ...extra }) };
}

test('a question streams its sources, the answer and what it cited; feedback is recorded once', async t => {
  const chat = fakeChat();
  const { call, dataDir } = await qaApp(t, { qaChat: chat });
  const status = await call('GET', '/api/qa/status');
  assert.deepEqual({ ...status.data, importedAt: undefined },
    { ready: true, modelConfigured: true, model: 'fake-model', entries: 4, importedAt: undefined, source: 'test.xlsx' });

  const asked = await call('POST', '/api/qa/ask', { question: '打车费怎么报销？' });
  assert.equal(asked.status, 200);
  assert.equal(asked.headers['x-accel-buffering'], 'no');
  const [sources, ...rest] = asked.events;
  assert.equal(sources.type, 'sources');
  assert.equal(sources.sources[0].id, 'q2');
  assert.equal(sources.sources[0].n, 1);
  assert.deepEqual(rest.filter(event => event.type === 'delta').map(event => event.text), ['只能报销', '上海市内打车[1]']);
  const done = rest.at(-1);
  assert.deepEqual({ ...done, answerId: undefined }, { type: 'done', answerId: undefined, cited: [1], grounded: true, model: 'fake-model', truncated: false });
  assert.match(chat.requests[0].at(-1).content, /\[1\] 问：请问出租车费怎么报销？/);

  assert.deepEqual((await call('POST', '/api/qa/feedback', { answerId: done.answerId, helpful: false, note: `电话${PHONE}` })).data, { ok: true });
  assert.deepEqual((await call('POST', '/api/qa/feedback', { answerId: done.answerId, helpful: true })).data, { ok: true });
  const log = fs.readFileSync(path.join(dataDir, 'qa', 'log', 'feedback.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(log.length, 1, 'rated once');
  assert.equal(log[0].helpful, false);
  assert.equal(log[0].note, '电话[手机号]');
  assert.equal((await call('POST', '/api/qa/feedback', { answerId: 'no-such-answer', helpful: true })).status, 404);
});

test('a question the knowledge base has nothing on is answered without the model, and logged', async t => {
  const chat = fakeChat();
  const { call, dataDir } = await qaApp(t, { qaChat: chat });
  const asked = await call('POST', '/api/qa/ask', { question: '帮我写一首诗' });
  assert.deepEqual(asked.events[0], { type: 'sources', sources: [] });
  assert.match(asked.events[1].text, /没有找到/);
  assert.equal(asked.events[2].grounded, false);
  assert.equal(chat.requests.length, 0);
  assert.match(fs.readFileSync(path.join(dataDir, 'qa', 'log', 'unanswered.jsonl'), 'utf8'), /帮我写一首诗/);
});

test('a follow-up is searched with the question before it and sent with the conversation', async t => {
  const chat = fakeChat();
  const { call } = await qaApp(t, { qaChat: chat });
  const asked = await call('POST', '/api/qa/ask', { question: '那学生呢？',
    history: [{ role: 'user', content: '出国开会的伙食费和公杂费标准' }, { role: 'assistant', content: '按城市标准。' }] });
  assert.equal(asked.events[0].sources[0].id, 'q3');
  assert.deepEqual(chat.requests[0].slice(1, 3).map(message => message.role), ['user', 'assistant']);
});

test('without a model the page still gets the closest entries', async t => {
  const { call } = await qaApp(t);
  assert.equal((await call('GET', '/api/qa/status')).data.modelConfigured, false);
  const asked = await call('POST', '/api/qa/ask', { question: '打车费怎么报销？' });
  assert.equal(asked.events[0].sources[0].id, 'q2');
  assert.match(asked.events[1].text, /尚未配置/);
});

test('questions are checked and limited per browser; CSRF is required', async t => {
  const { call, port, cookie } = await qaApp(t, { qaChat: fakeChat(), qaLimits: { perMinute: 2, perDay: 3 } });
  assert.equal((await call('POST', '/api/qa/ask', { question: '' })).status, 400);
  assert.equal((await call('POST', '/api/qa/ask', { question: '问'.repeat(501) })).status, 400);
  assert.equal((await call('POST', '/api/qa/ask', { question: '打车费', history: 'x' })).status, 400);
  assert.equal((await request(port, 'POST', '/api/qa/ask', { cookie, body: { question: '打车费' } })).status, 403);
  assert.equal((await call('POST', '/api/qa/ask', { question: '打车费' })).status, 200);
  assert.equal((await call('POST', '/api/qa/ask', { question: '打车费' })).status, 200);
  const limited = await call('POST', '/api/qa/ask', { question: '打车费' });
  assert.equal(limited.status, 429);
  assert.match(limited.data.error, /太频繁/);
});

test('pictures: only a name an entry lists; the entries, the page and its address', async t => {
  const { call, port } = await qaApp(t);
  const picture = await call('GET', '/api/qa/media/qa-q1-1.png');
  assert.equal(picture.status, 200);
  assert.equal(picture.headers['content-type'], 'image/png');
  assert.deepEqual(picture.raw, PNG);
  assert.equal((await call('GET', '/api/qa/media/..%2Fkb.json')).status, 404);
  assert.equal((await call('GET', '/api/qa/media/kb.json')).status, 404);
  assert.equal((await call('GET', '/api/qa/entries')).data.entries.length, 4);
  const site = await request(port, 'GET', '/site.json');
  assert.equal(site.data.qaPath, '/Reim-QA');
  const page = await request(port, 'GET', site.data.qaPath);
  assert.equal(page.status, 200);
  assert.match(page.raw.toString('utf8'), /财务知识问答/);
});

test('no knowledge base yet: the status says so and questions are refused', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-empty-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const { call } = await qaApp(t, { dataDir, qaChat: fakeChat() });
  assert.equal((await call('GET', '/api/qa/status')).data.ready, false);
  assert.equal((await call('POST', '/api/qa/ask', { question: '打车费' })).status, 503);
});

test('a new import is read without a restart', async t => {
  const dir = knowledgeDir(t);
  const store = new KnowledgeStore(path.join(dir, 'qa'));
  assert.equal(store.current().kb.entries.length, 4);
  const fewer = importWorkbook(workbook(), 'test.xlsx', { overrides: { q1: { hidden: true } } });
  await new Promise(resolve => setTimeout(resolve, 20));
  saveKnowledge(path.join(dir, 'qa'), fewer);
  assert.equal(store.current().kb.entries.length, 3);
});

// ---- 报销助手常见问题 (docs/faq.md) ----

const FAQ = path.join(__dirname, '..', 'docs', 'faq.md');

test('docs/faq.md: every question has its own id, a tag line and an answer', () => {
  const entries = entriesFromFaq(fs.readFileSync(FAQ, 'utf8'));
  assert.ok(entries.length >= 20);
  assert.equal(new Set(entries.map(entry => entry.id)).size, entries.length);
  for (const entry of entries) {
    assert.match(entry.id, /^s\d{2,}$/);
    assert.equal(entry.tags.topic, '报销助手', entry.id);
    assert.ok(entry.tags.nature, `${entry.id} has a 标签 line`);
    assert.ok(!/<!--|^标签/.test(entry.answer), `${entry.id}: the answer is the text only`);
  }
  const index = new QaIndex(entries);
  assert.equal(index.search('发票提示已被报销怎么办')[0].entry.id, 's08');
  assert.equal(index.search('任务显示需人工核对')[0].entry.id, 's15');
});

test('a FAQ question without an id, or an id used twice, is refused', () => {
  assert.throws(() => entriesFromFaq('# 标题\n\n## 没有编号\n内容'), /缺少/);
  assert.throws(() => entriesFromFaq('## 一 <!-- id:s01 -->\n内容\n## 二 <!-- id:s01 -->\n内容'), /重复/);
  assert.deepEqual(entriesFromFaq('引言\n## 问 <!-- id:s07 -->\n标签：基础操作；用款申请单/境内差旅单\n\n答。\n').map(entry => [entry.id, entry.question, entry.answer, entry.tags.forms]),
    [['s07', '问', '答。', ['用款申请单', '境内差旅单']]]);
});

test('the FAQ is part of the knowledge base, with or without an imported workbook', async t => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-faq-'));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  const faqOnly = await qaApp(t, { dataDir: empty, qaFaqFile: FAQ, qaChat: fakeChat() });
  const status = (await faqOnly.call('GET', '/api/qa/status')).data;
  assert.equal(status.ready, true);
  assert.equal(status.source, 'faq.md');
  const asked = await faqOnly.call('POST', '/api/qa/ask', { question: '登录时要求输入验证码怎么办？' });
  assert.equal(asked.events[0].sources[0].id, 's04');

  const both = await qaApp(t, { qaFaqFile: FAQ });
  const entries = (await both.call('GET', '/api/qa/entries')).data.entries;
  assert.deepEqual(entries.slice(0, 4).map(entry => entry.id), ['q1', 'q2', 'q3', 'g1']);
  assert.ok(entries.slice(4).every(entry => entry.tags.topic === '报销助手'));
  assert.equal((await both.call('GET', '/api/qa/status')).data.source, 'test.xlsx + faq.md');
});

// ---- visitors: apart from the 报销助手 sessions ----

test('asking opens no 报销助手 session: the visitor has its own cookie, only for /api/qa/', async t => {
  const dir = knowledgeDir(t);
  const SERVER = { mode: 'server', origins: ['https://reim.test'], trustProxy: true, idleMinutes: 120, maxSessions: 1, maxActiveJobs: 1, maxParses: 1, admins: [] };
  const app = createApp({ dataDir: dir, qaFaqFile: path.join(dir, 'none.md'), qaChat: fakeChat(), deployment: SERVER });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const port = app.server.address().port;
  const proxied = (method, pathname, headers = {}, body) => new Promise((resolve, reject) => {
    const data = body && JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: { Host: 'reim.test', 'X-Forwarded-Proto': 'https', ...headers,
      ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, data: json, text }); });
    });
    req.on('error', reject);
    req.end(data);
  });
  // The one 报销助手 session the server allows (maxSessions: 1).
  const page = await proxied('GET', '/api/session');
  const pageCookie = page.headers['set-cookie'][0].split(';')[0];

  // Many Q&A visitors, each asking: none of them takes that place.
  for (let i = 0; i < 3; i++) {
    const visitor = await proxied('GET', '/api/qa/session');
    assert.match(visitor.headers['set-cookie'][0], /^qa_session=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/api\/qa\/; Secure$/);
    const cookie = visitor.headers['set-cookie'][0].split(';')[0];
    const asked = await proxied('POST', '/api/qa/ask', { Cookie: cookie, 'X-CSRF-Token': visitor.data.csrfToken }, { question: '打车费怎么报销？' });
    assert.equal(asked.status, 200);
    assert.match(asked.text, /"type":"done"/);
  }
  const again = await proxied('GET', '/api/oa/status', { Cookie: pageCookie });
  assert.equal(again.status, 200, 'the 报销助手 session is still there');

  // The 报销助手 cookie is no Q&A visitor, and the visitor's cookie opens nothing of 报销助手.
  assert.equal((await proxied('GET', '/api/qa/status', { Cookie: pageCookie.replace('oa_session', 'qa_session') })).status, 401);
  const visitor = await proxied('GET', '/api/qa/session');
  const qaCookie = visitor.headers['set-cookie'][0].split(';')[0];
  assert.equal((await proxied('GET', '/api/oa/status', { Cookie: qaCookie.replace('qa_session', 'oa_session') })).status, 401);
  // A known visitor keeps its cookie and token.
  const same = await proxied('GET', '/api/qa/session', { Cookie: qaCookie });
  assert.equal(same.headers['set-cookie'], undefined);
  assert.equal(same.data.csrfToken, visitor.data.csrfToken);
  assert.equal((await proxied('POST', '/api/qa/ask', { Cookie: qaCookie, 'X-CSRF-Token': 'wrong' }, { question: '打车费' })).status, 403);
  assert.equal((await proxied('GET', '/api/qa/status')).status, 401, 'no cookie, no visitor');
});

test('visitors: the longest idle gives way when full, and a day without asking ends one', () => {
  let now = 0;
  const visitors = new QaVisitors(2, 1000, () => now);
  const a = visitors.open(''), b = visitors.open('');
  now = 10;
  assert.equal(visitors.require(a.id, 'GET', ''), a.id, 'a was used last');
  const c = visitors.open('');
  assert.equal(visitors.size, 2);
  assert.throws(() => visitors.require(b.id, 'GET', ''), /失效/, 'b, the longest idle, gave way');
  assert.equal(visitors.require(c.id, 'POST', c.csrf), c.id);
  assert.throws(() => visitors.require(c.id, 'POST', a.csrf), /校验/);
  now = 2000;
  assert.throws(() => visitors.require(a.id, 'GET', ''), /失效/);
  assert.equal(visitors.open(a.id).created, true, 'an ended visitor gets a new cookie');
});

test('docs/finance-notices.md: 学校通知 entries, each citing its notice; with the FAQ in the running knowledge base', async t => {
  const notices = entriesFromFaq(fs.readFileSync(path.join(__dirname, '..', 'docs', 'finance-notices.md'), 'utf8'), NOTICE_TOPIC);
  assert.ok(notices.length >= 3);
  for (const entry of notices) {
    assert.match(entry.id, /^n\d{2,}$/);
    assert.equal(entry.tags.topic, '学校通知');
    // The issuer (财务处, or e.g. 中共中央办公厅、国务院办公厅), the notice and its date.
    assert.match(entry.answer, /依据[^《\n]{2,40}《[^》]+》（\d{4} 年 \d{1,2} 月 \d{1,2} 日[）,，]|（学校财务处提供）/, `${entry.id} names its source`);
  }
  const index = new QaIndex(notices);
  // n01 and n02 both speak of 一等座 and score about the same; both go to the model.
  assert.deepEqual(index.search('出差可以坐一等座吗').slice(0, 2).map(hit => hit.entry.id).sort(), ['n01', 'n02']);
  assert.equal(index.search('火车什么时候可以坐卧铺')[0].entry.id, 'n02');
  assert.equal(index.search('学校的税号是多少')[0].entry.id, 'n04');
  assert.equal(index.search('可以去张家界开会吗')[0].entry.id, 'n05');
  assert.equal(index.search('哪些风景名胜区不能开会')[0].entry.id, 'n05');
  assert.equal(index.search('出差住宿费超标了怎么报销')[0].entry.id, 'n06');
  assert.equal(index.search('携程订的酒店超过住宿标准怎么办')[0].entry.id, 'n06');
  assert.match(notices.find(entry => entry.id === 'n04').answer, /123100000550588599/, 'the tax number in full: docs are not masked');
  // The app's default knowledge files: both, under their own categories.
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-notices-'));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  const app = createApp({ dataDir: empty });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const port = app.server.address().port;
  const visitor = await request(port, 'GET', '/api/qa/session');
  const cookie = visitor.headers['set-cookie'][0].split(';')[0];
  const status = (await request(port, 'GET', '/api/qa/status', { cookie })).data;
  assert.equal(status.source, 'faq.md + finance-notices.md');
  const topics = new Set((await request(port, 'GET', '/api/qa/entries', { cookie })).data.entries.map(entry => entry.tags.topic));
  assert.deepEqual([...topics].sort(), ['学校通知', '报销助手']);
});
