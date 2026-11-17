import { test, expect, type Page, type Route } from '@playwright/test';
import { PAGE_PATH } from '../src/server/app';

/** The Easy page (PAGE_PATH) in a real browser. Every /api call is answered here, so the page runs
 * against the shapes the server returns without a school login; the server only serves the files. */

const FUNDS = { total: 2, pageCount: 1, items: [
  { code: '2099F9999-000-01', name: '教师乙启动经费', label: '2099F9999-000-01-教师乙启动经费', department: '教师乙组' },
  { code: 'P001', name: '测试项目', label: 'P001-测试项目', department: '信息学院' }] };
const MONEY_SUBJECTS = [{ code: '30', name: '委托服务费', quotaCode: '01', quotaName: '业务费', balance: '9000.00' }];
const TRAVEL_SUBJECTS = [{ code: '09', name: '国内差旅/参会费', quotaCode: '02', quotaName: '业务费', balance: '4910.83' },
  { code: '10', name: '会议费', quotaCode: '02', quotaName: '业务费', balance: '3000.00' }];
/** Another fund's 差旅 items: its 国内差旅 item has another name and code. */
const TRAVEL_SUBJECTS_P001 = [{ code: '10', name: '会议费', quotaCode: '03', quotaName: '业务费', balance: '800.00' },
  { code: '05', name: '国内差旅费', quotaCode: '03', quotaName: '业务费', balance: '1200.00' }];

interface Stub { posts: Array<{ path: string; body: Record<string, unknown> }>; errors: string[] }

/** A test's own answer for some requests, ahead of the stub's; undefined lets the stub answer. */
type Override = (method: string, path: string, route: Route) => Promise<void> | undefined;

async function openPage(page: Page, override?: Override): Promise<Stub> {
  const stub: Stub = { posts: [], errors: [] };
  page.on('console', message => { if (message.type() === 'error') stub.errors.push(message.text()); });
  page.on('pageerror', error => stub.errors.push(error.message));
  const json = (route: Route, body: unknown) => route.fulfill({ json: body });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (method === 'POST') stub.posts.push({ path: url.pathname, body: route.request().postDataJSON() ?? {} });
    const own = override?.(method, url.pathname, route);
    if (own) return own;
    switch (`${method} ${url.pathname}`) {
      case 'GET /api/session': return json(route, { csrfToken: 'test-csrf', liveEnabled: true });
      case 'GET /api/oa/status': return json(route, { loggedIn: false, savedUsername: null });
      case 'POST /api/oa/login': return json(route, { loggedIn: true, login: { userAccount: '900001', userName: '报销人甲',
        at: '2026-10-22T08:00:00.000Z', savedPassword: false, steps: ['统一身份认证'] } });
      case 'GET /api/oa/funds': return json(route, FUNDS);
      case 'GET /api/oa/budgets': return json(route, { fundingCode: url.searchParams.get('fundingCode'), total: 1, balance: '193110.83', subjects: MONEY_SUBJECTS });
      case 'GET /api/oa/travel/budgets': return json(route, { fundingCode: url.searchParams.get('fundingCode'), total: 2, balance: '193110.83',
        subjects: url.searchParams.get('fundingCode') === 'P001' ? TRAVEL_SUBJECTS_P001 : TRAVEL_SUBJECTS });
      case 'GET /api/oa/forms': return json(route, { forms: [] });
      case 'GET /api/jobs': return json(route, { jobs: [] });
      case 'GET /api/oa/folder-invoices': return json(route, { invoices: [{ folderId: '1879423340632997890', folderName: '自行上传票据',
        number: '26117000000000000041', seller: '某商贸公司', date: '2026-09-08', amount: '300.00', balance: '300.00', selectable: true, reason: '' }], truncated: false });
      case 'GET /api/oa/travel': return json(route, { run: null });
      case 'GET /api/oa/payout': return json(route, { run: null });
      case 'GET /api/oa/travel/forms': return json(route, { forms: [{ documentNumber: 'D209900000045', date: '2026-10-21' }] });
      case 'GET /api/oa/travel/borrows': return json(route, { borrows: [
        { order: '1990000000000037', remark: '携程机票 上海至大连', personName: '教师乙', outstanding: '882.00', date: '2026-08-16' },
        { order: '1990000000000032', remark: '携程机票#1990000000000032', personName: '教师乙', outstanding: '120.00', date: '2026-08-18' }] });
      case 'GET /api/oa/travel/prepaid-borrows': return json(route, { borrows: [
        { order: 'B202609200001', remark: '教师乙付支付某会议注册费', personName: '教师乙', outstanding: '2400.00', date: '2026-09-20',
          account: '其他应收款-各类费用借款-财政资金借款' },
        { order: 'G209901150002', remark: '预付编程电源款', personName: '某甲', outstanding: '3000.00', date: '2019-07-15',
          account: '预付账款-预付设备款-财政资金预付款' }] });
      case 'GET /api/oa/travel/people': return json(route, { people: url.searchParams.get('name') === '教师乙'
        ? [{ code: '900002', name: '教师乙', dept: '教师乙组' }] : [] });
      case 'POST /api/oa/submit': return json(route, { job: { id: 'job-1', status: 'queued', createdAt: '2026-10-22T08:00:00.000Z', events: [],
        input: route.request().postDataJSON().input, invoice: null } });
      case 'GET /api/jobs/job-1': return json(route, { job: { id: 'job-1', status: 'queued', createdAt: '2026-10-22T08:00:00.000Z', events: [], input: {} } });
      case 'POST /api/oa/travel': return json(route, { run: { id: 'r1', status: 'running', action: 'save', startedAt: '2026-10-22T08:00:00.000Z',
        events: [{ at: '2026-10-22T08:00:00.000Z', step: 'create', message: '正在新建境内差旅单。' }] } });
      default: return route.fulfill({ status: 404, json: { error: `test has no answer for ${method} ${url.pathname}` } });
    }
  });
  page.on('dialog', dialog => dialog.accept());
  await page.goto(PAGE_PATH);
  await page.fill('#username', '900001');
  await page.fill('#password', 'any');
  await page.click('#login-button');
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#fund-select')).toBeEnabled();
  return stub;
}

/** The native select behind a searchable combo box. */
async function choose(page: Page, select: string, value: string) {
  await page.locator(select).selectOption(value, { force: true });
}

test('/ lands on the page, which loads as ES modules', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(new RegExp(`${PAGE_PATH}$`));
  await expect(page.locator('script[type="module"][src="/js/main.js"]')).toHaveCount(1);
});

test('用款申请单: fund, budget item, a folder invoice, payee and purpose become one /api/oa/submit', async ({ page }) => {
  const stub = await openPage(page);
  await expect(page.locator('#claim-title')).toHaveText('填写用款申请单');
  await expect(page.locator('#travel')).toBeHidden();
  // 保存并提交流转 is the default, also after 清空重填.
  await expect(page.locator('input[name=action][value=submit]')).toBeChecked();
  await page.check('input[name=action][value=save]');
  await page.click('#claim-new');
  await expect(page.locator('input[name=action][value=submit]')).toBeChecked();
  await choose(page, '#fund-select', 'P001');
  await expect(page.locator('#subject-select')).toBeEnabled();
  await choose(page, '#subject-select', '01:30');
  await page.click('#pick-folder-oa');
  await page.locator('#folder-rows input[type=checkbox]').first().check();
  await page.click('#folder-add');
  await expect(page.locator('#amount')).toHaveValue('300.00');
  await page.fill('#purpose', '大模型API使用费');
  await page.check('input[name=action][value=save]');
  await page.click('#submit');
  await expect(page.locator('#jobs-card')).toBeVisible();
  const submit = stub.posts.find(post => post.path === '/api/oa/submit')!;
  // Exactly this body: a field added or dropped by a refactor fails here.
  expect(submit.body).toEqual({ confirmed: true, action: 'save', documentNumber: null,
    invoices: [{ folderId: '1879423340632997890', number: '26117000000000000041' }],
    input: { reimbursementType: '用款申请单', fundingKindKeyword: '被授权的项目', fundingKeyword: 'P001', budgetKeyword: '委托服务费',
      amount: '300.00', attachmentCount: 1, payeeCode: '900001', purpose: '大模型API使用费', reason: '' } });
  expect(stub.posts.some(post => post.path === '/api/oa/travel')).toBe(false);
  expect(stub.errors).toEqual([]);
});

