/** 出差事由 for a 境内差旅单's 用途 and 报销事由, written as “参加 ICML 2026 会议”: the meeting or activity, without place,
 * person or day. Pure. Rules read a notice's meeting and a 携程 document's 出差原因; the school's model (asked by the page
 * for every form) turns all of it into one line, checked here before it is kept. */
import { ABROAD_CITY_NAMES, MAINLAND_AIRPORTS } from './airports';

const EVENT = /会议|大会|年会|论坛|研讨会|研讨班|学术会|交流会|报告会|座谈会|培训|讲习班|答辩|评审|评估|验收|workshop|conference|symposium|forum|summit/i;
const MAX = 60;
/** The longest 用途 the model may give. */
export const PURPOSE_MAX = 30;

/** One line of a notice as a 事由: 关于/通知/邀请函 and the like taken off, '' when nothing is left. */
function trimTitle(line: string): string {
  return line.normalize('NFKC').replace(/\s+/g, ' ').trim()
    .replace(/^(?:[（(]?\d+[)）.、]\s*)/, '')
    .replace(/^关于(?:举办|召开|组织|参加|开展|举行|邀请参加)?/, '')
    .replace(/(?:的)?(?:会议)?(?:预?通知|邀请函|邀请信|回执|通告|公告)(?:[（(].*[)）])?$/, '')
    .replace(/^[“"《「]+|[”"》」]+$/g, '').trim();
}

/** Papers that come with a notice but name no event: a 承诺函, 提醒函, 禁止清单, 回执, 须知, 情况说明. */
export const NOT_A_NOTICE = /(?:承诺|提醒|告知|确认)函|清单|回执|须知|说明书?|申请表|登记表|日程表?$|附件\s*\d*$/;

/** The organiser a notice names before 定于, shortened to its programme: 国家自然科学基金委信息科学部 → 国家自然科学基金. */
const organiser = (text: string) => text.replace(/^[\s，,。:：]+/, '').replace(/(?:委员会|委|学会|协会|研究会)(?:.*)$/, (all, unit) => (/学会|协会|研究会/.test(unit) ? unit : ''))
  .replace(/(?:信息|数理|化学|生命|地球|工程与材料|管理|医学|交叉)?科学部$|办公室$|秘书处$/, '').trim();

/** The meeting or activity a notice is about, or undefined. In order: a 《名称》 naming an event; 关于举办…的通知;
 * …定于…召开/举办… (with the organiser's programme before a name that leaves it out); a short line naming an event near
 * the top. Quoted words further down (搞“人情评审”) and the titles of the papers sent with a notice are no event. */
