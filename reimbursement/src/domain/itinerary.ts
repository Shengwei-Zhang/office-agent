/** 行程附件 → 境内差旅单 legs. Attachments are parsed in memory and never stored; this module is
 * pure: it reads what infrastructure/itinerary-files extracted (text rows, embedded XML) and
 * assembles legs in the shape of the page's traveller table. Amounts are yuan strings, 2 decimals. */

import { ABROAD_AIRPORTS, ABROAD_CITY_NAMES, MAINLAND_AIRPORTS } from './airports';
import { splitTrips } from './trips';

/** A 携程 document's 出差原因 (purpose.ts tripReason), kept on its items for the page's 用途; not part of the legs. */
type Reasoned = { tripReason?: string };

export type ItineraryItem =
  | { type: 'train'; file: string; passenger: string; number: string; date: string; time: string; from: string; to: string;
    fromStation: string; toStation: string; fare: string; seat: string; invoiceNumber: string; refund: boolean;
    /** 开票日期 (DateOfIssue) YYYY-MM-DD; empty when the XML leaves it out. */
    issued?: string }
  | { type: 'flight'; file: string; order: string; number: string; date: string; time: string; arriveDate: string; arriveTime: string;
    /** fromCode/toCode: the airport code of an order page (PVG), or the airport's name on a 机票出行单 (虹桥机场). */
    from: string; to: string; fromCode: string; toCode: string; total: string;
    /** A 机票出行单 after 改签: `total` is only the 改签 cost (手续费 + 差价), the ticket was paid with the order. */
    rebooked?: boolean;
    /** The one passenger's Chinese name, from a 商旅 订单确认单 / Order Information (a 出行单 prints it in pinyin). */
    passenger?: string;
    /** `total` is the order's own amount (订单确认单, Order Information, the order page: what the 携程借款单 holds), not a
     * 出行单's 总额, which leaves out the service fee. */
    orderAmount?: boolean;
    /** Leaves or reaches an airport outside the mainland (港澳台 included): not a leg of a 境内差旅单 (abroadFlight). */
    abroad?: boolean } & Reasoned
  | { type: 'flight_other'; file: string; order: string; total: string;
    /** A 商旅 Order Information that settles only a 改签 or 退票 (差价, 手续费): `total` is a charge on top of the order's
     * ticket, which reaches the trip only as a rebooked flight's 改签 cost. Without it, a page of the order that gave no leg.
     * Neither is put on a leg by itself: without a flight document of the order there is nothing to match it to. */
    change?: '改签' | '退票' } & Reasoned
  | { type: 'hotel'; file: string; guest: string; arrival: string; departure: string; nights: number; amount: string;
    /** Folios print DD/MM or MM/DD; when both read as dates, the trip decides (see buildItinerary). */
    alternatives?: Array<{ arrival: string; departure: string }>;
    /** A 携程 hotel 订单确认单: its 订单号 (the 携程借款单's), the hotel, and whether the room was paid in advance by the
     * school (公司支付 / 预付): then `amount` is 住宿费 in itself, written off against the loan, and no folio or hotel invoice is due. */
    order?: string; hotelName?: string; prepaid?: boolean } & Reasoned
  /** 全电发票: 住宿 and 会议/注册费 fill their columns; 机票行程单 is paid with the flight (its order total);
   * any other (taxi, 退票费 …) goes to 其他. All of them go to OA's 票夹 with the form. */
  | { type: 'hotel_invoice' | 'meeting_invoice' | 'flight_invoice' | 'other_invoice'; file: string; amount: string; seller: string; date: string }
  /** excerpt: the notice's opening, contact details taken out (purpose.ts redactForModel), for the model the page may ask. */
  | { type: 'document'; file: string; title: string; excerpt?: string;
    /** The event it names (purpose.ts meetingName), when it names one: the page's 事由 candidate. */
    meeting?: string }
  | { type: 'unknown'; file: string; reason: string };

export interface CtripDocument {
  order: string;
  kind: 'flight' | 'hotel' | 'change';
  /** What the documents give for the order (yuan, two decimals); '' when a part of it was not read. */
  amount: string;
  /** A flight order: its ticket ('' when not read) and its 改签/退票 fee ('' when none), as the documents give them. */
  ticket?: string;
  changeFee?: string;
  hasLeg: boolean;
  rebooked?: boolean;
  change?: '改签' | '退票';
  files: string[];
}

export interface ItineraryLeg {
  startDate: string; startAddress: string; arriveDate: string; arriveAddress: string;
  vehicle: 'aircraft' | 'train'; trafficExpense: string; travelDays: number;
  hotelExpense: string; meetingAmount: string; otherAmount: string;
  /** Where the leg came from, e.g. "G252 长沙南→上海虹桥 一等座（火车票.pdf）". */
  source: string;
  /** A rebooked flight whose ticket price was not read: 交通费 is left blank for the page to fill from this 携程 order's loan. */
  fareOrder?: string;
  /** The 携程 order of a flight leg (for the page's 携程订单核对). */
  order?: string;
  /** The part of otherAmount that is this order's 改签/退票 fee (on the order's first leg). The page replaces it, and the
   * 交通费, with the amounts of the order's 携程借款单 once they are listed. */
  changeFee?: string;
  /** A rail leg's 座位等级 as the ticket prints it (二等座, 一等座, 商务座 …): the page checks it against the fund. */
  seat?: string;
  /** On the leg holding 住宿费: the nights of the stays read (水单, 携程酒店订单), for the lodging standard. */
  nights?: number;
}
export interface ItineraryGroup {
  /** From the rail ticket; null for flights, which carry no readable passenger name. */
  passenger: string | null;
  legs: ItineraryLeg[];
}
export interface Itinerary {
  groups: ItineraryGroup[];
  /** 携程 order numbers of the flights: the same numbers as 携程借款单 订单号. */
  ctripOrders: string[];
  /** 携程 退票/改签 pages: no leg; the amount goes to 其他 on the first leg and their 携程借款单 may be written off
   * (matched by 订单号 and amount on the page). */
  ctripChanges: Array<{ order: string; total: string; file: string; change?: '改签' | '退票' }>;
  /** Every 携程 order the 票据 name, for the page to compare with the fund's 携程借款单 (the loan's 单号 is the order number):
   * flight orders with their legs' 交通费 ('' when a leg's fare is left for the loan), hotels paid in advance, and 退改
   * documents whose order has no flight (hasLeg false: nothing to match them to). */
  ctripDocuments: CtripDocument[];
  /** Suggested 报销事由 from a meeting notice or schedule. */
  reason?: string;
  /** Folio dates as read against the trip (a DD/MM vs MM/DD folio is settled here). */
  hotels: Array<{ file: string; arrival: string; departure: string; nights: number }>;
  warnings: string[];
}

/** Mainland airports and their cities (airports.ts); 港澳台 and abroad are ABROAD_AIRPORTS. */
export const AIRPORT_CITIES = MAINLAND_AIRPORTS;
export { ABROAD_AIRPORTS };

/** A flight that leaves or reaches an airport outside the mainland, by its code or (a 出行单 prints cities) its city. */
export function abroadFlight(flight: { from: string; to: string; fromCode: string; toCode: string }): boolean {
  const code = (value: string) => !Object.hasOwn(MAINLAND_AIRPORTS, value) && Object.hasOwn(ABROAD_AIRPORTS, value);
  const city = (value: string) => [...ABROAD_CITY_NAMES].some(name => value.trim().startsWith(name));
  return code(flight.fromCode) || code(flight.toCode) || city(flight.from) || city(flight.to);
}

const money = (value: number) => value.toFixed(2);
const cents = (value: string) => Math.round(Number(value) * 100);
const pad = (value: number | string) => String(value).padStart(2, '0');
const validDate = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const legOrder = (item: { date: string; time: string }) => `${item.date} ${item.time.padStart(5, '0')}`;
/** One flight of one 携程 order, however many documents name it: the order number is unique, and within it a flight is its
 * route and day — not its 航班号, which OCR may misread on one copy (that must not make a second leg). */
const flightKey = (flight: { order: string; from: string; to: string; date: string }) => `${flight.order}|${flight.from}|${flight.to}|${flight.date}`;

/** 长沙南 → 长沙, 上海虹桥 → 上海, 南京南 → 南京; 济南 stays (one character would be left). */
export function stationCity(station: string): string {
  const name = station.trim().replace(/站$/, '');
  const stripped = name.replace(/(虹桥|南|北|东|西)$/, '');
  return stripped.length >= 2 ? stripped : name;
}