test('境内差旅单: its own budget query, a traveller found by name, two lines and two payees become one /api/oa/travel', async ({ page }) => {
  const stub = await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  await expect(page.locator('#claim-title')).toHaveText('填写境内差旅单');
  for (const id of ['#travel', '#travel-lines', '#travel-payees', '#itinerary']) await expect(page.locator(id)).toBeVisible();
  for (const id of ['#subject-select', '#payee', '#purpose', '#amount']) await expect(page.locator(id)).toBeHidden();
  await expect(page.locator('#travel-form-select option')).toHaveCount(2);

  const budgets = page.waitForRequest(request => request.url().includes('/api/oa/travel/budgets'));
  await choose(page, '#fund-select', '2099F9999-000-01');
  await budgets;
  // The first line defaults to 国内差旅/参会费, and the 携程 loans of the fund are listed.
  await expect(page.locator('#line-rows tr:first-child select')).toHaveValue('02:09');
  await expect(page.locator('#ctrip-select option')).toHaveCount(3);

  const card = page.locator('.traveller').first();
  await card.locator('.traveller-head input').first().fill('教师乙');
  await expect(card.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  await expect(card.locator('.subsidy-rate')).toHaveText('180 元/天');
  const leg = card.locator('.legs tbody tr').first();
  const cell = (index: number) => leg.locator('td').nth(index).locator('input, select').first();
  await cell(0).fill('2026-10-19');
  await cell(1).fill('上海');
  await cell(2).fill('2026-10-20');
  await cell(3).fill('北京');
  await cell(4).selectOption('aircraft');
  await cell(5).fill('1000');
  await cell(6).fill('2');
  // 实际补贴 shows the standard as its value (180 × 2), and follows 天数; it is still sent blank (OA's standard applies).
  await expect(cell(7)).toHaveValue('360.00');
  await cell(6).fill('3');
  await expect(cell(7)).toHaveValue('540.00');
  await cell(6).fill('0');
  await expect(cell(7)).toHaveValue('');
  await expect(cell(7)).toHaveAttribute('placeholder', '无补贴');
  await cell(6).fill('2');
  await expect(cell(7)).toHaveValue('360.00');
  // Typed, it is the user's and stays when 天数 changes; emptied, the standard is back.
  await cell(7).fill('300');
  await cell(6).fill('3');
  await expect(cell(7)).toHaveValue('300');
  // Above the standard: said under the legs at once, with what to fill in (bold).
  await cell(6).fill('2');
  await cell(7).fill('500');
  const daysHint = page.locator('.traveller .days-hint');
  await expect(daysHint).toContainText('第 1 段：实际补贴 500 元高于标准 360.00 元（教工 180 元/天 × 2 天）。建议填入标准 360.00 元，或清空按标准自动填入。');
  await expect(daysHint.locator('strong')).toHaveText('建议填入标准 360.00 元，或清空按标准自动填入');
  await expect(cell(7)).toHaveClass(/over-standard/);
  await cell(7).fill('');
  await expect(daysHint).toBeHidden();
  await cell(6).fill('2');
  await expect(cell(7)).toHaveValue('360.00');
  await cell(9).fill('2400');

  // 经费明细: 会议费 2400 + 国内差旅 the rest; 收款人: 教师乙 (followed from the traveller) 2400 + 报销人甲 the rest.
  await page.click('#line-add');
  const second = page.locator('#line-rows tr').nth(1);
  await second.locator('select').selectOption('02:10');
  await second.locator('input').first().fill('2400');
  await page.locator('#line-rows tr').first().locator('input').nth(1).fill('交通与补贴');
  await second.locator('input').nth(1).fill('会议注册费');
  await expect(page.locator('#line-total')).toContainText('自动填入的一行约 1360.00 元');
  await page.locator('#payee-rows tr:first-child input.num').fill('2400');
  await page.click('#payee-add');
  const payee = page.locator('#payee-rows tr').nth(1);
  await expect(page.locator('#payee-rows tr:first-child input').first()).toHaveValue('900002');
  await payee.locator('input').first().fill('900001');
  await payee.locator('input').first().dispatchEvent('change');
  await expect(page.locator('#payee-total')).toContainText('自动填入的一位约 1360.00 元');
  // Amount right after the payee; the transfer column only for a 银行汇款.
  await expect(page.locator('#payee-rows tr:first-child td').nth(1).locator('input.num')).toHaveCount(1);
  await expect(page.locator('#payee-account-head')).toHaveText('');
  await page.fill('#reason', '教师乙北京出差');
  await page.check('input[name=action][value=save]');
  await page.click('#submit');
  await expect(page.locator('#travel-card')).toBeVisible();
  // It pops up over the page; × puts it back, where 执行进度 collapses to its latest step and expands again.
  await expect(page.locator('#travel-card')).toHaveClass(/\bfloating\b/);
  await page.locator('#travel-close').click();
  await expect(page.locator('#travel-toggle')).toHaveText('收起');
  await page.click('#travel-toggle');
  await expect(page.locator('#travel-toggle')).toHaveText(/展开全部 \d+ 步/);
  await expect(page.locator('#travel-card .travel-note')).toBeHidden();
  await page.click('#travel-toggle');
  await expect(page.locator('#travel-card .travel-note')).toBeVisible();

  const travel = stub.posts.find(post => post.path === '/api/oa/travel')!;
  // Exactly this body: a field added or dropped by a refactor fails here.
  expect(travel.body).toEqual({ confirmed: true, action: 'save', documentNumber: null, invoices: [], input: {
    fundingKind: 'authorized', fundingCode: '2099F9999-000-01', attachmentCount: 0, reason: '教师乙北京出差', explain: '', ctripOrders: [], prepaidOrders: [],
    lines: [{ budgetName: '国内差旅/参会费', amount: '', purpose: '交通与补贴' }, { budgetName: '会议费', amount: '2400', purpose: '会议注册费' }],
    payees: [{ kind: 'card', code: '900002', amount: '2400' }, { kind: 'card', code: '900001', amount: '' }],
    travellers: [{ kind: 'staff', code: '900002', name: '教师乙', legs: [{ startDate: '2026-10-19', startAddress: '上海', arriveDate: '2026-10-20',
      arriveAddress: '北京', vehicle: 'aircraft', trafficExpense: '1000', travelDays: 2, subsidyAmount: '', hotelExpense: '', meetingAmount: '2400',
      otherAmount: '' }] }] } });
  expect(stub.posts.some(post => post.path === '/api/oa/submit')).toBe(false);
  expect(stub.errors).toEqual([]);
});

test('境内差旅单 lines that cannot add up are refused on the page, before any request', async ({ page }) => {
  const stub = await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(page.locator('#line-rows tr:first-child select')).toHaveValue('02:09');
  // A 1000 元 leg, but the only line asks for 99 元 and nothing is left to a blank line.
  await page.locator('.legs tbody tr').first().locator('td').nth(5).locator('input').fill('1000');
  await page.locator('#line-rows tr:first-child input.num').fill('99');
  await page.check('input[name=action][value=save]');
  await page.click('#submit');
  await expect(page.locator('#claim-error')).toContainText('经费明细合计须等于差旅合计（约 1000.00 元）');
  await expect(page.locator('#claim-error')).toContainText('请填写启程和到达日期');
  await expect(page.locator('#claim-error')).toContainText('请输入姓名并在 OA 中查找');
  expect(stub.posts.some(post => post.path === '/api/oa/travel')).toBe(false);
  // Each problem marks its field; the first is focused, and a problem's line jumps to its own field.
  const nameInput = page.locator('.traveller-head input').first(), lineAmount = page.locator('#line-rows tr:first-child input.num');
  await expect(nameInput).toHaveClass(/field-invalid/);
  await expect(nameInput).toBeFocused();
  await expect(lineAmount).toHaveClass(/field-invalid/);
  await expect(page.locator('.legs tbody tr').first().locator('input[type=date]').first()).toHaveClass(/field-invalid/);
  await page.locator('#claim-error .problem-jump', { hasText: '经费明细合计' }).click();
  await expect(lineAmount).toBeFocused();
  await lineAmount.fill('1000');
  await expect(lineAmount).not.toHaveClass(/field-invalid/);
  // Back to 用款申请单: its own fields return and its budget query is used again.
  const budgets = page.waitForRequest(request => /\/api\/oa\/budgets\?/.test(request.url()));
  await page.locator('#claim-type').selectOption('用款申请单');
  await budgets;
  for (const id of ['#subject-select', '#payee', '#purpose']) await expect(page.locator(id)).toBeAttached();
  await expect(page.locator('#travel')).toBeHidden();
  expect(stub.errors).toEqual([]);
});

test('票据 in one place: invoices go to 票夹, the rest is parsed only; legs, the 携程借款单 and the amounts fill themselves', async ({ page }) => {
  const stub = await openPage(page);
  const ticket = { type: 'train', file: 'g1.pdf', passenger: '教师乙', number: 'G1', date: '2026-07-05', time: '07:00', from: '上海', to: '北京',
    fromStation: '上海虹桥', toStation: '北京南', fare: '553.00', seat: '二等座', invoiceNumber: '26429165818000000001', refund: false };
  const flight = { type: 'flight', file: 'order.pdf', order: '1990000000000037', number: 'MU5100', date: '2026-07-07', time: '18:00',
    arriveDate: '2026-07-07', arriveTime: '20:10', from: '北京', to: '上海', fromCode: 'PEK', toCode: 'SHA', total: '882.00' };
  const notice = { type: 'document', file: 'notice.docx', title: '关于召开 2026 年度学术会议的通知' };
  const parsed: string[] = [];
  await page.route('**/api/travel/parse', route => {
    const name = route.request().postDataJSON().name;
    parsed.push(name);
    return route.fulfill({ json: { items: [name === 'g1.pdf' ? ticket : name === 'order.pdf' ? flight : notice] } });
  });
  await page.route('**/api/invoices/split', route => route.fulfill({ json: { skipped: [], parts: [{ name: 'g1.pdf', base64: 'JVBERi0=',
    invoice: { number: '26429165818000000001', amount: '553.00', seller: '中国国家铁路集团有限公司', date: '2026-07-05' } }] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: '教师乙', legs: [
    { startDate: '2026-07-05', startAddress: '上海', arriveDate: '2026-07-05', arriveAddress: '北京', vehicle: 'train', trafficExpense: '553.00',
      travelDays: 3, hotelExpense: '', meetingAmount: '', otherAmount: '', source: 'G1 上海虹桥→北京南（g1.pdf）' },
    { startDate: '2026-07-07', startAddress: '北京', arriveDate: '2026-07-07', arriveAddress: '上海', vehicle: 'aircraft', trafficExpense: '882.00',
      travelDays: 0, hotelExpense: '', meetingAmount: '', otherAmount: '', source: 'MU5100 PEK→SHA（order.pdf）' }] }],
    ctripOrders: ['1990000000000037'], ctripChanges: [], reason: notice.title, hotels: [], warnings: [],
    ctripDocuments: [{ order: '1990000000000037', kind: 'flight', amount: '882.00', hasLeg: true, files: ['order.pdf'] }] } } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await expect(page.locator('#invoice-legend')).toHaveText('票据（发票与行程附件）');
  await expect(page.locator('#drop')).toBeHidden();
  await page.setInputFiles('#itinerary-files', ['g1.pdf', 'order.pdf', 'notice.docx'].map(name =>
    ({ name, mimeType: name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  // Sorted: the rail ticket is an invoice for 票夹, the order page and the notice are parsed only.
  const rows = page.locator('#itinerary-file-rows');
  await expect(rows).toContainText('发票：提交时上传到 OA 票夹（1）');
  await expect(rows).toContainText('其他票据：只在本机解析，不上传（2）');
  await expect(rows.locator('tr', { hasText: 'g1.pdf' })).toContainText('上传票夹');
  await expect(rows.locator('tr', { hasText: 'order.pdf' })).toContainText('仅解析');
  await expect(page.locator('#invoice-rows')).toContainText('26429165818000000001');
  // Travellers and legs without a click, the traveller found in OA, the notice as 报销事由.
  const card = page.locator('.traveller').first();
  await expect(card.locator('.traveller-head input').first()).toHaveValue('教师乙');
  await expect(card.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  await expect(card.locator('.legs tbody tr')).toHaveCount(2);
  await expect(card.locator('.legs tbody tr').nth(1).locator('td').nth(5).locator('input')).toHaveValue('882.00');
  await expect(page.locator('#reason')).toHaveValue('参加2026 年度学术会议');
  await expect(page.locator('#itinerary-status')).toContainText('选择经费后自动勾选');
  // The fund's loans are listed: the flight's order is picked, and the payee is owed the trip less it.
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(page.locator('#ctrip-picked')).toContainText('1990000000000037');
  // Written off as expected: the chip and the leg show it; the status line adds nothing.
  await expect(page.locator('#itinerary-status')).not.toContainText('1990000000000037');
  // 553 + 882 交通 + 540 补贴 (教工 180 × 3) = 1975; less the 882 loan = 1093.
  await expect(page.locator('#line-rows tr:first-child input.num')).toHaveValue('1975.00');
  // 附件张数 = invoices to 票夹 (the rail ticket) + loans written off (the flight's 携程借款单).
  await expect(page.locator('#attachments')).toHaveValue('2');
  await expect(page.locator('#payee-rows tr:first-child input.num')).toHaveValue('1093.00');
  // Removing the ticket takes its invoice out of 票夹 too.
  await rows.locator('tr', { hasText: 'g1.pdf' }).getByRole('button', { name: '删除' }).click();
  await expect(page.locator('#invoice-rows')).not.toContainText('26429165818000000001');
  await expect(page.locator('#attachments')).toHaveValue('1');
  // Typed by hand it stays; emptied, the count is back.
  await page.locator('#attachments').fill('5');
  await choose(page, '#ctrip-select', '1990000000000032');
  await expect(page.locator('#attachments')).toHaveValue('5');
  await page.locator('#attachments').fill('');
  await page.locator('#attachments').blur();
  await expect(page.locator('#attachments')).toHaveValue('2');
  await page.locator('#ctrip-picked .chip', { hasText: '1990000000000032' }).getByRole('button').click();
  await expect(page.locator('#attachments')).toHaveValue('1');
  // Each file goes to the local parser once (parsed results are cached) and nowhere else.
  expect(parsed.sort()).toEqual(['g1.pdf', 'notice.docx', 'order.pdf']);
  // 清空票据: the loan picked for the order goes with it; one picked by hand stays.
  await choose(page, '#ctrip-select', '1990000000000032');
  await expect(page.locator('#ctrip-picked')).toContainText('1990000000000032');
  await page.locator('#itinerary-clear').click();
  await expect(page.locator('#ctrip-picked')).not.toContainText('1990000000000037');
  await expect(page.locator('#ctrip-picked')).toContainText('1990000000000032');
  // The same order uploaded again is picked again.
  await page.setInputFiles('#itinerary-files', [{ name: 'order.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 order.pdf') }]);
  await expect(page.locator('#ctrip-picked')).toContainText('1990000000000037');
  // Deleting that one file unpicks its loan too.
  await rows.locator('tr', { hasText: 'order.pdf' }).getByRole('button', { name: '删除' }).click();
  await expect(page.locator('#ctrip-picked')).not.toContainText('1990000000000037');
  expect(stub.posts.some(post => post.path === '/api/oa/travel')).toBe(false);
  expect(stub.errors).toEqual([]);
});

test('会议注册费 paid in advance: its 预付借款单 is picked by amount and 摘要, can be removed, and can be picked by hand', async ({ page }) => {
  const stub = await openPage(page);
  const registration = { type: 'meeting_invoice', file: 'reg.pdf', amount: '2400.00', seller: '某学会', date: '2026-09-18' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [registration] } }));
  await page.route('**/api/invoices/split', route => route.fulfill({ json: { skipped: [], parts: [{ name: 'reg.pdf', base64: 'JVBERi0=',
    invoice: { number: '26312000000000000099', amount: '2400.00', seller: '某学会', date: '2026-09-18' } }] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: '教师乙', legs: [
    { startDate: '2026-09-19', startAddress: '上海', arriveDate: '2026-09-19', arriveAddress: '北京', vehicle: 'train', trafficExpense: '553.00',
      travelDays: 1, hotelExpense: '', meetingAmount: '2400.00', otherAmount: '', source: 'reg.pdf' }] }],
    ctripOrders: [], ctripChanges: [], ctripDocuments: [], reason: '参加学术会议', hotels: [], warnings: [] } } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', [{ name: 'reg.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 reg') }]);
  await expect(page.locator('#itinerary-status')).toContainText('选择经费后，按金额和摘要查找');
  await choose(page, '#fund-select', '2099F9999-000-01');
  // 2400: the registration loan, not the 3000 equipment prepayment.
  await expect(page.locator('#prepaid-picked')).toContainText('B202609200001');
  await expect(page.locator('#prepaid-picked')).not.toContainText('G209901150002');
  await expect(page.locator('#itinerary-status')).toContainText('已按金额和摘要勾选预付借款单 B202609200001');
  // 553 + 2400 + 180 补贴 = 3133, less the 2400 written off = 733 to the payee.
  await expect(page.locator('#payee-rows tr:first-child input.num')).toHaveValue('733.00');
  await expect(page.locator('#travel-total')).toContainText('冲账共 2400.00 元（预付 1 张）');
  // Paid by the traveller after all: removed, it is not picked again, and the whole 3133 is owed.
  await page.locator('#prepaid-picked .chip button').click();
  await expect(page.locator('#prepaid-picked')).toBeHidden();
  await expect(page.locator('#itinerary-status')).toContainText('已取消勾选，按自己垫付报销');
  await expect(page.locator('#payee-rows tr:first-child input.num')).toHaveValue('3133.00');
  // By hand, any open loan of the fund.
  await choose(page, '#prepaid-select', 'B202609200001');
  await expect(page.locator('#prepaid-picked')).toContainText('B202609200001');
  // Listed still, but it cannot be picked twice.
  await expect(page.locator('#prepaid-select option[value="B202609200001"]')).toHaveJSProperty('disabled', true);
  // Picked by hand now, so 清空票据 leaves it.
  await page.locator('#itinerary-clear').click();
  await expect(page.locator('#prepaid-picked')).toContainText('B202609200001');
  expect(stub.errors).toEqual([]);
});

test('清空票据 unpicks the 预付借款单 the 会议注册发票 picked', async ({ page }) => {
  const stub = await openPage(page);
  const invoice = { type: 'meeting_invoice', file: 'reg.pdf', amount: '2400.00', seller: '某学会', invoiceNumber: '26310000000000000099', date: '2026-09-21' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [invoice] } }));
  await page.route('**/api/invoices/split', route => route.fulfill({ json: { skipped: [], parts: [] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [], ctripOrders: [], ctripChanges: [],
    ctripDocuments: [], hotels: [], warnings: [] } } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await choose(page, '#fund-select', '2099F9999-000-01');
  await page.setInputFiles('#itinerary-files', [{ name: 'reg.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 reg') }]);
  await expect(page.locator('#prepaid-picked')).toContainText('B202609200001');
  await page.locator('#itinerary-clear').click();
  await expect(page.locator('#prepaid-picked')).toBeHidden();
  expect(stub.errors).toEqual([]);
});

test('dragging files over the 票据 box keeps its height, and passing over its text does not end the drag (no flicker)', async ({ page }) => {
  const stub = await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  const zone = page.locator('#itinerary-drop');
  const before = (await zone.boundingBox())!;
  const drag = await page.evaluateHandle(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'a.pdf')); return data; });
  const at = { clientX: before.x + 40, clientY: before.y + 40 };
  await zone.dispatchEvent('dragenter', { dataTransfer: drag, ...at });
  await zone.dispatchEvent('dragover', { dataTransfer: drag, ...at });
  await expect(zone).toHaveClass(/\bover\b/);
  expect((await zone.boundingBox())!.height).toBeCloseTo(before.height, 0);
  // A dragleave inside the box (the pointer moving onto a child) keeps it; one outside ends it.
  await zone.dispatchEvent('dragleave', { dataTransfer: drag, ...at });
  await expect(zone).toHaveClass(/\bover\b/);
  await zone.dispatchEvent('dragleave', { dataTransfer: drag, clientX: before.x - 10, clientY: before.y - 10 });
  await expect(zone).not.toHaveClass(/\bover\b/);
  expect(stub.errors).toEqual([]);
});

test('the 财务问答 greeting: gone after its few seconds, and not left showing after the Q&A tab was opened and closed', async ({ page, context }) => {
  await page.addInitScript(() => { try { localStorage.setItem('qa-entry-greeted', '1'); } catch { /* none */ } });
  const stub = await openPage(page);
  const entry = page.locator('.qa-entry');
  const tip = entry.locator('.qa-entry-tip');
  await expect(tip).toHaveCSS('opacity', '0');
  const [popup] = await Promise.all([context.waitForEvent('page'), entry.click()]);
  await popup.close();
  await page.bringToFront();
  await page.mouse.move(400, 400);
  // Any key back on this tab (⌘W, Shift …) used to make the link :focus-visible and keep the greeting up.
  await page.keyboard.press('Shift');
  await expect(tip).toHaveCSS('opacity', '0');
  expect(stub.errors).toEqual([]);
});

test('network slips: a run’s progress is read again, with a note, until it is read; a read is retried once, a write never', async ({ page }) => {
  const running = { id: 'r9', status: 'running', action: 'submit', startedAt: '2026-11-01T08:00:00.000Z', documentNumber: 'D209900000048',
    events: [{ at: '2026-11-01T08:00:00.000Z', step: 'detail', message: '正在保存第 1 段行程。' }] };
  const done = { ...running, status: 'submitted', events: [...running.events, { at: '2026-11-01T08:00:09.000Z', step: 'submit', message: '报销单查询显示状态“提交”。' }] };
  let reads = 0, stops = 0;
  const stub = await openPage(page, (method, path, route) => {
    if (method === 'GET' && path === '/api/oa/travel') {
      reads += 1;
      // 1: running (the page's load). 2–5: no answer, twice per poll (each read is retried once). Then: submitted.
      if (reads === 1) return route.fulfill({ json: { run: running } });
      if (reads <= 5) return route.abort('internetdisconnected');
      return route.fulfill({ json: { run: done } });
    }
    if (method === 'POST' && path === '/api/oa/travel/stop') { stops += 1; return route.abort('internetdisconnected'); }
    return undefined;
  });
  await expect(page.locator('#travel-status')).toHaveText('执行中');
  await expect(page.locator('#travel-network')).toContainText('第 1 次未能读取进度');
  await expect(page.locator('#travel-network')).toContainText('请不要重复提交');
  await expect(page.locator('#travel-network')).toContainText('第 2 次', { timeout: 10_000 });
  await expect(page.locator('#travel-status')).toHaveText('已提交并核验', { timeout: 15_000 });
  await expect(page.locator('#travel-network')).toBeHidden();
  expect(reads).toBe(6);
  // A write without answer is not sent again: one 停止执行, one request, and it says why.
  const failed = await page.evaluate(async () => {
    const core = await import('/js/core.js');
    try { await core.api('POST', '/api/oa/travel/stop', {}); return ''; } catch (error) { return `${(error as Error).message}|${(error as { status: number }).status}`; }
  });
  expect(failed).toBe('网络连接失败，请检查网络后重试。|0');
  expect(stops).toBe(1);
  expect(stub.errors.filter(text => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(text))).toEqual([]);
});