export function meetingName(text: string): string | undefined {
  const flat = text.normalize('NFKC');
  const ok = (name: string | undefined) => {
    const value = trimTitle(name ?? '');
    return value.length >= 4 && value.length <= MAX && EVENT.test(value) && !NOT_A_NOTICE.test(value) ? value : undefined;
  };
  for (const match of flat.matchAll(/《([^》\n]{4,60})》/g)) { const name = ok(match[1]); if (name) return name; }
  const about = flat.match(/关于(?:举办|召开|组织|参加|开展|举行|邀请参加)([^\n]{4,60}?)的(?:预?通知|邀请函)/);
  if (ok(about?.[1])) return ok(about?.[1]);
  const held = flat.match(/([^\n，,。；;!！]{0,40}?)(?:兹定于|定于|拟于|将于)[^\n。]{0,60}?(?:召开|举办|举行|开展)(?:的)?([^\n，,。；;()（）]{4,60})/);
  const event = ok(held?.[2]);
  if (event) {
    const by = organiser(held![1]);
    // A name of its own (with its year, edition or field) stays; a bare 重点项目评审会议 takes whose meeting it is.
    return by.length >= 4 && !event.includes(by.slice(0, 4)) && event.length <= 14 && !/^\d{4}|^第/.test(event) ? `${by}${event}` : event;
  }
  // A title line near the top: short, and ending in the event (第五届全国光学工程学术研讨会会议通知 → …研讨会).
  const titled = /(?:会议|大会|年会|论坛|研讨会|研讨班|交流会|报告会|座谈会|培训班?|讲习班|答辩会?|评审会?|workshop|conference|symposium|forum|summit)$/i;
  for (const line of flat.split('\n').slice(0, 12)) { const name = ok(line); if (name && name.length <= 30 && titled.test(name)) return name; }
  for (const match of flat.split('\n').slice(0, 12).join('\n').matchAll(/[“"「]([^”"」\n]{4,60})[”"」]/g)) { const name = ok(match[1]); if (name) return name; }
  return undefined;
}

/** The 出差原因 a 携程 document prints: “出差原因：参加 xx 年会” on a 商旅 订单确认单 / Order Information / 出行单, or after the
 * passenger's pinyin on a ctrip.com order page (“ZHANG/SAN ICML2026;”). Undefined when there is none. */
export function tripReason(text: string): string | undefined {
  const flat = text.normalize('NFKC');
  const labelled = flat.match(/出差(?:原因|事由|目的)\s*(?:[:：]\s*)?([^\s:：][^\n]{0,79})/)?.[1];
  const paged = flat.match(/^\s*[A-Z]+\/[A-Z]+\s+([^\n;]{2,60});\s*$/m)?.[1];
  // A label that follows on the same line (“出差原因：xx 成本中心：yy”) ends it.
  const value = (labelled ?? paged ?? '').replace(/\s{2,}\S{2,8}[:：].*$/, '').replace(/[;；。]+$/, '').trim();
  return value.length >= 2 && /[\p{L}]/u.test(value) && !/^(?:无|空|-+)$/.test(value) ? value.slice(0, MAX) : undefined;
}

/** Text sent to the model: phone numbers, e-mail, ID and account numbers, and lines naming a contact taken out; at most
 * `max` characters. Names elsewhere in the text cannot be told apart by rule; the model is told not to repeat any. */
export function redactForModel(text: string, max = 800): string {
  return text.normalize('NFKC').split('\n')
    .filter(line => !/联系人|联系方式|联系电话|手机|电话|邮箱|e-?mail|传真|地址|账号|开户|身份证/i.test(line))
    .join('\n')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '')
    .replace(/\d{17}[\dXx]|\d{8,}/g, '')
    .replace(/\d{3,4}-\d{7,8}/g, '')
    .replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim().slice(0, max);
}

/** A notice for the model: its opening, then the lines further on that name the event (a meeting's name is often below a
 * long letterhead), redacted, at most `max` characters. */
export function noticeExcerpt(text: string, max = 1200): string {
  const lines = redactForModel(text, 20_000).split('\n');
  const head = lines.slice(0, 8);
  const named = lines.slice(8).filter(line => EVENT.test(line) || /召开|举办|举行|主题|邀请/.test(line));
  return [...head, ...named].join('\n').slice(0, max);
}

/** What the model is asked: one line, the 事由 alone, in the form the school's forms use. */
export const PURPOSE_PROMPT = '你是上海科技大学报销助手，为境内差旅单填写“用途”。下面是同一次出差的材料（已去掉联系方式和人名），'
  + '按可信程度排列：会议通知、其他随附材料、携程订单上填写的出差原因、借款单摘要、会议注册费发票的开票单位，以及本机规则识别出的候选。'
  + '请写出这次出差的事由。写法：以“参加”开头，后接会议或活动的正式名称。'
  + '名称以会议通知为准，取通知中“召开/举办/举行……”的会议名，不要改写成口语或简称（通知写“评审会议”就写“评审会议”，不要改成“答辩”）；'
  + '会议名没有写明是谁的会议时，在前面加上通知中的主办方或项目名称（去掉“委员会”“××科学部”等部门名）。'
  + '没有会议通知时，才用携程出差原因或借款单摘要。'
  + '示例：通知写“国家自然科学基金委××科学部定于×月×日召开重点项目评审会议”→“参加国家自然科学基金重点项目评审会议”；'
  + '出差原因只写“ICML2026”→“参加 ICML 2026 会议”；通知写“兹定于×月召开 2026 中国图象图形大会”→“参加 2026 中国图象图形大会”；'
  + '不是参会时写做什么，如“开展合作项目技术交流”。英文缩写保留原样，与中文、年份之间加空格。'
  + `要求：不写地点、不写任何人名、不写具体日期；不超过 ${PURPOSE_MAX} 个字；只输出这一行，不要解释。材料不足以判断时只输出：无`;

/** A 事由 cleaned of what the 用途 must not hold: the travellers' names, a place the trip goes to (赴北京, 北京出差) and
 * days (7月9日); undefined when no 事由 is left. */
export function cleanPurpose(text: string, names: string[] = []): string | undefined {
  const cities = [...new Set([...Object.values(MAINLAND_AIRPORTS), ...ABROAD_CITY_NAMES])].sort((a, b) => b.length - a.length);
  const place = cities.map(city => city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  let value = text.normalize('NFKC').trim();
  for (const name of names.filter(item => item && item.trim().length >= 2)) value = value.split(name.trim()).join('');
  value = value
    .replace(new RegExp(`(?:赴|前往|去|到|在)(?:${place})(?:市|省)?(?:出差)?`, 'g'), '')
    .replace(new RegExp(`^(?:${place})(?:市|省)?(?:出差)?(?=参加|出席|开展|进行)`), '')
    .replace(/\d{4}年\d{1,2}月(?:\d{1,2}日)?|\d{1,2}月\d{1,2}日(?:[至到-]\d{1,2}日)?|\d{1,2}\.\d{1,2}-\d{1,2}\.\d{1,2}/g, '')
    .replace(/^出差[，,]?/, '').replace(/\s{2,}/g, ' ').replace(/^[，,、\s]+|[，,、。\s]+$/g, '').trim();
  return value.length >= 4 && /[\p{L}]/u.test(value) && value.length <= MAX ? value : undefined;
}

/** The model's answer as a 事由, or undefined (none, too long, or naming nothing). */
export function purposeFromReply(reply: string, names: string[] = []): string | undefined {
  const line = reply.normalize('NFKC').split('\n').map(item => item.trim()).find(Boolean) ?? '';
  const value = line.replace(/^(?:事由|出差事由|用途)[:：]\s*/, '').replace(/^[“"《「]+|[”"》」。]+$/g, '').trim();
  if (!value || value === '无' || /无法判断|材料不足/.test(value) || value.length > PURPOSE_MAX + 10) return undefined;
  return cleanPurpose(value, names);
}
