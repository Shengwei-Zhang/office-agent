/** 飞书报销申请 (境内差旅单): what an applicant hands in through the Feishu bot — 票据, 报销事由, 出差人 and 收款人 —
 * kept on this machine until the reviewer picks the 经费 and lets it go to OA (application/review-service.ts).
 * Pure functions only: the 票据 → travellers and legs, what is still missing, and the 差旅单 input once the 经费 is known. */
import { createHash } from 'node:crypto';
import type { Itinerary, ItineraryItem, ItineraryLeg } from './itinerary';
import { validateTravelInput, type TravelLeg } from '../automation/travel/fill';
import { CTRIP_ORDER, PREPAID_ORDER, TRAVELLER_KINDS, type TravellerKind } from '../automation/travel/search';

export const REQUEST_STATUSES = {
  draft: '填写中', pending: '待审核', returned: '已退回', processing: '办理中', saved: '已保存（未提交）',
  submitted: '已提交', needs_review: '需在 OA 核对', failed: '办理失败', cancelled: '已撤销',
} as const;
export type RequestStatus = keyof typeof REQUEST_STATUSES;
/** The applicant may still change these; the others belong to the reviewer or are over. */
export const EDITABLE: ReadonlySet<RequestStatus> = new Set(['draft', 'returned', 'failed']);
/** 票据 that OA's 票夹 takes (every 全电发票, the rail e-ticket included); the rest is read for the legs only. */
export const INVOICE_TYPES: ReadonlySet<ItineraryItem['type']> = new Set(['train', 'hotel_invoice', 'meeting_invoice', 'flight_invoice', 'other_invoice']);
export const MAX_FILES = 30;
export const MAX_INVOICES = 10;

export interface RequestPerson { name: string; code: string }
export interface RequestTraveller extends RequestPerson { kind: TravellerKind }
/** 收款人: 个人银行卡 of the 学号/工号 (OA pays to the card the school has on record); amount in yuan, at most one left blank. */
export interface RequestPayee extends RequestPerson { amount?: string }
export interface RequestFile {
  /** Stored as files/<stored> under the request's folder. */
  stored: string;
  name: string;
  sha256: string;
  size: number;
  items: ItineraryItem[];
}
export interface ReviewDecision {
  fundingKind: 'authorized' | 'responsible';
  fundingCode: string;
  fundingName: string;
  budgetName: string;
  action: 'save' | 'submit';
  decidedAt: string;
}
export interface TravelRequest {
  id: string;
  /** The Feishu user (open_id as the bot sees it) and the name they gave. */
  applicant: { id: string; name: string };
  status: RequestStatus;
  createdAt: string;
  updatedAt: string;
  reason: string;
  explain: string;
  travellers: RequestTraveller[];
  payees: RequestPayee[];
  /** 预付借款单 号 the applicant knows of (e.g. a 会议注册费 the school paid in advance). */
  prepaidOrders: string[];
  files: RequestFile[];
  /** Set when submitted for review: what the review card showed, so a card of an older version does nothing. */
  fingerprint?: string;
  /** The Feishu message id of its review card. */
  reviewCard?: string;
  returnReason?: string;
  review?: ReviewDecision;
  documentNumber?: string;
  /** 报销单查询 status in OA (提交, 已完成 …) and when it was read. */
  oaStatus?: { status: string; amount: string; at: string };
  error?: string;
  history: Array<{ at: string; message: string }>;
}

const NAME = /^[一-龥·A-Za-z][一-龥·A-Za-z .-]{0,29}$/;
const CODE = /^[A-Za-z0-9]{2,32}$/;
const MONEY = /^(0|[1-9]\d{0,8})(\.\d{1,2})?$/;
export const APPLICANT_ID = /^[\w:.-]{1,80}$/;

export class RequestInputError extends Error {}

const text = (value: unknown, max: number, label: string): string => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/.test(value)) throw new RequestInputError(`${label}无效（最多 ${max} 字）。`);
  return value.trim();
};
const list = (value: unknown, max: number, label: string): unknown[] => {
  if (!Array.isArray(value) || value.length > max) throw new RequestInputError(`${label}须是不超过 ${max} 项的列表。`);
  return value;
};
const object = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RequestInputError(`${label}格式无效。`);
  return value as Record<string, unknown>;
};
function person(value: unknown, label: string): RequestPerson {
  const item = object(value, label);
  const name = text(item.name, 30, `${label}姓名`), code = text(item.code, 32, `${label}学号/工号`);
  if (!NAME.test(name)) throw new RequestInputError(`${label}姓名无效。`);
  if (!CODE.test(code)) throw new RequestInputError(`${label}“${name}”的学号/工号无效（2–32 位字母或数字）。`);
  return { name, code };
}