test('严禁开会的风景名胜区: a 目的地 or 报销说明 naming one is marked red and said; a hint only, 提交 goes on', async ({ page }) => {
  const stub = await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  await choose(page, '#fund-select', '2099F9999-000-01');
  const card = page.locator('.traveller').first();
  await card.locator('.traveller-head input').first().fill('教师乙');
  await expect(card.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  const cell = (index: number) => card.locator('.legs tbody tr').first().locator('td').nth(index).locator('input, select').first();
  await cell(0).fill('2026-10-19');
  await cell(1).fill('上海');
  await cell(2).fill('2026-10-20');
  await cell(5).fill('1000');
  await cell(6).fill('2');
  const warning = page.locator('#scenic-warning');
  // 上海普陀区 and 华山路 are not the areas.
  await cell(3).fill('上海普陀区');
  await page.fill('#reason', '华山医院学术会议');
  await expect(warning).toBeHidden();
  // 张家界 is 武陵源: said in red, the 目的地 marked, nothing to tick.
  await cell(3).fill('张家界');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('第 1 段目的地“张家界”：属于严禁开会的风景名胜区“武陵源（张家界）”（湖南）');
  await expect(warning).toContainText('关于严禁党政机关到风景名胜区开会的通知》（2014 年 9 月）');
  await expect(warning).toContainText('此为提示，不影响提交');
  await expect(page.locator('#scenic-confirm')).toHaveCount(0);
  await expect(cell(3)).toHaveClass(/\bscenic\b/);
  await expect(page.locator('#ready-checks')).toContainText('风景名胜区');
  // 提交 is not held: the confirm dialog opens, with the hint in it.
  await page.locator('#line-rows tr:first-child input').nth(1).fill('出差');
  await page.check('input[name=action][value=submit]');
  let summary = '';
  page.removeAllListeners('dialog');
  page.on('dialog', dialog => { summary = dialog.message(); return dialog.accept(); });
  await page.click('#submit');
  await expect.poll(() => summary).toContain('提示：涉及严禁开会的风景名胜区 武陵源（张家界），请确认会议不在核心景区召开或出差不是为了开会');
  await expect.poll(() => stub.posts.some(post => post.path === '/api/oa/travel')).toBe(true);
  expect(stub.errors).toEqual([]);
});

/** Two rail tickets and a hotel invoice, read as the server reads them (buildItinerary), for the 票据 tests below. */
async function threeTickets(page: Page) {
  const { buildItinerary } = require('../dist/domain/itinerary.js');
  const train = { type: 'train', file: 'g1.pdf', passenger: '教师乙', number: 'G1', date: '2026-07-05', time: '07:00', from: '上海', to: '北京',
    fromStation: '上海虹桥', toStation: '北京南', fare: '553.00', seat: '二等座', invoiceNumber: '26429165818000000001', refund: false };
  const back = { ...train, file: 'g2.pdf', number: 'G2', date: '2026-07-07', from: '北京', to: '上海', fromStation: '北京南', toStation: '上海虹桥',
    invoiceNumber: '26429165818000000002' };
  const hotel = { type: 'hotel_invoice', file: 'hotel.pdf', amount: '800.00', seller: '某酒店', invoiceNumber: '26429165818000000003', date: '2026-07-07' };
  const items: Record<string, Record<string, unknown>> = { 'g1.pdf': train, 'g2.pdf': back, 'hotel.pdf': hotel };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [items[route.request().postDataJSON().name]] } }));
  await page.route('**/api/invoices/split', route => {
    const name = route.request().postDataJSON().name;
    return route.fulfill({ json: { skipped: [], parts: [{ name, base64: 'JVBERi0=', invoice: { number: items[name].invoiceNumber,
      amount: items[name].fare ?? items[name].amount, seller: '某销售方', date: '2026-07-05' } }] } });
  });
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: buildItinerary(route.request().postDataJSON().items) } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', ['g1.pdf', 'g2.pdf', 'hotel.pdf'].map(name =>
    ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  await expect(page.locator('.traveller .legs tbody tr')).toHaveCount(2);
}
/** Each leg as 启程|出发地|到达|目的地|交通工具|交通费|天数|实际补贴|住宿费|会务|其他. */
const legValues = (page: Page) => page.locator('.traveller .legs tbody tr').evaluateAll(rows =>
  rows.map(row => [...row.querySelectorAll('input, select')].map(item => (item as HTMLInputElement).value).join('|')));

test('deleting a 票据 takes out what it put in the legs — from the 票据 list or from 发票 — and keeps what was changed by hand', async ({ page }) => {
  const stub = await openPage(page);
  await threeTickets(page);
  const rows = page.locator('#itinerary-file-rows');
  const name = page.locator('.traveller-head input').first();
  const leg = (index: number) => page.locator('.traveller .legs tbody tr').nth(index);
  expect(await legValues(page)).toEqual(['2026-07-05|上海|2026-07-05|北京|train|553.00|3|540.00|800.00||', '2026-07-07|北京|2026-07-07|上海|train|553.00|0||||']);
  // Changed by hand: the traveller's name and the second leg's 交通费.
  await name.fill('教师乙改');
  await leg(1).locator('td').nth(5).locator('input').fill('600');
  // The hotel invoice out of the 票据 list: its 住宿费 goes, the edits stay.
  await rows.locator('tr', { hasText: 'hotel.pdf' }).getByRole('button', { name: '删除' }).click();
  await expect.poll(() => legValues(page)).toEqual(['2026-07-05|上海|2026-07-05|北京|train|553.00|3|540.00|||', '2026-07-07|北京|2026-07-07|上海|train|600|0||||']);
  await expect(name).toHaveValue('教师乙改');
  await expect(page.locator('#itinerary-status')).toContainText('增删票据时只更新没有改过的内容');
  // A rail ticket out of 发票: its 票据 and its leg go too (天数 follow the trip that is left).
  await page.locator('#invoice-rows tr', { hasText: '26429165818000000001' }).getByRole('button', { name: '删除' }).click();
  await expect(rows).not.toContainText('g1.pdf');
  await expect.poll(() => legValues(page)).toEqual(['2026-07-07|北京|2026-07-07|上海|train|600|1|180.00|||']);
  await expect(page.locator('#toast')).toContainText('已移除 1 段票据已删除的行程；手工改过的内容保留');
  // Back again: its leg comes back, the edits still stand.
  await page.setInputFiles('#itinerary-files', [{ name: 'g1.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 g1.pdf') }]);
  await expect.poll(() => legValues(page)).toEqual(['2026-07-05|上海|2026-07-05|北京|train|553.00|3|540.00|||', '2026-07-07|北京|2026-07-07|上海|train|600|0||||']);
  await expect(name).toHaveValue('教师乙改');
  // 清空票据: every leg of the 票据 goes; the traveller renamed by hand stays, with a blank leg.
  await page.locator('#itinerary-clear').click();
  await expect.poll(() => legValues(page)).toEqual(['||||train||||||']);
  await expect(name).toHaveValue('教师乙改');
  expect(stub.errors).toEqual([]);
});

test('deleting every 票据 of an untouched trip leaves a blank form', async ({ page }) => {
  const stub = await openPage(page);
  await threeTickets(page);
  const rows = page.locator('#itinerary-file-rows');
  for (const file of ['hotel.pdf', 'g2.pdf', 'g1.pdf']) await rows.locator('tr', { hasText: file }).getByRole('button', { name: '删除' }).click();
  await expect.poll(() => legValues(page)).toEqual(['||||train||||||']);
  await expect(page.locator('.traveller-head input').first()).toHaveValue('');
  await expect(page.locator('.traveller')).toHaveCount(1);
  expect(stub.errors).toEqual([]);
});

test('a 差旅单 run pops up over the page and locks 提交; ×, Esc or a click beside it puts it back; another 提交 after it warns', async ({ page }) => {
  const running = { id: 'r7', status: 'running', action: 'submit', startedAt: '2026-11-02T08:00:00.000Z', documentNumber: 'D209900000049',
    events: [{ at: '2026-11-02T08:00:00.000Z', step: 'traveller', message: '正在核对 1 位出差人。' }] };
  const done = { ...running, status: 'submitted', events: [...running.events, { at: '2026-11-02T08:00:09.000Z', step: 'submit', message: '报销单查询显示状态“提交”。' }] };
  let finished = false;
  const stub = await openPage(page, (method, path, route) => {
    if (method === 'GET' && path === '/api/oa/travel') return route.fulfill({ json: { run: finished ? done : running } });
    return undefined;
  });
  const card = page.locator('#travel-card'), backdrop = page.locator('#travel-backdrop');
  // Still running after a reload: over the page, so it is not started again.
  await expect(card).toHaveClass(/\bfloating\b/);
  await expect(backdrop).toBeVisible();
  await expect(page.locator('#travel-busy')).toContainText('请勿重复提交');
  await expect(page.locator('#travel-close')).toBeFocused();
  await page.locator('#claim-type').selectOption('境内差旅单');
  await expect(page.locator('#submit')).toBeDisabled();
  await expect(page.locator('#submit')).toHaveAttribute('title', '差旅单正在执行，完成后才能再次提交');
  // ×: back in its place on the page, still running, 提交 still locked.
  await page.locator('#travel-close').click();
  await expect(card).not.toHaveClass(/\bfloating\b/);
  await expect(card).toBeVisible();
  await expect(backdrop).toBeHidden();
  await expect(page.locator('#travel-close')).toBeHidden();
  await expect(page.locator('#submit')).toBeDisabled();
  // Another 报销类型 is not locked by it.
  await page.locator('#claim-type').selectOption('用款申请单');
  await expect(page.locator('#submit')).toBeEnabled();
  await page.locator('#claim-type').selectOption('境内差旅单');
  await expect(page.locator('#submit')).toBeDisabled();
  // Done: 提交 is free again.
  finished = true;
  await expect(page.locator('#travel-status')).toHaveText('已提交并核验', { timeout: 10_000 });
  await expect(page.locator('#submit')).toBeEnabled();
  await expect(page.locator('#travel-busy')).toBeHidden();
  // A new 提交 now says the last one went through, and that this makes another form.
  await choose(page, '#fund-select', '2099F9999-000-01');
  const traveller = page.locator('.traveller').first();
  await traveller.locator('.traveller-head input').first().fill('教师乙');
  await expect(traveller.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  const cell = (index: number) => traveller.locator('.legs tbody tr').first().locator('td').nth(index).locator('input, select').first();
  for (const [index, value] of [[0, '2026-10-19'], [1, '上海'], [2, '2026-10-20'], [3, '北京'], [5, '1000'], [6, '2']] as const) await cell(index).fill(value);
  await page.locator('#line-rows tr:first-child input').nth(1).fill('出差');
  await page.check('input[name=action][value=save]');
  let summary = '';
  page.removeAllListeners('dialog');
  page.on('dialog', dialog => { summary = dialog.message(); return dialog.dismiss(); });
  await page.click('#submit');
  await expect.poll(() => summary).toContain('⚠ 本页刚才已提交差旅单 D209900000049（已提交并核验）。再次提交会新建另一张差旅单，请确认不是重复提交。');
  expect(stub.posts.some(post => post.path === '/api/oa/travel')).toBe(false);
  expect(stub.errors).toEqual([]);
});

test('the progress pop-up also closes with Esc and with a click beside it', async ({ page }) => {
  const running = { id: 'r8', status: 'running', action: 'save', startedAt: '2026-11-02T08:00:00.000Z', events: [] };
  await openPage(page, (method, path, route) =>
    (method === 'GET' && path === '/api/oa/travel' ? route.fulfill({ json: { run: running } }) : undefined));
  const card = page.locator('#travel-card');
  await expect(card).toHaveClass(/\bfloating\b/);
  await page.keyboard.press('Escape');
  await expect(card).not.toHaveClass(/\bfloating\b/);
  await page.reload();
  await page.fill('#username', '900001');
  await page.fill('#password', 'any');
  await page.click('#login-button');
  await expect(card).toHaveClass(/\bfloating\b/);
  await page.mouse.click(10, 10);
  await expect(card).not.toHaveClass(/\bfloating\b/);
});

test('the school login captcha is shown: a data: image the page policy allows', async ({ page }) => {
  // A real 1×1 PNG, as the server sends a captcha (oa-session.ts captchaImage).
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') return route.fulfill({ json: { csrfToken: 'test-csrf', liveEnabled: true } });
    if (path === '/api/oa/status') return route.fulfill({ json: { loggedIn: false, savedUsername: null } });
    if (path === '/api/oa/login') return route.fulfill({ json: { loggedIn: false, captcha: { image: `data:image/png;base64,${png}` } } });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(PAGE_PATH);
  await page.fill('#username', '900001');
  await page.fill('#password', 'any');
  await page.click('#login-button');
  await expect(page.locator('#captcha-row')).toBeVisible();
  await expect.poll(() => page.locator('#captcha-image').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1);
  expect(errors.filter(text => /Content Security Policy/.test(text))).toEqual([]);
});

test('with the captcha shown, the account and password can still be changed: the next 登录 starts over with the new ones', async ({ page }) => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const logins: Record<string, unknown>[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') return route.fulfill({ json: { csrfToken: 'test-csrf', liveEnabled: true } });
    if (path === '/api/oa/status') return route.fulfill({ json: { loggedIn: false, savedUsername: null } });
    if (path === '/api/oa/login') {
      logins.push(route.request().postDataJSON());
      return route.fulfill({ json: { loggedIn: false, captcha: { image: `data:image/png;base64,${png}` } } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(PAGE_PATH);
  await page.fill('#username', '900001');
  await page.fill('#password', 'wrong');
  await page.click('#login-button');
  await expect(page.locator('#captcha-row')).toBeVisible();
  await expect(page.locator('#login-button')).toHaveText('提交验证码并登录');
  // Not locked: the password is fixed in place, the captcha of the old one goes, and 登录 starts over.
  await expect(page.locator('#password')).toBeEditable();
  await expect(page.locator('#username')).toBeEditable();
  await page.fill('#password', 'right');
  await expect(page.locator('#captcha-row')).toBeHidden();
  await expect(page.locator('#login-button')).toHaveText('登录');
  await expect(page.locator('#login-error')).toContainText('账号或密码已修改，请点“登录”重新登录');
  await page.click('#login-button');
  expect(logins).toEqual([{ username: '900001', password: 'wrong' }, { username: '900001', password: 'right' }]);
  // Untouched, the captcha is answered as before.
  await page.fill('#captcha', 'ab12');
  await page.click('#login-button');
  expect(logins[2]).toEqual({ captcha: 'ab12' });
});

test('a failed 差旅单 run says why at the top, and every step shows without scrolling inside the list', async ({ page }) => {
  const steps = Array.from({ length: 15 }, (_, index) => ({ at: '2026-11-03T01:35:30.000Z', step: 'save', message: `第 ${index + 1} 步。` }));
  const failed = { id: 'r5', status: 'failed', action: 'submit', startedAt: '2026-11-03T01:35:30.000Z', documentNumber: 'D209900000050',
    error: '已停止：审批规则或 OA 自动生成的审批人未通过核验，未提交。本单已保存，未提交。',
    events: [...steps, { at: '2026-11-03T01:35:56.000Z', step: 'submit', message: '已停止：审批规则或 OA 自动生成的审批人未通过核验，未提交。本单已保存，未提交。' }] };
  await openPage(page, (method, path, route) => (method === 'GET' && path === '/api/oa/travel' ? route.fulfill({ json: { run: failed } }) : undefined));
  await expect(page.locator('#travel-status')).toHaveText('失败');
  await expect(page.locator('#travel-result')).toHaveText('未完成：审批规则或 OA 自动生成的审批人未通过核验，未提交。本单已保存，未提交。');
  const list = page.locator('#travel-events');
  await expect(list.locator('li')).toHaveCount(16);
  // Not cut off: the list is as tall as its content.
  expect(await list.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
  await expect(list.locator('li').last()).toBeVisible();
});

test('a name OA finds among others (names containing it) picks the one of exactly that name; namesakes wait for a choice', async ({ page }) => {
  await openPage(page, (method, path, route) => {
    if (method !== 'GET' || path !== '/api/oa/travel/people') return undefined;
    const query = new URL(route.request().url()).searchParams.get('name') ?? '';
    const people = query === '张三' ? [{ code: '100001', name: '张三丰', dept: '某组' }, { code: '100002', name: '张三', dept: '某学院' }]
      : query === '李四' ? [{ code: '100003', name: '李四', dept: '某组' }, { code: '100004', name: '李四', dept: '某学院' }] : [];
    return route.fulfill({ json: { people } });
  });
  await page.locator('#claim-type').selectOption('境内差旅单');
  const card = page.locator('.traveller').first();
  const name = card.locator('.traveller-head input').first(), pick = card.locator('.traveller-head select').nth(1);
  await name.fill('张三');
  await expect(pick).toHaveValue('100002');
  await name.fill('李四');
  await expect(pick).toContainText('请选择（OA 中有 2 人）');
  await expect(pick).toHaveValue('');
  await expect(card.locator('.traveller-head .hint')).toContainText('有同名人员，请按学号/工号和部门选择');
});

test('a traveller OA cannot find by name (pinyin from a ticket) is found by typing the 学号/工号; the name becomes OA’s', async ({ page }) => {
  const asked: string[] = [];
  const stub = await openPage(page, (method, path, route) => {
    if (method !== 'GET' || path !== '/api/oa/travel/people') return undefined;
    const query = new URL(route.request().url()).searchParams.get('name') ?? '';
    asked.push(query);
    // OA's search matches a name or a 工号; a part of a 工号 finds several.
    const people = query === '900002' ? [{ code: '900002', name: '教师乙', dept: '教师乙组' }]
      : query === '1015' ? [{ code: '900002', name: '教师乙', dept: '教师乙组' }, { code: '101599', name: '某乙', dept: '某组' }] : [];
    return route.fulfill({ json: { people } });
  });
  await page.locator('#claim-type').selectOption('境内差旅单');
  const card = page.locator('.traveller').first();
  const name = card.locator('.traveller-head input').first(), pick = card.locator('.traveller-head select').nth(1);
  const codeBox = card.locator('.code-search');
  await name.fill('YU JINGYI');
  await expect(pick).toContainText('未找到出差人：OA 教工中没有“YU JINGYI”');
  // Said in red under the row, the name marked; 提交 says the same.
  const missing = card.locator('.traveller-missing');
  await expect(missing).toBeVisible();
  await expect(missing).toHaveText('未找到出差人：OA 教工中没有“YU JINGYI”。车票上的拼音姓名在 OA 中查不到，请改成中文姓名，或在“学号 / 工号”旁输入学号/工号查找；也可以把“类别”改为学生后再查。');
  await expect(name).toHaveClass(/not-found/);
  await page.check('input[name=action][value=save]');
  await page.click('#submit');
  await expect(page.locator('#claim-error')).toContainText('出差人 1（YU JINGYI）：未找到出差人，OA 中没有“YU JINGYI”。请改成中文姓名，或输入学号/工号查找。');
  // A 学号/工号 OA does not have is said as such.
  await codeBox.fill('999999');
  await expect(missing).toContainText('未找到出差人：OA 教工中没有学号/工号“999999”。请核对学号/工号');
  await expect(codeBox).toHaveClass(/not-found/);
  await expect(card.locator('.traveller-head .hint')).toContainText('按姓名查不到（如车票上的拼音姓名）：请在下方直接输入学号/工号查找');
  // Part of a 工号: a list to choose from; the full one: the person, and OA's name replaces the pinyin.
  await codeBox.fill('1015');
  await expect(pick.locator('option')).toHaveCount(3);
  await expect(pick).toHaveValue('');
  await codeBox.fill('900002');
  await expect(pick).toHaveValue('900002');
  await expect(name).toHaveValue('教师乙');
  // The payee follows the traveller found.
  await expect(page.locator('#payee-rows tr:first-child input').first()).toHaveValue('900002');
  await expect(missing).toBeHidden();
  await expect(name).not.toHaveClass(/not-found/);
  expect(asked).toEqual(['YU JINGYI', '999999', '1015', '900002']);
  expect(stub.errors).toEqual([]);
});

test('/admin lists the latest failure records; a click opens a run’s steps, and it stays open on the 30 s refresh', async ({ page }) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { UsageStats } = require('../dist/infrastructure/usage-stats.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-page-'));
  const report = new UsageStats(dir).report(30);
  fs.rmSync(dir, { recursive: true, force: true });
  const failures = [
    { at: '2026-11-03T01:36:00.000Z', type: '境内差旅单', outcome: 'failed', account: '900003', documentNumber: 'D209900000050', action: 'submit', partial: true,
      reason: '已停止：审批规则或 OA 自动生成的审批人未通过核验，未提交。', steps: ['09:35:30 正在新建境内差旅单。', '09:35:56 已停止：审批规则……'] },
    { at: '2026-11-02T09:00:00.000Z', type: '用款申请单', outcome: 'needs_review', reason: '报销单查询显示状态“预制”。', steps: [] },
  ];
  await page.route('**/api/admin/stats', route => route.fulfill({ json: {
    now: { online: 1, loggedIn: 1, sessions: 1, jobsRunning: 0, jobsQueued: 0, travelRunning: 0, mode: 'server', qaVisitors: 0 }, ...report,
    qa: { topEntries: [], unanswered: [], unhelpful: [], knowledge: { ready: false } }, failures } }));
  let loads = 0;
  page.on('request', request => { if (request.url().endsWith('/api/admin/stats')) loads += 1; });
  await page.clock.install();
  await page.goto('/admin');
  const rows = page.locator('#failure-rows tr.failure-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('境内差旅单 · 提交');
  await expect(rows.first()).toContainText('失败（已写入部分内容）');
  await expect(rows.first()).toContainText('D209900000050');
  await expect(rows.first()).toContainText('审批规则或 OA 自动生成的审批人未通过核验');
  await expect(rows.nth(1)).toContainText('待核对');
  const steps = page.locator('#failure-rows tr.failure-steps').first();
  await expect(steps).toBeHidden();
  await rows.first().click();
  await expect(steps).toBeVisible();
  await expect(steps.locator('li')).toHaveCount(2);
  // The 30 s refresh redraws the table; the row opened stays open.
  const before = loads;
  await page.clock.fastForward(30_000);
  await expect.poll(() => loads).toBeGreaterThan(before);
  await expect(page.locator('#failure-rows tr.failure-steps').first()).toBeVisible();
  await expect(page.locator('#failure-rows tr.failure-steps').nth(1)).toBeHidden();
});

test('一等座 on a fund with A or F in its code: said in red, its 交通费 marked; another fund, a 二等座 ticket, or a lowered fare is not', async ({ page }) => {
  const stub = await openPage(page);
  const { buildItinerary } = require('../dist/domain/itinerary.js');
  const ticket = (file: string, seat: string, number: string, date: string, from: string, to: string, fare: string) => ({ type: 'train', file, passenger: '教师乙',
    number, date, time: '16:00', from, to, fromStation: `${from}站`, toStation: `${to}站`, fare, seat, invoiceNumber: `2631916610000885319${number.length}`, refund: false });
  const items: Record<string, Record<string, unknown>> = { 'g24.pdf': ticket('g24.pdf', '一等座', 'G24', '2026-07-05', '上海', '北京', '1058.00'),
    'g7.pdf': ticket('g7.pdf', '二等座', 'G7', '2026-07-06', '北京', '上海', '662.00') };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [items[route.request().postDataJSON().name]] } }));
  await page.route('**/api/invoices/split', route => {
    const name = route.request().postDataJSON().name, item = items[name];
    return route.fulfill({ json: { skipped: [], parts: [{ name, base64: 'JVBERi0=', invoice: { number: item.invoiceNumber, amount: item.fare,
      seller: '中国国家铁路集团有限公司', date: item.date } }] } });
  });
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: buildItinerary(route.request().postDataJSON().items) } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', ['g24.pdf', 'g7.pdf'].map(name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  const legs = page.locator('.traveller .legs tbody tr');
  await expect(legs).toHaveCount(2);
  const fare = (row: number) => legs.nth(row).locator('td').nth(5).locator('input');
  const warning = page.locator('#first-class-warning');
  // No fund yet: nothing to say.
  await expect(warning).toBeHidden();
  // F in the fund code: the 一等座 leg is marked, the 二等座 one is not.
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(warning).toHaveText('本经费（2099F9999-000-01）不支持进行一等座/商务座报销，建议将报销金额标准改为二等座标准：第 1 段火车票为一等座，请把交通费改为同车次二等座的票价。');
  await expect(warning.locator('strong')).toHaveText('建议将报销金额标准改为二等座标准');
  await expect(fare(0)).toHaveClass(/\bfirst-class\b/);
  await expect(fare(1)).not.toHaveClass(/\bfirst-class\b/);
  // Another fund (no A or F): not said.
  await choose(page, '#fund-select', 'P001');
  await expect(warning).toBeHidden();
  await expect(fare(0)).not.toHaveClass(/\bfirst-class\b/);
  // Back, and lowered to the 二等座 fare: no longer marked; raised back to the ticket's, marked again.
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(fare(0)).toHaveClass(/\bfirst-class\b/);
  await fare(0).fill('662.00');
  await expect(warning).toBeHidden();
  await expect(fare(0)).not.toHaveClass(/\bfirst-class\b/);
  await fare(0).fill('1058.00');
  await expect(fare(0)).toHaveClass(/\bfirst-class\b/);
  // Only a hint: left at the 一等座 fare it can still be submitted, the warning staying; the seat is only on the page,
  // not in what is sent.
  const card = page.locator('.traveller').first();
  await expect(card.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  await page.locator('#line-rows tr:first-child input').nth(1).fill('出差');
  await page.check('input[name=action][value=save]');
  await page.click('#submit');
  await expect(page.locator('#claim-error')).toBeHidden();
  await expect.poll(() => stub.posts.some(post => post.path === '/api/oa/travel')).toBe(true);
  const sent = stub.posts.find(post => post.path === '/api/oa/travel')!;
  expect(JSON.stringify(sent.body)).not.toContain('seat');
  expect(JSON.stringify(sent.body)).not.toContain('ticketFare');
  expect((sent.body as any).input.travellers[0].legs[0].trafficExpense).toBe('1058.00');
  await expect(warning).toBeVisible();
  expect(stub.errors).toEqual([]);
});

