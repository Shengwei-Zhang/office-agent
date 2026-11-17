/** 访问生劳务费: a 薪资系统 发放单 (e.g. “外访生助研”) read into one payment per person. Pure: it gets the PDF's text.
 * The 证件号 column is read past and never kept; only names and 实发金额 leave this module. */

export interface PayoutPerson {
  /** 序号 on the 发放单. */
  index: number;
  name: string;
  /** 人员类型, e.g. 校外人员. */
  kind: string;
  /** 实发金额, yuan with two decimals: what this person is paid. */
  amount: string;
}

export interface PayoutSlip {
  /** 发放单 title, e.g. 外访生助研. */
  title: string;
  /** 单据编号 of the 薪资系统. */
  documentNumber: string;
  /** 经费卡号 printed on it (only a hint: the page chooses the fund). */
  fundingCode: string;
  /** 发放内容, e.g. 访问生暑期劳务费. */
  content: string;
  people: PayoutPerson[];
  /** 实发 total as printed; '' when not read. */
  total: string;
  /** What does not add up: 发放人数 or 实发 total against the rows. */
  warnings: string[];
}

const toCents = (text: string) => Math.round(Number(text.replace(/,/g, '')) * 100);
const yuan = (cents: number) => (cents / 100).toFixed(2);

/** One row: 序号 证件类型 证件号 姓名 人员类型 应发 应扣税 实发 [备注]. */
const ROW = /^\s*(\d{1,4})\s+(\S+)\s+(\S+)\s+([一-龥·]{2,15}|[A-Za-z][A-Za-z .'-]{1,40}?)\s+(\S+?人员|\S+)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})(?:\s|$)/;

export function payoutFromText(text: string): PayoutSlip | undefined {
  const flat = text.replace(/\r/g, '');
  if (!/实发金额/.test(flat) || !/姓名/.test(flat)) return undefined;
  const field = (label: string) => flat.match(new RegExp(`${label}[:：]\\s*([^\\s]+)`))?.[1] ?? '';
  const people: PayoutPerson[] = [];
  for (const line of flat.split('\n')) {
    const match = line.match(ROW);
    if (!match || /合计/.test(line)) continue;
    const index = Number(match[1]);
    if (people.some(person => person.index === index)) continue;
    people.push({ index, name: match[4].trim(), kind: match[5], amount: yuan(toCents(match[8])) });
  }
  if (!people.length) return undefined;
  people.sort((a, b) => a.index - b.index);
  const warnings: string[] = [];
  const count = Number(flat.match(/发放人数[:：]\s*(\d+)/)?.[1]);
  if (count && count !== people.length) warnings.push(`发放单写明 ${count} 人，读出 ${people.length} 人，请核对是否有页面缺失。`);
  const printed = flat.match(/[（(]实发[）)]\s*([\d,]+\.\d{2})/)?.[1];
  const sum = people.reduce((total, person) => total + toCents(person.amount), 0);
  if (printed && toCents(printed) !== sum) warnings.push(`发放单实发合计 ${yuan(toCents(printed))} 元，各人实发之和为 ${yuan(sum)} 元，请核对。`);
  const names = people.map(person => person.name);
  const twice = names.filter((name, index) => names.indexOf(name) !== index);
  if (twice.length) warnings.push(`${[...new Set(twice)].join('、')} 在发放单中出现多次，每次各做一张用款申请单，请核对。`);
  const content = flat.match(/发放内容[:：]\s*(.+?)(?:\s+第\s*\d+\s*页|\n|$)/)?.[1]?.trim() ?? '';
  const title = flat.split('\n').map(line => line.trim()).find(Boolean) ?? '';
  return { title: title.length <= 30 ? title : '', documentNumber: field('单据编号'), fundingCode: field('经费卡号'), content,
    people, total: printed ? yuan(toCents(printed)) : yuan(sum), warnings };
}
