/** 票据 of a 境内差旅单, all in one place: every file is parsed on this machine and sorted into 发票 (uploaded to
 * OA's 票夹 with the form) and 其他票据 (parsed only, never stored); then the travellers and legs, the 携程借款单
 * and, through them, the amounts are filled in. */
import { $, api, droppedFiles, dropZone, leave, MAX_INVOICE_BYTES, option, pending, readFile, rowButton, state, toast } from './core.js';
import { addInvoices, renderInvoices } from './invoices.js';
import { blankLeg, lookupTraveller, paintBorrows, paintPrepaid, paintPurpose, renderCtripPicked, renderPrepaidPicked, renderTravellers, VEHICLES } from './travel.js';
import { describeMatch, matchPrepaid } from './prepaid-match.js';
import { describeCtripAttention, feeLabel, picksOf, reconcileCtrip } from './ctrip-orders.js';

const ITINERARY_TYPES = { train: '火车票', flight: '机票订单', flight_other: '携程退改', hotel: '酒店水单', hotel_invoice: '住宿发票',
  meeting_invoice: '会议注册发票', flight_invoice: '机票行程单', other_invoice: '其他发票', document: '通知/日程', unknown: '未识别' };
/** What OA's 票夹 takes: every 全电发票, the rail e-ticket included. The rest is read for the legs only. */
const INVOICE_TYPES = new Set(['train', 'hotel_invoice', 'meeting_invoice', 'flight_invoice', 'other_invoice']);
const ITINERARY_EXT = /\.(pdf|docx|png|jpe?g)$/i;
const fileKey = file => `${file.name}|${file.size}|${file.lastModified}`;
/** applied: the travellers as last filled in from the 票据, so a later file may refill them while nobody edited them.
 * picked: `fund|order` loans already picked for the user once (an unpicked one is not picked again). */
state.itinerary = { files: [], cache: new Map(), result: null, seq: 0, applied: null, picked: new Set(), auto: new Set(), feeLegs: new Map(), asLeg: new Map() };

const isInvoiceEntry = entry => entry.status === 'done' && entry.items.some(item => INVOICE_TYPES.has(item.type));

function itemSummary(item) {
  switch (item.type) {
    case 'train': return `${item.date} ${item.time} ${item.number} ${item.fromStation}→${item.toStation} ${item.seat} ${item.fare} 元${item.passenger ? `，乘车人 ${item.passenger}` : ''}${item.refund ? '（退票）' : ''}`;
    case 'flight': return `${item.date} ${item.time} ${item.number} ${item.from}→${item.to}（${item.fromCode}→${item.toCode}）${item.total ? `实付 ${item.total} 元，` : ''}携程订单 ${item.order}`
      + (item.abroad ? '；境外航段，不计入境内差旅单的行程和金额' : '');
    case 'flight_other': return item.change
      ? `携程订单 ${item.order} 的${item.change}结算${item.total ? ` ${item.total} 元` : ''}（${item.change === '改签' ? '差价、改签手续费' : '退票费'}），没有航班信息，不生成行程`
      : `携程订单 ${item.order}${item.total ? `，金额 ${item.total} 元` : ''}：没有读出航班（出发、到达和航班号），请上传该订单的出行单或订单确认单，或按借款单补一段行程`;
    case 'hotel': {
      // A DD/MM vs MM/DD folio is settled against the trip by the server.
      const stay = state.itinerary.result?.hotels?.find(hotel => hotel.file === item.file) ?? item;
      const ctrip = item.order ? `${item.hotelName ? `${item.hotelName}，` : ''}携程订单 ${item.order}${item.prepaid ? '，公司预付（冲携程借款单）' : ''}，` : '';
      return `${ctrip}${stay.arrival} 至 ${stay.departure}，${stay.nights} 晚${item.amount ? `，${item.amount} 元` : ''}${item.guest ? `，${item.guest}` : ''}`;
    }
    case 'hotel_invoice': case 'meeting_invoice': case 'other_invoice':
      return `${item.amount} 元${item.seller ? `，${item.seller}` : ''}${item.date ? `，开票 ${item.date}` : ''}`;
    case 'flight_invoice': return `${item.amount} 元${item.seller ? `，${item.seller}` : ''}；机票费用按携程订单的实付金额计`;
    case 'document': return item.title;
    default: return item.reason;
  }
}

/** The 票据 plus invoices picked from OA's 票夹 that came with a file (their 住宿/会议 amounts count too). */
function itinerarySources() {
  const own = state.itinerary.files.map(entry => ({ entry, file: entry.file }));
  const invoices = state.invoices.filter(item => item.file && !own.some(source => fileKey(source.file) === fileKey(item.file)))
    .filter((item, index, list) => list.findIndex(other => other.file === item.file) === index)
    .map(item => ({ entry: null, file: item.file }));
  return [...own, ...invoices];
}

async function parseItineraryFile(file) {
  const key = fileKey(file);
  if (!state.itinerary.cache.has(key)) {
    const run = (async () => {
      if (file.size > MAX_INVOICE_BYTES) throw new Error('超过 8 MB');
      // OCR of a scan or a picture takes a while.
      return (await api('POST', '/api/travel/parse', { name: file.name, base64: await readFile(file) }, { timeoutMs: 180_000 })).items;
    })();
    state.itinerary.cache.set(key, run);
    run.catch(() => state.itinerary.cache.delete(key));
  }
  return state.itinerary.cache.get(key);
}