test('住宿费 from a 携程 hotel the school paid: the standard counts its nights (1 晚), not the trip’s 2 days, so 811 in 北京 is over 650', async ({ page }) => {
  const stub = await openPage(page);
  const { buildItinerary } = require('../dist/domain/itinerary.js');
  const items: Record<string, Record<string, unknown>> = {
    'g24.pdf': { type: 'train', file: 'g24.pdf', passenger: '教师乙', number: 'G24', date: '2026-07-05', time: '16:00', from: '上海', to: '北京',
      fromStation: '上海虹桥', toStation: '北京南', fare: '553.00', seat: '二等座', invoiceNumber: '26319166100008853198', refund: false },
    'hotel.pdf': { type: 'hotel', file: 'hotel.pdf', guest: '', arrival: '2026-07-05', departure: '2026-07-06', nights: 1, amount: '811.00',
      order: '1990000000000033', prepaid: true, hotelName: '北京某酒店' },
    // Its 水单 too: the same night, not a second one (650 × 1, not × 2).
    'folio.pdf': { type: 'hotel', file: 'folio.pdf', guest: '', arrival: '2026-07-05', departure: '2026-07-06', nights: 1, amount: '0.00' },
    'g7.pdf': { type: 'train', file: 'g7.pdf', passenger: '教师乙', number: 'G7', date: '2026-07-06', time: '09:00', from: '北京', to: '上海',
      fromStation: '北京南', toStation: '上海虹桥', fare: '553.00', seat: '二等座', invoiceNumber: '26319166100008853199', refund: false },
  };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [items[route.request().postDataJSON().name]] } }));
  await page.route('**/api/invoices/split', route => route.fulfill({ json: { skipped: [], parts: [] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: buildItinerary(route.request().postDataJSON().items) } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', Object.keys(items).map(name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  const leg = page.locator('.traveller .legs tbody tr').first();
  const hotel = leg.locator('td').nth(8).locator('input');
  await expect(hotel).toHaveValue('811.00');
  await expect(leg.locator('td').nth(6).locator('input')).toHaveValue('2');
  await expect(hotel).toHaveClass(/over-standard/);
  await expect(page.locator('.traveller .lodging-hint')).toHaveText('第 1 段（北京）住宿费 811.00 元，超过标准 650.00 元（650 元/人/晚 × 1 晚，按住宿单据；合住按 1300 元/间/晚）。建议填入费用上限 650.00 元，仅作提示，不限制填写。');
  await expect(page.locator('.traveller .lodging-hint strong')).toHaveText('建议填入费用上限 650.00 元');
  // 天数 typed as 3: the standard follows them (2 晚 = 1300, 811 within), and 3 天 beyond the 2 the dates cover is said at once.
  const days = leg.locator('td').nth(6).locator('input');
  const daysHint = page.locator('.traveller .days-hint');
  await expect(daysHint).toBeHidden();
  await days.fill('3');
  await expect(hotel).not.toHaveClass(/over-standard/);
  await expect(page.locator('.traveller .lodging-hint')).toBeHidden();
  await expect(daysHint).toContainText('各段差旅天数合计 3 天，超过行程总天数 2 天（2026-07-05 至 2026-07-06，含首尾）；天数可以都填在其中一段。建议将差旅天数合计改为不超过 2 天。');
  await expect(daysHint.locator('strong')).toHaveText('建议将差旅天数合计改为不超过 2 天');
  await expect(days).toHaveClass(/over-standard/);
  // Back to 2: within the dates, and 1 晚 again, so 811 is over.
  await days.fill('2');
  await expect(daysHint).toBeHidden();
  await expect(days).not.toHaveClass(/over-standard/);
  await expect(page.locator('.traveller .lodging-hint')).toContainText('650 元/人/晚 × 1 晚，按差旅天数 2 天');
  expect(stub.errors).toEqual([]);
});

test('the 500 元 same-seller-same-day limit is the 用款申请单’s: shown there, not on a 境内差旅单', async ({ page }) => {
  const stub = await openPage(page);
  const parts: Record<string, { number: string; amount: string }> = { 'a.pdf': { number: '26310000000000000101', amount: '400.00' },
    'b.pdf': { number: '26310000000000000102', amount: '400.00' } };
  await page.route('**/api/invoices/split', route => {
    const name = route.request().postDataJSON().name;
    return route.fulfill({ json: { skipped: [], parts: [{ name, base64: 'JVBERi0=', invoice: { number: parts[name].number, amount: parts[name].amount,
      seller: '某酒店', date: '2026-10-20' } }] } });
  });
  await page.route('**/api/invoices/inspect', route => route.fulfill({ json: { invoice: {}, claim: { state: 'absent' } } }));
  // 用款申请单: two of one seller on one day, 800 元 together, are refused.
  await page.setInputFiles('#invoice', Object.keys(parts).map(name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  await expect(page.locator('#invoice-rows')).toContainText('超过 499.99 元');
  // 境内差旅单: the same two count.
  await page.locator('#claim-type').selectOption('境内差旅单');
  await expect(page.locator('#invoice-rows')).not.toContainText('超过 499.99 元');
  expect(stub.errors).toEqual([]);
});

test('several trips on one 差旅单: 天数 per trip pass (1+2+1+2 for four trips), a total over the whole span is refused with the trips', async ({ page }) => {
  const stub = await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  await choose(page, '#fund-select', '2099F9999-000-01');
  const card = page.locator('.traveller').first();
  await card.locator('.traveller-head input').first().fill('教师乙');
  await expect(card.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  // As the 2026-10 上海↔合肥 form, by hand: four trips, the 10-17 one with two tickets.
  const rows: Array<[string, string, string, string]> = [['2026-10-09', '上海', '合肥', '1'], ['2026-10-17', '上海', '合肥', '2'], ['2026-10-17', '上海', '合肥', '0'],
    ['2026-10-18', '合肥', '上海', '0'], ['2026-10-24', '上海', '合肥', '1'], ['2026-11-04', '上海', '合肥', '2'], ['2026-11-05', '合肥', '上海', '0']];
  for (let i = 1; i < rows.length; i++) await card.locator('button', { hasText: '添加行程' }).click();
  const legs = card.locator('.legs tbody tr');
  for (const [i, [date, from, to, days]] of rows.entries()) {
    const cell = (n: number) => legs.nth(i).locator('td').nth(n).locator('input, select').first();
    await cell(0).fill(date); await cell(1).fill(from); await cell(2).fill(date); await cell(3).fill(to); await cell(5).fill('400'); await cell(6).fill(days);
  }
  await page.locator('#line-rows tr:first-child input').nth(1).fill('出差');
  await page.check('input[name=action][value=save]');
  let dialogs = 0;
  page.removeAllListeners('dialog');
  page.on('dialog', dialog => { dialogs++; return dialog.dismiss(); });
  await page.click('#submit');
  await expect.poll(() => dialogs).toBe(1);
  await expect(page.locator('#claim-error')).toBeHidden();
  // The whole span (28 天) on the first leg is not the trips' days.
  await legs.nth(0).locator('td').nth(6).locator('input').fill('28');
  await legs.nth(1).locator('td').nth(6).locator('input').fill('0');
  await legs.nth(4).locator('td').nth(6).locator('input').fill('0');
  await legs.nth(5).locator('td').nth(6).locator('input').fill('0');
  await page.click('#submit');
  await expect(page.locator('#claim-error')).toContainText('各段差旅天数合计 28 天，超过 4 次出差覆盖的 6 天（2026-10-09 1 天、2026-10-17 至 2026-10-18 2 天、2026-10-24 1 天、2026-11-04 至 2026-11-05 2 天，含首尾，同一天只算一天）');
  // Fewer than the trips cover is fine: 5 (one day less of subsidy) goes.
  await legs.nth(0).locator('td').nth(6).locator('input').fill('1');
  await legs.nth(1).locator('td').nth(6).locator('input').fill('2');
  await legs.nth(4).locator('td').nth(6).locator('input').fill('1');
  await legs.nth(5).locator('td').nth(6).locator('input').fill('1');
  await page.click('#submit');
  await expect.poll(() => dialogs).toBe(2);
  expect(stub.posts.some(post => post.path === '/api/oa/travel')).toBe(false);
  expect(stub.errors).toEqual([]);
});

test('a name typed before the 票据 are read does not stop the legs: they fill in, the typed name and its 学号/工号 kept over the ticket’s pinyin', async ({ page }) => {
  const stub = await openPage(page);
  const { buildItinerary } = require('../dist/domain/itinerary.js');
  const items: Record<string, Record<string, unknown>> = {
    'g24.pdf': { type: 'train', file: 'g24.pdf', passenger: 'YU JINGYI', number: 'G24', date: '2026-07-05', time: '16:00', from: '上海', to: '北京',
      fromStation: '上海虹桥', toStation: '北京南', fare: '1058.00', seat: '一等座', invoiceNumber: '26319166100008853198', refund: false },
    'f.pdf': { type: 'flight', file: 'f.pdf', order: '1990000000000037', number: 'MU5154', date: '2026-07-06', time: '11:30', arriveDate: '2026-07-06',
      arriveTime: '13:40', fromCode: 'PEK', toCode: 'PVG', from: '北京', to: '上海', total: '882.00', orderAmount: true },
  };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [items[route.request().postDataJSON().name]] } }));
  await page.route('**/api/invoices/split', route => route.fulfill({ json: { skipped: [], parts: [] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: buildItinerary(route.request().postDataJSON().items) } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await choose(page, '#fund-select', '2099F9999-000-01');
  // The traveller typed and found in OA first, every leg still empty.
  const card = page.locator('.traveller').first();
  await card.locator('.traveller-head input').first().fill('教师乙');
  await expect(card.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  await page.setInputFiles('#itinerary-files', Object.keys(items).map(name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  const legs = card.locator('.legs tbody tr');
  await expect(legs).toHaveCount(2);
  await expect(legs.nth(0).locator('td').nth(5).locator('input')).toHaveValue('1058.00');
  await expect(card.locator('.traveller-head input').first()).toHaveValue('教师乙');
  await expect(card.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  await expect(page.locator('#itinerary-status')).not.toContainText('有手工修改');
  expect(stub.errors).toEqual([]);
});

test('携程 退改 page without its flight: its fee on 其他 of the first leg (then of the leg chosen), or made into a leg from its loan', async ({ page }) => {
  const stub = await openPage(page);
  const order = '1990000000000032';
  const ticket = { type: 'train', file: 'g1.pdf', passenger: '教师乙', number: 'G1', date: '2026-07-05', time: '07:00', from: '上海', to: '北京',
    fromStation: '上海虹桥', toStation: '北京南', fare: '553.00', seat: '二等座', invoiceNumber: '26429165818000000001', refund: false };
  const change = { type: 'flight_other', file: 'change.pdf', order, total: '120.00' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [route.request().postDataJSON().name === 'g1.pdf' ? ticket : change] } }));
  await page.route('**/api/invoices/split', route => route.fulfill({ json: { skipped: [], parts: [{ name: 'g1.pdf', base64: 'JVBERi0=',
    invoice: { number: '26429165818000000001', amount: '553.00', seller: '中国国家铁路集团有限公司', date: '2026-07-05' } }] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: '教师乙', legs: [
    { startDate: '2026-07-05', startAddress: '上海', arriveDate: '2026-07-05', arriveAddress: '北京', vehicle: 'train', trafficExpense: '553.00',
      travelDays: 1, hotelExpense: '', meetingAmount: '', otherAmount: '', source: 'G1（g1.pdf）' },
    { startDate: '2026-07-06', startAddress: '北京', arriveDate: '2026-07-06', arriveAddress: '上海', vehicle: 'train', trafficExpense: '553.00',
      travelDays: 1, hotelExpense: '', meetingAmount: '', otherAmount: '', source: 'G2' }] }],
    ctripOrders: [], ctripChanges: [{ order, total: '120.00', file: 'change.pdf' }], hotels: [], warnings: [],
    ctripDocuments: [{ order, kind: 'change', amount: '120.00', hasLeg: false, files: ['change.pdf'] }] } } }));
  await page.route('**/api/oa/travel/borrows?*', route => route.fulfill({ json: { borrows: [
    { order, remark: `携程机票#${order}广州至上海_教师乙研招宣讲`, personName: '教师乙', outstanding: '63.00', date: '2026-06-05' },
    { order: '1990000000000037', remark: '携程机票 上海至大连', personName: '教师乙', outstanding: '882.00', date: '2026-08-16' }] } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', ['g1.pdf', 'change.pdf'].map(name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  const legs = page.locator('.traveller').first().locator('.legs tbody tr');
  const otherOf = (n: number) => legs.nth(n).locator('td').nth(10).locator('input');
  await expect(legs).toHaveCount(2);
  // Before a fund: nothing in the trip; the page says why.
  await expect(otherOf(0)).toHaveValue('');
  await expect(page.locator('#ctrip-fees')).toContainText(`携程订单 ${order} 的退改费用 120.00 元：选择经费后在冲借款中查找，找到后才计入行程`);
  await choose(page, '#fund-select', '2099F9999-000-01');
  // With the fund: the loan's 63, picked; the fund's other loan untouched.
  await expect(otherOf(0)).toHaveValue('63.00');
  await expect(page.locator('#ctrip-picked')).toContainText(order);
  await expect(page.locator('#ctrip-picked')).not.toContainText('1990000000000037');
  await expect(page.locator('#ctrip-fees')).toContainText(`携程订单 ${order} 的退改费用 63.00 元（冲借款中已找到该订单，计入“其他”）`);
  await expect(page.locator('.change-fee-hint')).toContainText(`第 1 段“其他”含携程订单 ${order} 的退改费用 63.00 元`);
  // Moved to the second leg.
  await page.locator('#ctrip-fees select').selectOption({ label: '计入第 1 位出差人第 2 段的“其他”：北京 → 上海' });
  await expect(otherOf(0)).toHaveValue('');
  await expect(otherOf(1)).toHaveValue('63.00');
  // It is the ticket itself: a leg from its loan — route from the 摘要, 交通费 the loan's, dates left to fill in.
  await page.getByRole('button', { name: '这笔是机票款：按借款单补一段行程' }).click();
  await expect(legs).toHaveCount(3);
  const made = legs.nth(2);
  await expect(made.locator('td').nth(1).locator('input')).toHaveValue('广州');
  await expect(made.locator('td').nth(3).locator('input')).toHaveValue('上海');
  await expect(made.locator('td').nth(4).locator('select')).toHaveValue('aircraft');
  await expect(made.locator('td').nth(5).locator('input')).toHaveValue('63.00');
  await expect(made.locator('td').nth(0).locator('input')).toHaveValue('');
  await expect(otherOf(1)).toHaveValue('', { timeout: 2000 });
  await expect(page.locator('#ctrip-fees')).toContainText('已按借款单补为第 1 位出差人的第 3 段行程，请填写日期。');
  // Its date is required before submitting.
  await page.click('#submit');
  await expect(page.locator('#claim-error')).toContainText('第 3 段行程：请填写启程和到达日期。');
  expect(stub.posts.some(post => post.path === '/api/oa/travel')).toBe(false);
  // Undone: the leg goes, the fee is back on 其他.
  await page.locator('#ctrip-fees').getByRole('button', { name: '撤销' }).click();
  await expect(legs).toHaveCount(2);
  await expect(otherOf(1)).toHaveValue('63.00');
  expect(stub.errors).toEqual([]);
});

test('a rebooked 机票出行单: the leg is filled in, and its 交通费 comes from the order’s 携程借款单 once the fund is chosen', async ({ page }) => {
  const stub = await openPage(page);
  const flight = { type: 'flight', file: 'itinerary.pdf', order: '1990000000000037', number: 'MU5618', date: '2026-08-23', time: '19:25',
    arriveDate: '2026-08-23', arriveTime: '22:45', from: '哈尔滨', to: '上海', fromCode: '太平机场', toCode: '虹桥机场', total: '0.00', rebooked: true };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [flight] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: null, legs: [
    { startDate: '2026-08-23', startAddress: '哈尔滨', arriveDate: '2026-08-23', arriveAddress: '上海', vehicle: 'aircraft', trafficExpense: '',
      travelDays: 1, hotelExpense: '', meetingAmount: '', otherAmount: '', source: 'MU5618 太平机场→虹桥机场 19:25，携程订单 1990000000000037（改签）',
      fareOrder: '1990000000000037', order: '1990000000000037' }] }], ctripOrders: ['1990000000000037'], ctripChanges: [], hotels: [],
    ctripDocuments: [{ order: '1990000000000037', kind: 'flight', amount: '', hasLeg: true, rebooked: true, files: ['itinerary.pdf'] }],
    warnings: ['携程订单 1990000000000037 已改签：出行单只列改签费用 0.00 元，不含机票款'] } } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', [{ name: 'itinerary.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 itinerary') }]);
  const fare = page.locator('.traveller').first().locator('.legs tbody tr').first().locator('td').nth(5).locator('input');
  await expect(page.locator('.traveller').first().locator('.legs tbody tr')).toHaveCount(1);
  await expect(fare).toHaveValue('');
  await choose(page, '#fund-select', '2099F9999-000-01');
  // The order's loan (882) is picked and is the fare: the whole flight is written off, nothing left owed for it.
  await expect(page.locator('#ctrip-picked')).toContainText('1990000000000037');
  await expect(fare).toHaveValue('882.00');
  // Still counted as filled in from the 票据: a later file may refill the legs.
  await expect(page.locator('#itinerary-status')).not.toContainText('已有手工修改');
  expect(stub.errors).toEqual([]);
});

