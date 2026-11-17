const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/** public/js/prepaid-match.js is a page module without imports: loaded here as it is served. */
const load = () => import(`data:text/javascript;base64,${fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'prepaid-match.js')).toString('base64')}`);

const loan = (order, outstanding, remark) => ({ order, outstanding, remark });
const FUND = [
  loan('B209901150001', '3500.00', '某乙付支付某丙CSTIC会议注册费'),
  loan('G209901150002', '3000.00', '某甲付用于支付购买编程电源预付款'),
  loan('0009901', '2400.00', '某丁预付光学平台款'),
  loan('B202609200001', '2400.00', '某戊付某会议注册费'),
  loan('B202609200002', '2400.00', '某己付某会议注册费'),
];

test('the amount first, then the 摘要: one registration loan of the invoice amount is picked', async () => {
  const { matchPrepaid, describeMatch } = await load();
  const match = matchPrepaid([{ amount: '3,500.00' }], FUND);
  assert.deepEqual(match.picks, ['B209901150001']);
  assert.deepEqual(match.results, [{ amount: '3500.00', invoices: 1, status: 'matched', orders: ['B209901150001'] }]);
  assert.match(describeMatch(match, ['B209901150001'])[0], /已按金额和摘要勾选预付借款单 B209901150001/);
  assert.match(describeMatch(match, [])[0], /已取消勾选，按自己垫付报销/);
});

test('a loan of the same amount that is not a registration fee is only suggested', async () => {
  const { matchPrepaid, describeMatch } = await load();
  const match = matchPrepaid([{ amount: '3000' }], FUND);
  assert.deepEqual(match.picks, []);
  assert.equal(match.results[0].status, 'amount_only');
  assert.match(describeMatch(match, [])[0], /摘要不是注册费，未自动勾选/);
});

test('two registration loans of one amount: one invoice is ambiguous, two invoices take both', async () => {
  const { matchPrepaid } = await load();
  const one = matchPrepaid([{ amount: '2400.00' }], FUND);
  assert.deepEqual(one.picks, []);
  assert.deepEqual(one.results[0], { amount: '2400.00', invoices: 1, status: 'ambiguous', orders: ['B202609200001', 'B202609200002'] });
  assert.deepEqual(matchPrepaid([{ amount: '2400.00' }, { amount: '2400' }], FUND).picks, ['B202609200001', 'B202609200002']);
});

test('no loan of the amount: reimbursed as paid by the traveller; a loan the user removed is not picked again', async () => {
  const { matchPrepaid, describeMatch } = await load();
  const none = matchPrepaid([{ amount: '1200.00' }], FUND);
  assert.deepEqual([none.picks, none.results[0].status], [[], 'none']);
  assert.match(describeMatch(none, [])[0], /没有金额相同的预付借款单，按自己垫付报销/);
  assert.deepEqual(matchPrepaid([{ amount: '3500.00' }], FUND, ['B209901150001']).picks, []);
  assert.deepEqual(matchPrepaid([{ amount: '' }, { amount: 'abc' }], FUND), { picks: [], results: [] });
});

// ---- 携程订单核对 (public/js/ctrip-orders.js) ----

const loadOrders = () => import(`data:text/javascript;base64,${fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'ctrip-orders.js')).toString('base64')}`);
/** A fund's 携程借款单 (made up): normal orders and a 改签 one, all in the one list. */
const LOANS = [{ order: '1990000000000013', outstanding: '882.00', remark: '携程机票#1990000000000013' },
  { order: '1990000000000014', outstanding: '953.00', remark: '携程机票#1990000000000014' },
  { order: '1990000000000015', outstanding: '345.00', remark: '携程机票#1990000000000015' },
  { order: '9300000001', outstanding: '469.00', remark: '携程酒店#1990000000000016' },
  { order: '1990000000000040', outstanding: '700.00', remark: '携程机票#1990000000000040' }];
const doc = (order, extra = {}) => ({ order, kind: 'flight', amount: '', hasLeg: true, files: ['x.pdf'], ...extra });