/** The fields an applicant may change, checked; anything left out stays as it was. */
export function requestPatch(body: unknown): Partial<Pick<TravelRequest, 'reason' | 'explain' | 'travellers' | 'payees' | 'prepaidOrders'>> {
  const data = object(body, '申请内容');
  const patch: ReturnType<typeof requestPatch> = {};
  if (data.reason !== undefined) patch.reason = text(data.reason, 200, '报销事由');
  if (data.explain !== undefined) patch.explain = text(data.explain, 200, '情况说明');
  if (data.travellers !== undefined) {
    patch.travellers = list(data.travellers, 20, '出差人').map(value => {
      const kind = object(value, '出差人').kind;
      if (kind !== 'staff' && kind !== 'student') throw new RequestInputError('出差人类别须是 staff（教工）或 student（学生）。');
      return { ...person(value, '出差人'), kind };
    });
    if (new Set(patch.travellers.map(item => item.code)).size !== patch.travellers.length) throw new RequestInputError('同一出差人填写了两次。');
  }
  if (data.payees !== undefined) {
    patch.payees = list(data.payees, 10, '收款人').map(value => {
      const amount = text(object(value, '收款人').amount, 12, '收款金额');
      if (amount && (!MONEY.test(amount) || Number(amount) <= 0)) throw new RequestInputError(`收款金额“${amount}”无效。`);
      return { ...person(value, '收款人'), ...(amount ? { amount } : {}) };
    });
    if (new Set(patch.payees.map(item => item.code)).size !== patch.payees.length) throw new RequestInputError('同一收款人填写了两次。');
    if (patch.payees.filter(item => !item.amount).length > 1) throw new RequestInputError('最多一位收款人不写金额（取剩余金额）。');
  }
  if (data.prepaidOrders !== undefined) {
    patch.prepaidOrders = list(data.prepaidOrders, 20, '预付借款单号').map(value => {
      const order = text(value, 40, '预付借款单号');
      if (!PREPAID_ORDER.test(order)) throw new RequestInputError(`预付借款单号“${order}”无效。`);
      return order;
    });
  }
  return patch;
}

/** Every 票据 item, then the trip as the page would build it. */
export const requestItems = (request: TravelRequest): ItineraryItem[] => request.files.flatMap(file => file.items);

export interface AssembledTraveller extends RequestTraveller { legs: Array<ItineraryLeg> }
export interface Assembly {
  travellers: AssembledTraveller[];
  /** Said to applicant and reviewer; nothing here stops the request. */
  warnings: string[];
}

/** The 票据's groups of legs put to the travellers the applicant named: a group whose passenger is a traveller's name goes to
 * that traveller; with one traveller everything is theirs; any other group (flights read without a name, a ticket in pinyin)
 * goes to the first traveller, with a note. Legs of one traveller are kept in time order. */
export function assembleTravellers(request: TravelRequest, itinerary: Itinerary | null): Assembly {
  const warnings = [...(itinerary?.warnings ?? [])];
  const travellers: AssembledTraveller[] = request.travellers.map(item => ({ ...item, legs: [] }));
  if (!itinerary || !travellers.length) return { travellers, warnings };
  for (const group of itinerary.groups) {
    const named = travellers.find(item => group.passenger && item.name === group.passenger.trim());
    const target = named ?? travellers[0];
    if (!named && travellers.length > 1) {
      warnings.push(`${group.passenger ? `乘车/乘机人“${group.passenger}”` : '未注明乘机人的机票'}的 ${group.legs.length} 段行程已归到第一位出差人 ${target.name}，请核对。`);
    }
    target.legs.push(...group.legs);
  }
  for (const item of travellers) item.legs.sort((a, b) => `${a.startDate}${a.source}`.localeCompare(`${b.startDate}${b.source}`));
  return { travellers, warnings };
}

