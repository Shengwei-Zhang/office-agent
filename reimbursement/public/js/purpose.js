/** 出差事由 of a 境内差旅单, for the first 经费明细 line's 用途 (and 报销事由 when empty), written as “参加 ICML 2026 会议”: the
 * meeting a notice names, the 出差原因 a 携程 document prints, or what a picked 借款单's 摘要 says after its last “_”, the
 * borrower's name (Chinese or ticket pinyin) taken off. No place, no person. The school's model, asked by the page,
 * turns them into one line (purposeTexts is what it reads). Pure: the page passes its 票据, loans and travellers. */

/** Papers that come with a notice but name no event (purpose.ts NOT_A_NOTICE). */
const NOT_A_NOTICE = /(?:承诺|提醒|告知|确认)函|清单|回执|须知|说明书?|申请表|登记表|日程表?$|附件\s*\d*$/;
const NOTICE = /会|论坛|研讨|日程|邀请|交流|答辩|评审|评估|验收|培训|讲习|调研|考察|workshop|conference|symposium|forum|summit/i;
/** A title that is an event's name: it ends in the event (…研讨会, …年会的通知), not in 日程, 议程 or a schedule line. */
const TITLED = /(?:会议|大会|年会|论坛|研讨会|研讨班|交流会|报告会|座谈会|培训班?|讲习班|答辩会?|评审会?|workshop|conference|symposium|forum|summit)(?:的?(?:预?通知|邀请函))?$/i;
const ACTION = /^(?:参加|出席|参与|开展|进行|推进|调研|考察|洽谈|交流|指导|访问)/;

/** A 事由 in the 用途's form: an event named alone gets “参加”; a bare acronym and year (ICML2026) is a meeting. */
function asPurpose(text) {
  let value = String(text ?? '').normalize('NFKC').trim().replace(/[;；。]+$/, '').replace(/^出差[，,]?/, '')
    // A notice's title as it is printed: 关于召开…的通知 is the event alone.
    .replace(/^关于(?:举办|召开|组织|参加|开展|举行|邀请参加)?/, '').replace(/(?:的)?(?:会议)?(?:预?通知|邀请函|邀请信)$/, '').trim();
  // “出差深大参加 GAMES 研讨会”: from the verb on.
  const verb = value.search(/参加|出席|参与/);
  if (verb > 0) value = value.slice(verb);
  value = value.replace(/([A-Za-z])(\d{4})\b/g, '$1 $2');
  if (/^[A-Za-z][A-Za-z0-9-]*(?: \d{4})?$/.test(value)) return `参加 ${value} 会议`;
  if (!ACTION.test(value) && NOTICE.test(value)) return `参加${/^[A-Za-z]/.test(value) ? ' ' : ''}${value}`;
  return value;
}

/** “携程酒店#1990000000000001北京某酒店_张三项目答辩” → “项目答辩”; “…上海至北京_ZHANG/SAN项目答辩” → “项目答辩”. */
function loanPurpose(remark, names = []) {
  const text = String(remark ?? '');
  const at = text.lastIndexOf('_');
  if (at < 0) return '';
  let tail = text.slice(at + 1).trim().replace(/^[A-Z]+(?:\/[A-Z]+)+\s*/, '');
  for (const name of [...names].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (tail.startsWith(name)) { tail = tail.slice(name.length).trim(); break; }
  }
  // An order number, a route or a bare name left is no 事由.
  return tail.length >= 4 && tail.length <= 60 && /[一-龥]{3}/.test(tail) && !/^\d+$/.test(tail) ? tail : '';
}

/** Each 携程 document's 出差原因, once, the travellers' names taken out. */
function tripReasons(items, names) {
  const seen = [];
  for (const item of items) {
    const reason = withoutNames(item.tripReason, names);
    if (reason && !seen.includes(reason)) seen.push(reason);
  }
  return seen;
}
const withoutNames = (text, names) => [...names].filter(name => name && name.length >= 2)
  .reduce((value, name) => value.split(name).join(''), String(text ?? '')).replace(/[A-Z]+(?:\/[A-Z]+)+/g, '').trim();

/** [{ text, from }] in the order they are trusted: notices, 携程 出差原因, then 携程 and 预付借款单; each text once. */
function purposeCandidates({ documents = [], ctripItems = [], ctrip = [], prepaid = [], names = [] }) {
  const list = [];
  const add = (text, from) => { const value = text && asPurpose(text); if (value && value.length >= 4 && !list.some(item => item.text === value)) list.push({ text: value, from }); };
  // A notice's title only when it names a meeting or schedule (a Word file's bare first line may be anything).
  // A notice's event as the server read it (meeting); a title only when it names one (an older parse, a notice by name).
  for (const item of documents) {
    const title = String(item.meeting ?? item.title ?? '').trim();
    if (item.meeting || (title.length <= 30 && TITLED.test(title) && !NOT_A_NOTICE.test(title) && !/\d{1,2}:\d{2}|^(?:[(（][一二三四五六七八九十\d]+[)）]|[一二三四五六七八九十]+、|\d+[、.])/.test(title))) add(title, '会议通知');
  }
  for (const reason of tripReasons(ctripItems, names)) add(reason, '携程出差原因');
  for (const loan of ctrip) add(loanPurpose(loan.remark, [loan.personName, ...names]), '携程借款单摘要');
  for (const loan of prepaid) add(loanPurpose(loan.remark, [loan.personName, ...names]), '预付借款单摘要');
  return list;
}

/** What the school's model is sent: notice openings, 携程 出差原因, loan 摘要 after the borrower's name, the 会议注册费
 * invoices' issuer, and the page's own candidates; no name of a traveller or borrower. */
function purposeTexts({ documents = [], ctripItems = [], ctrip = [], prepaid = [], meetings = [], names = [] }) {
  const people = [...names, ...[...ctrip, ...prepaid].map(loan => loan.personName)];
  // Notices first and whole; the papers sent with them (承诺函, 情况说明…) after, shortened: they help, they do not name.
  const notice = item => !NOT_A_NOTICE.test(String(item.title ?? '')) && /召开|举办|举行|定于|邀请|通知/.test(`${item.title}\n${item.excerpt ?? ''}`);
  const texts = [...documents.filter(notice).map(item => withoutNames(`会议通知：${[item.title, item.excerpt].filter(Boolean).join('\n')}`, people)),
    ...documents.filter(item => !notice(item)).map(item => withoutNames(`其他随附材料：${[item.title, item.excerpt].filter(Boolean).join('\n')}`, people).slice(0, 300))];
  for (const reason of tripReasons(ctripItems, people)) texts.push(`携程订单出差原因：${reason}`);
  for (const loan of [...ctrip, ...prepaid]) {
    const remark = String(loan.remark ?? '');
    const tail = withoutNames(remark.slice(remark.lastIndexOf('_') + 1), people);
    if (tail && !/^\d+$/.test(tail)) texts.push(`借款单摘要：${tail}`);
  }
  for (const seller of [...new Set(meetings.map(item => String(item.seller ?? '').trim()).filter(Boolean))]) texts.push(`会议注册费发票开票单位：${seller}`);
  const found = purposeCandidates({ documents, ctripItems, ctrip, prepaid, names });
  if (found.length) texts.push(`本机规则识别的候选：${found.map(item => item.text).join('；')}`);
  return [...new Set(texts)].filter(text => text.length > 6).slice(0, 12);
}

export { asPurpose, loanPurpose, purposeCandidates, purposeTexts };