/** The 铁路电子客票 XBRL a 全电发票 PDF embeds (rai_issuer_*.xml). */
export function trainFromXml(xml: string, file: string): ItineraryItem | undefined {
  const value = (tag: string) => xml.match(new RegExp(`<rai:${tag}\\b[^>]*>([^<]*)</rai:${tag}>`))?.[1]?.trim() ?? '';
  if (!/铁路电子客票/.test(value('TypeOfVoucher'))) return undefined;
  const fare = value('Fare'), date = value('TravelDate');
  if (!/^\d+(\.\d{1,2})?$/.test(fare) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const refunded = value('AmountRefunded');
  return { type: 'train', file, passenger: value('Name'), number: value('TrainNumber'), date, time: value('DepartureTime'),
    fromStation: value('DepartureStation'), toStation: value('DestinationStation'),
    from: stationCity(value('DepartureStation')), to: stationCity(value('DestinationStation')),
    fare: money(Number(fare)), seat: value('SeatLevel'), invoiceNumber: value('ElectronicInvoiceRailwayETicketNumber'),
    refund: value('TypeOfBusiness') === '退' || (refunded !== '' && Number(refunded) > 0),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(value('DateOfIssue')) ? { issued: value('DateOfIssue') } : {}) };
}

/** The first item of flightsFromRows: a one-flight order page, or what stands for a page read without a flight. */
export function flightFromRows(rows: string[], file: string): ItineraryItem | undefined {
  return flightsFromRows(rows, file)?.[0];
}

/** A 携程 flight order page, from its text rows (see readInvoicePdf). The first "¥… x1" line is the
 * ticket + airport fee + fuel subtotal; what follows is each charge, so 总支付 = the sum after it
 * (it equals the 携程借款单 amount: 1233, 1383 and 882 checked 2026-10-22). A page of several flights (a round trip,
 * or two legs as on 2026-07-09/10 SHA→GMP, ICN→PVG) gives one item each, in order; the order's 总支付 is on the first. */
export function flightsFromRows(rows: string[], file: string): ItineraryItem[] | undefined {
  const text = rows.join('\n');
  const order = text.match(/(?:^|\D)(1\d{15})(?!\d)/m)?.[1];
  if (!order || !/ctrip/i.test(text)) return undefined;
  const items = [...text.matchAll(/¥(\d+(?:\.\d{1,2})?)\s*x(\d+)/g)];
  if (items.length < 2 || items.some(item => item[2] !== '1')) return [{ type: 'flight_other', file, order, total: '' }];
  const total = money(items.slice(1).reduce((sum, item) => sum + Number(item[1]), 0));
  // A refunded order page (退票): its order line shows what was paid and the line after it what came back
  // (“- :1132… ¥912” / “¥849”); the difference is the 退票费, the 携程借款单's 未还. No leg comes from it.
  const at = rows.findIndex(row => row.includes(order));
  const paidBack = rows[at]?.match(/[¥￥]\s*(\d+(?:\.\d{1,2})?)\s*$/)?.[1], refunded = rows[at + 1]?.trim().match(/^[¥￥]\s*(\d+(?:\.\d{1,2})?)$/)?.[1];
  if (paidBack && refunded && Number(refunded) < Number(paidBack)) {
    return [{ type: 'flight_other', file, order, total: money(Number(paidBack) - Number(refunded)), change: '退票' }];
  }
  const booked = text.match(/(20\d\d) (\d{1,2}) (\d{1,2}) \d{1,2}:\d{2}:\d{2}/);
  const ends = rows.flatMap(row => {
    const match = row.trim().match(/^(\d{1,2}) (\d{1,2}) (\d{1,2}:\d{2}) ([A-Z]{3})\b/);
    return match ? [{ month: Number(match[1]), day: Number(match[2]), time: match[3], code: match[4] }] : [];
  });
  // Each flight: its departure, its number (after its duration, “2h5m” or a whole “2h”; airline codes may start with a
  // digit, 9C 春秋), its arrival.
  const numbers = rows.flatMap(row => { const found = row.match(/\d+h(?:\d+m)?\s+([A-Z0-9][A-Z0-9]\d{3,4})\b/)?.[1]; return found ? [found] : []; });
  // A refund or a page without both ends of each flight gives no leg.
  const none: ItineraryItem[] = [{ type: 'flight_other', file, order, total }];
  if (!booked || !ends.length || ends.length % 2 || numbers.length !== ends.length / 2) return none;
  const year = (month: number) => Number(booked[1]) + (month < Number(booked[2]) - 6 ? 1 : 0);
  if (ends.some(end => !validDate(year(end.month), end.month, end.day))) return none;
  return numbers.map((number, index) => {
    const out = ends[index * 2], back = ends[index * 2 + 1];
    return { type: 'flight', file, order, number, date: iso(year(out.month), out.month, out.day), time: out.time,
      arriveDate: iso(year(back.month), back.month, back.day), arriveTime: back.time, fromCode: out.code, toCode: back.code,
      from: AIRPORT_CITIES[out.code] ?? ABROAD_AIRPORTS[out.code] ?? out.code, to: AIRPORT_CITIES[back.code] ?? ABROAD_AIRPORTS[back.code] ?? back.code,
      total: index ? '' : total, ...(total && !index ? { orderAmount: true } : {}) };
  });
}

/** A 携程 机票出行单 (Flight Itinerary): Chinese then English, one block per flight:
 *   航班号 / MU5618 / 到达信息 / 虹桥机场-上海/2026年8月23日22:45 /T2 / 出发信息 / 太平机场-哈尔滨/2026年8月23日19:25 /T2
 * with 订单号：1990000000000038, 总额 ¥…, and 改签日期 when it was rebooked (then 总额 is the 改签 cost only). */
export function flightItineraryFromText(text: string, file: string): ItineraryItem[] | undefined {
  // The English half repeats the Chinese one: only the Chinese is read.
  const english = text.search(/^\s*(?:Total|Flight [Ii]tinerary|Booking (?:details|No\.|number)|Fee Details)\b/m);
  const chinese = english >= 0 ? text.slice(0, english) : text;
  if (!/机票出行单/.test(chinese)) return undefined;
  const order = chinese.match(/订单号[:：]\s*(1\d{15})(?!\d)/)?.[1];
  if (!order) return undefined;
  const place = /([^\n/]*?)-([^\n/-]+)\/(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}:\d{2})/;
  const ends = (label: string) => [...chinese.matchAll(new RegExp(`${label}\\s*${place.source}`, 'g'))].map(match => ({
    airport: match[1].trim(), city: match[2].trim(), year: Number(match[3]), month: Number(match[4]), day: Number(match[5]), time: match[6].padStart(5, '0') }));
  const departures = ends('出发信息'), arrivals = ends('到达信息');
  // 航班号 MU5618, or the number on a line of its own before “日期 … 航班号”; never the 实际承运 one.
  const numbers = [...chinese.matchAll(/(?:航班号\s*([A-Z0-9][A-Z0-9]\d{3,4})\b|^\s*([A-Z0-9][A-Z0-9]\d{3,4})\s*$)/gm)]
    .filter(match => !/实际承运[^\n]*$/.test(chinese.slice(0, match.index))).map(match => match[1] ?? match[2]);
  if (!departures.length || departures.length !== arrivals.length || numbers.length !== departures.length) return undefined;
  if ([...departures, ...arrivals].some(end => !validDate(end.year, end.month, end.day) || !end.city)) return undefined;
  const total = chinese.match(/总额\s*[¥￥]\s*([\d,]+(?:\.\d{1,2})?)/)?.[1];
  const rebooked = /改签日期/.test(chinese);
  const flights = departures.map((out, index) => {
    const back = arrivals[index];
    return { type: 'flight' as const, file, order, number: numbers[index], date: iso(out.year, out.month, out.day), time: out.time,
      arriveDate: iso(back.year, back.month, back.day), arriveTime: back.time, from: out.city, to: back.city,
      fromCode: out.airport || out.city, toCode: back.airport || back.city, total: '', ...(rebooked ? { rebooked: true } : {}) };
  }).sort((a, b) => legOrder(a).localeCompare(legOrder(b)));
  // The order's amount once, on its first flight in time.
  if (total) flights[0].total = money(Number(total.replace(/,/g, '')));
  return flights;
}

/** A 携程商旅 订单确认单: 订单号, 订单金额 (paid from the company account, what the 携程借款单 holds), and per 旅程 the
 * route, 日期 HH:MM, 航班号, 起飞/到达时间 with the airports. The amount goes on the first flight. */