const toCents = (value: string | undefined) => (value && value.trim() ? Math.round(Number(value.replace(/,/g, '')) * 100) : 0);
export const yuanText = (centsValue: number) => (centsValue / 100).toFixed(2);
/** A stand-in traveller for adding up legs nobody is named for yet. */
const ZERO: RequestTraveller = { name: '', code: '', kind: 'staff' };

/** What the 票据 add up to, without the subsidies (OA computes those from each traveller's daily rate). */
export function ticketTotal(assembly: Assembly): number {
  return assembly.travellers.reduce((sum, item) => sum + item.legs.reduce((acc, leg) =>
    acc + toCents(leg.trafficExpense) + toCents(leg.hotelExpense) + toCents(leg.meetingAmount) + toCents(leg.otherAmount), 0), 0);
}

/** The 票据 that go to OA's 票夹 (each PDF may hold several invoices, split when the form is filled). */
export const invoiceFiles = (request: TravelRequest) => request.files.filter(file => /\.pdf$/i.test(file.name)
  && file.items.some(item => INVOICE_TYPES.has(item.type)));

const toLeg = (leg: ItineraryLeg): TravelLeg => ({
  startDate: leg.startDate, startAddress: leg.startAddress, arriveDate: leg.arriveDate, arriveAddress: leg.arriveAddress,
  vehicle: leg.vehicle, trafficExpense: leg.trafficExpense, travelDays: leg.travelDays,
  ...(leg.hotelExpense ? { hotelExpense: leg.hotelExpense } : {}), ...(leg.meetingAmount ? { meetingAmount: leg.meetingAmount } : {}),
  ...(leg.otherAmount ? { otherAmount: leg.otherAmount } : {}),
});

/** What still stops the request from going to review, in the applicant's words. */
export function requestProblems(request: TravelRequest, assembly: Assembly): string[] {
  const problems: string[] = [];
  if (!request.files.length) problems.push('还没有票据：请上传火车票、机票订单/行程单、住宿发票、会议通知等。');
  else if (!assembly.travellers.some(item => item.legs.length) && request.travellers.length) problems.push('票据中没有读出行程（火车票或机票），请补充车票、机票订单或行程单。');
  if (!request.reason) problems.push('缺少报销事由（如“参加 ICML 2026 会议”）。');
  if (!request.travellers.length) problems.push('缺少出差人：每人需要姓名、学号/工号、教工或学生。');
  if (!request.payees.length) problems.push('缺少收款人：每人需要姓名和学号/工号（打到学校登记的个人银行卡），多位收款人时写明各自金额。');
  if (invoiceFiles(request).length > MAX_INVOICES) problems.push(`发票超过 ${MAX_INVOICES} 个文件，请合并或分两次报销。`);
  const unknown = request.files.filter(file => file.items.every(item => item.type === 'unknown'));
  if (unknown.length) problems.push(`${unknown.map(file => `“${file.name}”`).join('、')} 没有识别出内容，请换成清晰的 PDF 或删除。`);
  if (problems.length) return problems;
  // The rules the 差旅单 checks itself (dates, 差旅天数), with stand-ins for what the reviewer still picks.
  try {
    validateTravelInput({ fundingCode: 'X', lines: [{ budgetName: 'X', purpose: request.reason }], attachmentCount: 0, reason: request.reason,
      explain: request.explain, payees: request.payees.map(item => ({ kind: 'card', code: item.code, amount: item.amount })),
      travellers: assembly.travellers.map(item => ({ kind: item.kind, code: item.code, name: item.name,
        legs: item.legs.map(leg => ({ ...toLeg(leg), trafficExpense: leg.trafficExpense || '0' })) })),
      prepaidOrders: request.prepaidOrders });
  } catch (error) {
    problems.push(error instanceof Error ? error.message : '差旅单内容不符合 OA 规则。');
  }
  return problems;
}

/** A digest of everything the reviewer approves: a review card made before a change does nothing after it. */
export function requestFingerprint(request: TravelRequest): string {
  const content = { reason: request.reason, explain: request.explain, travellers: request.travellers, payees: request.payees,
    prepaidOrders: request.prepaidOrders, files: request.files.map(file => file.sha256) };
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16);
}