function addItineraryFiles(files) {
  const usable = files.filter(file => ITINERARY_EXT.test(file.name) && !file.name.startsWith('.'));
  const fresh = usable.filter(file => !state.itinerary.files.some(entry => fileKey(entry.file) === fileKey(file)));
  for (const file of fresh) state.itinerary.files.push({ id: ++state.itinerary.seq, file, status: 'parsing', items: [] });
  const skipped = files.length - usable.length;
  if (skipped) toast(`已忽略 ${skipped} 个不是 PDF、Word 或图片的文件。`);
  renderItinerary();
  rebuildItinerary();
}

/** A 票据 that is an invoice goes to 发票 (OA's 票夹) as soon as it is recognized. */
function fileInvoices() {
  const fresh = state.itinerary.files.filter(entry => isInvoiceEntry(entry)
    && !state.invoices.some(item => item.file && fileKey(item.file) === fileKey(entry.file)));
  if (fresh.length) addInvoices(fresh.map(entry => entry.file));
}

function removeFile(entry) {
  state.itinerary.files = state.itinerary.files.filter(other => other !== entry);
  // Its invoice rows (one per page of a multi-invoice PDF) leave 发票 with it.
  const kept = state.invoices.filter(item => !(item.file && fileKey(item.file) === fileKey(entry.file)));
  if (kept.length !== state.invoices.length) { state.invoices = kept; renderInvoices(); }
  renderItinerary();
  rebuildItinerary();
}

let itinerarySeq = 0;
/** Parses what is not parsed yet (three at a time), asks the server to assemble the legs, then fills them in. */
async function rebuildItinerary() {
  const seq = ++itinerarySeq;
  const sources = itinerarySources();
  if (!sources.length) { state.itinerary.result = null; autoApply(); unpickOrphans(); return renderItinerary(); }
  const queue = [...sources];
  const items = new Map();
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
    while (queue.length) {
      const source = queue.shift();
      try {
        const parsed = await parseItineraryFile(source.file);
        items.set(source, parsed);
        if (source.entry) Object.assign(source.entry, { status: 'done', items: parsed });
      } catch (error) {
        if (error.status === 401) return leave('学校 OA 登录已失效，请重新登录。');
        if (source.entry) Object.assign(source.entry, { status: 'error', message: error.message });
      }
      if (seq === itinerarySeq) { fileInvoices(); renderItinerary(); }
    }
  }));
  if (seq !== itinerarySeq) return;
  const all = sources.flatMap(source => items.get(source) ?? []);
  try {
    state.itinerary.result = all.length ? (await api('POST', '/api/travel/itinerary', { items: all })).itinerary : null;
  } catch (error) {
    state.itinerary.result = { groups: [], ctripOrders: [], ctripChanges: [], ctripDocuments: [], warnings: [`行程整理失败：${error.message}`] };
  }
  if (seq !== itinerarySeq) return;
  autoApply();
  unpickOrphans();
  pickBorrows();
  pickPrepaid();
  renderItinerary();
  // The 事由 come from the 票据 whether or not they give legs (a notice alone).
  paintPurpose();
}

/** A rebooked flight's 携程 order, and a rail leg's 座位等级, kept on the leg out of sight: not compared (travellerShape)
 * and not sent (collectTravel). */
function withFareOrder(leg, order, source = {}) {
  if (order) Object.defineProperty(leg, 'fareOrder', { value: order, enumerable: false, configurable: true });
  // Nights of the stays the 票据 read (the 住宿费's leg): the lodging standard counts them (travel.js lodgingNights).
  if (Number.isInteger(source.nights) && source.nights > 0) {
    Object.defineProperty(leg, 'nights', { value: source.nights, enumerable: false, writable: true, configurable: true });
  }
  if (source.seat) {
    Object.defineProperty(leg, 'seat', { value: source.seat, enumerable: false, writable: true, configurable: true });
    // The fare as the ticket gives it: a 交通费 lowered from it is taken as changed to the 二等座 standard (travel.js).
    Object.defineProperty(leg, 'ticketFare', { value: source.trafficExpense ?? '', enumerable: false, writable: true, configurable: true });
  }
  trackLeg(leg, source.order ?? '', source.changeFee ?? '');
  return leg;
}

/** A leg's amounts as the 票据 gave them and as the program last filled them (applyLoanAmounts): out of sight, so neither
 * compared (travellerShape) nor sent (collectTravel). `order`: the 携程 order of a flight leg; `fee`: its 退改签 fee on 其他. */
function trackLeg(leg, order = '', fee = '') {
  const base = { traffic: leg.trafficExpense, other: leg.otherAmount, fee };
  Object.defineProperty(leg, 'ctrip', { value: { order, base, fees: [], auto: { traffic: base.traffic, other: base.other } },
    enumerable: false, writable: true, configurable: true });
  return leg;
}

/** What the 票据 put in each leg and traveller, as they last filled them: a field still equal to it follows the 票据 when they
 * change (a file added or deleted), one the user changed is kept (mergeItinerary). */