export function flightConfirmationFromText(text: string, file: string): ItineraryItem[] | undefined {
  if (!/订单确认单/.test(text)) return undefined;
  const order = text.match(/订单号\s*(1\d{15})(?!\d)/)?.[1];
  const amount = text.match(/订单金额[:：]\s*[¥￥]\s*([\d,]+(?:\.\d{1,2})?)/)?.[1];
  if (!order) return undefined;
  const blocks = text.split(/旅程\s*\d+\s+/).slice(1);
  const flights = blocks.flatMap(block => {
    const route = block.match(/^([^\s-]+)\s*-\s*([^\s\n]+)/);
    const when = block.match(/日期\s*(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}:\d{2})/);
    const number = block.match(/航班号\s*([A-Z0-9][A-Z0-9]\d{3,4})\b/)?.[1];
    const out = block.match(/起飞时间\s*(\d{1,2}:\d{2})[^\n]*?\)\s*([^\s\n]+机场)/);
    const back = block.match(/到达时间\s*(\d{1,2}:\d{2})[^\n]*?\)\s*([^\s\n]+机场)/);
    if (!route || !when || !number || !validDate(Number(when[1]), Number(when[2]), Number(when[3]))) return [];
    const date = iso(Number(when[1]), Number(when[2]), Number(when[3]));
    const time = (out?.[1] ?? when[4]).padStart(5, '0'), arriveTime = (back?.[1] ?? '').padStart(5, '0');
    // No arrival date is printed: the same day, or the next when it lands before it took off.
    const arriveDate = arriveTime && arriveTime < time ? new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : date;
    return [{ type: 'flight' as const, file, order, number, date, time, arriveDate, arriveTime: arriveTime || time, from: route[1], to: route[2],
      fromCode: out?.[2] ?? route[1], toCode: back?.[2] ?? route[2], total: '' }];
  }).sort((a, b) => legOrder(a).localeCompare(legOrder(b)));
  if (!flights.length) return undefined;
  if (amount) flights[0].total = money(Number(amount.replace(/,/g, '')));
  const passenger = onePassenger(text);
  return passenger ? flights.map(flight => ({ ...flight, passenger })) : flights;
}

/** The passenger of a 携程商旅 page when there is exactly one with a Chinese name: Order Information lists
 * “张三 成人 781-…”, an 订单确认单 “张三 781-… MU…” under 乘机人 票号, an 订单详情 page “张三 成人” under 出行信息
 * (read by OCR when its text layer lost the Chinese: “张三成人”). Pinyin (TEACHER/BING) cannot be looked up in OA. */
export function onePassenger(text: string): string | undefined {
  const start = text.search(/乘机人(?:信息|\s+票号)|出行信息/);
  if (start < 0) return undefined;
  const names = new Set<string>();
  for (const line of text.slice(start).split('\n').slice(1, 12)) {
    const match = line.trim().match(/^([\u4e00-\u9fa5·]{2,8}?)\s*(?:成人|儿童|婴儿)|^([\u4e00-\u9fa5·]{2,8})\s+\d{3}-\d{10}/);
    if (match) names.add(match[1] ?? match[2]);
  }
  return names.size === 1 ? [...names][0] : undefined;
}

/** A printed or OCR'd amount: 2,913.00, and 2.913.00 as OCR reads a comma; cents, or null. */
function amountCents(text: string): number | null {
  const value = text.replace(/\s/g, '');
  const grouped = value.match(/^(\d{1,3}(?:[.,]\d{3})+)[.,](\d{2})$/);
  if (grouped) return Number(grouped[1].replace(/[.,]/g, '')) * 100 + Number(grouped[2]);
  return /^\d+(?:\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : null;
}

/** A 携程 hotel 订单确认单: 订单号, 订单金额, “城市 - 酒店名”, 入住日期 / 离店日期, the one 入住人, 支付方式. */
export function ctripHotelFromText(text: string, file: string): Extract<ItineraryItem, { type: 'hotel' }> | undefined {
  if (!/订单确认单/.test(text) || !/入住日期/.test(text) || !/离店日期/.test(text)) return undefined;
  const order = text.match(/订单号\s*(1\d{15})(?!\d)/)?.[1];
  const when = (label: string) => text.match(new RegExp(`${label}\\s*(\\d{4})年(\\d{1,2})月(\\d{1,2})日`));
  const arrive = when('入住日期'), leave = when('离店日期');
  if (!order || !arrive || !leave) return undefined;
  const [arrival, departure] = [arrive, leave].map(match => [Number(match[1]), Number(match[2]), Number(match[3])] as const);
  if (!validDate(...arrival) || !validDate(...departure)) return undefined;
  const nights = dayNumber(iso(...departure)) - dayNumber(iso(...arrival));
  if (nights < 1 || nights > 60) return undefined;
  const amount = text.match(/订单金额\s*[:：]?\s*[¥￥]\s*([\d,]+(?:\.\d{1,2})?)/)?.[1];
  const hotelName = text.split('\n').map(line => line.trim()).find(line => /^\S{1,10}\s+-\s+\S/.test(line) && /酒店|宾馆|饭店|客栈|公寓|民宿|旅馆|Hotel/i.test(line)) ?? '';
  const guests = text.match(/入住人\s*\n([\s\S]*?)\n\s*(?:取消政策|特殊要求|备注|Copyright)/)?.[1].split(/[\n,，、]/).map(name => name.trim()).filter(name => /^[\u4e00-\u9fa5·]{2,8}$/.test(name)) ?? [];
  const payment = text.match(/支付方式\s*([^\n]+)/)?.[1] ?? text.match(/订单金额[^\n]*\(([^)]+)\)/)?.[1] ?? '';
  return { type: 'hotel', file, guest: guests.length === 1 ? guests[0] : '', arrival: iso(...arrival), departure: iso(...departure), nights,
    amount: amount ? money(Number(amount.replace(/,/g, ''))) : '', order, ...(hotelName ? { hotelName } : {}),
    ...(/公司支付|预付|商旅公司账户/.test(payment) || /房费预付到携程/.test(text) ? { prepaid: true } : {}) };
}

/** A 携程 hotel 订单详情 page (the web page of an order, printed or captured; read through OCR): 订单号, the hotel,
 * 入住日期 / 退房日期 without a year (that of 下单时间), N晚, 入住人, and what was paid — “公司支付 ¥469” is after discounts
 * (房费 共 ¥578 less 优惠), the amount of the 携程借款单. */
export function ctripHotelDetailFromText(text: string, file: string): Extract<ItineraryItem, { type: 'hotel' }> | undefined {
  if (!/入住日期/.test(text) || !/(?:退房|离店)日期/.test(text) || !/携程|ctrip/i.test(text)) return undefined;
  const order = text.match(/订单号[:：]?\s*(1\d{15})(?!\d)/)?.[1];
  const year = Number(text.match(/(?:下单时间|预订日期|预订时间)[^\n]*?(\d{4})年/)?.[1] ?? text.match(/(20\d{2})年\d{1,2}月/)?.[1]);
  if (!order || !year) return undefined;
  const from = text.search(/入住日期/);
  const dates = [...text.slice(from).matchAll(/(?<!\d)(\d{1,2})月(\d{1,2})日/g)].slice(0, 2).map(match => [Number(match[1]), Number(match[2])]);
  if (dates.length < 2) return undefined;
  const [[m1, d1], [m2, d2]] = dates;
  const arrival = [year, m1, d1] as const, departure = [m2 < m1 ? year + 1 : year, m2, d2] as const;
  if (!validDate(...arrival) || !validDate(...departure)) return undefined;
  const nights = dayNumber(iso(...departure)) - dayNumber(iso(...arrival));
  const stated = Number(text.slice(from).match(/(\d{1,2})\s*晚/)?.[1]);
  if (nights < 1 || nights > 60 || (stated && stated !== nights)) return undefined;
  const paid = text.match(/(公司支付|个人支付|到店付|现付|在线付|预付)\s*[¥￥]\s*([\d,]+(?:\.\d{1,2})?)/);
  const hotelName = text.match(/([\u4e00-\u9fa5A-Za-z0-9（）()·]{2,30}(?:大酒店|酒店|宾馆|饭店|客栈|公寓|民宿|旅馆))/)?.[1] ?? '';
  const guests = (text.match(/入住人\s*\n([^\n]+)/)?.[1] ?? '').split(/[\s,，、]+/).filter(name => /^[\u4e00-\u9fa5·]{2,8}$/.test(name));
  return { type: 'hotel', file, guest: guests.length === 1 ? guests[0] : '', arrival: iso(...arrival), departure: iso(...departure), nights,
    amount: paid ? money(Number(paid[2].replace(/,/g, ''))) : '', order, ...(hotelName ? { hotelName } : {}),
    ...(paid && /公司支付|预付/.test(paid[1]) || /因公预订[\s\S]*公司支付/.test(text) ? { prepaid: true } : {}) };
}