export interface CtripLoan { order: string; outstanding: string }
export interface InputChoice extends Omit<ReviewDecision, 'decidedAt' | 'fundingName'> {
  /** The fund's open 携程借款单 and 预付借款单, as OA lists them. */
  ctripLoans: CtripLoan[];
  prepaidLoans: CtripLoan[];
  invoiceCount: number;
}
export interface BuiltInput {
  /** The body of POST /api/oa/travel's `input` (travel-api.ts travelInput checks it again). */
  input: Record<string, unknown>;
  ctripOrders: string[];
  /** Things the reviewer should know before letting it go; none of them stops it. */
  notes: string[];
  /** Things that stop it: the request cannot be filled as it is. */
  blockers: string[];
}

/** The 差旅单 input for the reviewer's 经费 and 预算科目: the 票据's 携程 orders found among the fund's 携程借款单 are written
 * off (a flight whose fare was not read takes its loan's 未清余额), the applicant's 预付借款单 must be the fund's too, and the
 * 附件张数 is the invoices plus the loans. One 经费明细 line takes the whole trip. */
export function buildTravelInput(request: TravelRequest, itinerary: Itinerary | null, choice: InputChoice): BuiltInput {
  const assembly = assembleTravellers(request, itinerary);
  const notes: string[] = [], blockers: string[] = [];
  const loans = new Map(choice.ctripLoans.map(loan => [loan.order, loan]));
  const wanted = (itinerary?.ctripOrders ?? []).filter(order => CTRIP_ORDER.test(order));
  const ctripOrders = wanted.filter(order => loans.has(order));
  const missing = wanted.filter(order => !loans.has(order));
  if (missing.length) notes.push(`携程订单 ${missing.join('、')} 不在所选经费的携程借款单中，未冲账；如果这些是学校统一支付的，请换经费或退回。`);
  const fareTaken = new Set<string>();
  const travellers = assembly.travellers.map(traveller => ({
    kind: traveller.kind, code: traveller.code, name: traveller.name,
    legs: traveller.legs.map(leg => {
      const out = toLeg(leg);
      if (!out.trafficExpense && leg.fareOrder) {
        const loan = loans.get(leg.fareOrder);
        if (loan && !fareTaken.has(leg.fareOrder)) { out.trafficExpense = loan.outstanding; fareTaken.add(leg.fareOrder); }
        else if (loan) out.trafficExpense = '0';
        else blockers.push(`${leg.startDate} ${leg.startAddress}→${leg.arriveAddress} 的机票金额没有读出，所选经费中也没有携程订单 ${leg.fareOrder} 的借款单。`);
      }
      if (leg.changeFee) notes.push(`携程订单 ${leg.order ?? ''} 有退改签费用 ${leg.changeFee} 元，未计入行程；需要报销时请在网页版办理。`);
      return out;
    }),
  }));
  const prepaid = new Set(choice.prepaidLoans.map(loan => loan.order));
  const lost = request.prepaidOrders.filter(order => !prepaid.has(order));
  if (lost.length) blockers.push(`预付借款单 ${lost.join('、')} 不在所选经费的未清借款中。`);
  const input = {
    fundingKind: choice.fundingKind, fundingCode: choice.fundingCode,
    lines: [{ budgetName: choice.budgetName, purpose: request.reason }],
    attachmentCount: choice.invoiceCount + ctripOrders.length + request.prepaidOrders.length,
    reason: request.reason, explain: request.explain,
    travellers,
    ctripOrders,
    prepaidOrders: request.prepaidOrders,
    payees: request.payees.map(item => ({ kind: 'card', code: item.code, ...(item.amount ? { amount: item.amount } : {}) })),
  };
  const written = ctripOrders.reduce((sum, order) => sum + toCents(loans.get(order)!.outstanding), 0)
    + request.prepaidOrders.reduce((sum, order) => sum + toCents(choice.prepaidLoans.find(loan => loan.order === order)?.outstanding), 0);
  if (written) notes.push(`冲借款合计 ${yuanText(written)} 元，其余由收款人收款。`);
  return { input, ctripOrders, notes, blockers };
}