const LEG_FIELDS = ['startDate', 'startAddress', 'arriveDate', 'arriveAddress', 'vehicle', 'trafficExpense', 'travelDays', 'subsidyAmount',
  'hotelExpense', 'meetingAmount', 'otherAmount'];
const filledAs = new WeakMap();
const travellerFrom = new WeakMap();
const snapshot = leg => Object.fromEntries(LEG_FIELDS.map(key => [key, String(leg[key] ?? '')]));
const same = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();
/** A field the program changes after filling (applyLoanAmounts): still the 票据's when it was before. */
function refill(leg, key, value) {
  const filled = filledAs.get(leg);
  if (filled && same(filled[key], leg[key])) filled[key] = String(value);
  leg[key] = value;
}
/** A leg as the 票据 give it. */
const legFromResult = leg => withFareOrder({ startDate: leg.startDate, startAddress: leg.startAddress, arriveDate: leg.arriveDate,
  arriveAddress: leg.arriveAddress, vehicle: leg.vehicle, trafficExpense: leg.trafficExpense, travelDays: String(leg.travelDays),
  subsidyAmount: '', hotelExpense: leg.hotelExpense, meetingAmount: leg.meetingAmount, otherAmount: leg.otherAmount ?? '' }, leg.fareOrder, leg);
/** The same leg in two lists of the 票据: its day, route and vehicle as they filled it. */
const legKey = values => ['startDate', 'startAddress', 'arriveAddress', 'vehicle'].map(key => String(values[key] ?? '').trim()).join('|');

/** A leg with something in it (a blank one of an empty form holds no fee). */
const legFilled = leg => Boolean(leg.startDate || leg.startAddress.trim() || leg.arriveAddress.trim() || String(leg.trafficExpense).trim());
/** Every leg of every traveller, with where it is. */
const allLegs = () => (state.travellers ?? []).flatMap((traveller, ti) => traveller.legs.map((leg, li) => ({ leg, ti, li })));

/** 退改 documents of orders with no flight: their fee goes on 其他 of a leg; one made into a leg (asLeg) is that leg's. */
const feeDocs = () => (state.itinerary.result?.ctripDocuments ?? []).filter(item => item.kind === 'change' && !state.itinerary.asLeg.has(item.order));
/** The leg a fee goes on: the one chosen, while it is still there, else the first filled leg. */
function feeTarget(order) {
  const legs = allLegs().filter(entry => legFilled(entry.leg));
  const chosen = state.itinerary.feeLegs.get(order);
  return (legs.find(entry => entry.leg === chosen) ?? legs[0])?.leg;
}
/** 交通费 and 退改签 fee of each 携程 order's legs from its 携程借款单 (the truth) once they are listed, the documents' amounts
 * otherwise; the fee goes on 其他 of the order's first leg. Only a value the program put there is replaced: one typed by
 * hand stays. */
function applyLoanAmounts() {
  const rows = new Map(ctripRows().map(row => [row.order, row]));
  const toCents = value => Math.round(Number(String(value || '0').replace(/,/g, '')) * 100) || 0;
  // Still as the 票据 filled them, before these amounts change: they stay so after.
  const untouched = travellerShape() === state.itinerary.applied;
  // 退改 fees without their flight, each on its leg: the loan's 未还 once listed, the document's amount before.
  const placed = new Map();
  for (const doc of feeDocs()) {
    const leg = feeTarget(doc.order), row = rows.get(doc.order);
    // Only a fee whose order is found in the fund's 携程借款单: none before a fund, none without its loan.
    if (row?.status !== 'fee') continue;
    const amount = row.outstanding;
    if (!leg || !toCents(amount)) continue;
    if (!leg.ctrip) trackLeg(leg);
    placed.set(leg, [...(placed.get(leg) ?? []), { order: doc.order, label: feeLabel(doc), amount }]);
  }
  let changed = 0;
  const seen = new Set();
  for (const { leg } of allLegs()) {
    if (!leg.ctrip) continue;
    const { order, base, auto } = leg.ctrip, row = order ? rows.get(order) : undefined, first = Boolean(order) && !seen.has(order);
    if (order) seen.add(order);
    let traffic = base.traffic, otherCents = toCents(base.other);
    const fees = [];
    if (row?.status === 'by_loan') {
      traffic = first ? row.split.ticket : '0.00';
      // 其他: what else the 票据 put there (an invoice), plus the loan's 退改签 fee on the order's first leg. The documents'
      // fee (base.fee) is never on the leg: a 退改 fee is filled in only from its loan.
      if (first && toCents(row.split.change)) {
        otherCents += toCents(row.split.change);
        fees.push({ order, label: '退改签费用', amount: row.split.change });
      }
    }
    for (const fee of placed.get(leg) ?? []) { otherCents += toCents(fee.amount); fees.push(fee); }
    if (JSON.stringify(fees) !== JSON.stringify(leg.ctrip.fees)) { leg.ctrip.fees = fees; changed++; }
    const other = otherCents ? (otherCents / 100).toFixed(2) : '';
    if (String(leg.trafficExpense).trim() === String(auto.traffic).trim() && leg.trafficExpense !== traffic) { refill(leg, 'trafficExpense', traffic); changed++; }
    if (String(leg.otherAmount).trim() === String(auto.other).trim() && leg.otherAmount !== other) { refill(leg, 'otherAmount', other); changed++; }
    leg.ctrip.auto = { traffic, other };
  }
  if (!changed) return;
  renderTravellers();
  if (untouched) state.itinerary.applied = travellerShape();
}