test('a 携程 hotel paid by the school: labelled as such, its 住宿费 filled in, its 携程借款单 picked by order', async ({ page }) => {
  const stub = await openPage(page);
  const ticket = { type: 'train', file: 'g1.pdf', passenger: '教师乙', number: 'G1', date: '2026-08-18', time: '07:00', from: '上海', to: '大连',
    fromStation: '上海虹桥', toStation: '大连北', fare: '553.00', seat: '二等座', invoiceNumber: '26429165818000000001', refund: false };
  const hotel = { type: 'hotel', file: 'hotel.pdf', guest: '教师乙', arrival: '2026-08-18', departure: '2026-08-19', nights: 1, amount: '120.00',
    order: '1990000000000032', hotelName: '大连 - 某某酒店', prepaid: true };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [route.request().postDataJSON().name === 'g1.pdf' ? ticket : hotel] } }));
  await page.route('**/api/invoices/split', route => route.fulfill({ json: { skipped: [], parts: [{ name: 'g1.pdf', base64: 'JVBERi0=',
    invoice: { number: '26429165818000000001', amount: '553.00', seller: '中国国家铁路集团有限公司', date: '2026-08-18' } }] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: '教师乙', legs: [
    { startDate: '2026-08-18', startAddress: '上海', arriveDate: '2026-08-18', arriveAddress: '大连', vehicle: 'train', trafficExpense: '553.00',
      travelDays: 2, hotelExpense: '120.00', meetingAmount: '', otherAmount: '', source: 'G1（g1.pdf）' }] }],
    ctripOrders: ['1990000000000032'], ctripChanges: [], hotels: [{ file: 'hotel.pdf', arrival: '2026-08-18', departure: '2026-08-19', nights: 1 }],
    ctripDocuments: [{ order: '1990000000000032', kind: 'hotel', amount: '120.00', hasLeg: true, files: ['hotel.pdf'] }],
    warnings: ['携程酒店订单 1990000000000032（大连 - 某某酒店） 2026-08-18 至 2026-08-19 1 晚，公司预付 120.00 元，已计入住宿费'] } } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', ['g1.pdf', 'hotel.pdf'].map(name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  const rows = page.locator('#itinerary-file-rows');
  await expect(rows.locator('tr', { hasText: 'hotel.pdf' })).toContainText('携程酒店订单');
  await expect(rows.locator('tr', { hasText: 'hotel.pdf' })).toContainText('公司预付（冲携程借款单）');
  await expect(rows.locator('tr', { hasText: 'hotel.pdf' })).toContainText('仅解析');
  await expect(page.locator('.traveller').first().locator('.legs tbody tr').first().locator('td').nth(8).locator('input')).toHaveValue('120.00');
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(page.locator('#ctrip-picked')).toContainText('1990000000000032');
  expect(stub.errors).toEqual([]);
});

test('访问生劳务费: a 发放单 gives one block per person; fund defaults, edits, payee by name, a missing payee stops the run', async ({ page }) => {
  const stub = await openPage(page);
  // Made-up people: two have an OA supplier, the third has none yet.
  const slip = { title: '外访生助研', documentNumber: '209900000001', fundingCode: 'P001', content: '访问生暑期劳务费', total: '4800.00', warnings: [],
    people: [{ index: 1, name: '张三', kind: '校外人员', amount: '1600.00' }, { index: 2, name: '李四', kind: '校外人员', amount: '1600.00' },
      { index: 3, name: '王五', kind: '校外人员', amount: '1600.00' }] };
  const suppliers: Record<string, unknown[]> = {
    张三: [{ supplierCode: '1000000001', name: '张三', bank: '上海银行上海科技大学支行', account: '0000000000001111', main: true }],
    李四: [{ supplierCode: '1000000002', name: '李四', bank: '中国银行', account: '0000000000002222', main: true },
      { supplierCode: '1000000003', name: '李四', bank: '工商银行', account: '0000000000003333', main: false }],
    王五: [],
  };
  const lookups: string[] = [];
  const runs: Array<Record<string, unknown>> = [];
  await page.route('**/api/oa/payout/parse', route => route.fulfill({ json: { slip } }));
  await page.route('**/api/oa/payees?*', route => {
    const name = new URL(route.request().url()).searchParams.get('name')!;
    lookups.push(name);
    return route.fulfill({ json: { suppliers: suppliers[name] ?? [] } });
  });
  await page.route('**/api/oa/payout', route => route.request().method() === 'POST'
    ? (runs.push(route.request().postDataJSON()), route.fulfill({ status: 201, json: { run: { id: 'r', status: 'running', action: 'save', startedAt: '2026-10-29T08:00:00.000Z',
      items: route.request().postDataJSON().items.map((item: { name: string; amount: string }) => ({ name: item.name, amount: item.amount, status: 'waiting', message: '等待中' })) } } }))
    : route.fulfill({ json: { run: null } }));
  await page.locator('#claim-type').selectOption('访问生劳务费');
  for (const id of ['#payout-drop', '#subject-select', '#payout-block']) await expect(page.locator(id)).toBeVisible();
  await expect(page.locator('input[name="action"][value="save"]')).toBeChecked();
  for (const id of ['#drop', '#payee', '#amount', '#form-select']) await expect(page.locator(id)).toBeHidden();
  await page.setInputFiles('#payout-file', [{ name: '105364.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 slip') }]);
  const blocks = page.locator('.payout-person');
  await expect(blocks).toHaveCount(3);
  await expect(page.locator('#payout-slip')).toContainText('外访生助研 209900000001：访问生暑期劳务费 3 人，实发合计 4800.00 元');
  await expect(page.locator('#payout-slip')).toContainText('经费请在上方自行选择');
  await expect(page.locator('#reason')).toHaveValue('访问生暑期劳务费（发放单 209900000001）');
  // Payees by name: one found and chosen, two of one name to choose from, none for the third.
  await expect(blocks.nth(0).locator('.payee-note')).toContainText('银行汇款给 张三（上海银行上海科技大学支行，账号尾号 1111）');
  await expect(blocks.nth(1).locator('.payee-note')).toContainText('找到 2 个同名收款人，请选择其一');
  await expect(blocks.nth(2).locator('.payee-note')).toContainText('OA 供应商中没有户名为“王五”的收款人：请先在 OA 中新建收款人');
  await expect(blocks.nth(2)).toHaveClass(/bad/);
  expect(lookups.sort()).toEqual(['张三', '李四', '王五'].sort());
  // The fund above is the default for every block; one block takes another fund.
  await choose(page, '#fund-select', '2099F9999-000-01');
  await choose(page, '#subject-select', '01:30');
  await expect(blocks.nth(0).locator('select').first()).toHaveValue('2099F9999-000-01');
  await expect(blocks.nth(0).locator('select').nth(1)).toHaveValue('01:30');
  await blocks.nth(1).locator('select').first().selectOption('P001');
  await expect(blocks.nth(1).locator('select').nth(1)).toHaveValue('01:30');
  await blocks.nth(1).locator('select').nth(2).selectOption('1000000003');
  await blocks.nth(1).locator('input').first().fill('1200');
  // The third has no payee: the run does not start, and the problem points at that block.
  await page.click('#submit');
  await expect(page.locator('#claim-error')).toContainText('王五：OA 中没有这个收款人，请先在 OA 新建收款人后点“重新查找”。');
  expect(runs).toEqual([]);
  // Created in OA meanwhile: looked up again, found, chosen.
  suppliers['王五'] = [{ supplierCode: '1000000004', name: '王五', bank: '建设银行', account: '0000000000004444', main: true }];
  await blocks.nth(2).getByRole('button', { name: '重新查找' }).click();
  await expect(blocks.nth(2).locator('.payee-note')).toContainText('银行汇款给 王五');
  await page.click('#submit');
  await expect(blocks.nth(0).locator('.status')).toHaveText('等待中');
  expect(runs).toHaveLength(1);
  expect(runs[0]).toEqual({ confirmed: true, action: 'save', items: [
    { name: '张三', amount: '1600.00', fundingKind: 'authorized', fundingCode: '2099F9999-000-01', budgetName: '委托服务费', supplierCode: '1000000001',
      remitPurpose: '访问生暑期劳务费', purpose: '访问生暑期劳务费 张三', reason: '访问生暑期劳务费（发放单 209900000001）', attachmentCount: 1 },
    { name: '李四', amount: '1200', fundingKind: 'authorized', fundingCode: 'P001', budgetName: '委托服务费', supplierCode: '1000000003',
      remitPurpose: '访问生暑期劳务费', purpose: '访问生暑期劳务费 李四', reason: '访问生暑期劳务费（发放单 209900000001）', attachmentCount: 1 },
    { name: '王五', amount: '1600.00', fundingKind: 'authorized', fundingCode: '2099F9999-000-01', budgetName: '委托服务费', supplierCode: '1000000004',
      remitPurpose: '访问生暑期劳务费', purpose: '访问生暑期劳务费 王五', reason: '访问生暑期劳务费（发放单 209900000001）', attachmentCount: 1 }] });
  expect(stub.errors).toEqual([]);
});