test('携程订单核对: a flight order with its leg takes 交通费 and 退改签 fee from its loans; others told; loans of other trips not listed', async () => {
  const { reconcileCtrip, picksOf, describeCtrip } = await loadOrders();
  const rows = reconcileCtrip([
    doc('1990000000000013', { amount: '882.00' }),                    // amounts agree
    doc('1990000000000014', { amount: '930.00' }),                    // 出行单 总额 without the service fee
    doc('1990000000000015', { rebooked: true }),                      // rebooked 出行单: no ticket price
    { ...doc('1990000000000016', { amount: '469.00' }), kind: 'hotel' }, // its loan named in the 摘要
    doc('1990000000000017', { amount: '500.00' }),                    // no loan in this fund
    { ...doc('1990000000000018', { amount: '345.00' }), kind: 'change', change: '改签', hasLeg: false },
  ], LOANS);
  assert.deepEqual(rows.map(row => [row.order, row.status, row.outstanding]), [
    ['1990000000000013', 'by_loan', '882.00'], ['1990000000000014', 'by_loan', '953.00'], ['1990000000000015', 'by_loan', '345.00'],
    ['1990000000000016', 'matched', '469.00'], ['1990000000000017', 'no_loan', ''], ['1990000000000018', 'no_loan', '']]);
  assert.deepEqual(picksOf(rows), ['1990000000000013', '1990000000000014', '1990000000000015', '9300000001'], 'no loan for 105 and 106: nothing else');
  const lines = describeCtrip(rows, picksOf(rows));
  assert.equal(lines.length, 7, 'one line per order and the hint; the fund’s other loan (1990000000000040) is not listed');
  assert.equal(lines[6], '提示：机票改签、退票等退改费用一律填入该航段的“其他”，交通费只填机票款；同一携程订单号的多份单据只算一个订单。');
  // A hotel alone: no hint about flights.
  assert.deepEqual(describeCtrip(reconcileCtrip([{ ...doc('1990000000000016', { amount: '469.00' }), kind: 'hotel' }], LOANS), ['9300000001']).length, 1);
  assert.match(lines[0], /携程订单 1990000000000013（机票）：按携程借款单填入交通费 882\.00 元，已勾选冲账（1 张借款单）。/);
  assert.match(lines[1], /按携程借款单填入交通费 953\.00 元（单据合计 930\.00 元，以借款单为准），已勾选冲账/);
  assert.match(lines[2], /（机票，已改签）：按携程借款单填入交通费 345\.00 元，已勾选冲账/);
  assert.match(lines[3], /（酒店（公司预付））：单据金额 469\.00 元，与借款单未还金额一致，已勾选冲账/);
  assert.match(lines[4], /携程订单 1990000000000017（机票）：无法查询到冲借款单（请核对所选经费，或该订单已冲销、不是携程借款支付），未冲账。/);
  assert.match(lines[5], /携程订单 1990000000000018 的改签结算单（费用 345\.00 元）：无法查询到冲借款单.*；没有行程可计入，请先添加行程。/);
  // Removed by the user: said so.
  assert.match(describeCtrip(rows, [])[0], /：已取消勾选，不冲账；金额仍按借款单填写。/);
});

test('携程订单核对: a 退改 document of an order with a loan is picked first, and says its fee is not in the trip yet', async () => {
  const { reconcileCtrip, picksOf, describeCtrip } = await loadOrders();
  const change = { ...doc('1990000000000015', { amount: '345.00' }), kind: 'change', change: '改签', hasLeg: false };
  const rows = reconcileCtrip([change], LOANS);
  assert.deepEqual([rows[0].status, picksOf(rows)], ['no_leg', ['1990000000000015']]);
  assert.equal(describeCtrip(rows, ['1990000000000015'])[0], '携程订单 1990000000000015 的改签结算单（费用 345.00 元）：检索到该订单的携程借款单，未还 345.00 元，已勾选冲账；'
    + '无行程信息，这笔费用尚未计入行程，冲账会从付给收款人的金额中扣除。请添加行程后计入“其他”；这笔是机票款时，可在下方“按借款单补一段行程”，或上传该订单带航班信息的单据。');
  assert.match(describeCtrip(rows, [])[0], /检索到该订单的携程借款单，未还 345\.00 元，已取消勾选，不冲账。/);
  // Placed on a leg by the page (hasLeg): its fee is the loan's.
  assert.match(describeCtrip(reconcileCtrip([{ ...change, hasLeg: true }], LOANS), ['1990000000000015'])[0], /已在冲借款中找到该订单，改签费用 345\.00 元计入“其他”，已勾选冲账（计入哪一段见下方）。/);
  // A hotel paid in advance without a leg: picked, and asks for a ticket.
  const hotel = reconcileCtrip([{ ...doc('1990000000000016', { amount: '469.00' }), kind: 'hotel', hasLeg: false }], LOANS);
  assert.deepEqual([hotel[0].status, picksOf(hotel)], ['no_leg', ['9300000001']]);
  assert.match(describeCtrip(hotel, ['9300000001'])[0], /已勾选冲账；无行程信息，这笔费用尚未计入行程.*请先添加车票或机票/);
  const { CHANGE_HINT } = await loadOrders();
  assert.deepEqual(describeCtrip(reconcileCtrip([doc('1'), change], null)), ['携程订单 1、1990000000000015：选择经费后自动勾选对应的携程借款单。',
    '识别出机票退改费用（携程订单 1990000000000015）：选择经费后在冲借款中找到该订单，费用才计入“其他”；找不到的不计入行程。', CHANGE_HINT]);
  assert.deepEqual(describeCtrip(reconcileCtrip([doc('1')], undefined)), ['携程订单 1：正在查询冲借款单。', CHANGE_HINT]);
});