/** A leg made from a 退改 document's loan (its fee being the ticket itself): route from the loan's 摘要 (携程机票#…上海至广州_…),
 * 交通费 the loan's 未还, by air; the dates are the user's to fill in (they are checked before submitting). */
function addLoanLeg(order) {
  const row = ctripRows().find(item => item.order === order);
  const loan = row?.loans?.[0];
  if (!loan) return;
  const route = String(loan.remark ?? '').match(/([\u4e00-\u9fa5]{2,10})至([\u4e00-\u9fa5]{2,10})/);
  const traveller = state.travellers[0];
  const leg = trackLeg({ ...blankLeg(), vehicle: 'aircraft', startAddress: route?.[1] ?? '', arriveAddress: route?.[2] ?? '' }, order);
  // An empty form's one blank leg is taken; otherwise the leg is added after the others.
  if (traveller.legs.length === 1 && !legFilled(traveller.legs[0])) traveller.legs = [leg];
  else traveller.legs.push(leg);
  // The leg chosen for its fee is kept: undone, the fee goes back there.
  state.itinerary.asLeg.set(order, leg);
  renderTravellers();
  applyLoanAmounts();
  renderItinerary();
  toast(`已按携程借款单补一段行程（${leg.startAddress || '出发地'} → ${leg.arriveAddress || '目的地'}），请填写启程、到达日期和天数。`);
}

/** The leg made from an order taken out again; the order's fee goes back on 其他. */
function removeLoanLeg(order) {
  const leg = state.itinerary.asLeg.get(order);
  state.itinerary.asLeg.delete(order);
  for (const traveller of state.travellers) {
    const at = traveller.legs.indexOf(leg);
    if (at >= 0) { traveller.legs.splice(at, 1); if (!traveller.legs.length) traveller.legs.push(blankLeg()); }
  }
  renderTravellers();
  applyLoanAmounts();
  renderItinerary();
}

/** Under the 票据: where each 退改 fee without its flight goes — 计入 [leg], or 按借款单补一段行程 (when it is the ticket). */
function renderFees() {
  const box = $('ctrip-fees');
  if (!box) return;
  const docs = (state.itinerary.result?.ctripDocuments ?? []).filter(item => item.kind === 'change');
  const rows = new Map(ctripRows().map(row => [row.order, row]));
  box.hidden = !docs.length;
  const legs = allLegs().filter(entry => legFilled(entry.leg));
  box.replaceChildren(...(docs.length ? [Object.assign(document.createElement('p'), { className: 'money-title', textContent: '退改费用（没有对应航班的携程订单）' })] : []),
    ...docs.map(doc => {
      const row = rows.get(doc.order), madeLeg = state.itinerary.asLeg.get(doc.order);
      const line = Object.assign(document.createElement('div'), { className: 'ctrip-fee' });
      const found = row?.status === 'fee';
      line.append(Object.assign(document.createElement('span'), { textContent: found
        ? `携程订单 ${doc.order} 的${feeLabel(doc)} ${row.outstanding} 元（冲借款中已找到该订单，计入“其他”）`
        : `携程订单 ${doc.order} 的${feeLabel(doc)}${doc.amount ? ` ${doc.amount} 元` : ''}：${!state.ctrip?.fund ? '选择经费后在冲借款中查找，找到后才计入行程'
          : row?.status === 'no_loan' ? '冲借款中没有该订单，费用不计入行程' : '正在查找冲借款…'}` }));
      if (madeLeg) {
        const at = allLegs().find(entry => entry.leg === madeLeg);
        line.append(Object.assign(document.createElement('span'), { className: 'hint small',
          textContent: `已按借款单补为第 ${at ? at.ti + 1 : '?'} 位出差人的第 ${at ? at.li + 1 : '?'} 段行程，请填写日期。` }),
          rowButton('撤销', () => removeLoanLeg(doc.order)));
        return line;
      }
      const select = document.createElement('select');
      select.setAttribute('aria-label', `携程订单 ${doc.order} 的${feeLabel(doc)}计入的行程段`);
      const target = feeTarget(doc.order);
      select.append(...(legs.length ? legs.map(entry => Object.assign(option(String(legs.indexOf(entry)),
        `计入第 ${entry.ti + 1} 位出差人第 ${entry.li + 1} 段的“其他”：${entry.leg.startAddress || '?'} → ${entry.leg.arriveAddress || '?'}`), { selected: entry.leg === target }))
        : [option('', '请先添加行程')]));
      select.disabled = !legs.length;
      select.addEventListener('change', () => {
        state.itinerary.feeLegs.set(doc.order, legs[Number(select.value)].leg);
        applyLoanAmounts();
        renderItinerary();
      });
      line.append(select);
      if (row?.loans?.length) line.append(rowButton('这笔是机票款：按借款单补一段行程', () => addLoanLeg(doc.order)));
      return line;
    }));
}
/** The travellers as the user sees them (OA's codes, looked up after, left out). */
const travellerShape = () => JSON.stringify(state.travellers.map(item => [item.name.trim(),
  item.legs.map(leg => Object.values({ ...leg }).map(value => String(value).trim()))]));