/** A 携程商旅 Order Information page (结算单), from a PDF or a screenshot's OCR: 订单号; the amount — the one of 金额总计 /
 * 支付方式 that equals the fee lines added up (票面价, 燃油, 民航基金, 服务费…), so one misread figure cannot change it; and the
 * flights of its table 起飞城市 到达城市 起飞时间 到达时间 航班号 舱位, whose minutes may wrap onto a later line ("13:" … "00"). */
export function orderInformationFromText(text: string, file: string): { order: string; amount: string; flights: Extract<ItineraryItem, { type: 'flight' }>[];
  change?: '改签' | '退票' } | undefined {
  if (!/Order Information/.test(text)) return undefined;
  const order = text.match(/订单号[:：]\s*(1\d{15})(?!\d)/)?.[1];
  if (!order) return undefined;
  const money = /[¥￥]\s*([\d][\d.,\s]*\d)/;
  const lines = text.split('\n');
  const fees = lines.filter(line => /^\s*\d+\s*[、.]/.test(line)).map(line => [...line.matchAll(new RegExp(money.source, 'g'))].pop()?.[1])
    .map(value => (value ? amountCents(value) : null));
  const sum = fees.length && fees.every(value => value !== null) ? fees.reduce((total, value) => total! + value!, 0)! : null;
  const stated = [/金额总计[:：]?\s*/, /账户\s*/].map(label => text.match(new RegExp(label.source + money.source))?.[1]).map(value => (value ? amountCents(value) : null))
    .filter((value): value is number => value !== null);
  const amount = sum !== null && stated.includes(sum) ? sum : stated.length && stated.every(value => value === stated[0]) ? stated[0] : null;
  // The table rows: from its header to the next fee line.
  const header = lines.findIndex(line => /起飞城市/.test(line));
  const flights: Extract<ItineraryItem, { type: 'flight' }>[] = [];
  if (header >= 0) {
    const end = lines.findIndex((line, index) => index > header && /^\s*\d+\s*[、.]/.test(line));
    let block = lines.slice(header + 1, end < 0 ? undefined : end).join(' ').replace(/：/g, ':');
    const stamps: Array<{ y: number; m: number; d: number; h: string; min?: string }> = [];
    // Minutes right after the colon belong to it; after a space they are a wrapped line's (“16: 00 50”).
    block = block.replace(/(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2}(?!\d))?/g, (_, y, m, d, h, min) => {
      stamps.push({ y: Number(y), m: Number(m), d: Number(d), h, ...(min ? { min } : {}) });
      return ' ';
    });
    const numbers = [...block.matchAll(/\b([A-Z0-9][A-Z0-9]\d{3,4})\b/g)].map(match => match[1]);
    block = block.replace(/\b[A-Z0-9][A-Z0-9]\d{3,4}\b/g, ' ');
    // Wrapped minutes: the two-digit numbers left, in order.
    const minutes = [...block.matchAll(/(?:^|\s)(\d{2})(?=\s|$)/g)].map(match => match[1]);
    for (const stamp of stamps) if (!stamp.min) stamp.min = minutes.shift();
    const cities = [...block.matchAll(/[\u4e00-\u9fa5]{2,10}/g)].map(match => match[0]).filter(word => !/舱|座/.test(word));
    if (numbers.length && stamps.length === numbers.length * 2 && cities.length >= numbers.length * 2
      && stamps.every(stamp => stamp.min && validDate(stamp.y, stamp.m, stamp.d))) {
      numbers.forEach((number, index) => {
        const out = stamps[index * 2], back = stamps[index * 2 + 1];
        flights.push({ type: 'flight', file, order, number, date: iso(out.y, out.m, out.d), time: `${out.h.padStart(2, '0')}:${out.min}`,
          arriveDate: iso(back.y, back.m, back.d), arriveTime: `${back.h.padStart(2, '0')}:${back.min}`,
          from: cities[index * 2], to: cities[index * 2 + 1], fromCode: cities[index * 2], toCode: cities[index * 2 + 1], total: '' });
      });
      flights.sort((a, b) => legOrder(a).localeCompare(legOrder(b)));
      if (amount !== null) flights[0].total = (amount / 100).toFixed(2);
      const passenger = onePassenger(text);
      if (passenger) for (const flight of flights) flight.passenger = passenger;
    }
  }
  // A settlement of a 改签 (改签日期, 改签手续费, 差价) or 退票 (退票费): its amount is that charge, not the ticket. Flights it
  // lists are the new ones, like a rebooked 出行单's.
  const change = /改签日期|改签手续费|改签费/.test(text) ? '改签' as const : /退票费|退票手续费/.test(text) ? '退票' as const : undefined;
  if (change === '改签') for (const flight of flights) flight.rebooked = true;
  return amount === null && !flights.length ? undefined
    : { order, amount: amount === null ? '' : (amount / 100).toFixed(2), flights, ...(change ? { change } : {}) };
}

/** A PDF of several 携程 travel documents, page by page: each 机票出行单 (its Chinese pages; the English copy after it is
 * skipped), 订单确认单 (with the pages that follow it) and Order Information page is read on its own. One order's flights are
 * kept once: the 出行单's flights, with the order's own amount (订单确认单 or Order Information) when there is one, since the
 * 出行单's 总额 leaves out the service fee. Undefined when no page is one of these. */
export function ctripTravelDocuments(pages: string[], file: string): ItineraryItem[] | undefined {
  type Kind = 'itinerary' | 'english' | 'confirmation' | 'information';
  const kindOf = (page: string): Kind | undefined => {
    // The title on the first line; a screenshot's OCR may put the 携程商旅 logo before it (“②携程商旅 Order Information”,
    // “口携程商旅 机票出行单”).
    const head = page.trim().slice(0, 200), first = head.split('\n')[0];
    return /^机票出行单/.test(head) || /携程商旅\s*机票出行单/.test(first) ? 'itinerary'
      : /^Flight [Ii]tinerary/.test(head) || /携程商旅\s*Flight [Ii]tinerary/.test(first) ? 'english'
      : /订单确认单/.test(head) ? 'confirmation' : /^Order Information/.test(head) || /Order Information/.test(first) ? 'information' : undefined;
  };
  const segments: Array<{ kind: Kind; text: string }> = [];
  for (const page of pages) {
    const kind = kindOf(page);
    if (kind) segments.push({ kind, text: page });
    else if (segments.length) segments[segments.length - 1].text += `\n${page}`;
  }
  if (!segments.some(segment => segment.kind !== 'english')) return undefined;
  const itineraries: Extract<ItineraryItem, { type: 'flight' }>[] = [], ordered: Extract<ItineraryItem, { type: 'flight' }>[] = [];
  const paid = new Map<string, string>();
  /** 改签/退票 settlements (Order Information without flights). */
  const changes: Extract<ItineraryItem, { type: 'flight_other' }>[] = [];
  /** 携程 hotel 订单确认单 among the pages. */
  const hotels: Extract<ItineraryItem, { type: 'hotel' }>[] = [];
  /** Each order's passenger (订单确认单 first, then Order Information), for its 出行单 flights. */
  const names = new Map<string, string>();
  /** Order Information's flights: used for an order that has neither 出行单 nor 订单确认单. */
  const informed: Extract<ItineraryItem, { type: 'flight' }>[] = [];
  for (const segment of segments) {
    if (segment.kind === 'itinerary') itineraries.push(...(flightItineraryFromText(segment.text, file) ?? []) as Extract<ItineraryItem, { type: 'flight' }>[]);
    if (segment.kind === 'confirmation') {
      const hotel = ctripHotelFromText(segment.text, file);
      if (hotel) { hotels.push(hotel); continue; }
      const flights = (flightConfirmationFromText(segment.text, file) ?? []) as Extract<ItineraryItem, { type: 'flight' }>[];
      ordered.push(...flights);
      if (flights[0]?.total) paid.set(flights[0].order, flights[0].total);
      if (flights[0]?.passenger) names.set(flights[0].order, flights[0].passenger);
    }
    if (segment.kind === 'information') {
      const found = orderInformationFromText(segment.text, file);
      // A 改签/退票 settlement is a charge of its own, never the order's amount.
      if (found?.change && !found.flights.length) changes.push({ type: 'flight_other', file, order: found.order, total: found.amount, change: found.change });
      else if (found?.amount && !found.change && !paid.has(found.order)) paid.set(found.order, found.amount);
      const passenger = onePassenger(segment.text);
      if (found && passenger && !names.has(found.order)) names.set(found.order, passenger);
      informed.push(...(found?.flights ?? []));
    }
  }
  const seen = new Set<string>(), flights: Extract<ItineraryItem, { type: 'flight' }>[] = [];
  const add = (flight: Extract<ItineraryItem, { type: 'flight' }>) => {
    const key = flightKey(flight);
    if (!seen.has(key)) { seen.add(key); flights.push({ ...flight }); }
  };
  for (const flight of itineraries) add(flight);
  // An order with a 出行单 is read from it; the 订单确认单 then only gives the amount.
  const covered = new Set(itineraries.map(flight => flight.order));
  for (const flight of ordered) if (!covered.has(flight.order)) add(flight);
  for (const flight of ordered) covered.add(flight.order);
  for (const flight of informed) if (!covered.has(flight.order)) add(flight);
  for (const flight of flights) if (!flight.passenger && names.has(flight.order)) flight.passenger = names.get(flight.order);
  for (const [order, amount] of paid) {
    const mine = flights.filter(flight => flight.order === order && !flight.rebooked);
    if (!mine.length) continue;
    for (const flight of mine) flight.total = '';
    const first = mine.sort((a, b) => legOrder(a).localeCompare(legOrder(b)))[0];
    first.total = amount;
    first.orderAmount = true;
  }
  const all: ItineraryItem[] = [...flights.sort((a, b) => legOrder(a).localeCompare(legOrder(b))), ...hotels, ...changes];
  return all.length ? all : undefined;
}