test('携程订单核对: an order whose loan is not in the fund says 无法查询到冲借款单, picks nothing, and the fund’s other loans are not listed', async ({ page }) => {
  const stub = await openPage(page);
  const flight = { type: 'flight', file: 'order.pdf', order: '1990000000000023', number: 'MU5100', date: '2026-07-07', time: '18:00',
    arriveDate: '2026-07-07', arriveTime: '20:10', from: '北京', to: '上海', fromCode: 'PEK', toCode: 'SHA', total: '700.00' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [flight] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: null, legs: [
    { startDate: '2026-07-07', startAddress: '北京', arriveDate: '2026-07-07', arriveAddress: '上海', vehicle: 'aircraft', trafficExpense: '700.00',
      travelDays: 1, hotelExpense: '', meetingAmount: '', otherAmount: '', source: 'MU5100', order: flight.order }] }],
    ctripOrders: [flight.order], ctripChanges: [], hotels: [], warnings: [],
    ctripDocuments: [{ order: flight.order, kind: 'flight', amount: '700.00', hasLeg: true, files: ['order.pdf'] }] } } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', [{ name: 'order.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 order') }]);
  await expect(page.locator('#itinerary-status')).toContainText('携程订单 1990000000000023：选择经费后自动勾选对应的携程借款单。');
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(page.locator('#itinerary-status')).toContainText('携程订单 1990000000000023（机票）：无法查询到冲借款单（请核对所选经费，或该订单已冲销、不是携程借款支付），未冲账。');
  // The fund's loans of other trips (1990000000000037, 1990000000000032) are neither picked nor listed.
  await expect(page.locator('#ctrip-picked')).toBeHidden();
  await expect(page.locator('#itinerary-status')).not.toContainText('1990000000000037');
  expect(stub.errors).toEqual([]);
});

test('a picked loan whose fee is not in the trip: the write-off beyond the trip total is refused on the page, before any request', async ({ page }) => {
  const stub = await openPage(page);
  const change = { type: 'flight_other', file: 'change.pdf', order: '1990000000000024', total: '5000.00', change: '改签' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [change] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [], ctripOrders: [], hotels: [], warnings: [],
    ctripChanges: [{ order: change.order, total: '5000.00', file: 'change.pdf', change: '改签' }],
    ctripDocuments: [{ order: change.order, kind: 'change', amount: '5000.00', hasLeg: false, change: '改签', files: ['change.pdf'] }] } } }));
  await page.route('**/api/oa/travel/borrows?*', route => route.fulfill({ json: { borrows: [
    { order: change.order, remark: `携程机票#${change.order}`, personName: '教师乙', outstanding: '5000.00', date: '2026-09-28' }] } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await choose(page, '#fund-select', '2099F9999-000-01');
  // The fund is chosen first: the loan is picked as soon as the document is read.
  await page.setInputFiles('#itinerary-files', [{ name: 'change.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 change') }]);
  await expect(page.locator('#ctrip-picked')).toContainText(change.order);
  await page.click('#submit');
  await expect(page.locator('#claim-error')).toContainText(`冲账合计 5000.00 元超过差旅合计 0.00 元：已勾选的借款单中有费用尚未计入行程（携程订单 ${change.order}）`);
  expect(stub.posts.some(post => post.path === '/api/oa/travel')).toBe(false);
  expect(stub.errors).toEqual([]);
});