const travellersBlank = () => state.travellers.every(item => !item.name.trim()
  && item.legs.every(leg => Object.values(leg).every(value => !String(value).trim() || value === 'train' || value === 'aircraft')));
/** No leg holds anything yet: only a traveller's name or 类别 may have been chosen, which the 票据's legs do not overwrite
 * (applyItinerary keeps a typed name over a ticket's pinyin). */
const legsBlank = () => (state.travellers ?? []).every(item => item.legs.every(leg => !legFilled(leg)));

/** Fills in the legs by itself while the travellers are blank or still as the 票据 last filled them; once edited, only the button does. */
function autoApply() {
  const groups = state.itinerary.result?.groups ?? [];
  if (groups.length && (travellersBlank() || legsBlank() || travellerShape() === state.itinerary.applied)) return applyItinerary(false);
  // Edited by hand, or every 票据 gone: only what still is as the 票据 filled it follows them.
  if ((state.travellers ?? []).some(item => travellerFrom.has(item))) mergeItinerary();
}

/** The 票据 changed (a file added or deleted) after the travellers were edited: each leg the 票据 filled is matched to its
 * leg in the new result by day, route and vehicle. A field still as they filled it takes the new value, one the user
 * changed stays; a leg whose 票据 are gone is removed, a new one added; legs the user added stay. A traveller left with no
 * legs goes when its name is still the 票据's. */
function mergeItinerary() {
  const groups = state.itinerary.result?.groups ?? [];
  const untouched = travellerShape() === state.itinerary.applied;
  const used = new Set();
  let removed = 0, added = 0;
  const merge = (traveller, legs) => {
    const filled = traveller.legs.filter(leg => filledAs.has(leg));
    const kept = new Set();
    const next = legs.map(result => {
      const fresh = legFromResult(result);
      const current = filled.find(leg => !kept.has(leg) && legKey(filledAs.get(leg)) === legKey(fresh));
      if (!current) { filledAs.set(fresh, snapshot(fresh)); added++; return fresh; }
      kept.add(current);
      const before = filledAs.get(current);
      for (const key of LEG_FIELDS) if (same(current[key], before[key])) current[key] = fresh[key];
      filledAs.set(current, snapshot(fresh));
      for (const key of ['ctrip', 'fareOrder', 'seat', 'ticketFare', 'nights']) {
        if (key in fresh) Object.defineProperty(current, key, { value: fresh[key], enumerable: false, writable: true, configurable: true });
        else delete current[key];
      }
      return current;
    });
    removed += filled.length - kept.size;
    // The user's own legs (not from the 票据, not left blank) stay after.
    return [...next, ...traveller.legs.filter(leg => !filledAs.has(leg) && legFilled(leg))];
  };
  const travellers = state.travellers.map(traveller => {
    const from = travellerFrom.get(traveller);
    if (!from) return traveller;
    const group = groups.find(item => !used.has(item) && (item.passenger ?? null) === from.passenger);
    if (group) used.add(group);
    traveller.legs = merge(traveller, group?.legs ?? []);
    if (traveller.legs.length) return traveller;
    // Nothing left: gone when it is still the 票据's traveller, else kept with one blank leg.
    if (same(traveller.name, from.passenger ?? '')) return null;
    traveller.legs = [blankLeg()];
    travellerFrom.delete(traveller);
    return traveller;
  }).filter(Boolean);
  for (const group of groups.filter(item => !used.has(item))) {
    const traveller = { kind: 'staff', code: '', name: group.passenger ?? '', matches: null, legs: [] };
    travellerFrom.set(traveller, { passenger: group.passenger ?? null });
    traveller.legs = merge(traveller, group.legs);
    travellers.push(traveller);
  }
  // A blank traveller of an empty form is not kept beside the others.
  const blank = item => !item.name.trim() && item.legs.every(leg => !legFilled(leg));
  state.travellers = travellers.filter(item => !blank(item));
  if (!state.travellers.length) state.travellers = [{ kind: 'staff', code: '', name: '', matches: null, legs: [blankLeg()] }];
  applyLoanAmounts();
  renderTravellers();
  for (const traveller of state.travellers) if (traveller.name && !traveller.code) lookupTraveller(traveller, renderTravellers);
  state.itinerary.applied = untouched || !groups.length ? travellerShape() : state.itinerary.applied;
  if (removed || added) {
    toast([removed ? `已移除 ${removed} 段票据已删除的行程` : '', added ? `已加入 ${added} 段新识别的行程` : ''].filter(Boolean).join('，')
      + (untouched ? '。' : '；手工改过的内容保留。'));
  }
}