test('splitLoans: an order’s loan rows as 交通费 and 退改签 fee — by 摘要, by the fee’s amount, or the fee split off one row', async () => {
  const { splitLoans } = await loadOrders();
  const ticket = { order: '1990000000000025', outstanding: '882.00', remark: '携程机票#1990000000000025' };
  assert.deepEqual(splitLoans([ticket, { order: '1990000000000025', outstanding: '345.00', remark: '携程机票改签#1990000000000025' }], '345.00'),
    { ticket: '882.00', change: '345.00', how: 'remark' });
  assert.deepEqual(splitLoans([ticket, { order: '9300000002', outstanding: '345.00', remark: '携程机票#1990000000000025' }], '345.00'),
    { ticket: '882.00', change: '345.00', how: 'amount' }, 'two rows, one of the fee’s amount');
  assert.deepEqual(splitLoans([{ ...ticket, outstanding: '1227.00' }], '345.00'), { ticket: '882.00', change: '345.00', how: 'document' });
  assert.deepEqual(splitLoans([ticket]), { ticket: '882.00', change: '', how: 'none' });
  assert.deepEqual(splitLoans([ticket], '1000.00'), { ticket: '882.00', change: '', how: 'none' }, 'a fee not below the loan is not split off');
  const { reconcileCtrip, describeCtrip } = await loadOrders();
  const rows = reconcileCtrip([{ order: '1990000000000025', kind: 'flight', amount: '1227.00', ticket: '882.00', changeFee: '345.00', hasLeg: true, files: [] }],
    [{ ...ticket, outstanding: '1227.00' }]);
  assert.match(describeCtrip(rows, ['1990000000000025'])[0], /按携程借款单填入交通费 882\.00 元，退改签费用 345\.00 元计入“其他”，已勾选冲账（1 张借款单）。借款单未分列退改签费用，按单据上的退改签费用拆分，请核对。/);
});

test('携程订单核对: a 退票 fee placed on the first leg takes its loan’s 未还; without a loan it stays as the document says', async () => {
  const { reconcileCtrip, picksOf, describeCtrip } = await loadOrders();
  const refund = { order: '1990000000000015', kind: 'change', change: '退票', amount: '120.00', hasLeg: true, files: ['r.pdf'] };
  const rows = reconcileCtrip([refund], LOANS);
  assert.deepEqual([rows[0].status, rows[0].outstanding, picksOf(rows)], ['fee', '345.00', ['1990000000000015']]);
  assert.equal(describeCtrip(rows, ['1990000000000015'])[0], '携程订单 1990000000000015 的退票结算单（退票费 120.00 元）：已在冲借款中找到该订单，退票费 345.00 元计入“其他”（单据 120.00 元，以借款单为准），已勾选冲账（计入哪一段见下方）。');
  assert.match(describeCtrip(reconcileCtrip([{ ...refund, order: '1990000000000029' }], LOANS))[0],
    /无法查询到冲借款单（请核对所选经费，或该订单已冲销、不是携程借款支付），退票费不计入行程，未冲账。/);
});

test('the status line keeps only orders that need a look: no loan, unpicked, a fee split off one loan; not those written off as expected', async () => {
  const { reconcileCtrip, describeCtripAttention, needsAttention } = await loadOrders();
  const rows = reconcileCtrip([doc('1990000000000013', { amount: '882.00' }), doc('1990000000000017', { amount: '500.00' }),
    { ...doc('1990000000000014', { amount: '1298.00' }), changeFee: '345.00' }], [...LOANS.slice(0, 1), { ...LOANS[1], outstanding: '1298.00' }]);
  assert.deepEqual(rows.map(row => needsAttention(row, ['1990000000000013', '1990000000000014'])), [false, true, true]);
  const lines = describeCtripAttention(rows, ['1990000000000013', '1990000000000014']);
  assert.equal(lines.length, 2, 'no hint line either');
  assert.match(lines[0], /1990000000000017（机票）：无法查询到冲借款单/);
  assert.match(lines[1], /借款单未分列退改签费用，按单据上的退改签费用拆分，请核对。/);
  assert.match(describeCtripAttention(rows, ['1990000000000014'])[0], /1990000000000013（机票）：已取消勾选，不冲账/, 'unpicked by hand');
});