test('a 改签 flight order: 交通费 and 退改签 fee are the order’s loans once listed — ticket on 交通费, 改签 on 其他; a hand-typed value stays', async ({ page }) => {
  const stub = await openPage(page);
  const order = '1990000000000026';
  const flight = { type: 'flight', file: 'itinerary.pdf', order, number: 'MU5618', date: '2026-08-23', time: '19:25', arriveDate: '2026-08-23',
    arriveTime: '22:45', from: '哈尔滨', to: '上海', fromCode: '太平机场', toCode: '虹桥机场', total: '800.00', rebooked: true };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [flight] } }));
  // The documents: ticket 800 (出行单, no service fee) and a 改签 fee 300 on 其他.
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: null, legs: [
    { startDate: '2026-08-23', startAddress: '哈尔滨', arriveDate: '2026-08-23', arriveAddress: '上海', vehicle: 'aircraft', trafficExpense: '800.00',
      travelDays: 1, hotelExpense: '', meetingAmount: '', otherAmount: '', changeFee: '300.00', source: 'MU5618（改签）', order }] }],
    ctripOrders: [order], ctripChanges: [], hotels: [], warnings: [],
    ctripDocuments: [{ order, kind: 'flight', amount: '1100.00', ticket: '800.00', changeFee: '300.00', hasLeg: true, rebooked: true, files: ['itinerary.pdf'] }] } } }));
  // The loans: the ticket 823 (with the service fee) and the 改签 charge 345, both of the order.
  await page.route('**/api/oa/travel/borrows?*', route => route.fulfill({ json: { borrows: [
    { order, remark: `携程机票#${order}`, personName: '教师乙', outstanding: '823.00', date: '2026-08-10' },
    { order: '9300000003', remark: `携程机票改签#${order}`, personName: '教师乙', outstanding: '345.00', date: '2026-08-21' },
    { order: '1990000000000037', remark: '携程机票 上海至大连', personName: '教师乙', outstanding: '882.00', date: '2026-08-16' }] } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', [{ name: 'itinerary.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 itinerary') }]);
  const leg = page.locator('.traveller').first().locator('.legs tbody tr').first();
  const traffic = leg.locator('td').nth(5).locator('input'), other = leg.locator('td').nth(10).locator('input');
  await expect(traffic).toHaveValue('800.00');
  await expect(other).toHaveValue('');
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(traffic).toHaveValue('823.00');
  await expect(other).toHaveValue('345.00');
  await expect(page.locator('#ctrip-picked')).toContainText(order);
  await expect(page.locator('#ctrip-picked')).toContainText('9300000003');
  await expect(page.locator('#ctrip-picked')).not.toContainText('1990000000000037');
  await expect(page.locator('#itinerary-status')).not.toContainText('已有手工修改');
  // A 交通费 typed by hand is kept when the loans are listed again (another fund, then back).
  await traffic.fill('830.00');
  await choose(page, '#fund-select', 'P001');
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(traffic).toHaveValue('830.00');
  expect(stub.errors).toEqual([]);
});

test('a 退票 settlement without its flight: the fee on 其他 of the first leg, then the loan’s 未还 once the fund is chosen', async ({ page }) => {
  const stub = await openPage(page);
  const order = '1990000000000028';
  const ticket = { type: 'train', file: 'g1.pdf', passenger: '教师乙', number: 'G1', date: '2026-09-29', time: '08:00', from: '上海', to: '北京',
    fromStation: '上海虹桥', toStation: '北京南', fare: '553.00', seat: '二等座', invoiceNumber: '26429165818000000001', refund: false };
  const refund = { type: 'flight_other', file: 'refund.pdf', order, total: '120.00', change: '退票' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [route.request().postDataJSON().name === 'g1.pdf' ? ticket : refund] } }));
  await page.route('**/api/invoices/split', route => route.fulfill({ json: { skipped: [], parts: [{ name: 'g1.pdf', base64: 'JVBERi0=',
    invoice: { number: '26429165818000000001', amount: '553.00', seller: '中国国家铁路集团有限公司', date: '2026-09-29' } }] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: '教师乙', legs: [
    { startDate: '2026-09-29', startAddress: '上海', arriveDate: '2026-09-29', arriveAddress: '北京', vehicle: 'train', trafficExpense: '553.00',
      travelDays: 1, hotelExpense: '', meetingAmount: '', otherAmount: '', source: 'G1' }] }],
    ctripOrders: [], ctripChanges: [], hotels: [], warnings: [],
    ctripDocuments: [{ order, kind: 'change', change: '退票', amount: '120.00', hasLeg: false, files: ['refund.pdf'] }] } } }));
  await page.route('**/api/oa/travel/borrows?*', route => route.fulfill({ json: { borrows: [
    { order, remark: `携程机票#${order}`, personName: '教师乙', outstanding: '97.00', date: '2026-09-20' }] } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', ['g1.pdf', 'refund.pdf'].map(name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  const other = page.locator('.traveller').first().locator('.legs tbody tr').first().locator('td').nth(10).locator('input');
  await expect(other).toHaveValue('', { timeout: 2000 });
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(other).toHaveValue('97.00');
  // Said under the legs and on the field: 退改 fees go on 其他.
  await expect(page.locator('.change-fee-hint')).toHaveText(`第 1 段“其他”含携程订单 ${order} 的退票费 97.00 元。机票改签、退票等退改费用一律计入“其他”，交通费只填机票款；金额以携程借款单为准。`);
  await expect(other).toHaveClass(/has-change-fee/);
  await expect(page.locator('.legs thead th').nth(10)).toContainText('（含退改费）');
  await expect(page.locator('#ctrip-picked')).toContainText(order);
  await expect(page.locator('#ctrip-fees')).toContainText(`携程订单 ${order} 的退票费 97.00 元（冲借款中已找到该订单，计入“其他”）`);
  expect(stub.errors).toEqual([]);
});

test('a 退票 settlement without its flight, fund chosen first: the loan is looked up as soon as the documents are read', async ({ page }) => {
  const stub = await openPage(page);
  const order = '1990000000000028';
  const ticket = { type: 'train', file: 'g1.pdf', passenger: '教师乙', number: 'G1', date: '2026-09-29', time: '08:00', from: '上海', to: '北京',
    fromStation: '上海虹桥', toStation: '北京南', fare: '553.00', seat: '二等座', invoiceNumber: '26429165818000000001', refund: false };
  const refund = { type: 'flight_other', file: 'refund.pdf', order, total: '120.00', change: '退票' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [route.request().postDataJSON().name === 'g1.pdf' ? ticket : refund] } }));
  await page.route('**/api/invoices/split', route => route.fulfill({ json: { skipped: [], parts: [{ name: 'g1.pdf', base64: 'JVBERi0=',
    invoice: { number: '26429165818000000001', amount: '553.00', seller: '中国国家铁路集团有限公司', date: '2026-09-29' } }] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: '教师乙', legs: [
    { startDate: '2026-09-29', startAddress: '上海', arriveDate: '2026-09-29', arriveAddress: '北京', vehicle: 'train', trafficExpense: '553.00',
      travelDays: 1, hotelExpense: '', meetingAmount: '', otherAmount: '', source: 'G1' }] }],
    ctripOrders: [], ctripChanges: [], hotels: [], warnings: [],
    ctripDocuments: [{ order, kind: 'change', change: '退票', amount: '120.00', hasLeg: false, files: ['refund.pdf'] }] } } }));
  await page.route('**/api/oa/travel/borrows?*', route => route.fulfill({ json: { borrows: [
    { order, remark: `携程机票#${order}`, personName: '教师乙', outstanding: '97.00', date: '2026-09-20' }] } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await choose(page, '#fund-select', '2099F9999-000-01');
  await page.setInputFiles('#itinerary-files', ['g1.pdf', 'refund.pdf'].map(name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  const other = page.locator('.traveller').first().locator('.legs tbody tr').first().locator('td').nth(10).locator('input');
  await expect(other).toHaveValue('97.00');
  // Said under the legs and on the field: 退改 fees go on 其他.
  await expect(page.locator('.change-fee-hint')).toHaveText(`第 1 段“其他”含携程订单 ${order} 的退票费 97.00 元。机票改签、退票等退改费用一律计入“其他”，交通费只填机票款；金额以携程借款单为准。`);
  await expect(other).toHaveClass(/has-change-fee/);
  await expect(page.locator('.legs thead th').nth(10)).toContainText('（含退改费）');
  await expect(page.locator('#ctrip-picked')).toContainText(order);
  await expect(page.locator('#ctrip-fees')).toContainText(`携程订单 ${order} 的退票费 97.00 元（冲借款中已找到该订单，计入“其他”）`);
  expect(stub.errors).toEqual([]);
});

test('境内差旅单 counts nothing as done that was not filled in; invoices are optional, not done', async ({ page }) => {
  await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  // Only 完成方式 (default 保存并提交流转) is done; 收款人 is not "done" just because nothing is owed yet.
  await expect(page.locator('#ready-count')).toHaveText('1 / 6');
  await expect(page.locator('.check', { hasText: '收款人' })).not.toHaveClass(/\bok\b/);
  await expect(page.locator('.check', { hasText: '收款人' })).toContainText('待填行程');
  await expect(page.locator('.check', { hasText: '发票' })).toHaveClass(/\boptional\b/);
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(page.locator('#ready-count')).toHaveText('2 / 6');
});

test('an open dropdown that is still loading is not redrawn (no flicker)', async ({ page }) => {
  await openPage(page);
  // The draft list never answers: its loading option stays.
  await page.route('**/api/oa/travel/forms', () => new Promise(() => {}));
  await page.locator('#claim-type').selectOption('境内差旅单');
  const loading = page.locator('#travel-form-select option').nth(1);
  await expect(loading).toBeDisabled();
  await page.locator('#travel-form-select').focus();
  const before = await loading.textContent();
  await page.waitForTimeout(1300);
  expect(await loading.textContent()).toBe(before);
  // Unfocused, it animates again.
  await page.locator('#fund-kind').focus();
  await expect.poll(() => loading.textContent(), { timeout: 2000 }).not.toBe(before);
});

test('back from 报销单打印 or 统计 while still logged in to school OA: straight into the page, this login\'s jobs listed again', async ({ page }) => {
  let loggedIn = true;
  const job = (id: string, createdAt: string, status: string) => ({ id, mode: 'live', status, createdAt, events: [], input: {} });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname}`;
    if (key === 'GET /api/session') return route.fulfill({ json: { csrfToken: 't', liveEnabled: true } });
    if (key === 'GET /api/oa/status') return route.fulfill({ json: loggedIn ? { loggedIn: true, savedUsername: null, admin: false,
      login: { userAccount: '900001', userName: '报销人甲', at: '2026-10-26T03:00:00.000Z', savedPassword: false, steps: ['统一身份认证'] } }
      : { loggedIn: false, login: null, savedUsername: null } });
    if (key === 'POST /api/oa/logout') { loggedIn = false; return route.fulfill({ json: { loggedIn: false } }); }
    if (key === 'GET /api/oa/funds') return route.fulfill({ json: FUNDS });
    if (key === 'GET /api/oa/forms') return route.fulfill({ json: { forms: [] } });
    // One job of this login (logged in at 03:00) still running, one of an earlier login.
    if (key === 'GET /api/jobs') return route.fulfill({ json: { jobs: [job('j-now', '2026-10-26T03:10:00.000Z', 'running'),
      job('j-old', '2026-10-25T09:00:00.000Z', 'submitted')] } });
    if (key === 'GET /api/jobs/j-now') return route.fulfill({ json: { job: job('j-now', '2026-10-26T03:10:00.000Z', 'running') } });
    return route.fulfill({ json: {} });
  });
  for (const from of ['/print-list', '/admin']) {
    await page.goto(from);
    await page.getByRole('link', { name: '返回报销助手' }).click();
    await expect(page.locator('#app')).toBeVisible();
    await expect(page.locator('#login-screen')).toBeHidden();
    await expect(page.locator('#account-id')).toHaveText('工号 900001');
    await expect(page.locator('#jobs-card')).toBeVisible();
    await expect(page.locator('#jobs > li')).toHaveCount(1);
  }
  // After 退出, opening the page again asks for the login.
  await page.click('#logout');
  await expect(page.locator('#login-screen')).toBeVisible();
  await page.reload();
  await expect(page.locator('#login-screen')).toBeVisible();
  await expect(page.locator('#app')).toBeHidden();
});

test('境内差旅单 住宿费: the lodging standard of the 目的地 and 类别 on hover and while typing; any amount may be entered', async ({ page }) => {
  await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  const card = page.locator('.traveller').first();
  const leg = card.locator('.legs tbody tr').first();
  const destination = leg.locator('td').nth(3).locator('input');
  const hotel = leg.locator('td').nth(8).locator('input');
  const hint = card.locator('.lodging-hint');
  await expect(hint).toBeHidden();
  await expect(hotel).toHaveAttribute('title', /北京市 650 元\/人\/晚，合住 1300 元\/间\/晚.*填写目的地后显示对应标准/);
  await destination.fill('北京');
  await expect(hotel).toHaveAttribute('placeholder', '标准 650/晚');
  await hotel.focus();
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText('住宿标准（教职工 · 北京）：650 元/人/晚，合住 1300 元/间/晚。仅作提示，不限制填写。');
  // Over the standard (650 × nights: 天数 less one when no dates are given) is a warning that stays after leaving the
  // field; the amount stays as typed. 3 天 = 2 晚: 1300 is within, 2000 over.
  const days = leg.locator('td').nth(6).locator('input');
  await days.fill('3');
  await hotel.focus();
  await hotel.fill('1300');
  await expect(hint).not.toHaveClass(/over/);
  await expect(hotel).not.toHaveClass(/over-standard/);
  await hotel.fill('2000');
  await expect(hotel).toHaveValue('2000');
  await expect(hotel).not.toHaveClass(/invalid/);
  await expect(hotel).toHaveClass(/over-standard/);
  await expect(hint).toHaveClass(/over/);
  await expect(hint).toContainText('第 1 段（北京）住宿费 2000.00 元，超过标准 1300.00 元（650 元/人/晚 × 2 晚，按差旅天数 3 天；合住按 1300 元/间/晚）');
  await destination.focus();
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText('第 1 段（北京）住宿费 2000.00 元，超过标准 1300.00 元（650 元/人/晚 × 2 晚，按差旅天数 3 天；合住按 1300 元/间/晚）。建议填入费用上限 1300.00 元，仅作提示，不限制填写。');
  // A 2-day trip is 1 night: 1300 is over 650 too (it used to be counted per day, 650 × 2).
  await days.fill('2');
  await hotel.fill('1300');
  await expect(hotel).toHaveClass(/over-standard/);
  await hotel.fill('2000');
  // Back within the standard (5 天 = 4 晚 = 2600): the warning goes.
  await days.fill('5');
  await expect(hint).toBeHidden();
  await expect(hotel).not.toHaveClass(/over-standard/);
  await destination.fill('深圳');
  await expect(hotel).toHaveAttribute('placeholder', '标准 550/晚');
  await destination.fill('长沙');
  await expect(hotel).toHaveAttribute('title', '住宿标准（教职工 · 长沙）：500 元/人/晚，合住 1000 元/间/晚。仅作提示，不限制填写。');
  await card.locator('.traveller-head select').first().selectOption('student');
  await expect(hotel).toHaveAttribute('placeholder', '标准 300/晚');
  // 学生 in 长沙: 300 × 4 晚 = 1200, so 2000 is over again; the warning appears without touching the field.
  await expect(hint).toBeVisible();
  await expect(hint).toHaveClass(/over/);
  await expect(hint).toContainText('超过标准 1200.00 元（300 元/人/晚 × 4 晚');
  await hotel.fill('');
  await hotel.focus();
  await expect(hint).toHaveText('住宿标准（学生 · 长沙）：300 元/人/晚，合住 500 元/间/晚。仅作提示，不限制填写。');
  await destination.focus();
  await expect(hint).toBeHidden();
});

test('section titles: 选择经费, then 收款和用途 (用款申请单) or 收款人 (境内差旅单)', async ({ page }) => {
  await openPage(page);
  await expect(page.locator('#section-nav')).toContainText('选择经费');
  await expect(page.locator('#money-legend')).toHaveText('收款和用途');
  await page.locator('#claim-type').selectOption('境内差旅单');
  await expect(page.locator('#section-nav')).toContainText('选择经费');
  await expect(page.locator('#money-legend')).toHaveText('收款人');
  await page.locator('#claim-type').selectOption('用款申请单');
  await expect(page.locator('#money-legend')).toHaveText('收款和用途');
});

test('境内差旅单: the 国内差旅 budget item is picked for the first line, again after another fund is chosen', async ({ page }) => {
  await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  const first = page.locator('#line-rows tr:first-child select');
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(first).toHaveValue('02:09');
  // This fund has no 国内差旅/参会费: its 国内差旅费 is picked, not the 会议费 listed first.
  await choose(page, '#fund-select', 'P001');
  await expect(first).toHaveValue('03:05');
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(first).toHaveValue('02:09');
  // A choice of one's own is kept while the fund stays.
  await first.selectOption('02:10');
  await page.locator('#line-rows tr:first-child input').last().fill('会议');
  await expect(first).toHaveValue('02:10');
});

test('清空重填 keeps the 报销类型: a 境内差旅单 starts over as a 境内差旅单', async ({ page }) => {
  await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.locator('.traveller').first().locator('.traveller-head input').first().fill('教师乙');
  await page.click('#claim-new');
  await expect(page.locator('#claim-type')).toHaveValue('境内差旅单');
  await expect(page.locator('#claim-title')).toHaveText('填写境内差旅单');
  await expect(page.locator('#travel')).toBeVisible();
  await expect(page.locator('.traveller').first().locator('.traveller-head input').first()).toHaveValue('');
  await page.locator('#claim-type').selectOption('用款申请单');
  await page.click('#claim-new');
  await expect(page.locator('#claim-type')).toHaveValue('用款申请单');
});

test('the trip total fills the 经费明细 amount and the amount owed fills the payee, and are still sent as the rest', async ({ page }) => {
  const stub = await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  await choose(page, '#fund-select', '2099F9999-000-01');
  const card = page.locator('.traveller').first();
  await card.locator('.traveller-head input').first().fill('教师乙');
  await expect(card.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  const leg = card.locator('.legs tbody tr').first();
  const cell = (index: number) => leg.locator('td').nth(index).locator('input, select').first();
  await cell(0).fill('2026-10-19'); await cell(1).fill('上海'); await cell(2).fill('2026-10-20'); await cell(3).fill('北京');
  await cell(5).fill('1000'); await cell(6).fill('2');
  // 1000 交通 + 360 补贴 (教工 180 × 2).
  const line = page.locator('#line-rows tr:first-child input.num'), payee = page.locator('#payee-rows tr:first-child input.num');
  await expect(line).toHaveValue('1360.00');
  await expect(line).toHaveClass(/\bauto\b/);
  await expect(payee).toHaveValue('1360.00');
  // A second line with its own amount: the automatic one takes the rest.
  await page.click('#line-add');
  const second = page.locator('#line-rows tr').nth(1);
  await second.locator('select').selectOption('02:10');
  await second.locator('input.num').fill('360');
  await expect(line).toHaveValue('1000.00');
  // Typed over, it is manual; cleared, automatic again.
  await line.fill('900');
  await expect(line).not.toHaveClass(/\bauto\b/);
  await line.fill('');
  await page.locator('#reason').click();
  await expect(line).toHaveValue('1000.00');
  await page.locator('#line-rows tr:first-child input').nth(1).fill('交通与补贴');
  await second.locator('input').nth(1).fill('会议费');
  await page.fill('#reason', '教师乙北京出差');
  await page.check('input[name=action][value=save]');
  await page.click('#submit');
  await expect(page.locator('#travel-card')).toBeVisible();
  await page.locator('#travel-close').click();
  const travel = stub.posts.find(post => post.path === '/api/oa/travel')!;
  expect((travel.body as any).input.lines.map((l: any) => l.amount)).toEqual(['', '360']);
  expect((travel.body as any).input.payees.map((p: any) => p.amount)).toEqual(['']);

  // A 银行汇款 payee (a name, not a 学号/工号) brings the transfer account and purpose, after the amount.
  await page.click('#payee-add');
  const bank = page.locator('#payee-rows tr').nth(1);
  await bank.locator('input').first().fill('某某会务有限公司');
  await bank.locator('input').first().dispatchEvent('change');
  await expect(page.locator('#payee-account-head')).toHaveText('银行转账账户与汇款用途');
  await expect(bank.locator('td').nth(2).locator('select')).toHaveCount(1);
  await expect(bank.locator('td').nth(2).locator('input')).toHaveAttribute('placeholder', /汇款用途/);
});

test('差旅天数 only have to add up to the whole trip; any one leg may hold them all', async ({ page }) => {
  await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  const card = page.locator('.traveller').first();
  await card.locator('button', { hasText: '添加行程' }).click();
  const legs = card.locator('.legs tbody tr');
  const cell = (row: number, index: number) => legs.nth(row).locator('td').nth(index).locator('input, select').first();
  // 10-19 → 10-19, then 10-21 → 10-21: a trip of 3 days, all on the first leg.
  for (const [row, from, to, a, b] of [[0, '2026-10-19', '2026-10-19', '上海', '北京'], [1, '2026-10-21', '2026-10-21', '北京', '上海']] as const) {
    await cell(row, 0).fill(from); await cell(row, 1).fill(a); await cell(row, 2).fill(to); await cell(row, 3).fill(b); await cell(row, 5).fill('100');
  }
  await cell(0, 6).fill('3'); await cell(1, 6).fill('0');
  await page.click('#submit');
  await expect(page.locator('#claim-error')).not.toContainText('差旅天数');
  await cell(1, 6).fill('1');
  await page.click('#submit');
  await expect(page.locator('#claim-error')).toContainText('各段差旅天数合计 4 天，超过行程总天数 3 天');
  await expect(cell(0, 6)).toHaveClass(/field-invalid/);
  await expect(cell(1, 6)).toHaveClass(/field-invalid/);
});

test('the payee follows the traveller found in OA, until another payee is typed', async ({ page }) => {
  await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  const payee = page.locator('#payee-rows tr:first-child input').first();
  // Before any traveller: the login's own 工号.
  await expect(payee).toHaveValue('900001');
  await page.locator('.traveller-head input').first().fill('教师乙');
  await expect(payee).toHaveValue('900002');
  await expect(payee).toHaveClass(/\bauto\b/);
  await expect(page.locator('#payee-rows')).toContainText('按出差人 教师乙 自动填入');
  // Typed by hand, it stays.
  await payee.fill('2020000001');
  await payee.dispatchEvent('change');
  await page.locator('.traveller-head input').first().fill('');
  await page.locator('.traveller-head input').first().fill('教师乙');
  await expect(page.locator('.traveller-head select').nth(1)).toHaveValue('900002');
  await expect(payee).toHaveValue('2020000001');
});

test('adding a payee keeps the first one\'s amount: it takes what the others leave, the total stays what is owed', async ({ page }) => {
  await openPage(page);
  await page.locator('#claim-type').selectOption('境内差旅单');
  const card = page.locator('.traveller').first();
  const cell = (index: number) => card.locator('.legs tbody tr').first().locator('td').nth(index).locator('input, select').first();
  await cell(5).fill('1000'); await cell(6).fill('0');
  const first = page.locator('#payee-rows tr').nth(0).locator('input.num');
  await expect(first).toHaveValue('1000.00');
  await page.click('#payee-add');
  const second = page.locator('#payee-rows tr').nth(1).locator('input.num');
  await expect(first).toHaveValue('1000.00');
  await expect(second).toHaveValue('');
  await expect(second).toHaveAttribute('placeholder', '填写金额');
  await expect(page.locator('#payee-total')).toContainText('第 2 位还没有金额');
  await second.fill('300');
  await expect(first).toHaveValue('700.00');
  await expect(page.locator('#payee-total')).not.toHaveClass(/error/);
  // The same for 经费明细 (its rows need the fund's 支出项目).
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(page.locator('#line-add')).toBeEnabled();
  await page.click('#line-add');
  await expect(page.locator('#line-rows tr').nth(0).locator('input.num')).toHaveValue('1000.00');
});

test('the login page explains the project, and every page has the footer', async ({ page }) => {
  await page.goto(PAGE_PATH);
  await expect(page.locator('.login-card .about')).toHaveText('本项目旨在帮助各位同事更加便捷地制作各种报销单。通过封装真实的 egate 数据接口，减少繁琐、冗余的操作，提高办公效率。');
  await expect(page.locator('.site-footer')).toBeVisible();
  await expect(page.locator('.site-footer')).toContainText('实现高效的办公。');
  // The address comes from REIM_CONTACT_EMAIL (help@reimbursement-copilot.invalid for the test server).
  await expect(page.locator('#footer-contact')).toHaveText('有任何问题请邮件联系 help@reimbursement-copilot.invalid');
  await expect(page.locator('#footer-email')).toHaveAttribute('href', 'mailto:help@reimbursement-copilot.invalid');
  await expect(page.locator('#footer-version')).toHaveText(/^v\d+\.\d+\.\d+$/);
  for (const path of ['/print-list', '/admin']) {
    await page.goto(path);
    await expect(page.locator('.site-footer')).toContainText('本项目旨在帮助各位同事便捷制作各种报销单');
  }
});

test('a login error with a long address wraps inside the card; the form keeps its width', async ({ page }) => {
  await page.route('**/api/oa/login', route => route.fulfill({ status: 502, json: { error:
    '学校认证服务器请求未完成；请检查校园网络/VPN。（sapbpm-new.shanghaitech.edu.cn:9091/bpm-new/rbReimbursementQuery/forwardRbReimbursementOwnerQuery.do）' } }));
  await page.goto(PAGE_PATH);
  const card = await page.locator('.login-card').boundingBox();
  await page.fill('#username', '900001');
  await page.fill('#password', 'any');
  await page.click('#login-button');
  await expect(page.locator('#login-error')).toContainText('forwardRbReimbursementOwnerQuery.do');
  expect((await page.locator('.login-card').boundingBox())!.width).toBe(card!.width);
  for (const id of ['#login-error', '#username', '#login-button']) {
    const box = (await page.locator(id).boundingBox())!;
    expect(box.x + box.width, id).toBeLessThanOrEqual(card!.x + card!.width);
  }
});

test('报销单打印 reads the list on opening; 停止读取 keeps the bills already confirmed and asks OA about no more', async ({ page }) => {
  const rows = [
    { bizId: 'a'.repeat(32), billCode: 'D209900000043', kind: '境内差旅单', date: '2026-10-01', noticeTime: '2026-10-26 15:48:45', amount: '980.00', remark: '较新', print: 'check' },
    { bizId: 'b'.repeat(32), billCode: 'A209900000014', kind: '用款申请单', date: '2026-10-10', noticeTime: '2026-10-26 15:48:40', amount: '120.00', remark: '较旧', print: 'check' },
    { bizId: 'c'.repeat(32), billCode: 'A209900000006', kind: '用款申请单', date: '2026-09-01', noticeTime: '', amount: '50.00', remark: '无通知', print: 'check' },
  ];
  const asked: string[] = [];
  let hold: (() => void) | undefined;
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname}`;
    if (key === 'GET /api/session') return route.fulfill({ json: { csrfToken: 't' } });
    if (key === 'GET /api/oa/status') return route.fulfill({ json: { loggedIn: true, login: { userAccount: '900001', userName: '报销人甲' } } });
    if (key === 'GET /api/oa/print') return route.fulfill({ json: { rows, total: 3 } });
    if (key === 'GET /api/oa/print/files') return route.fulfill({ json: { files: [] } });
    if (key === 'GET /api/oa/print/permission') {
      const bizId = url.searchParams.get('bizId')!;
      asked.push(bizId);
      // The second bill's check is still with OA when 停止读取 is clicked.
      if (asked.length === 2) await new Promise<void>(resolve => { hold = resolve; });
      return route.fulfill({ json: { bizId, allowed: true } });
    }
    return route.fulfill({ status: 404, json: { error: key } });
  });
  await page.goto('/print-list');
  const listed = page.locator('#print-rows tr');
  await expect(listed).toHaveCount(1);
  await expect(listed.first()).toContainText('D209900000043');
  await expect(listed.first()).toContainText('2026-10-26 15:48:45');
  await expect(page.locator('thead')).toContainText('可打印时间');
  await expect(page.locator('#print-stop')).toBeVisible();
  await expect(page.locator('#print-refresh')).toBeDisabled();
  await page.click('#print-stop');
  await expect(page.locator('#print-status')).toContainText('已停止读取');
  await expect(page.locator('#print-stop')).toBeHidden();
  await expect(page.locator('#print-refresh')).toBeEnabled();
  hold!();
  // The answer that comes in after 停止读取 lists nothing, and the third bill is never asked about.
  await page.waitForTimeout(300);
  await expect(listed).toHaveCount(1);
  expect(asked).toEqual(['a'.repeat(32), 'b'.repeat(32)]);
  // 重新读取 starts over, in the same newest-first order.
  await page.click('#print-refresh');
  await expect(listed).toHaveCount(3);
  await expect(listed.nth(0)).toContainText('D209900000043');
  await expect(listed.nth(2)).toContainText('A209900000006');
  await expect(listed.nth(2).locator('td').nth(3)).toHaveText('—');
  await expect(page.locator('#print-stop')).toBeHidden();
});