function applyItinerary(ask = true) {
  const result = state.itinerary.result;
  if (!result?.groups.length) return;
  if (ask && !travellersBlank() && !legsBlank() && travellerShape() !== state.itinerary.applied
    && !window.confirm('将用票据识别出的行程替换当前填写的出差人与行程，确定吗？')) return;
  // A traveller already found keeps its 类别 and 学号/工号.
  const before = state.travellers;
  const firstName = before[0]?.name.trim() || '';
  state.itinerary.asLeg = new Map();
  state.itinerary.feeLegs = new Map();
  state.travellers = result.groups.map((group, index) => {
    // A ticket's pinyin (YU JINGYI) is not found in OA: a name typed for the first traveller is kept over it.
    const pinyin = Boolean(group.passenger) && !/[\u4e00-\u9fa5]/.test(group.passenger);
    const name = !index && firstName && (!group.passenger || pinyin) ? firstName : group.passenger ?? '';
    const known = before.find(item => name && item.name.trim() === name) ?? (index ? undefined : before[0]);
    const same = known && known.name.trim() === name;
    const legs = group.legs.map(leg => legFromResult(leg));
    for (const leg of legs) filledAs.set(leg, snapshot(leg));
    const traveller = { kind: known?.kind || 'staff', code: same ? known.code : '', name, matches: same ? known.matches : null, legs };
    travellerFrom.set(traveller, { passenger: group.passenger ?? null });
    return traveller;
  });
  applyLoanAmounts();
  renderTravellers();
  // Each named traveller not found yet is looked up in OA, as if the name had been typed.
  for (const traveller of state.travellers) if (traveller.name && !traveller.code) lookupTraveller(traveller, renderTravellers);
  paintPurpose();
  state.itinerary.applied = travellerShape();
  const legs = result.groups.reduce((sum, group) => sum + group.legs.length, 0);
  toast(`已按票据填入 ${result.groups.length} 位出差人、${legs} 段行程，请逐项核对；补贴按 OA 每日标准计算。`);
}

/** 携程订单核对: the 票据's 携程 orders against the fund's 携程借款单 (null before a fund, undefined while loading). */
function ctripRows() {
  const documents = (state.itinerary.result?.ctripDocuments ?? []).map(item => {
    const leg = state.itinerary.asLeg.get(item.order);
    // Made into a leg: a flight order of that leg, its 交通费 the loan's. Otherwise a fee needs a leg to go on.
    if (leg) return { ...item, kind: 'flight', amount: '', ticket: '', changeFee: '', hasLeg: true };
    return item.kind === 'change' ? { ...item, hasLeg: Boolean(feeTarget(item.order)) } : item;
  });
  const { fund, loaded, borrows } = state.ctrip ?? {};
  return reconcileCtrip(documents, !fund || state.ctrip.failed ? null : loaded ? borrows : undefined);
}
/** The loans of the orders with a leg, once the fund's loans are listed; each is picked for the user once. */
function pickBorrows() {
  const { fund, borrows, picked } = state.ctrip;
  if (!fund || !state.ctrip.loaded) return;
  const wanted = picksOf(ctripRows());
  const once = order => !picked.some(item => item.order === order) && !state.itinerary.picked.has(`${fund}|${order}`);
  const found = borrows.filter(item => wanted.includes(item.order) && once(item.order));
  if (!found.length) return;
  for (const item of found) { state.itinerary.picked.add(`${fund}|${item.order}`); state.itinerary.auto.add(`${fund}|${item.order}`); }
  picked.push(...found);
  renderCtripPicked();
  paintBorrows();
  toast(`已按订单号勾选 ${found.length} 张携程借款单，按未清余额冲账。`);
}

/** The 会议注册发票 among the 票据 read. */
const meetingInvoices = () => state.itinerary.files.filter(entry => entry.status === 'done')
  .flatMap(entry => entry.items.filter(item => item.type === 'meeting_invoice'));
/** `fund|order` keys of 预付借款单 picked for the user once: one the user removed is not picked again. */
const prepaidKey = order => `prepaid|${state.prepaid.fund}|${order}`;

/** A 会议注册费 paid to the organiser in advance: its 预付借款单 (amount, then 摘要), picked once for the user. */
function pickPrepaid() {
  const invoices = meetingInvoices();
  const { borrows, picked } = state.prepaid ?? {};
  if (!invoices.length || !borrows?.length) return;
  const taken = [...picked.map(item => item.order), ...borrows.map(item => item.order).filter(order => state.itinerary.picked.has(prepaidKey(order)))];
  const found = matchPrepaid(invoices, borrows, taken).picks.map(order => borrows.find(item => item.order === order));
  if (!found.length) return;
  for (const item of found) { state.itinerary.picked.add(prepaidKey(item.order)); state.itinerary.auto.add(prepaidKey(item.order)); }
  picked.push(...found);
  renderPrepaidPicked();
  paintPrepaid();
  toast(`已按会议注册发票的金额勾选 ${found.length} 张预付借款单，按未清余额冲账；如注册费是自己垫付的，请在“出差人与行程”中取消。`);
}

/** Loans picked for the user by a 票据 no longer there (removed, or 清空票据) are unpicked, and picked again should it come
 * back; loans picked by hand stay (`auto` holds those still picked as the 票据 picked them). */
