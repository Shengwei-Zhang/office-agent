const test = require('node:test');
const assert = require('node:assert/strict');
const { payoutFromText } = require('../dist/domain/payout');
const { PayoutApi, payoutItems } = require('../dist/server/payout-api');

/** A made-up 18-character 证件号, built at run time so none appears in the source (scripts/export-deploy.mjs scans for them). */
const ID = n => ['110101', '2000', '0101', String(n).padStart(3, '0'), '1'].join('');

/** A 薪资系统 发放单 as its text layer reads (names and numbers made up). */
const SLIP = ['外访生助研', '单据编号：209900000001 经费卡号：P001 发放类型：其他银行',
  '发放人数：3 发放金额：（应发）4,800.00（扣发）0.00（扣税）0.00（实发）4,800.00', '发放内容：访问生暑期劳务费 第1页 共1页',
  '序号 证件类型 证件号 姓名 人员类型 应发金额（元） 应扣税金（元） 实发金额（元） 备注',
  `1 居民身份证 ${ID(1)} 张三 校外人员 1,600.00 0.00 1,600.00`,
  `2 居民身份证 ${ID(2)} 李四 校外人员 1,600.00 0.00 1,600.00`,
  '3 护照 E00000000 王五 校外人员 1,700.00 100.00 1,600.00', '本页合计 4,900.00 100.00 4,800.00',
  '单位(项目)：工资 制单签字：某某'].join('\n');

test('a 发放单: title, 单据编号, 经费卡号, 发放内容, and each person’s name and 实发金额 — never the 证件号', () => {
  const slip = payoutFromText(SLIP);
  assert.deepEqual(slip, { title: '外访生助研', documentNumber: '209900000001', fundingCode: 'P001', content: '访问生暑期劳务费', total: '4800.00', warnings: [],
    people: [{ index: 1, name: '张三', kind: '校外人员', amount: '1600.00' }, { index: 2, name: '李四', kind: '校外人员', amount: '1600.00' },
      { index: 3, name: '王五', kind: '校外人员', amount: '1600.00' }] }, '实发, not 应发');
  assert.ok(!JSON.stringify(slip).includes('110101'), 'no 证件号 in the result');
});

test('a 发放单 whose rows do not add up to its header is flagged; text without the columns is not a 发放单', () => {
  const short = payoutFromText(SLIP.replace(/^3 护照.*$/m, ''));
  assert.equal(short.people.length, 2);
  assert.ok(short.warnings.some(text => /写明 3 人，读出 2 人/.test(text)));
  assert.ok(short.warnings.some(text => /实发合计 4800\.00 元，各人实发之和为 3200\.00 元/.test(text)));
  // Two pages: the header repeats, each row is read once.
  const twoPages = payoutFromText(`${SLIP}\n外访生助研\n序号 证件类型 证件号 姓名 人员类型 应发金额（元） 应扣税金（元） 实发金额（元） 备注\n1 居民身份证 ${ID(1)} 张三 校外人员 1,600.00 0.00 1,600.00`);
  assert.equal(twoPages.people.length, 3);
  assert.equal(payoutFromText('某酒店水单 入住 离店'), undefined);
});

const ITEM = { name: '张三', amount: '1600', fundingKind: 'authorized', fundingCode: 'P001', budgetName: '劳务费', supplierCode: '1000000001',
  remitPurpose: '访问生暑期劳务费', purpose: '访问生暑期劳务费 张三', reason: '', attachmentCount: 1 };

test('the page’s people are checked one by one; a mistake names the person', () => {
  assert.deepEqual(payoutItems([ITEM]), [{ ...ITEM, amount: '1600.00', reason: '访问生暑期劳务费 张三' }], 'reason defaults to the 用途');
  for (const [change, pattern] of [[{ supplierCode: '' }, /张三：请在 OA 供应商中选择收款账户/], [{ fundingCode: '' }, /张三：请选择经费/],
    [{ amount: '0' }, /张三：金额须为正数/], [{ budgetName: ' ' }, /张三：预算项不能为空/], [{ attachmentCount: 0 }, /张三：附件张数/]]) {
    assert.throws(() => payoutItems([{ ...ITEM, ...change }]), pattern);
  }
  assert.throws(() => payoutItems([]), /1–50/);
});

test('a run: one new 用款申请单 per person, in turn; one person failing does not stop the others', async () => {
  const created = [];
  const host = { session: () => ({}), serial: task => task(), read: task => task({}, {}), reset() {}, fail(error) { throw error; },
    ownerStatus: async () => undefined, formStarted() {}, formFinished: (type, outcome) => created.push(['finished', type, outcome]) };
  const api = new PayoutApi(host);
  // No OA here: createReimbursementHttp fails at once for every person, and each failure is that person's only.
  const { run } = api.start(payoutItems([ITEM, { ...ITEM, name: '李四', supplierCode: '1000000002' }]), 'save');
  assert.throws(() => api.start(payoutItems([ITEM]), 'save'), /正在填写/);
  for (let i = 0; i < 50 && run.status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(run.status, 'finished');
  assert.deepEqual(run.items.map(item => [item.name, item.status]), [['张三', 'failed'], ['李四', 'failed']]);
  assert.ok(run.items.every(item => /^已停止：/.test(item.message)));
  assert.deepEqual(created, [['finished', '访问生劳务费', 'failed'], ['finished', '访问生劳务费', 'failed']]);
});