/** A hotel folio (水单): guest, arrival/departure, amount due. */
export function hotelFromText(text: string, file: string): ItineraryItem | undefined {
  if (!/(Arrival|到店|到达|入住)/i.test(text) || !/(Departure|离店|离开)/i.test(text)) return undefined;
  const flat = text.normalize('NFKC');
  const amount = flat.match(/(?:应付总额|余额|Balance)\s*\/?\s*(?:Balance)?\s*[:：]?\s*([\d,]+\.\d{2})/i)?.[1]
    ?? flat.match(/(?:总计|Total)\s*\/?\s*(?:Total)?\s*[:：]?\s*([\d,]+\.\d{2})/i)?.[1];
  const guest = flat.match(/^\s*([一-龥]{2,4})\s+(?:到店|离店)/m)?.[1] ?? flat.match(/(?:客人姓名|姓名)\s*(?:Name)?\s*[:：]\s*([一-龥]{2,4})/i)?.[1]
    ?? flat.match(/\b([A-Z][a-z]+),\s*([A-Z][a-z]+)\b/)?.slice(1).reverse().join(' ') ?? '';
  // Opera folios also print ISO dates in a header: GA:2026-06-09|GD:2026-06-10.
  const header = flat.match(/GA:(\d{4}-\d{2}-\d{2})\|GD:(\d{4}-\d{2}-\d{2})/);
  let options: Array<{ arrival: string; departure: string }>;
  if (header) options = [{ arrival: header[1], departure: header[2] }];
  else {
    // The date after the label ("Departure : 04-08-26"); some folios print it just before ("04-08-26Departure").
    const near = (label: RegExp) => {
      const index = flat.search(label);
      if (index < 0) return undefined;
      // Year first (2026/06/1910:25:04 runs into the time, so the day takes two digits at most) or last.
      const date = /(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})|(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})/g;
      const parts = (match: RegExpMatchArray | undefined) => (match ? (match[1] ? match.slice(0, 4) : [match[0], ...match.slice(4, 7)]) : undefined);
      const after = flat.slice(index, index + 40).match(new RegExp(date.source)) ?? undefined;
      const before = [...flat.slice(Math.max(0, index - 12), index).matchAll(date)].pop();
      return parts(after ?? before);
    };
    const a = near(/Arrival|到店日期|到达日期/i), d = near(/Departure|离店日期|离开日期/i);
    if (!a || !d) return undefined;
    const year = (text: string) => (text.length === 2 ? 2000 + Number(text) : Number(text));
    // 2026/06/17 (year first) is unambiguous; 09/06/2026 and 04-07-26 may be day- or month-first.
    const yearFirst = a[1].length === 4 && d[1].length === 4;
    options = (yearFirst ? [[3, 2, 1]] : [[1, 2, 3], [2, 1, 3]]).flatMap(([dayAt, monthAt, yearAt]) => {
      const arrival = [year(a[yearAt]), Number(a[monthAt]), Number(a[dayAt])] as const;
      const departure = [year(d[yearAt]), Number(d[monthAt]), Number(d[dayAt])] as const;
      if (!validDate(...arrival) || !validDate(...departure)) return [];
      const option = { arrival: iso(...arrival), departure: iso(...departure) };
      const nights = dayNumber(option.departure) - dayNumber(option.arrival);
      return nights >= 0 && nights <= 60 ? [option] : [];
    }).filter((option, index, all) => all.findIndex(other => other.arrival === option.arrival && other.departure === option.departure) === index);
  }
  if (!options.length) return undefined;
  const [first] = options;
  return { type: 'hotel', file, guest, arrival: first.arrival, departure: first.departure,
    nights: dayNumber(first.departure) - dayNumber(first.arrival), amount: amount ? money(Number(amount.replace(/,/g, ''))) : '',
    ...(options.length > 1 ? { alternatives: options } : {}) };
}

/** A 全电发票 with its 价税合计: 住宿 → 住宿费, 会议/注册费 → 会务/注册费, an airline 行程单 (already paid as the
 * flight's order total), or any other invoice with a 发票号码 (→ 其他). */
export function invoiceFromText(text: string, file: string, amount: string | undefined): ItineraryItem | undefined {
  if (!amount || !/发票/.test(text)) return undefined;
  const flat = text.normalize('NFKC').replace(/\s+/g, '');
  const type = /航空运输电子客票行程单|电子客票号码/.test(flat) ? 'flight_invoice' : /住宿/.test(flat) ? 'hotel_invoice'
    : /会议|会务|注册费/.test(flat) ? 'meeting_invoice' : /发票号码[:：]?\d{8,20}/.test(flat) ? 'other_invoice' : undefined;
  if (!type) return undefined;
  const date = flat.match(/开票日期[:：]?(\d{4})年(\d{2})月(\d{2})日/);
  // 销售方 名称; bank and address lines that also contain 名称 are not it.
  const seller = text.match(/名称[:：]\s*([^\n]+)/g)?.map(row => row.replace(/名称[:：]\s*/, '').trim())
    .find(name => !/上海科技大学|银行|账号|地址|电话/.test(name) && name.length <= 40) ?? '';
  return { type, file, amount, seller, date: date ? `${date[1]}-${date[2]}-${date[3]}` : '' };
}


/** Legs per passenger in time order, split into trips (a new one at each departure from home): each trip's days go on
 * its first leg and the other legs get 0 days, as in the 2026-10-21 recording; 住宿费 and 会务费 go on the first leg. Nothing here is final: the page
 * shows it for review and every cell stays editable. */
/** The same 携程 order uploaded as several files (出行单, 订单确认单, Order Information, the order page): each flight once.
 * A flight is its order, 航班号 and date (rebooked ones apart). Its details come from the copy that names airports, its
 * passenger from any copy, and the order's amount from a copy that holds the order's own amount, else from one file. */
function mergeOrderCopies(items: ItineraryItem[], warnings: string[]): ItineraryItem[] {
  type Flight = Extract<ItineraryItem, { type: 'flight' }>;
  const flights = items.filter((item): item is Flight => item.type === 'flight');
  const byOrder = new Map<string, Flight[]>();
  for (const flight of flights) byOrder.set(`${flight.order}|${flight.rebooked ? 'r' : ''}`, [...(byOrder.get(`${flight.order}|${flight.rebooked ? 'r' : ''}`) ?? []), flight]);
  const kept = new Map<Flight, Flight>();
  for (const [key, copies] of byOrder) {
    const files = [...new Set(copies.map(flight => flight.file))];
    if (files.length < 2) { for (const flight of copies) kept.set(flight, flight); continue; }
    const unique = new Map<string, Flight>();
    for (const flight of copies) {
      const id = flightKey(flight), held = unique.get(id);
      const better = !held || (!/机场/.test(held.fromCode) && /机场/.test(flight.fromCode));
      const merged = { ...(better ? flight : held!), passenger: held?.passenger ?? flight.passenger };
      if (!merged.passenger) delete merged.passenger;
      unique.set(id, merged);
    }
    // The order's amount: a copy holding the order's own, else the file read first; once, on the first flight in time.
    const owned = copies.find(flight => flight.orderAmount && flight.total);
    const fileTotal = (file: string) => copies.filter(flight => flight.file === file && flight.total).reduce((sum, flight) => sum + cents(flight.total), 0);
    const amount = owned ? cents(owned.total) : fileTotal(files[0]);
    const list = [...unique.values()].sort((a, b) => legOrder(a).localeCompare(legOrder(b)));
    list.forEach((flight, index) => {
      flight.total = index === 0 && amount ? money(amount / 100) : (index === 0 && copies.some(copy => copy.total === '0.00') ? '0.00' : '');
      if (index === 0 && owned) flight.orderAmount = true; else delete flight.orderAmount;
    });
    const order = key.split('|')[0];
    const others = files.map(fileTotal).filter(total => total && total !== amount);
    warnings.push(`携程订单 ${order} 的 ${files.length} 份单据（${files.join('、')}）已合并为 ${list.length} 段行程。`
      + (others.length && owned ? `出行单总额 ${others.map(total => money(total / 100)).join('、')} 元与订单金额 ${money(amount / 100)} 元不同，按订单金额（含服务费，与携程借款单一致）填写。` : ''));
    for (const flight of copies) kept.set(flight, unique.get(flightKey(flight))!);
  }
  const seen = new Set<Flight>();
  return items.flatMap((item): ItineraryItem[] => {
    if (item.type !== 'flight') return [item];
    const merged = kept.get(item)!;
    if (seen.has(merged)) return [];
    seen.add(merged);
    return [merged];
  });
}