function unpickOrphans() {
  forgetUnpicked();
  const { auto } = state.itinerary;
  let changed = false;
  if (state.ctrip?.fund) {
    const { fund } = state.ctrip;
    const wanted = state.itinerary.result ? picksOf(ctripRows()) : [];
    const gone = state.ctrip.picked.filter(item => auto.has(`${fund}|${item.order}`) && !wanted.includes(item.order));
    if (gone.length) {
      state.ctrip.picked = state.ctrip.picked.filter(item => !gone.includes(item));
      for (const item of gone) { state.itinerary.picked.delete(`${fund}|${item.order}`); auto.delete(`${fund}|${item.order}`); }
      renderCtripPicked();
      paintBorrows();
      changed = true;
    }
  }
  if (state.prepaid?.fund) {
    const invoices = meetingInvoices(), borrows = state.prepaid.borrows ?? [];
    const wanted = invoices.length && borrows.length ? matchPrepaid(invoices, borrows).picks : [];
    const gone = state.prepaid.picked.filter(item => auto.has(prepaidKey(item.order)) && !wanted.includes(item.order));
    if (gone.length) {
      state.prepaid.picked = state.prepaid.picked.filter(item => !gone.includes(item));
      for (const item of gone) { state.itinerary.picked.delete(prepaidKey(item.order)); auto.delete(prepaidKey(item.order)); }
      renderPrepaidPicked();
      paintPrepaid();
      changed = true;
    }
  }
  if (changed && state.travellers) applyLoanAmounts();
}

/** A loan the 票据 picked and the user unpicked is no longer theirs: picked again by hand, it stays. */
function forgetUnpicked() {
  const held = new Set([...(state.ctrip?.picked ?? []).map(item => `${state.ctrip.fund}|${item.order}`),
    ...(state.prepaid?.picked ?? []).map(item => prepaidKey(item.order))]);
  for (const key of state.itinerary.auto) if (!held.has(key)) state.itinerary.auto.delete(key);
}

/** What became of each 会议注册发票: written off against a 预付借款单, or reimbursed. */
function prepaidStatus() {
  const invoices = meetingInvoices();
  if (!invoices.length) return '';
  const { fund, borrows, picked } = state.prepaid ?? {};
  if (!fund) return '会议注册发票：选择经费后，按金额和摘要查找先对公支付的预付借款单。';
  if (!borrows?.length) return '会议注册发票：正在查询或该经费下没有未清的预付借款单，按自己垫付报销。';
  return describeMatch(matchPrepaid(invoices, borrows), picked.map(item => item.order)).join(' ');
}

/** What became of the 携程 orders read from the flights and the 退改 pages. */
function ctripStatus() {
  if (state.ctrip?.fund && state.ctrip.failed) return `携程借款单查询失败：${state.ctrip.failed}，请重新选择经费。`;
  return describeCtripAttention(ctripRows(), (state.ctrip?.picked ?? []).map(item => item.order)).join(' ');
}

function renderItinerary() {
  const { files, result } = state.itinerary;
  $('itinerary-result').hidden = !files.length;
  const row = (cells, className = '') => {
    const tr = document.createElement('tr');
    tr.className = className;
    for (const value of cells) {
      const td = document.createElement('td');
      td.append(value);
      tr.append(td);
    }
    return tr;
  };
  const destination = entry => {
    const invoice = isInvoiceEntry(entry);
    return Object.assign(document.createElement('span'), { className: invoice ? 'badge' : 'badge plain', textContent: invoice ? '上传票夹' : '仅解析' });
  };
  const fileRows = entry => {
    const remove = rowButton('删除', () => removeFile(entry), 'danger');
    if (entry.status === 'parsing') return [row([entry.file.name, pending(document.createElement('span'), '识别中'), '', '', remove], 'pending')];
    if (entry.status === 'error') return [row([entry.file.name, '识别失败', entry.message, '', remove], 'bad')];
    return entry.items.map((item, index) => row([index ? '' : entry.file.name, (item.type === 'hotel' && item.order ? '携程酒店订单' : item.type === 'flight_other' && !item.change ? '携程机票（未读出航段）' : item.type === 'flight' && item.abroad ? '境外机票（不计入）' : ITINERARY_TYPES[item.type] || item.type), itemSummary(item),
      index ? '' : destination(entry), index ? '' : remove], item.type === 'unknown' || item.type === 'flight_other' || item.abroad ? 'bad' : ''));
  };
  const group = (title, entries) => (entries.length ? [Object.assign(document.createElement('tr'), { className: 'group' }), ...entries.flatMap(fileRows)] : [])
    .map((tr, index) => {
      if (index) return tr;
      tr.append(Object.assign(document.createElement('th'), { colSpan: 5, textContent: `${title}（${entries.length}）` }));
      return tr;
    });
  const done = files.filter(entry => entry.status === 'done');
  $('itinerary-file-rows').replaceChildren(
    ...group('发票：提交时上传到 OA 票夹', done.filter(isInvoiceEntry)),
    ...group('其他票据：只在本机解析，不上传', done.filter(entry => !isInvoiceEntry(entry))),
    ...group('正在识别或识别失败', files.filter(entry => entry.status !== 'done')));
  const groups = result?.groups ?? [];
  $('itinerary-review').hidden = !result;
  $('itinerary-preview').replaceChildren(...groups.map(item => {
    const box = document.createElement('div');
    box.className = 'itinerary-group';
    const title = document.createElement('h3');
    title.textContent = `识别出的行程 · 出差人：${item.passenger ?? '（机票上读不出姓名，填入第一位出差人）'}，${item.legs.length} 段`;
    const scroll = document.createElement('div');
    scroll.className = 'table-scroll';
    const table = document.createElement('table');
    table.className = 'invoices';
    const head = document.createElement('tr');
    head.append(...['启程', '出发地', '到达', '目的地', '交通工具', '交通费', '天数', '住宿费', '会务/注册费', '其他', '来源']
      .map(text => Object.assign(document.createElement('th'), { textContent: text })));
    const body = document.createElement('tbody');
    body.append(...item.legs.map(leg => {
      const tr = row([leg.startDate, leg.startAddress, leg.arriveDate, leg.arriveAddress, VEHICLES[leg.vehicle], leg.trafficExpense,
        String(leg.travelDays), leg.hotelExpense || '—', leg.meetingAmount || '—', leg.otherAmount || '—', leg.source]);
      tr.lastChild.className = 'source';
      return tr;
    }));
    const thead = document.createElement('thead');
    thead.append(head);
    table.append(thead, body);
    scroll.append(table);
    box.append(title, scroll);
    return box;
  }));
  $('itinerary-warnings').replaceChildren(...(result?.warnings ?? []).map(text => Object.assign(document.createElement('li'), { textContent: text })));
  const applied = groups.length && travellerShape() === state.itinerary.applied;
  // Only what needs a look: the 票据 notes above and the fee list below say the rest.
  $('itinerary-status').textContent = [groups.length && !applied ? '出差人与行程有手工修改：增删票据时只更新没有改过的内容，改过的保留；需要全部按票据重填时点“用票据重新填入”。' : '',
    ctripStatus(), prepaidStatus()].filter(Boolean).join(' ');
  $('itinerary-apply').disabled = files.some(entry => entry.status === 'parsing') || !groups.length;
  renderFees();
}