/** The request as a few lines of Chinese: the applicant's bot and the review card both show it. */
export function requestSummary(request: TravelRequest, itinerary: Itinerary | null): string {
  const assembly = assembleTravellers(request, itinerary);
  const lines = [`申请 ${request.id}（${REQUEST_STATUSES[request.status]}）申请人：${request.applicant.name}`];
  lines.push(`报销事由：${request.reason || '（未填写）'}`);
  if (request.explain) lines.push(`情况说明：${request.explain}`);
  const legLine = (leg: ItineraryLeg) => {
    const amounts = [leg.trafficExpense ? `交通 ${leg.trafficExpense}` : '交通费待定（按携程借款单）', leg.hotelExpense && `住宿 ${leg.hotelExpense}`,
      leg.meetingAmount && `会务 ${leg.meetingAmount}`, leg.otherAmount && `其他 ${leg.otherAmount}`].filter(Boolean).join('，');
    return `  · ${leg.startDate}${leg.arriveDate !== leg.startDate ? `～${leg.arriveDate}` : ''} ${leg.startAddress}→${leg.arriveAddress}`
      + ` ${leg.vehicle === 'aircraft' ? '飞机' : '火车'}，${leg.travelDays} 天，${amounts}`;
  };
  if (!assembly.travellers.length) {
    lines.push('出差人：（未填写）');
    // The legs read so far, by the passenger the tickets name: what to ask the applicant about.
    for (const group of itinerary?.groups ?? []) {
      lines.push(`票据读出的行程（${group.passenger ? `乘车/乘机人 ${group.passenger}` : '未注明乘机人'}）：`, ...group.legs.map(legLine));
    }
  }
  for (const traveller of assembly.travellers) {
    lines.push(`出差人：${traveller.name}（${TRAVELLER_KINDS[traveller.kind]} ${traveller.code}）${traveller.legs.length ? '' : '，没有行程'}`);
    lines.push(...traveller.legs.map(legLine));
  }
  const total = ticketTotal(assembly) || ticketTotal({ travellers: (itinerary?.groups ?? []).map(group => ({ ...request.travellers[0] ?? ZERO, legs: group.legs })), warnings: [] });
  if (total) lines.push(`票据合计 ${yuanText(total)} 元（不含出差补贴，补贴由 OA 按每日标准计算）`);
  lines.push(`收款人：${request.payees.length ? request.payees.map(item => `${item.name}（${item.code}）${item.amount ? ` ${item.amount} 元` : ' 剩余金额'}`).join('、') : '（未填写）'}`);
  if (request.prepaidOrders.length) lines.push(`预付借款单：${request.prepaidOrders.join('、')}`);
  if (itinerary?.ctripOrders.length) lines.push(`携程订单：${itinerary.ctripOrders.join('、')}（按所选经费的携程借款单冲账）`);
  const invoices = invoiceFiles(request);
  lines.push(`票据 ${request.files.length} 个，其中发票 ${invoices.length} 个：${request.files.map(file => file.name).join('、') || '无'}`);
  if (request.documentNumber) lines.push(`OA 单号：${request.documentNumber}${request.oaStatus ? `，OA 状态“${request.oaStatus.status}”` : ''}`);
  if (request.status === 'returned' && request.returnReason) lines.push(`退回原因：${request.returnReason}`);
  if (request.error && (request.status === 'failed' || request.status === 'needs_review')) lines.push(`办理结果：${request.error}`);
  if (assembly.warnings.length) lines.push(...assembly.warnings.map(warning => `提示：${warning}`));
  return lines.join('\n');
}

/** What a 票据 file was read as, one line each, for the applicant. */
export function fileSummary(file: RequestFile): string {
  const kinds: Record<ItineraryItem['type'], string> = { train: '火车票', flight: '机票', flight_other: '携程退改/订单页', hotel: '住宿单据',
    hotel_invoice: '住宿发票', meeting_invoice: '会议注册费发票', flight_invoice: '机票行程单发票', other_invoice: '其他发票',
    document: '通知/文件', unknown: '未识别' };
  const counts = new Map<string, number>();
  for (const item of file.items) counts.set(kinds[item.type], (counts.get(kinds[item.type]) ?? 0) + 1);
  const unknown = file.items.find((item): item is Extract<ItineraryItem, { type: 'unknown' }> => item.type === 'unknown');
  return `${file.name}：${[...counts].map(([kind, n]) => (n > 1 ? `${kind} ${n} 张` : kind)).join('、') || '未识别'}${unknown ? `（${unknown.reason}）` : ''}`;
}