export function buildItinerary(input: ItineraryItem[]): Itinerary {
  const warnings: string[] = [];
  // 境外 flights are no legs of a 境内差旅单: an order with any is left out whole (its amount and 退改 too), with a note.
  const abroadOrders = new Set(input.flatMap(item => (item.type === 'flight' && abroadFlight(item) ? [item.order] : [])));
  for (const order of abroadOrders) {
    const files = [...new Set(input.filter(item => 'order' in item && item.order === order).map(item => `“${item.file}”`))];
    warnings.push(`${files.join('、')}（携程订单 ${order}）含境外航段，不计入境内差旅单的行程和金额；境外出差请按出国（境）报销办理。`);
  }
  const items = mergeOrderCopies(input.filter(item => !('order' in item && item.order && abroadOrders.has(item.order) && item.type !== 'hotel')), warnings);
  const named = (item: ItineraryItem) => `“${item.file}”`;
  type Flight = Extract<ItineraryItem, { type: 'flight' }>;
  // A rebooked 出行单 replaces the original flights of its order: the flights flown are on the 出行单, the ticket was
  // paid with the order (its page's total), and the 改签 cost comes on top.
  const rebookedOrders = new Set(items.flatMap(item => (item.type === 'flight' && item.rebooked ? [item.order] : [])));
  /** 改签/退票 settlements by order (the first of each): the charge on top of the order's ticket. */
  const fees = new Map<string, Extract<ItineraryItem, { type: 'flight_other' }>>();
  for (const item of items) if (item.type === 'flight_other' && item.change && !fees.has(item.order)) fees.set(item.order, item);
  /** The 改签 cost of a rebooked order: its settlement's amount when there is one, else the rebooked 出行单's 总额. */
  const changeCost = (order: string, flight?: Flight) => {
    const fee = fees.get(order);
    return fee?.change === '改签' && fee.total ? fee.total : flight?.total ?? '';
  };
  const paid = new Map<string, number>();
  for (const item of items) {
    if (item.type === 'flight' && !item.rebooked && rebookedOrders.has(item.order) && item.total) paid.set(item.order, (paid.get(item.order) ?? 0) + cents(item.total));
  }
  const tickets = items.filter((item): item is Extract<ItineraryItem, { type: 'train' | 'flight' }> =>
    (item.type === 'train' && !item.refund) || (item.type === 'flight' && (item.rebooked || !rebookedOrders.has(item.order))));
  /** 交通费 of a flight; '' for a rebooked one whose ticket price was not read (the page fills it from the order's loan). */
  const fare = (item: Flight) => {
    if (!item.rebooked) return item.total;
    const first = tickets.find(other => other.type === 'flight' && other.order === item.order) === item;
    if (!first) return '0.00';
    // The ticket only: the 改签 cost goes on 其他 (orderFee below).
    return paid.has(item.order) ? money(paid.get(item.order)! / 100) : '';
  };
  for (const item of items) {
    if (item.type === 'train' && item.refund) warnings.push(`${named(item)} 是退票，未生成行程；退票费请核对后填入“其他”。`);
    if (item.type === 'flight' && /^[A-Z]{3}$/.test(item.fromCode) && (!AIRPORT_CITIES[item.fromCode] || !AIRPORT_CITIES[item.toCode])) {
      warnings.push(`${named(item)} 的机场代码 ${item.fromCode}/${item.toCode} 不在城市对照表中，请改成城市名。`);
    }
    if (item.type === 'unknown') warnings.push(`${named(item)} ${item.reason}`);
  }
  // Flights carry no readable passenger name: they go with a sole rail passenger, else unnamed.
  // A flight names its passenger only on a 商旅 订单确认单 / Order Information; the others go with a sole known traveller.
  const passengers = [...new Set(tickets.flatMap(item => (item.passenger ? [item.passenger] : [])))];
  // No ticket names anyone (携程 order pages print no readable name): the one Chinese-named guest of the folios and hotel
  // orders is the traveller, to be looked up in OA like a passenger.
  const guests = [...new Set(items.flatMap(item => (item.type === 'hotel' && /^[\u4e00-\u9fa5·]{2,8}$/.test(item.guest) ? [item.guest] : [])))];
  if (!passengers.length && guests.length === 1 && tickets.length) {
    passengers.push(guests[0]);
    warnings.push(`车票、机票上读不出出差人姓名，出差人按住宿单据的入住人“${guests[0]}”填写，请核对。`);
  }
  const owner = (item: (typeof tickets)[number]) => (item.passenger ? item.passenger : passengers.length === 1 ? passengers[0] : null);
  if (passengers.length > 1 && tickets.some(item => item.type === 'flight' && !item.passenger)) {
    warnings.push('票据上有多位出差人，部分机票页面读不出乘机人姓名，这些机票行程暂放在“未识别姓名”的出差人下，请移到对应的人。');
  }
  const groups = new Map<string | null, typeof tickets>();
  for (const item of [...tickets].sort((a, b) => legOrder(a).localeCompare(legOrder(b)))) {
    const key = owner(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  // A 携程 hotel order uploaded twice counts once.
  const hotels = items.filter((item): item is Extract<ItineraryItem, { type: 'hotel' }> => item.type === 'hotel')
    .filter((item, index, all) => !item.order || all.findIndex(other => other.order === item.order) === index);
  type InvoiceItem = Extract<ItineraryItem, { type: 'hotel_invoice' | 'meeting_invoice' | 'other_invoice' }>;
  const hotelInvoices = items.filter((item): item is InvoiceItem => item.type === 'hotel_invoice');
  const meetings = items.filter((item): item is InvoiceItem => item.type === 'meeting_invoice');
  const others = items.filter((item): item is InvoiceItem => item.type === 'other_invoice');
  // 退改签 fees go on 其他 of their order's first leg; an order with no flight read has no leg for them (无行程信息). The
  // page then takes the 交通费 and the 退改签 fee from the order's 携程借款单 once they are listed.
  const flightOrders = new Set(tickets.flatMap(item => (item.type === 'flight' ? [item.order] : [])));
  const what = (item: Extract<ItineraryItem, { type: 'flight_other' }>) => `${named(item)}（携程订单 ${item.order}`
    + `${item.change ? `的${item.change}结算单：${item.change === '改签' ? '差价、改签手续费' : '退票费'}` : ' 的订单页，没有读出航班'}`
    + `${item.total ? ` ${item.total} 元` : ''}）`;
  const changes = new Map<string, { order: string; total: string; file: string; change?: '改签' | '退票' }>();
  /** 退改签 fee (cents) of each order with a flight read. */
  const orderFee = new Map<string, number>();
  for (const item of items) {
    if (item.type !== 'flight_other') continue;
    if (item.change === '改签' && rebookedOrders.has(item.order)) continue;
    if (!item.change && fees.has(item.order)) continue;
    if (!flightOrders.has(item.order)) {
      // No flight of its order: the page puts the fee on 其他 of a leg (the first by default, movable), or makes a leg of it.
      if (!changes.has(item.order) || item.change) {
        changes.set(item.order, { order: item.order, total: item.total, file: item.file, ...(item.change ? { change: item.change } : {}) });
        const label = item.change === '退票' ? '退票费' : item.change === '改签' ? '改签费用' : '退改费用';
        warnings.push(`${what(item)}：没有该订单的航班信息，${label}${item.total ? ` ${item.total} 元` : '（金额未读出）'}`
          + `${tickets.length ? '，选择经费、在冲借款中找到该订单后计入“其他”（默认第一段，可在下方改）' : '，需要一段行程才能计入'}；这笔是机票款时可按借款单补一段行程。`);
      }
      continue;
    }
    if (item.change && item.total) {
      orderFee.set(item.order, (orderFee.get(item.order) ?? 0) + cents(item.total));
      warnings.push(`${what(item)}：选择经费、在冲借款中找到该订单后，费用计入该订单航段的“其他”${item.change === '改签' ? '；行程仍是改签前的航班，请上传改签后的机票出行单以更新航班和日期' : ''}。`);
    }
  }
  // A rebooked order's 改签 cost (its settlement, else the rebooked 出行单's 总额) goes on 其他 too.
  for (const order of rebookedOrders) {
    const cost = changeCost(order, tickets.find((item): item is Flight => item.type === 'flight' && item.order === order));
    if (cost && cents(cost) > 0) orderFee.set(order, (orderFee.get(order) ?? 0) + cents(cost));
  }
  /** The order whose first leg (in time) each flight is, for its 退改签 fee. */
  const firstOfOrder = new Map<string, Flight>();
  for (const item of [...tickets].sort((a, b) => legOrder(a).localeCompare(legOrder(b)))) {
    if (item.type === 'flight' && !firstOfOrder.has(item.order)) firstOfOrder.set(item.order, item);
  }
  const result: ItineraryGroup[] = [];
  let index = 0;
  for (const [passenger, legs] of groups) {
    const first = legs[0], last = legs[legs.length - 1];
    const end = last.type === 'flight' ? last.arriveDate : last.date;
    const who = passenger ?? '机票';
    const arrival = (leg: (typeof legs)[number]) => (leg.type === 'flight' ? leg.arriveDate : leg.date);
    // A second ticket for the same day and route (bought twice, or rebooked with both kept): said, and not taken
    // for a missing leg in between.
    const repeat = (i: number) => i > 0 && legs[i].type === legs[i - 1].type && legs[i].date === legs[i - 1].date
      && legs[i].from === legs[i - 1].from && legs[i].to === legs[i - 1].to;
    // Trips (domain/trips.ts): a new one at each departure from home, unless it repeats the leg before. Each trip's days go on
    // its first leg, counting a calendar day once however many trips touch it (a second trip the same day gets 0).
    const starts = legs.map(() => false);
    const tripDays = new Map<number, number>();
    const dated = legs.map((leg, i) => ({ start: leg.date, end: arrival(leg), from: leg.from, to: leg.to, i }));
    const trips = splitTrips(dated).map(trip => {
      const firstLeg = trip.legs[0].i, lastLeg = trip.legs[trip.legs.length - 1].i;
      starts[firstLeg] = true;
      tripDays.set(firstLeg, trip.counted);
      if (lastLeg > firstLeg && legs[firstLeg].from !== legs[lastLeg].to) {
        warnings.push(`${who}：${legs[firstLeg].date} 出发的这次出差从 ${legs[firstLeg].from} 出发、到 ${legs[lastLeg].to} 结束，不是往返。`);
      }
      return trip;
    });
    for (let i = 1; i < legs.length; i++) {
      if (repeat(i)) {
        const name = (leg: (typeof legs)[number]) => `${leg.number} ${leg.type === 'flight' ? fare(leg) || '金额待定' : leg.fare} 元`;
        warnings.push(`${who}：${legs[i].date} ${legs[i].from}→${legs[i].to} 有两张${legs[i].type === 'flight' ? '机票' : '车票'}（${name(legs[i - 1])}、${name(legs[i])}）。`
          + '如果是改签或重复购票，请删除没有乘坐的那一段，交通费只报实际乘坐的；确实乘坐了两次的，核对后保留。');
        continue;
      }
      const gap = dayNumber(legs[i].date) - dayNumber(arrival(legs[i - 1]));
      if (legs[i - 1].to !== legs[i].from) warnings.push(`${who}：${legs[i - 1].to} 到达后下一段从 ${legs[i].from} 出发，中间缺少一段行程。`);
      if (!starts[i] && gap > 7) warnings.push(`${who}：${legs[i - 1].date} 与 ${legs[i].date} 相隔 ${gap} 天，请核对是否同一次出差。`);
    }
    if (trips.length > 1) {
      const total = trips.reduce((sum, trip) => sum + trip.counted, 0);
      warnings.push(`${who}：本单包含 ${trips.length} 次出差（${trips.map(trip => `${trip.from === trip.to ? trip.from : `${trip.from} 至 ${trip.to}`} `
        + `${trip.counted} 天${trip.counted < trip.days ? '（与前一次出差同日，不重复计）' : ''}`).join('、')}），差旅天数按出差覆盖的日期计算、`
        + `同一天只算一天，共 ${total} 天；如需每次出差单独报销，请分开填写。`);
    }
    if (last.type === 'flight' && last.arriveDate !== last.date) {
      warnings.push(`${who}：最后一段 ${last.arriveTime} 次日到达，差旅天数按到达日计算，请核对。`);
    }
    // Folios: the reading whose dates fall inside this trip; 住宿费 from hotel invoices when there are any.
    const inTrip = (date: string) => dayNumber(date) >= dayNumber(first.date) && dayNumber(date) <= dayNumber(end);
    const stays: typeof hotels = index === 0 ? hotels : [];
    for (const stay of stays) {
      const fit = (stay.alternatives ?? [stay]).filter(option => inTrip(option.arrival) && inTrip(option.departure));
      if (fit.length === 1) Object.assign(stay, fit[0], { nights: dayNumber(fit[0].departure) - dayNumber(fit[0].arrival) });
      else warnings.push(`${named(stay)} 的入住日期 ${stay.arrival}–${stay.departure} ${fit.length ? '有两种读法' : '不在行程日期内'}，请核对。`);
    }
    // 住宿费 follows the hotel invoices; a folio only stands in when no invoice was given. A room the school paid through
    // 携程 in advance is 住宿费 in itself (its 携程借款单 is written off): no invoice or folio comes for it.
    const sum = (list: Array<{ amount: string }>) => list.reduce((total, item) => total + cents(item.amount || '0'), 0);
    const prepaid: typeof hotels = stays.filter(stay => stay.prepaid === true), ownStays: typeof hotels = stays.filter(stay => stay.prepaid !== true);
    const prepaidTotal = sum(prepaid);
    const folio = sum(ownStays);
    const hotelTotal = index === 0 ? (hotelInvoices.length ? sum(hotelInvoices) : folio) + prepaidTotal : 0;
    // The nights those stays cover, each night once (a 水单 and the 携程酒店订单 of one stay are not two nights): what the
    // lodging standard counts, not 差旅天数.
    const nightSet = new Set<number>();
    for (const stay of stays) {
      const from = dayNumber(stay.arrival), to = dayNumber(stay.departure);
      if (Number.isFinite(from) && Number.isFinite(to) && to > from && to - from <= 60) for (let day = from; day < to; day++) nightSet.add(day);
    }
    const stayNights = nightSet.size;
    for (const stay of prepaid) {
      warnings.push(`携程酒店订单 ${stay.order}${stay.hotelName ? `（${stay.hotelName}）` : ''} ${stay.arrival} 至 ${stay.departure} ${stay.nights} 晚，`
        + `公司预付 ${stay.amount || '金额未读出'}${stay.amount ? ' 元' : ''}，已计入住宿费，并按订单号勾选携程借款单冲账。`);
    }
    const prepaidAmounts = new Set(prepaid.map(stay => stay.amount).filter(Boolean));
    const sameAsPrepaid = index === 0 ? hotelInvoices.filter(invoice => prepaidAmounts.has((invoice as { amount: string }).amount)) : [];
    if (sameAsPrepaid.length) {
      warnings.push(`${sameAsPrepaid.map(named).join('、')} 的金额与携程预付酒店订单相同，可能是同一笔住宿，住宿费会重复计入，请核对后删除其一。`);
    }
    if (index === 0 && hotelInvoices.length && ownStays.length && folio !== sum(hotelInvoices)) {
      warnings.push(`住宿费按酒店发票填 ${money(sum(hotelInvoices) / 100)} 元；水单金额为 ${money(folio / 100)} 元。`);
    }
    if (index === 0 && !hotelInvoices.length && folio) {
      warnings.push(`没有识别到酒店发票，住宿费暂按水单金额 ${money(folio / 100)} 元填写；请以酒店发票金额为准（可把发票加入“发票”或“行程附件”）。`);
    }
    const meetingTotal = index === 0 ? sum(meetings) : 0;
    const invoiceOther = index === 0 ? sum(others) : 0;
    if (invoiceOther) {
      warnings.push(`${others.map(named).join('、')} 不是车票、机票、住宿或会议发票，${money(invoiceOther / 100)} 元已填入第一段的“其他”，请核对是否应报销。`);
    }
    const otherTotal = invoiceOther;
    result.push({ passenger, legs: legs.map((item, at) => ({
      startDate: item.date, startAddress: item.from, arriveDate: item.type === 'flight' ? item.arriveDate : item.date,
      arriveAddress: item.to, vehicle: item.type === 'flight' ? 'aircraft' : 'train',
      trafficExpense: item.type === 'flight' ? fare(item) : item.fare, travelDays: tripDays.get(at) ?? 0,
      hotelExpense: at === 0 && hotelTotal ? money(hotelTotal / 100) : '', meetingAmount: at === 0 && meetingTotal ? money(meetingTotal / 100) : '',
      ...(() => {
        const fee = item.type === 'flight' && firstOfOrder.get(item.order) === item ? orderFee.get(item.order) ?? 0 : 0;
        // A 退改签 fee is not put on the leg here: only once the order's 携程借款单 is found (the page adds it, applyLoanAmounts).
        const other = at === 0 ? otherTotal : 0;
        return { otherAmount: other ? money(other / 100) : '', ...(fee ? { changeFee: money(fee / 100) } : {}) };
      })(),
      source: item.type === 'flight' ? `${item.number} ${item.fromCode}→${item.toCode} ${item.time}，携程订单 ${item.order}${item.rebooked ? '（改签）' : ''}（${item.file}）`
        : `${item.number} ${item.fromStation}→${item.toStation} ${item.time} ${item.seat}（${item.file}）`,
      ...(item.type === 'flight' && item.rebooked && fare(item) === '' ? { fareOrder: item.order } : {}),
      ...(item.type === 'flight' ? { order: item.order } : {}),
      ...(item.type === 'train' && item.seat ? { seat: item.seat } : {}),
      ...(at === 0 && hotelTotal && stayNights ? { nights: stayNights } : {}),
    })) });
    index++;
  }
  for (const order of rebookedOrders) {
    const shown = tickets.filter((item): item is Flight => item.type === 'flight' && item.order === order);
    const cost = changeCost(order, shown[0]) ? `改签费用 ${changeCost(order, shown[0])} 元在冲借款中找到该订单后计入“其他”` : '改签费用未读出';
    warnings.push(paid.has(order)
      ? `携程订单 ${order} 已改签：行程按改签后的出行单，交通费按原订单 ${money(paid.get(order)! / 100)} 元，${cost}；选择经费后均以携程借款单为准。`
      : `携程订单 ${order} 已改签：出行单不含机票款，${cost}；交通费按该订单携程借款单填入（选择经费后自动填入），没有借款单时请按实付金额填写。`);
  }

  if (!tickets.length) warnings.push('附件中没有识别出火车票或机票，未生成行程。');
  if (hotels.length && result.length > 1) warnings.push('住宿费只填在第一位出差人的第一段行程上，请按实际情况调整。');
  const reason = items.find((item): item is Extract<ItineraryItem, { type: 'document' }> => item.type === 'document')?.title;
  if (!tickets.length && hotels.some(stay => stay.prepaid)) warnings.push('携程预付酒店订单需要一段行程才能计入住宿费，请先添加车票或机票，或手工填写行程。');
  const hotelOrders = hotels.flatMap(stay => (stay.order && stay.prepaid ? [stay.order] : []));
  // 退改 documents with no flight of their order: the page shows the loan it finds for each, picking none.
  const changeLoans = [...changes.values()];
  const documents: CtripDocument[] = [];
  const legs = result.flatMap(group => group.legs);
  for (const order of flightOrders) {
    const own = legs.filter(leg => leg.order === order);
    const blank = own.some(leg => leg.fareOrder);
    const ticket = blank ? '' : money(own.reduce((total, leg) => total + cents(leg.trafficExpense || '0'), 0) / 100);
    const fee = orderFee.get(order) ?? 0;
    documents.push({ order, kind: 'flight', amount: blank ? '' : money((cents(ticket) + fee) / 100), ticket, changeFee: fee ? money(fee / 100) : '',
      hasLeg: own.length > 0, ...(rebookedOrders.has(order) ? { rebooked: true } : {}),
      files: [...new Set(tickets.flatMap(item => (item.type === 'flight' && item.order === order ? [item.file] : [])))] });
  }
  // A 携程 order number is unique: one entry per order, whatever documents name it (a flight order first).
  const listed = new Set(documents.map(item => item.order));
  for (const stay of hotels) {
    if (stay.order && stay.prepaid && !listed.has(stay.order)) {
      listed.add(stay.order);
      documents.push({ order: stay.order, kind: 'hotel', amount: stay.amount, hasLeg: tickets.length > 0, files: [stay.file] });
    }
  }
  for (const change of changeLoans) {
    if (listed.has(change.order)) continue;
    listed.add(change.order);
    documents.push({ order: change.order, kind: 'change', amount: change.total, hasLeg: false, ...(change.change ? { change: change.change } : {}), files: [change.file] });
  }
  return { groups: result, ctripOrders: [...new Set([...flightOrders, ...hotelOrders])], ctripChanges: changeLoans, ctripDocuments: documents,
    ...(reason ? { reason } : {}), hotels: hotels.map(({ file, arrival, departure, nights }) => ({ file, arrival, departure, nights })), warnings };
}

const FIELDS: Record<ItineraryItem['type'], { text: string[]; optional?: string[]; numbers?: string[]; flags?: string[] }> = {
  train: { text: ['file', 'passenger', 'number', 'date', 'time', 'from', 'to', 'fromStation', 'toStation', 'fare', 'seat', 'invoiceNumber'], flags: ['refund'] },
  flight: { text: ['file', 'order', 'number', 'date', 'time', 'arriveDate', 'arriveTime', 'from', 'to', 'fromCode', 'toCode', 'total'], optional: ['passenger'], flags: ['rebooked', 'orderAmount', 'abroad'] },
  flight_other: { text: ['file', 'order', 'total'], optional: ['change'] },
  hotel: { text: ['file', 'guest', 'arrival', 'departure', 'amount'], optional: ['order', 'hotelName'], numbers: ['nights'], flags: ['prepaid'] },
  hotel_invoice: { text: ['file', 'amount', 'seller', 'date'] },
  meeting_invoice: { text: ['file', 'amount', 'seller', 'date'] },
  flight_invoice: { text: ['file', 'amount', 'seller', 'date'] },
  other_invoice: { text: ['file', 'amount', 'seller', 'date'] },
  document: { text: ['file', 'title'] },
  unknown: { text: ['file', 'reason'] },
};
const DATE_FIELDS = new Set(['date', 'arriveDate', 'arrival', 'departure']);
const MONEY_FIELDS = new Set(['fare', 'total', 'amount']);

/** Items sent back by the page, re-checked field by field before buildItinerary sees them. */
export function sanitizeItems(value: unknown): ItineraryItem[] | undefined {
  if (!Array.isArray(value) || value.length > 200) return undefined;
  const items: ItineraryItem[] = [];
  for (const raw of value) {
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
    const spec = data && typeof data.type === 'string' && Object.hasOwn(FIELDS, data.type) ? FIELDS[data.type as ItineraryItem['type']] : undefined;
    if (!data || !spec) return undefined;
    const item: Record<string, unknown> = { type: data.type };
    for (const key of spec.text) {
      const text = data[key];
      if (typeof text !== 'string' || text.length > 300 || /[\u0000-\u001f]/.test(text)) return undefined;
      if (DATE_FIELDS.has(key) && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
      if (MONEY_FIELDS.has(key) && text !== '' && !/^\d{1,9}\.\d{2}$/.test(text)) return undefined;
      item[key] = text;
    }
    for (const key of spec.optional ?? []) {
      const text = data[key];
      if (text === undefined || text === '') continue;
      if (typeof text !== 'string' || text.length > 30 || /[\u0000-\u001f]/.test(text)) return undefined;
      if (key === 'change' && text !== '改签' && text !== '退票') return undefined;
      item[key] = text;
    }
    for (const key of spec.numbers ?? []) {
      if (!Number.isInteger(data[key]) || (data[key] as number) < 0 || (data[key] as number) > 366) return undefined;
      item[key] = data[key];
    }
    for (const key of spec.flags ?? []) item[key] = data[key] === true;
    if (data.type === 'hotel' && Array.isArray(data.alternatives)) {
      const options = data.alternatives.filter((option): option is { arrival: string; departure: string } => Boolean(option)
        && typeof option === 'object' && [option.arrival, option.departure].every(date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)))
        .slice(0, 2).map(option => ({ arrival: option.arrival, departure: option.departure }));
      if (options.length > 1) item.alternatives = options;
    }
    items.push(item as ItineraryItem);
  }
  return items;
}
