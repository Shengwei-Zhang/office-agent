/** 携程订单核对: every 携程 order the 票据 name (flights, hotels paid in advance, 退改 documents) against the chosen fund's
 * 携程借款单 — one list, normal orders and 改签/退票 alike, a loan's 单号 being the order number (or named in its 摘要).
 * The write-off comes first: every order with a loan is picked, with or without its leg. An order without its leg is told
 * (无行程信息: its fee is not in the trip yet, so the write-off would come out of the payee's amount), one without a loan
 * says 无法查询到冲借款单. Loans of other trips are not listed. No imports: tests load it as is. */

const centsOf = value => {
  const text = String(value ?? '').replace(/,/g, '').trim();
  return /^\d+(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : null;
};
const yuan = value => (value / 100).toFixed(2);

/** The loans of one order: its 单号, or the order number in the 摘要 (携程机票#1132…). */
const loansOf = (order, borrows) => borrows.filter(item => item.order === order || String(item.remark ?? '').includes(order));

/** A loan row of a 改签/退票 charge, by its 摘要. */
const CHANGE_REMARK = /改签|退票|退改|改期|退订/;

/**
 * A flight order's loan rows as 交通费 and 退改签 fee: by 摘要 first; else the row whose 未还 is the documents' fee; else, with
 * rows that cannot be told apart, their total less the documents' fee. `how`: remark · amount · document · none.
 */
export function splitLoans(loans, documentFee = '') {
  const fee = centsOf(documentFee) ?? 0;
  const value = item => centsOf(item.outstanding) ?? 0;
  const sum = list => list.reduce((total, item) => total + value(item), 0);
  let change = loans.filter(item => CHANGE_REMARK.test(String(item.remark ?? '')));
  let how = change.length ? 'remark' : 'none';
  if (!change.length && fee && loans.length > 1) {
    const same = loans.filter(item => value(item) === fee);
    if (same.length === 1) { change = same; how = 'amount'; }
  }
  if (change.length || !fee) {
    const ticket = loans.filter(item => !change.includes(item));
    return { ticket: yuan(sum(ticket)), change: change.length ? yuan(sum(change)) : '', how };
  }
  const total = sum(loans);
  return fee < total ? { ticket: yuan(total - fee), change: yuan(fee), how: 'document' } : { ticket: yuan(total), change: '', how: 'none' };
}

/**
 * documents: itinerary.ctripDocuments, [{ order, kind: 'flight'|'hotel'|'change', amount, hasLeg, rebooked?, change? }].
 * borrows: the fund's open 携程借款单 [{ order, outstanding, remark }]; null before a fund is chosen, undefined while loading.
 * Returns one row per document: its loans, their 未还 total and the outcome:
 *   matched (amounts agree) · fill (no amount on the documents: 交通费 from the loan) · mismatch (both, they differ) — picked;
 *   no_leg (a 退改 document, or a hotel without a leg) · no_loan — not picked; no_fund · loading — not compared yet.
 */
export function reconcileCtrip(documents, borrows) {
  return documents.map(document => {
    if (borrows === null) return { ...document, loans: [], outstanding: '', status: 'no_fund' };
    if (borrows === undefined) return { ...document, loans: [], outstanding: '', status: 'loading' };
    const loans = loansOf(document.order, borrows);
    const total = loans.reduce((sum, item) => sum + (centsOf(item.outstanding) ?? 0), 0);
    const outstanding = loans.length ? yuan(total) : '';
    const amount = centsOf(document.amount);
    // A 退改 fee without its flight, placed on a leg's 其他 by the page (hasLeg): the loan's 未还 is the fee.
    if (loans.length && document.kind === 'change' && document.hasLeg) return { ...document, loans, outstanding, status: 'fee' };
    // A flight order with its leg: its 交通费 and 退改签 fee are the loan's, whatever the documents say.
    if (loans.length && document.hasLeg && document.kind === 'flight') {
      return { ...document, loans, outstanding, status: 'by_loan', split: splitLoans(loans, document.changeFee) };
    }
    const status = !loans.length ? 'no_loan' : !document.hasLeg ? 'no_leg'
      : amount === null ? 'fill' : amount === total ? 'matched' : 'mismatch';
    return { ...document, loans, outstanding, status };
  });
}

/** The loans to pick for the user: those of every order of the 票据 that has one. */
export const PICKED = new Set(['by_loan', 'fee', 'matched', 'fill', 'mismatch', 'no_leg']);

/** What a 退改 document's fee is called. */
export const feeLabel = row => (row.change === '退票' ? '退票费' : row.change === '改签' ? '改签费用' : '退改费用');
export function picksOf(rows) {
  return [...new Set(rows.filter(row => PICKED.has(row.status)).flatMap(row => row.loans.map(item => item.order)))];
}

const KIND = { flight: '机票', hotel: '酒店（公司预付）', change: '' };
const NEED_FLIGHT = '请添加行程后计入“其他”；这笔是机票款时，可在下方“按借款单补一段行程”，或上传该订单带航班信息的单据。';

/** One line per order for the page; `picked`: the loans picked now (by the program or by hand). */
export function describeCtrip(rows, picked = [], { hint = true, waitingFees = true } = {}) {
  const waiting = rows.filter(row => row.status === 'no_fund' || row.status === 'loading');
  const lines = [];
  if (waiting.length) {
    lines.push(`携程订单 ${waiting.map(row => row.order).join('、')}：${waiting[0].status === 'loading' ? '正在查询冲借款单。' : '选择经费后自动勾选对应的携程借款单。'}`);
    // 退改 fees wait for the loans: none is filled in before them.
    const fees = waitingFees ? waiting.filter(row => row.kind === 'change' || centsOf(row.changeFee)) : [];
    if (fees.length) lines.push(`识别出机票退改费用（携程订单 ${fees.map(row => row.order).join('、')}）：选择经费后在冲借款中找到该订单，费用才计入“其他”；找不到的不计入行程。`);
  }
  for (const row of rows) {
    if (row.status === 'no_fund' || row.status === 'loading') continue;
    const what = row.kind === 'change'
      ? `携程订单 ${row.order} 的${row.change ? `${row.change}结算单` : '退改页面'}${row.amount ? `（${row.change === '退票' ? '退票费' : '费用'} ${row.amount} 元）` : ''}`
      : `携程订单 ${row.order}（${KIND[row.kind]}${row.rebooked ? '，已改签' : ''}）`;
    const loanOrders = row.loans.map(item => item.order);
    const chosen = loanOrders.filter(order => picked.includes(order));
    const unpicked = loanOrders.length && !chosen.length;
    switch (row.status) {
      case 'by_loan': {
        const { ticket, change, how } = row.split;
        const fee = change ? `，退改签费用 ${change} 元计入“其他”` : '';
        const differs = row.amount && centsOf(row.amount) !== centsOf(row.outstanding) ? `（单据合计 ${row.amount} 元，以借款单为准）` : '';
        const note = how === 'document' ? '借款单未分列退改签费用，按单据上的退改签费用拆分，请核对。'
          : how === 'none' && centsOf(row.changeFee) ? `单据上有退改签费用 ${row.changeFee} 元，但借款单中无法区分，已全部计入交通费，请核对。` : '';
        lines.push(unpicked ? `${what}：已取消勾选，不冲账；金额仍按借款单填写。`
          : `${what}：按携程借款单填入交通费 ${ticket} 元${fee}${differs}，已勾选冲账（${row.loans.length} 张借款单）。${note}`);
        break;
      }
      case 'fee': {
        const differs = row.amount && centsOf(row.amount) !== centsOf(row.outstanding) ? `（单据 ${row.amount} 元，以借款单为准）` : '';
        lines.push(unpicked ? `${what}：已取消勾选，不冲账；${feeLabel(row)}仍按借款单填写。`
          : `${what}：已在冲借款中找到该订单，${feeLabel(row)} ${row.outstanding} 元计入“其他”${differs}，已勾选冲账（计入哪一段见下方）。`);
        break;
      }
      case 'matched':
        lines.push(unpicked ? `${what}：已取消勾选，不冲账。` : `${what}：单据金额 ${row.amount} 元，与借款单未还金额一致，已勾选冲账。`);
        break;
      case 'fill':
        lines.push(unpicked ? `${what}：已取消勾选，不冲账；交通费请按实际支付金额填写。`
          : `${what}：单据未列机票款，交通费按借款单未还 ${row.outstanding} 元填入，已勾选冲账，请核对。`);
        break;
      case 'mismatch':
        lines.push(unpicked ? `${what}：已取消勾选，不冲账。`
          : `${what}：单据金额 ${row.amount} 元，借款单未还 ${row.outstanding} 元，不一致；已勾选冲账，金额仍按单据填写，请核对用哪个金额（差额会计入付给收款人的金额）。`);
        break;
      case 'no_loan':
        if (row.kind === 'change' && row.hasLeg) {
          lines.push(`${what}：无法查询到冲借款单（请核对所选经费，或该订单已冲销、不是携程借款支付），${feeLabel(row)}不计入行程，未冲账。`);
          break;
        }
        if (row.kind === 'flight' && centsOf(row.changeFee)) {
          lines.push(`${what}：无法查询到冲借款单（请核对所选经费，或该订单已冲销、不是携程借款支付），未冲账；单据上的退改签费用 ${row.changeFee} 元不计入行程。`);
          break;
        }
        lines.push(`${what}：无法查询到冲借款单（请核对所选经费，或该订单已冲销、不是携程借款支付）${row.kind === 'change' ? '；没有行程可计入，请先添加行程。' : '，未冲账。'}`);
        break;
      default: {
        // no_leg: picked like the others, but its fee is not in the trip yet.
        const found = `检索到该订单的携程借款单，未还 ${row.outstanding} 元`;
        if (unpicked) { lines.push(`${what}：${found}，已取消勾选，不冲账。`); break; }
        const missing = '这笔费用尚未计入行程，冲账会从付给收款人的金额中扣除';
        const next = row.kind === 'hotel' ? '请先添加车票或机票（或手工填写行程），住宿费随之计入。' : NEED_FLIGHT;
        lines.push(`${what}：${found}，已勾选冲账；无行程信息，${missing}。${next}`);
      }
    }
  }
  // Where a 退改 fee goes, said once (last) whenever a 携程 flight or 退改 document is among the 票据.
  if (hint && rows.some(row => row.kind === 'flight' || row.kind === 'change')) lines.push(CHANGE_HINT);
  return lines;
}

/** An order the user has to look at: no loan, nothing to put the fee on, amounts that cannot be told apart, unpicked by
 * hand, or not compared yet. Orders written off as expected say nothing more: the picked loans and the legs show them. */
export function needsAttention(row, picked = []) {
  if (['no_fund', 'loading', 'no_loan', 'no_leg', 'mismatch', 'fill'].includes(row.status)) return true;
  if (PICKED.has(row.status) && row.loans.length && !row.loans.some(item => picked.includes(item.order))) return true;
  return row.status === 'by_loan' && (row.split.how === 'document' || (row.split.how === 'none' && Boolean(centsOf(row.changeFee))));
}

/** The status line's 携程 part: only the orders that need attention, without what the 票据 notes and the fee list already say. */
export function describeCtripAttention(rows, picked = []) {
  return describeCtrip(rows.filter(row => needsAttention(row, picked)), picked, { hint: false, waitingFees: false });
}

export const CHANGE_HINT = '提示：机票改签、退票等退改费用一律填入该航段的“其他”，交通费只填机票款；同一携程订单号的多份单据只算一个订单。';