test('报销单打印: 生成打印文件 per row or for all picked; 请求中, then 报销文件已就绪 (not clickable) with 打印 and 下载', async ({ page }) => {
  const rows = [
    { bizId: 'a'.repeat(32), billCode: 'A209900000015', kind: '用款申请单', date: '2026-10-10', amount: '300.00', remark: '测试一', print: 'check' },
    { bizId: 'b'.repeat(32), billCode: 'A209900000016', kind: '用款申请单', date: '2026-10-11', amount: '120.00', remark: '测试二', print: 'yes' },
    { bizId: 'c'.repeat(32), billCode: 'D209900000041', kind: '境内差旅单', date: '2026-09-04', amount: '980.00', remark: '测试三', print: 'yes', printed: true },
  ];
  const made: string[] = [];
  let release: (() => void) | undefined;
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname}`;
    if (key === 'GET /api/session') return route.fulfill({ json: { csrfToken: 't' } });
    if (key === 'GET /api/oa/status') return route.fulfill({ json: { loggedIn: true, login: { userAccount: '900001', userName: '报销人甲' } } });
    if (key === 'GET /api/oa/print') return route.fulfill({ json: { rows, total: 3 } });
    if (key === 'GET /api/oa/print/permission') return route.fulfill({ json: { bizId: url.searchParams.get('bizId'), allowed: true } });
    if (key === 'GET /api/oa/print/files') return route.fulfill({ json: { files: [] } });
    if (key === 'POST /api/oa/print/file') {
      const { bizId } = route.request().postDataJSON();
      made.push(bizId);
      // The first one waits, so 请求中 can be seen.
      if (made.length === 1) await new Promise<void>(resolve => { release = resolve; });
      const row = rows.find(item => item.bizId === bizId)!;
      return route.fulfill({ json: { bizId, billCode: row.billCode, printUrl: `/print/ready/${bizId.slice(0, 24)}`,
        pdfUrl: `/print/ready/${bizId.slice(0, 24)}.pdf`, filename: `${row.billCode}.pdf`, expiresAt: new Date(Date.now() + 1_800_000).toISOString() } });
    }
    return route.fulfill({ status: 404, json: { error: key } });
  });
  await page.goto('/print-list');
  const row = (code: string) => page.locator('#print-rows tr', { hasText: code });
  await expect(page.locator('#print-rows tr')).toHaveCount(3);

  await row('A209900000015').getByRole('button', { name: '生成打印文件' }).click();
  await expect(row('A209900000015').locator('button.requesting')).toContainText('打印文件请求中');
  await expect(row('A209900000015').locator('button.requesting')).toBeDisabled();
  release!();
  const ready = row('A209900000015').getByRole('button', { name: '报销文件已就绪' });
  await expect(ready).toBeVisible();
  await expect(ready).toBeDisabled();
  await expect(row('A209900000015').getByRole('button', { name: '打印', exact: true })).toBeEnabled();
  await expect(row('A209900000015').getByRole('button', { name: '下载' })).toBeEnabled();

  // 打印 opens the ready page apart from this one (noopener).
  const popup = page.waitForEvent('popup');
  await row('A209900000015').getByRole('button', { name: '打印', exact: true }).click();
  const opened = await popup;
  await opened.waitForURL(`**/print/ready/${'a'.repeat(24)}`);
  // noopener: the print page cannot reach (or freeze) this one.
  expect(await opened.evaluate(() => window.opener)).toBeNull();
  await opened.close();
  await expect(row('A209900000015').getByRole('button', { name: '已点击打印' })).toBeEnabled();
  await expect(row('A209900000015').getByRole('button', { name: '打印', exact: true })).toHaveCount(0);
  // Clicked in an earlier session: shown with no file ready, and 生成打印文件 still offered.
  await expect(row('D209900000041').locator('span.printed')).toHaveText('已点击打印');
  await expect(row('D209900000041').getByRole('button', { name: '生成打印文件' })).toBeEnabled();

  // Several at once: the ready one is not made again.
  for (const code of ['A209900000015', 'A209900000016', 'D209900000041']) await row(code).locator('input[type=checkbox]').check();
  await expect(page.locator('#print-prepare')).toHaveText('生成所选打印文件（2 张）');
  await page.click('#print-prepare');
  for (const code of ['A209900000016', 'D209900000041']) await expect(row(code).getByRole('button', { name: '报销文件已就绪' })).toBeVisible();
  expect(made.sort()).toEqual(['a'.repeat(32), 'b'.repeat(32), 'c'.repeat(32)]);
  await expect(page.locator('#print-prepare')).toHaveText('所选打印文件均已就绪');
  await expect(page.locator('#print-prepare')).toBeDisabled();
});

test('出差事由: the school model is asked by itself and its answer fills 用途 and 报销说明; the dropdown keeps the rules’ candidates; a pick is kept', async ({ page }) => {
  const asked: Array<{ texts: string[]; names: string[] }> = [];
  const stub = await openPage(page, (method, path, route) => {
    if (path === '/api/session') return route.fulfill({ json: { csrfToken: 'test-csrf', liveEnabled: true, purposeModel: true } });
    if (path === '/api/oa/travel/borrows') return route.fulfill({ json: { borrows: [
      { order: '1990000000000037', remark: '携程机票#1990000000000037北京至上海_XU/LAN国自然项目答辩', personName: '教师乙', outstanding: '882.00', date: '2026-08-16' }] } });
    if (method === 'POST' && path === '/api/travel/purpose') {
      const body = route.request().postDataJSON();
      asked.push(body);
      return route.fulfill({ json: { purpose: body.texts.some((text: string) => text.startsWith('借款单摘要')) ? '参加国家自然科学基金项目答辩' : '参加 2026 中国图象图形大会', model: 'deepseek-pro' } });
    }
    return undefined;
  });
  const flight = { type: 'flight', file: 'order.pdf', order: '1990000000000037', number: 'MU5100', date: '2026-07-07', time: '18:00',
    arriveDate: '2026-07-07', arriveTime: '20:10', from: '北京', to: '上海', fromCode: 'PEK', toCode: 'SHA', total: '882.00', tripReason: 'ICML2026' };
  const notice = { type: 'document', file: 'notice.docx', title: '2026年中国图像图形大会', excerpt: '关于召开2026年中国图像图形大会的通知' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [route.request().postDataJSON().name === 'order.pdf' ? flight : notice] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [{ passenger: '教师乙', legs: [
    { startDate: '2026-07-07', startAddress: '北京', arriveDate: '2026-07-07', arriveAddress: '上海', vehicle: 'aircraft', trafficExpense: '882.00',
      travelDays: 1, hotelExpense: '', meetingAmount: '', otherAmount: '', source: 'MU5100' }] }],
    ctripOrders: ['1990000000000037'], ctripChanges: [], reason: notice.title, hotels: [], warnings: [],
    ctripDocuments: [{ order: '1990000000000037', kind: 'flight', amount: '882.00', hasLeg: true, files: ['order.pdf'] }] } } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', ['order.pdf', 'notice.docx'].map(name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7 ${name}`) })));
  const purpose = page.locator('#line-rows tr:first-child td').nth(2).locator('input');
  const box = page.locator('#purpose-suggest');
  // No button: the model is asked once the 票据 are read; its answer is the 用途 and the 报销说明.
  await expect(purpose).toHaveValue('参加 2026 中国图象图形大会');
  await expect(page.locator('#reason')).toHaveValue('参加 2026 中国图象图形大会');
  await expect(box).toContainText('用途由学校大模型');
  await expect(box.getByRole('button')).toHaveCount(0);
  // A loan picked changes what it reads: asked again, the new answer replaces the page's own.
  await choose(page, '#fund-select', '2099F9999-000-01');
  await expect(page.locator('#ctrip-picked')).toContainText('1990000000000037');
  await expect(purpose).toHaveValue('参加国家自然科学基金项目答辩');
  // What the model read: the notice, the 携程 出差原因, the loan's 摘要 and the rules' candidates; no name, no order number.
  const last = asked[asked.length - 1].texts.join('\n');
  expect(last).toContain('会议通知：2026年中国图像图形大会');
  expect(last).toContain('携程订单出差原因：ICML2026');
  expect(last).toContain('借款单摘要：国自然项目答辩');
  expect(last).not.toMatch(/教师乙|XU\/LAN|1990000000000037/);
  // The dropdown: the model's answer first, then the rules' (in the 用途's form), each with its source.
  const options = page.locator('#line-rows tr:first-child .combo-list li');
  await purpose.click();
  await expect(options).toHaveCount(4);
  // Not clipped by the table's scrolling box: what is drawn at each option's middle is that option.
  for (const index of [0, 1, 2, 3]) {
    expect(await options.nth(index).evaluate(item => { const box = item.getBoundingClientRect();
      return item.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)); })).toBe(true);
  }
  await expect(options.nth(0)).toContainText('参加国家自然科学基金项目答辩　学校大模型');
  await expect(options.nth(1)).toContainText('参加2026年中国图像图形大会　会议通知');
  await expect(options.nth(2)).toContainText('参加 ICML 2026 会议　携程出差原因');
  await expect(options.nth(3)).toContainText('参加国自然项目答辩　携程借款单摘要');
  await options.nth(2).click();
  await expect(options.first()).toBeHidden();
  await expect(purpose).toHaveValue('参加 ICML 2026 会议');
  await expect(page.locator('#reason')).toHaveValue('参加 ICML 2026 会议');
  // Picked: kept when the model answers again.
  await page.locator('#ctrip-picked .chip').getByRole('button').click();
  await expect.poll(() => asked.length).toBeGreaterThan(2);
  await expect(purpose).toHaveValue('参加 ICML 2026 会议');
  // Typed by hand: kept when the 票据 go.
  await purpose.fill('参加学术交流');
  await page.locator('#itinerary-clear').click();
  await expect(purpose).toHaveValue('参加学术交流');
  expect(stub.errors).toEqual([]);
});

test('出差事由: the school model unavailable, the rules’ 事由 fills 用途 and the page says why', async ({ page }) => {
  const stub = await openPage(page, (method, path, route) => {
    if (path === '/api/session') return route.fulfill({ json: { csrfToken: 'test-csrf', liveEnabled: true, purposeModel: true } });
    if (method === 'POST' && path === '/api/travel/purpose') return route.fulfill({ status: 502, json: { error: '问答模型暂时无法使用，请稍后重试。' } });
    return undefined;
  });
  const notice = { type: 'document', file: 'notice.docx', title: '第五届全国光学工程学术研讨会', excerpt: '第五届全国光学工程学术研讨会会议通知' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [notice] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [], ctripOrders: [], ctripChanges: [],
    ctripDocuments: [], reason: notice.title, hotels: [], warnings: [] } } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', [{ name: 'notice.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('x') }]);
  const purpose = page.locator('#line-rows tr:first-child td').nth(2).locator('input');
  await expect(purpose).toHaveValue('参加第五届全国光学工程学术研讨会');
  await expect(page.locator('#purpose-suggest')).toContainText('学校大模型未能识别事由（问答模型暂时无法使用，请稍后重试。），已按本机规则填写');
  expect(stub.errors.filter(text => !/502/.test(text))).toEqual([]);
});

test('出差事由: nothing found leaves 用途 empty, still typed freely; a Word file’s bare first line is no 事由', async ({ page }) => {
  const stub = await openPage(page);
  const notice = { type: 'document', file: 'a.docx', title: '各有关单位', excerpt: '各有关单位' };
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [notice] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: { groups: [], ctripOrders: [], ctripChanges: [],
    ctripDocuments: [], reason: notice.title, hotels: [], warnings: [] } } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', [{ name: 'a.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('x') }]);
  await expect(page.locator('#itinerary-file-rows')).toContainText('a.docx');
  const purpose = page.locator('#line-rows tr:first-child td').nth(2).locator('input');
  await expect(purpose).toHaveValue('');
  await purpose.click();
  await expect(page.locator('#line-rows tr:first-child .combo-list li')).toHaveText('没有从会议通知或借款单中识别出事由，请直接输入');
  await purpose.fill('参加课题组调研');
  await expect(purpose).toHaveValue('参加课题组调研');
  expect(stub.errors).toEqual([]);
});

test('a 境外 flight is listed as 境外机票（不计入） with why, and gives no leg', async ({ page }) => {
  const stub = await openPage(page);
  const flight = { type: 'flight', file: 'icml.pdf', order: '1990000000000009', number: 'OZ3625', date: '2026-07-09', time: '10:55',
    arriveDate: '2026-07-09', arriveTime: '14:00', from: '上海', to: '首尔', fromCode: 'SHA', toCode: 'GMP', total: '3501.00', orderAmount: true, abroad: true };
  const { buildItinerary } = require('../dist/domain/itinerary.js');
  await page.route('**/api/travel/parse', route => route.fulfill({ json: { items: [flight] } }));
  await page.route('**/api/travel/itinerary', route => route.fulfill({ json: { itinerary: buildItinerary(route.request().postDataJSON().items) } }));
  await page.locator('#claim-type').selectOption('境内差旅单');
  await page.setInputFiles('#itinerary-files', [{ name: 'icml.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 icml') }]);
  const row = page.locator('#itinerary-file-rows tr', { hasText: 'icml.pdf' });
  await expect(row).toContainText('境外机票（不计入）');
  await expect(row).toContainText('境外航段，不计入境内差旅单的行程和金额');
  await expect(page.locator('#itinerary-warnings')).toContainText('含境外航段，不计入境内差旅单的行程和金额');
  await expect(page.locator('.traveller .legs tbody tr').first().locator('td').nth(3).locator('input')).toHaveValue('');
  expect(stub.errors).toEqual([]);
});