function resetItinerary() {
  Object.assign(state.itinerary, { files: [], result: null, applied: null, feeLegs: new Map(), asLeg: new Map() });
  unpickOrphans();
  Object.assign(state.itinerary, { picked: new Set(), auto: new Set() });
  renderItinerary();
}

function initItinerary() {
  for (const input of [$('itinerary-files'), $('itinerary-folder')]) {
    input.addEventListener('change', () => { addItineraryFiles([...input.files]); input.value = ''; });
  }
  $('itinerary-pick-files').addEventListener('click', () => $('itinerary-files').click());
  $('itinerary-pick-folder').addEventListener('click', () => $('itinerary-folder').click());
  // OA's 票夹 picker of 发票, for invoices uploaded earlier.
  $('itinerary-pick-oa').addEventListener('click', () => $('pick-folder-oa').click());
  dropZone($('itinerary-drop'), async transfer => addItineraryFiles(await droppedFiles(transfer)),
    error => toast(`未能读取拖入的文件：${error.message}`, true));
  // Re-reads first, so invoices picked from 票夹 afterwards still count.
  $('itinerary-apply').addEventListener('click', async () => { await rebuildItinerary(); applyItinerary(); renderItinerary(); });
  $('itinerary-clear').addEventListener('click', () => {
    for (const entry of [...state.itinerary.files]) state.invoices = state.invoices.filter(item => !(item.file && fileKey(item.file) === fileKey(entry.file)));
    renderInvoices();
    resetItinerary();
    // Their legs go with them; what the user added or changed by hand stays.
    mergeItinerary();
  });
  // An invoice deleted from 发票: its 票据 goes too once none of its invoices is left, and the legs follow.
  document.addEventListener('invoice-removed', event => {
    const file = event.detail?.file;
    if (!file) return;
    const entry = state.itinerary.files.find(item => fileKey(item.file) === fileKey(file));
    if (entry && !state.invoices.some(item => item.file && fileKey(item.file) === fileKey(file))) removeFile(entry);
    else rebuildItinerary();
  });
  document.addEventListener('ctrip-borrows', () => { pickBorrows(); applyLoanAmounts(); renderItinerary(); });
  document.addEventListener('prepaid-borrows', () => { pickPrepaid(); renderItinerary(); });
  document.addEventListener('prepaid-changed', () => { forgetUnpicked(); renderItinerary(); });
  // A leg or traveller removed: a fee on it moves to the first leg.
  document.addEventListener('legs-changed', () => { applyLoanAmounts(); renderItinerary(); });
  // A failed loan query, or picks changed by hand: the amounts follow the listed loans (or the documents again).
  document.addEventListener('ctrip-changed', () => { forgetUnpicked(); applyLoanAmounts(); renderItinerary(); });
}

/** Picked loans of 携程 orders whose fee is not in the trip (退改 documents without their flight, hotels without a leg). */
function unmatchedPicks() {
  const picked = (state.ctrip?.picked ?? []).map(item => item.order);
  return ctripRows().filter(row => row.status === 'no_leg' && row.loans.some(item => picked.includes(item.order)));
}

export { initItinerary, resetItinerary, unmatchedPicks };
