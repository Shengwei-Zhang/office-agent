/** 会议注册费 paid to the organiser in advance (对公) is written off against its 预付借款单; one paid by the traveller is
 * simply reimbursed. Which 预付借款单 a 会议注册发票 belongs to: first the amount (未清余额 = 发票金额), then the 摘要
 * (注册费, 会议…). Only an unambiguous match is picked; the rest is left to the user's own choice. No imports: tests load it as is. */

/** A 摘要 about a meeting's fee, e.g. “某某付支付某某CSTIC会议注册费”. */
export const REGISTRATION = /注册费|会议|会务|会费|参会/;

const centsOf = value => {
  const text = String(value ?? '').replace(/,/g, '').trim();
  return /^\d+(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : null;
};

/**
 * invoices: the 会议注册发票 read from the 票据, [{ amount: '3500.00', file? }].
 * borrows: the fund's open 预付借款单, [{ order, outstanding: '3500.00', remark }].
 * taken: orders already picked or removed by the user, never picked again.
 * Returns the orders to pick and, per invoice amount, what was found.
 */
export function matchPrepaid(invoices, borrows, taken = []) {
  const byAmount = new Map();
  for (const invoice of invoices) {
    const amount = centsOf(invoice.amount);
    if (amount === null || amount <= 0) continue;
    byAmount.set(amount, (byAmount.get(amount) ?? 0) + 1);
  }
  const picks = [], results = [];
  for (const [amount, count] of byAmount) {
    const same = borrows.filter(item => centsOf(item.outstanding) === amount);
    const registration = same.filter(item => REGISTRATION.test(item.remark ?? ''));
    const free = registration.filter(item => !taken.includes(item.order));
    // As many registration loans of this amount as invoices: one each. Fewer or more cannot be told apart.
    const status = !same.length ? 'none' : !registration.length ? 'amount_only'
      : registration.length === count ? 'matched' : 'ambiguous';
    if (status === 'matched') picks.push(...free.map(item => item.order));
    results.push({ amount: (amount / 100).toFixed(2), invoices: count, status,
      orders: (status === 'amount_only' ? same : registration).map(item => item.order) });
  }
  return { picks, results };
}

/** One line for the page about each invoice amount. */
export function describeMatch({ results }, picked) {
  return results.map(result => {
    const what = `会议注册发票 ${result.amount} 元${result.invoices > 1 ? ` × ${result.invoices}` : ''}`;
    switch (result.status) {
      case 'matched': {
        const chosen = result.orders.filter(order => picked.includes(order));
        return chosen.length ? `${what}：已按金额和摘要勾选预付借款单 ${chosen.join('、')}，冲账后不再付给收款人。`
          : `${what}：对应的预付借款单 ${result.orders.join('、')} 已取消勾选，按自己垫付报销。`;
      }
      case 'ambiguous': return `${what}：金额相同、摘要含注册费的预付借款单有 ${result.orders.length} 张（${result.orders.join('、')}），请在“预付借款单冲账”中手工选择。`;
      case 'amount_only': return `${what}：有金额相同的预付借款单 ${result.orders.join('、')}，但摘要不是注册费，未自动勾选；确属这笔注册费时请手工选择。`;
      default: return `${what}：没有金额相同的预付借款单，按自己垫付报销（先对公支付的请手工选择预付借款单）。`;
    }
  });
}
