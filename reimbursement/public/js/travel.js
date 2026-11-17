/** 境内差旅单: drafts, travellers and legs, 携程 and 预付借款单 write-offs, 经费明细, 收款人, the run's progress. */
import { $, balanceText, api, busy, cents, follower, forms, leave, NETWORK_TROUBLE, NEW_FORM, option, pending, PERSON_CODE, registerForm, rowButton, searchable, show,
  showProblems, state, toast, yuan } from './core.js';
import { refreshBudgets, subjectKey } from './funding.js';
import { assessInvoices, invoiceTotal, renderInvoices } from './invoices.js';
// itinerary.js imports this module too: unmatchedPicks is only called when submitting, long after both are loaded.
import { unmatchedPicks } from './itinerary.js';
import { describeScenic, SCENIC_AREAS, scenicMatches } from './scenic-areas.js';
import { splitTrips } from './trips.js';
import { purposeCandidates, purposeTexts } from './purpose.js';

/* ---------- 境内差旅单: travellers and legs, saved over HTTP, never submitted ---------- */
const TRAVEL = '境内差旅单';
const TRAVELLER_KINDS = { staff: '教工', student: '学生' };
/** 每日补贴标准, yuan: what OA returned for 教工/学生 travellers on D209900000044 (2026-10-21). OA states a
 * traveller's rate only once the traveller is saved on a form, so the page shows these; the fill uses
 * and checks OA's own rate. */
const SUBSIDY_RATES = { staff: 180, student: 100 };
const standardSubsidy = (traveller, leg) => {
  const days = Number(leg.travelDays);
  return Number.isInteger(days) && days > 0 ? SUBSIDY_RATES[traveller.kind] * days * 100 : 0;
};
/** 现行住宿标准, yuan per day: one person / a shared room (合住). A hint only; the page never limits 住宿费. */
const LODGING_RATES = {
  beijing: { label: '北京市', staff: [650, 1300], student: [390, 650] },
  guangdong: { label: '广东省', staff: [550, 1100], student: [330, 550] },
  other: { label: '境内其他省市', staff: [500, 1000], student: [300, 500] },
};
const GUANGDONG = /广东|广州|深圳|珠海|汕头|佛山|韶关|湛江|肇庆|江门|茂名|惠州|梅州|汕尾|河源|阳江|清远|东莞|中山|潮州|揭阳|云浮/;
/** The standard for a 目的地: 北京, 广东 (the province or one of its cities) or anywhere else; '' until it is typed. */
const lodgingRegion = address => !address.trim() ? '' : /北京/.test(address) ? 'beijing' : GUANGDONG.test(address) ? 'guangdong' : 'other';
function lodgingHint(traveller, leg) {
  const who = traveller.kind === 'student' ? '学生' : '教职工';
  const rate = region => { const [one, shared] = LODGING_RATES[region][traveller.kind]; return `${one} 元/人/晚，合住 ${shared} 元/间/晚`; };
  const region = lodgingRegion(leg.arriveAddress);
  // Named as the 目的地 was typed (长沙, 北京…); the rate is its region's.
  return region ? `住宿标准（${who} · ${leg.arriveAddress.trim()}）：${rate(region)}。仅作提示，不限制填写。`
    : `住宿标准（${who}）：${Object.keys(LODGING_RATES).map(key => `${LODGING_RATES[key].label} ${rate(key)}`).join('；')}。填写目的地后显示对应标准；仅作提示，不限制填写。`;
}
/** 住宿费 over the one-person standard × 天数 of its leg: { amount, limit, days } in cents, or undefined (within it,
 * or 目的地 / 天数 / amount not filled in yet). A warning only; the amount is sent as typed. */
function lodgingOver(traveller, leg) {
  const region = lodgingRegion(leg.arriveAddress);
  const amount = cents(String(leg.hotelExpense).trim());
  const nights = lodgingNights(traveller, leg);
  if (!region || !nights || amount === null) return undefined;
  const limit = LODGING_RATES[region][traveller.kind][0] * nights.count * 100;
  return amount > limit ? { amount, limit, nights: nights.count, from: nights.from } : undefined;
}
/** Nights the 住宿费 of a leg pays for: once a 天数 of its trip is typed, the 天数 its legs hold less one; else the stays
 * the 票据 read (水单, 携程酒店订单) when they say; else the trip's days less one (a 2-day trip has 1 night), or the leg's
 * own 天数 less one when the trip's dates are not all filled in. */
function lodgingNights(traveller, leg) {
  const dated = traveller.legs.every(item => /^\d{4}-\d{2}-\d{2}$/.test(item.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(item.arriveDate));
  const trip = dated ? splitTrips(traveller.legs).find(item => item.legs.includes(leg)) : undefined;
  const legs = trip?.legs ?? [leg];
  // A typed 天数 says how long the stay was, over the 票据; a 天数 beyond the trip's dates is flagged on its own (daysOver).
  if (legs.some(item => item.daysTyped)) {
    const typed = legs.reduce((sum, item) => sum + (Number(item.travelDays) || 0), 0);
    return typed > 1 && Number.isInteger(typed) ? { count: typed - 1, from: `按差旅天数 ${typed} 天` } : undefined;
  }
  if (Number.isInteger(leg.nights) && leg.nights > 0) return { count: leg.nights, from: '按住宿单据' };
  // The nights of the trip the leg belongs to go to the leg holding the 住宿费 (as the 票据 fill it: all on one leg).
  const days = dated ? trip?.days ?? NaN : Number(leg.travelDays);
  const count = Number.isInteger(days) ? days - 1 : 0;
  return count > 0 ? { count, from: dated ? `出差 ${days} 天` : `${days} 天` } : undefined;
}
const VEHICLES = { aircraft: '飞机', train: '火车', car: '汽车', other: '其他' };
const MONEY = /^(0|[1-9]\d{0,8})(\.\d{1,2})?$/;
const TRAVEL_STATUS = { running: ['执行中', ''], completed: ['已保存，未提交', ''], submitted: ['已提交并核验', ''],
  needs_review: ['已结束，请在 OA 核对', 'warn'], failed: ['失败', 'bad'], cancelled: ['已停止', 'bad'] };
const isTravel = () => $('claim-type')?.value === TRAVEL;
const blankLeg = () => ({ startDate: '', startAddress: '', arriveDate: '', arriveAddress: '', vehicle: 'train', trafficExpense: '',
  travelDays: '', subsidyAmount: '', hotelExpense: '', meetingAmount: '', otherAmount: '' });
/** `matches`: OA's people for the typed name — null (not looked up), 'loading', an error text, or the list. */
const blankTraveller = () => ({ kind: 'staff', code: '', name: '', matches: null, legs: [blankLeg()] });

/** 出差人 are found in OA (教工 / 学生 lists, as the OA dialog does) by name, or by 学号/工号 (`query`: what was typed in
 * the 学号/工号 box; OA's search matches both); the 学号/工号 is picked from the result. A pinyin name (from a ticket)
 * finds no one: its 学号/工号 does, and the name becomes OA's. */
function lookupTraveller(traveller, paint, query = traveller.name) {
  clearTimeout(traveller.timer);
  traveller.code = '';
  const name = String(query).trim();
  traveller.matches = name ? 'loading' : null;
  paint();
  if (!name) return;
  const seq = traveller.seq = (traveller.seq || 0) + 1;
  traveller.timer = setTimeout(async () => {
    try {
      const { people } = await api('GET', `/api/oa/travel/people?kind=${traveller.kind}&name=${encodeURIComponent(name)}`);
      if (seq !== traveller.seq) return;
      traveller.matches = people;
      // A 学号/工号 typed in full is the person; else the one person of exactly this name (OA's search also finds names
      // that only contain it), else the one match; namesakes wait for a choice.
      const same = people.filter(item => item.name.replace(/\s+/g, '') === name.replace(/\s+/g, ''));
      const exact = people.find(item => item.code.toLowerCase() === name.toLowerCase())
        ?? (same.length === 1 ? same[0] : people.length === 1 ? people[0] : undefined);
      if (exact) { traveller.code = exact.code; traveller.name = exact.name; syncPayeeCode(); }
    } catch (error) {
      if (seq !== traveller.seq) return;
      if (error.status === 401) return leave('学校 OA 登录已失效，请重新登录。');
      traveller.matches = `查询失败：${error.message}`;
    }
    paint();
  }, 400);
}

function resetTravel() {
  if (!$('travel')) return;
  state.attachmentsEdited = false;
  state.travellers = [blankTraveller()];
  state.ctrip = { fund: '', borrows: [], picked: [] };
  state.prepaid = { fund: '', borrows: [], picked: [] };
  resetMoney();
  $('travel-form-select').replaceChildren(option(NEW_FORM, '＋ 新建境内差旅单'));
  $('ctrip-select').replaceChildren(option('', '请先选择经费'));
  $('ctrip-select').disabled = true;
  $('prepaid-select').replaceChildren(option('', '请先选择经费'));
  $('prepaid-select').disabled = true;
  renderCtripPicked();
  renderPrepaidPicked();
  $('travel-explain').value = '';
  renderTravellers();
}

/** The input of each traveller, leg, line and payee field, so a problem can point at it: fieldOf(leg, 'travelDays'). */
const fields = new WeakMap();
const keep = (row, key, element) => { if (!fields.has(row)) fields.set(row, {}); fields.get(row)[key] = element; return element; };
const fieldOf = (row, key) => fields.get(row)?.[key];
/** A problem for showProblems, with the field(s) to fix. */
const at = (text, ...field) => ({ text, field });

function travelInputCell(leg, key, attrs = {}, onInput) {
  const td = document.createElement('td');
  const input = keep(leg, key, document.createElement('input'));
  Object.assign(input, attrs);
  input.value = leg[key];
  input.addEventListener('input', () => { leg[key] = input.value; onInput?.(); showTravelTotal(); });
  td.append(input);
  return td;
}

/** 携程 退改 fees the 票据 put on a leg's 其他 (see itinerary.js applyLoanAmounts: leg.ctrip.fees). */
const legFees = leg => leg.ctrip?.fees ?? [];

/** 其他: says when it holds a 携程 退改 fee, and that such fees always go here. */
function otherCell(leg, attrs) {
  const td = travelInputCell(leg, 'otherAmount', { ...attrs, placeholder: '退改费用填此处' });
  const fees = legFees(leg);
  td.firstChild.title = fees.length
    ? `含携程退改费用：${fees.map(fee => `订单 ${fee.order} ${fee.label} ${fee.amount} 元`).join('；')}（金额以携程借款单为准）`
    : '机票改签、退票等退改费用一律填入“其他”，交通费只填机票款';
  if (fees.length) td.firstChild.classList.add('has-change-fee');
  return td;
}

/** Under a traveller's legs: which leg's 其他 holds which 携程 退改 fee. */
function changeFeeHint(traveller) {
  const parts = traveller.legs.flatMap((leg, index) => legFees(leg).map(fee => `第 ${index + 1} 段“其他”含携程订单 ${fee.order} 的${fee.label} ${fee.amount} 元`));
  if (!parts.length) return '';
  return Object.assign(document.createElement('p'), { className: 'change-fee-hint',
    textContent: `${parts.join('；')}。机票改签、退票等退改费用一律计入“其他”，交通费只填机票款；金额以携程借款单为准。` });
}

/** ＋ 增加收款人: one element, moved into the last payee's row on each render (it leaves the page with an old row). */
let addPayeeButton;
const payeeAdd = () => (addPayeeButton ??= $('payee-add'));

/** Rebuilt on add/remove only, so typing keeps focus. */
function renderTravellers() {
  $('travellers').replaceChildren(...state.travellers.map((traveller, index) => {
    const card = document.createElement('div');
    card.className = 'traveller';
    const head = document.createElement('div');
    head.className = 'traveller-head';
    const kind = document.createElement('select');
    kind.append(...Object.entries(TRAVELLER_KINDS).map(([value, text]) => option(value, text)));
    kind.value = traveller.kind;
    const field = (label, element) => { const wrap = document.createElement('label'); wrap.className = 'field'; wrap.append(label, element); return wrap; };
    const name = Object.assign(document.createElement('input'), { maxLength: 30, autocomplete: 'off', value: traveller.name, placeholder: '输入姓名，在 OA 中查找' });
    const pick = document.createElement('select');
    const note = document.createElement('p');
    note.className = 'hint small';
    const rate = Object.assign(document.createElement('output'), { className: 'subsidy-rate' });
    // 实际补贴 cells of this card show their standard as placeholder; days and 类别 change it.
    const subsidyCells = [];
    // 住宿费 cells show the lodging standard of their 目的地 and 类别: on hover, and below the table while typing.
    const lodgingCells = [];
    const lodging = Object.assign(document.createElement('p'), { className: 'hint small lodging-hint', hidden: true });
    // Shown while a 住宿费 is being typed, and on its own while any of them is over the standard.
    const paintLodging = () => {
      const warnings = [];
      let focused = '', focusedOver;
      for (const [legIndex, { leg, input }] of lodgingCells.entries()) {
        const region = lodgingRegion(leg.arriveAddress);
        const over = lodgingOver(traveller, leg);
        const warning = over ? `第 ${legIndex + 1} 段（${leg.arriveAddress.trim()}）住宿费 ${yuanOf(over.amount)} 元，超过标准 ${yuanOf(over.limit)} 元`
          + `（${LODGING_RATES[region][traveller.kind][0]} 元/人/晚 × ${over.nights} 晚，${over.from}；合住按 ${LODGING_RATES[region][traveller.kind][1]} 元/间/晚）` : '';
        // What to fill in instead: the standard itself, said in bold.
        const advice = over ? `建议填入费用上限 ${yuanOf(over.limit)} 元` : '';
        input.placeholder = region ? `标准 ${LODGING_RATES[region][traveller.kind][0]}/晚` : '';
        input.title = lodgingHint(traveller, leg) + (warning ? `\n${warning}。${advice}。` : '');
        input.classList.toggle('over-standard', Boolean(over));
        if (warning) warnings.push([warning, advice]);
        if (document.activeElement === input) { focused = lodgingHint(traveller, leg); focusedOver = warning && [warning, advice]; }
      }
      const advised = list => list.flatMap(([warning, advice], at) => [`${at ? '；' : ''}${warning}。`, strong(advice)]);
      lodging.replaceChildren(...(focused ? [focused, ...(focusedOver ? [...advised([focusedOver]), '。'] : [])]
        : warnings.length ? [...advised(warnings), '，仅作提示，不限制填写。'] : []));
      lodging.hidden = !focused && !warnings.length;
      lodging.classList.toggle('over', Boolean(warnings.length) && (!focused || Boolean(focusedOver)));
    };
    // 差旅天数 beyond the days the trips cover, and an 实际补贴 above its standard: said as soon as they are typed, with
    // what to fill in (bold), not only on 提交.
    const days = Object.assign(document.createElement('p'), { className: 'hint small days-hint', hidden: true });
    const paintDays = () => {
      const who = `出差人 ${index + 1}${traveller.name.trim() ? `（${traveller.name.trim()}）` : ''}`;
      const over = daysOver(traveller, who);
      for (const leg of traveller.legs) fieldOf(leg, 'travelDays')?.classList.toggle('over-standard', Boolean(over));
      const subsidies = traveller.legs.map((leg, legIndex) => {
        const high = subsidyOver(traveller, leg, `第 ${legIndex + 1} 段`);
        fieldOf(leg, 'subsidyAmount')?.classList.toggle('over-standard', Boolean(high));
        return high;
      }).filter(Boolean);
      const shown = [over, ...subsidies].filter(Boolean);
      days.replaceChildren(...shown.flatMap(({ text, advice }, at) => [`${at ? '；' : ''}${text}`, strong(advice)]), ...(shown.length ? ['。'] : []));
      days.hidden = !shown.length;
    };
    const paintSubsidies = () => {
      paintLodging();
      paintDays();
      rate.textContent = `${SUBSIDY_RATES[traveller.kind]} 元/天`;
      // Not typed: the standard shows as the field's value, following 天数 and 类别, while leg.subsidyAmount stays ''
      // and is sent so (OA's own standard applies). Typing makes it the user's; emptying it brings the standard back.
      for (const { leg, input } of subsidyCells) {
        const standard = standardSubsidy(traveller, leg);
        const rule = `${TRAVELLER_KINDS[traveller.kind]} ${SUBSIDY_RATES[traveller.kind]} 元/天 × ${Number(leg.travelDays) || 0} 天`;
        if (String(leg.subsidyAmount).trim()) {
          input.classList.remove('subsidy-auto');
          input.title = `${rule}，标准 ${yuanOf(standard)} 元；可改小不可超过，清空恢复标准`;
          continue;
        }
        if (document.activeElement === input) continue;
        input.value = standard ? yuanOf(standard) : '';
        input.placeholder = standard ? '' : '无补贴';
        input.classList.toggle('subsidy-auto', standard > 0);
        input.title = standard ? `按标准自动填入：${rule}；可改小不可超过，保存时以 OA 返回的标准为准` : `${rule}，没有补贴`;
      }
    };
    const notFound = Object.assign(document.createElement('p'), { className: 'traveller-missing', hidden: true });
    notFound.setAttribute('role', 'alert');
    const paint = () => {
      const { matches } = traveller;
      const label = item => `${item.code}　${item.name}${item.dept ? `　${item.dept}` : ''}`;
      if (Array.isArray(matches) && matches.length) {
        pick.replaceChildren(option('', `请选择（OA 中有 ${matches.length} 人）`), ...matches.map(item => option(item.code, label(item))));
        pick.value = traveller.code;
      } else if (Array.isArray(matches)) pick.replaceChildren(option('', `未找到出差人：OA ${TRAVELLER_KINDS[traveller.kind]}中没有“${traveller.lastQuery ?? traveller.name.trim()}”`));
      else if (matches === 'loading') pick.replaceChildren(pending(option('', ''), '正在 OA 中查找…'));
      else pick.replaceChildren(option('', matches || '先输入姓名'));
      pick.disabled = !Array.isArray(matches) || !matches.length;
      if (name.value !== traveller.name && document.activeElement !== name) name.value = traveller.name;
      // Not found: said in red under the row, with what to do; the field it came from is marked.
      const missing = Array.isArray(matches) && !matches.length;
      const query = traveller.lastQuery ?? traveller.name.trim();
      const other = TRAVELLER_KINDS[traveller.kind === 'staff' ? 'student' : 'staff'];
      notFound.hidden = !missing;
      notFound.textContent = !missing ? '' : traveller.lastQuery
        ? `未找到出差人：OA ${TRAVELLER_KINDS[traveller.kind]}中没有学号/工号“${query}”。请核对学号/工号，或把“类别”改为${other}后再查。`
        : `未找到出差人：OA ${TRAVELLER_KINDS[traveller.kind]}中没有“${query}”。${/[A-Za-z]/.test(query) ? '车票上的拼音姓名在 OA 中查不到，' : ''}`
          + `请改成中文姓名，或在“学号 / 工号”旁输入学号/工号查找；也可以把“类别”改为${other}后再查。`;
      name.classList.toggle('not-found', missing && !traveller.lastQuery);
      codeBox.classList.toggle('not-found', missing && Boolean(traveller.lastQuery));
      note.textContent = `出差人 ${index + 1}：`
        + (Array.isArray(matches) && !matches.length ? '按姓名查不到（如车票上的拼音姓名）：请在下方直接输入学号/工号查找。'
          : Array.isArray(matches) && matches.length > 1 && !traveller.code ? '有同名人员，请按学号/工号和部门选择。' : '按姓名在 OA 中查找后选择学号/工号，也可直接输入学号/工号。')
        + '实际补贴留空即按标准 × 天数，保存时以 OA 返回的标准为准。';
      paintSubsidies();
    };
    name.addEventListener('input', () => { traveller.lastQuery = undefined; codeBox.value = ''; traveller.name = name.value; lookupTraveller(traveller, paint); });
    // Or the 学号/工号 itself: OA's search finds a person by it, and a full one picks them (their name replaces the typed one).
    const codeBox = Object.assign(document.createElement('input'), { className: 'code-search', maxLength: 32, autocomplete: 'off',
      placeholder: '或输入学号/工号查找', inputMode: 'text' });
    codeBox.setAttribute('aria-label', '输入学号/工号在 OA 中查找');
    codeBox.addEventListener('input', () => {
      const typed = codeBox.value.trim();
      if (!typed) { traveller.lastQuery = undefined; return lookupTraveller(traveller, paint); }
      if (!/^[A-Za-z0-9]{2,32}$/.test(typed)) return;
      traveller.lastQuery = typed;
      lookupTraveller(traveller, paint, typed);
    });
    kind.addEventListener('change', () => { traveller.kind = kind.value; lookupTraveller(traveller, paint); showTravelTotal(); });
    pick.addEventListener('change', () => {
      traveller.code = pick.value;
      const match = Array.isArray(traveller.matches) ? traveller.matches.find(item => item.code === pick.value) : undefined;
      if (match) { traveller.name = match.name; name.value = match.name; }
      syncPayeeCode();
    });
    paint();
    keep(traveller, 'name', name); keep(traveller, 'code', pick);
    const codeCell = Object.assign(document.createElement('div'), { className: 'code-pick' });
    codeCell.append(pick, codeBox);
    head.append(field('类别', kind), field('补贴标准', rate), field('姓名', name), field('学号 / 工号', codeCell), note,
      rowButton('删除出差人', () => { state.travellers.splice(index, 1); if (!state.travellers.length) state.travellers.push(blankTraveller()); renderTravellers();
        document.dispatchEvent(new CustomEvent('legs-changed')); }, 'danger'), notFound);
    const scroll = document.createElement('div');
    scroll.className = 'table-scroll';
    const table = document.createElement('table');
    table.className = 'invoices legs';
    const headRow = document.createElement('tr');
    headRow.append(...['启程日期', '出发地', '到达日期', '目的地', '交通工具', '交通费', '天数', '实际补贴', '住宿费', '会务/注册费', '其他', '']
      .map(label => { const th = document.createElement('th'); th.textContent = label; return th; }));
    headRow.children[10].title = '机票改签、退票等退改费用一律填入“其他”，交通费只填机票款';
    headRow.children[10].append(Object.assign(document.createElement('small'), { className: 'th-note', textContent: '（含退改费）' }));
    const thead = document.createElement('thead');
    thead.append(headRow);
    const body = document.createElement('tbody');
    body.append(...traveller.legs.map((leg, legIndex) => {
      const row = document.createElement('tr');
      const vehicle = document.createElement('select');
      vehicle.append(...Object.entries(VEHICLES).map(([value, label]) => option(value, label)));
      vehicle.value = leg.vehicle;
      vehicle.addEventListener('change', () => { leg.vehicle = vehicle.value; paintFirstClass(); });
      const vehicleCell = document.createElement('td');
      vehicleCell.append(vehicle);
      const remove = document.createElement('td');
      remove.className = 'actions';
      remove.append(rowButton('删除', () => { traveller.legs.splice(legIndex, 1); renderTravellers(); document.dispatchEvent(new CustomEvent('legs-changed')); }, 'danger'));
      const money = { inputMode: 'decimal' };
      const subsidyCell = travelInputCell(leg, 'subsidyAmount', { inputMode: 'decimal' }, () => paintDays());
      const subsidy = subsidyCell.firstChild;
      subsidyCells.push({ leg, input: subsidy });
      // The standard is selected on focus, so typing replaces it; on leaving, an emptied field shows it again.
      subsidy.addEventListener('focus', () => { if (subsidy.classList.contains('subsidy-auto')) subsidy.select(); });
      subsidy.addEventListener('blur', () => setTimeout(paintSubsidies));
      const hotelCell = travelInputCell(leg, 'hotelExpense', money, () => paintLodging());
      const hotel = hotelCell.firstChild;
      lodgingCells.push({ leg, input: hotel });
      hotel.addEventListener('focus', () => paintLodging());
      // After the blur, the field that has focus is not this one any more.
      hotel.addEventListener('blur', () => setTimeout(paintLodging));
      // Typed 天数 are the user's: the lodging standard counts them (lodgingNights). Not sent (not enumerable).
      const typedDays = () => { Object.defineProperty(leg, 'daysTyped', { value: true, enumerable: false, writable: true, configurable: true }); paintSubsidies(); };
      row.append(travelInputCell(leg, 'startDate', { type: 'date' }, paintSubsidies), travelInputCell(leg, 'startAddress', { maxLength: 32 }),
        travelInputCell(leg, 'arriveDate', { type: 'date' }, paintSubsidies), travelInputCell(leg, 'arriveAddress', { maxLength: 32 }, paintLodging), vehicleCell,
        travelInputCell(leg, 'trafficExpense', { ...money, placeholder: '0' }),
        travelInputCell(leg, 'travelDays', { inputMode: 'numeric', placeholder: '0' }, typedDays),
        subsidyCell, hotelCell,
        travelInputCell(leg, 'meetingAmount', money), otherCell(leg, money), remove);
      return row;
    }));
    table.append(thead, body);
    scroll.append(table);
    const add = document.createElement('div');
    add.className = 'travel-actions';
    add.append(Object.assign(document.createElement('button'), { type: 'button', className: 'add', textContent: '＋ 添加行程',
      onclick: () => { const last = traveller.legs[traveller.legs.length - 1];
        // The next leg usually starts where the last one ended.
        traveller.legs.push({ ...blankLeg(), startAddress: last?.arriveAddress ?? '', startDate: last?.arriveDate ?? '', vehicle: last?.vehicle ?? 'train' });
        renderTravellers(); } }));
    card.append(head, traveller.legs.length ? scroll : '', changeFeeHint(traveller), lodging, days, add);
    paintSubsidies();
    return card;
  }));
  showTravelTotal();
  syncPayeeCode();
}

const ctripOrders = () => state.ctrip.picked.map(item => item.order);
const borrowText = item => `${item.order}　${item.date}　${item.personName}　未清 ${item.outstanding} 元　${item.remark}`;
const prepaidText = item => `${borrowText(item)}${item.account ? `　${item.account}` : ''}`;
const loanCents = list => list.reduce((sum, item) => sum + (cents(item.outstanding) ?? 0), 0);

let travelFormsSeq = 0;
/** Blank 境内差旅单 drafts from 报销单查询 (预制, nothing saved); the fill re-checks before writing. */
async function loadTravelForms(selected) {
  const seq = ++travelFormsSeq, select = $('travel-form-select');
  select.replaceChildren(option(NEW_FORM, '＋ 新建境内差旅单'), Object.assign(pending(option('', ''), '正在查找空白差旅单…'), { disabled: true }));
  select.value = NEW_FORM;
  try {
    const { forms } = await api('GET', '/api/oa/travel/forms');
    if (seq !== travelFormsSeq) return;
    select.replaceChildren(option(NEW_FORM, '＋ 新建境内差旅单'),
      ...forms.map(item => option(item.documentNumber, `${item.documentNumber}（${item.date} 创建的空白差旅单）`)));
    select.value = forms.some(item => item.documentNumber === selected) ? selected : NEW_FORM;
  } catch (error) {
    if (seq !== travelFormsSeq) return;
    if (error.status === 401) return leave('学校 OA 登录已失效，请重新登录。');
    select.replaceChildren(option(NEW_FORM, '＋ 新建境内差旅单'), Object.assign(option('', `空白差旅单查询失败：${error.message}`), { disabled: true }));
    select.value = NEW_FORM;
  }
}

let borrowSeq = 0;
/** 携程借款单 are listed per fund; a new fund drops the loans picked under the old one. */
async function loadBorrows() {
  if (!isTravel()) return;
  const code = $('fund-select').value, seq = ++borrowSeq;
  if (code !== state.ctrip.fund) { state.ctrip = { fund: code, borrows: [], picked: [] }; renderCtripPicked(); }
  state.ctrip.loaded = false;
  state.ctrip.failed = '';
  const select = $('ctrip-select');
  select.disabled = true;
  if (!code) return select.replaceChildren(option('', '请先选择经费'));
  select.replaceChildren(pending(option('', ''), '正在查询携程借款单…'));
  try {
    const { borrows } = await api('GET', `/api/oa/travel/borrows?fundingCode=${encodeURIComponent(code)}`);
    if (seq !== borrowSeq) return;
    state.ctrip.borrows = borrows;
    state.ctrip.loaded = true;
    paintBorrows();
    // The 票据 module picks the loans of the flights it read.
    document.dispatchEvent(new CustomEvent('ctrip-borrows'));
  } catch (error) {
    if (seq !== borrowSeq) return;
    if (error.status === 401) return leave('学校 OA 登录已失效，请重新登录。');
    select.replaceChildren(option('', `携程借款单查询失败：${error.message}`));
    state.ctrip.failed = error.message;
    document.dispatchEvent(new CustomEvent('ctrip-changed'));
  }
}

let prepaidSeq = 0;
/** 预付借款单 of the fund (a 会议注册费 paid to the organiser in advance, and any other 借款/预付款); like 携程, per fund. */
async function loadPrepaid() {
  if (!isTravel()) return;
  const code = $('fund-select').value, seq = ++prepaidSeq;
  if (code !== state.prepaid.fund) { state.prepaid = { fund: code, borrows: [], picked: [] }; renderPrepaidPicked(); }
  const select = $('prepaid-select');
  select.disabled = true;
  if (!code) return select.replaceChildren(option('', '请先选择经费'));
  select.replaceChildren(pending(option('', ''), '正在查询预付借款单…'));
  try {
    const { borrows } = await api('GET', `/api/oa/travel/prepaid-borrows?fundingCode=${encodeURIComponent(code)}`);
    if (seq !== prepaidSeq) return;
    state.prepaid.borrows = borrows;
    paintPrepaid();
    // The 票据 module picks the one of a 会议注册发票 (amount, then 摘要).
    document.dispatchEvent(new CustomEvent('prepaid-borrows'));
  } catch (error) {
    if (seq !== prepaidSeq) return;
    if (error.status === 401) return leave('学校 OA 登录已失效，请重新登录。');
    select.replaceChildren(option('', `预付借款单查询失败：${error.message}`));
  }
}

function paintPrepaid() {
  const { borrows, picked } = state.prepaid;
  const select = $('prepaid-select');
  select.replaceChildren(option('', borrows.length ? `选择要冲销的预付借款单（共 ${borrows.length} 张，可输入单号、摘要、借款人或金额筛选）` : '该经费下没有未清的预付借款单'),
    ...borrows.map(item => Object.assign(option(item.order, prepaidText(item)), { disabled: picked.some(chosen => chosen.order === item.order) })));
  select.value = '';
  select.disabled = !borrows.length;
}

function renderPrepaidPicked() {
  const box = $('prepaid-picked');
  box.hidden = !state.prepaid.picked.length;
  box.replaceChildren(...state.prepaid.picked.map(item => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.title = prepaidText(item);
    chip.append(`预付 ${item.order}　${item.personName}　${item.outstanding} 元　${item.remark}`, rowButton('×', () => {
      state.prepaid.picked = state.prepaid.picked.filter(chosen => chosen !== item);
      renderPrepaidPicked();
      paintPrepaid();
      document.dispatchEvent(new CustomEvent('prepaid-changed'));
    }));
    return chip;
  }));
  if (state.travellers) showTravelTotal();
  paintPurpose();
  syncTravelAttachments();
}

function pickPrepaid() {
  const item = state.prepaid.borrows.find(borrow => borrow.order === $('prepaid-select').value);
  if (!item || state.prepaid.picked.includes(item)) return;
  state.prepaid.picked.push(item);
  renderPrepaidPicked();
  paintPrepaid();
  document.dispatchEvent(new CustomEvent('prepaid-changed'));
}

/** Picked loans stay listed but cannot be picked twice. */
function paintBorrows() {
  const { borrows, picked } = state.ctrip;
  const select = $('ctrip-select');
  select.replaceChildren(option('', borrows.length ? `选择要冲销的携程借款单（共 ${borrows.length} 张，可输入订单号、摘要或借款人筛选）` : '该经费下没有未清的携程借款单'),
    ...borrows.map(item => Object.assign(option(item.order, borrowText(item)), { disabled: picked.some(chosen => chosen.order === item.order) })));
  select.value = '';
  select.disabled = !borrows.length;
}

/** 附件张数: the invoices going to OA's 票夹 with the form, and the 携程 and 预付借款单 written off, until the user types
 * their own (emptying the field brings the count back). */
function syncTravelAttachments() {
  const field = $('attachments');
  if (!field || !isTravel() || !state.ctrip || !state.prepaid) return;
  const assessed = assessInvoices();
  const invoices = state.invoices.filter(item => assessed.get(item).status === 'ok').length;
  const loans = state.ctrip.picked.length + state.prepaid.picked.length;
  field.title = `发票 ${invoices} 张（上传票夹）+ 冲借款单据 ${loans} 张${state.attachmentsEdited ? '；已手工修改，清空恢复自动计算' : ''}`;
  if (!state.attachmentsEdited) field.value = String(invoices + loans);
}

function renderCtripPicked() {
  const box = $('ctrip-picked');
  box.hidden = !state.ctrip.picked.length;
  box.replaceChildren(...state.ctrip.picked.map(item => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.title = borrowText(item);
    chip.append(`${item.order}　${item.personName}　${item.outstanding} 元　${item.remark}`, rowButton('×', () => {
      state.ctrip.picked = state.ctrip.picked.filter(chosen => chosen !== item);
      renderCtripPicked();
      paintBorrows();
      document.dispatchEvent(new CustomEvent('ctrip-changed'));
    }));
    return chip;
  }));
  if (state.travellers) showTravelTotal();
  paintPurpose();
  syncTravelAttachments();
}

function pickBorrow() {
  const item = state.ctrip.borrows.find(borrow => borrow.order === $('ctrip-select').value);
  if (!item || state.ctrip.picked.includes(item)) return;
  state.ctrip.picked.push(item);
  renderCtripPicked();
  paintBorrows();
  document.dispatchEvent(new CustomEvent('ctrip-changed'));
}
const legCents = value => (String(value).trim() ? cents(String(value).trim()) : 0);

/** “携程 2 张、预付 1 张”. */
const writeOffNote = () => [state.ctrip?.picked.length ? `携程 ${state.ctrip.picked.length} 张` : '',
  state.prepaid?.picked.length ? `预付 ${state.prepaid.picked.length} 张` : ''].filter(Boolean).join('、');

/** The trip total as OA will compute it, with blank 实际补贴 at the standard rate. */
/* ---------- 一等座/商务座: funds whose code holds A or F (after the year) pay rail at the 二等座 standard ---------- */
/** 2026A0116-201-02, 2099F9999-000-01: the letter after the year. */
const firstClassBarred = code => /^\d{4}[AF]/i.test(String(code ?? '').trim());
/** Seats above the 二等座 standard (一等卧 is 一等座's sleeper). */
const FIRST_CLASS = /一等|商务|特等|软卧|动卧一等/;
const fundCode = () => $('fund-select')?.value ?? '';
/** The 交通费 lowered below the ticket's fare (as the 票据 filled it): taken as changed to the 二等座 standard. */
const belowTicket = leg => {
  const fare = String(leg.ticketFare ?? '').trim(), typed = String(leg.trafficExpense ?? '').trim();
  if (!fare || !typed) return false;
  const ticket = cents(fare), now = cents(typed);
  return ticket !== null && now !== null && now > 0 && now < ticket;
};

/** The rail legs above 二等座 on a fund that does not allow them, each with where it is. */
function firstClassNow() {
  if (!firstClassBarred(fundCode())) return [];
  const many = state.travellers.length > 1;
  return state.travellers.flatMap((traveller, index) => traveller.legs.flatMap((leg, legIndex) =>
    leg.vehicle === 'train' && FIRST_CLASS.test(leg.seat ?? '') && !belowTicket(leg) ? [{ leg, seat: leg.seat,
      where: `${many ? `出差人 ${index + 1} ` : ''}第 ${legIndex + 1} 段` }] : []));
}

function paintFirstClass() {
  const box = $('first-class-warning');
  if (!box || !state.travellers) return;
  const hits = firstClassNow();
  for (const traveller of state.travellers) for (const leg of traveller.legs) {
    const input = fieldOf(leg, 'trafficExpense');
    if (!input) continue;
    const hit = hits.find(item => item.leg === leg);
    input.classList.toggle('first-class', Boolean(hit));
    if (hit) input.title = `${hit.seat}：本经费不支持一等座/商务座报销，请按二等座标准填写交通费`;
    else if (input.title.includes('二等座标准')) input.title = '';
  }
  box.hidden = !hits.length;
  box.replaceChildren(...(hits.length ? [`本经费（${fundCode()}）不支持进行一等座/商务座报销，`, strong('建议将报销金额标准改为二等座标准'),
    `：${hits.map(item => `${item.where}火车票为${item.seat}`).join('、')}，请把交通费改为同车次二等座的票价。`] : []));
}

/* ---------- 严禁开会的风景名胜区: a 目的地 or 报销事由 naming one of the 21 areas is pointed out; a hint only, 提交 is not held ---------- */
function scenicNow() {
  const many = state.travellers.length > 1;
  const destinations = state.travellers.flatMap((traveller, index) => traveller.legs.map((leg, legIndex) => ({ text: leg.arriveAddress,
    where: `${many ? `出差人 ${index + 1} ` : ''}第 ${legIndex + 1} 段目的地`, leg })));
  const texts = [{ text: $('reason').value, where: '报销说明' }, { text: $('travel-explain').value, where: '情况说明' },
    ...(state.lines ?? []).map((line, index) => ({ text: line.purpose, where: `经费明细第 ${index + 1} 行用途` }))];
  const matches = scenicMatches(destinations, texts);
  // The areas and where: the box is redrawn only when they change.
  const key = matches.map(row => `${SCENIC_AREAS.indexOf(row.area)}@${row.where}`).join('|');
  return { matches, destinations, key };
}

function paintScenic() {
  const box = $('scenic-warning');
  if (!box || !state.travellers) return;
  const { matches, destinations, key } = scenicNow();
  for (const { leg, where } of destinations) {
    const input = fieldOf(leg, 'arriveAddress');
    const hit = matches.find(row => row.where === where);
    if (!input) continue;
    input.classList.toggle('scenic', Boolean(hit));
    input.title = hit ? `“${hit.word}”属于严禁开会的风景名胜区“${hit.area.name}”` : '';
  }
  box.hidden = !matches.length;
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  if (!matches.length) { box.replaceChildren(); return; }
  box.replaceChildren(Object.assign(document.createElement('strong'), { textContent: '⚠ 严禁到风景名胜区开会' }),
    ...describeScenic(matches).map(text => Object.assign(document.createElement('p'), { textContent: text })));
}

function showTravelTotal() {
  const { trip, subsidies, reverse, payment } = travelEstimate();
  paintScenic();
  paintFirstClass();
  $('travel-total').textContent = `差旅合计约 ${yuanOf(trip)} 元（其中补贴 ${yuanOf(subsidies)} 元，按教工 ${SUBSIDY_RATES.staff}、学生 ${SUBSIDY_RATES.student} 元/天计算）。`
    + `${reverse ? `冲账共 ${yuanOf(reverse)} 元（${writeOffNote()}），` : ''}应付收款人约 ${yuanOf(payment)} 元。`;
  showMoneyTotals();
}

/* ---------- 经费明细 and 收款人 of a 境内差旅单: several 支出项目 and payees; one of each may take the rest ---------- */
const blankLine = () => ({ subject: '', amount: '', purpose: '' });
/** autoCode: the code the page filled in (the login, then the first traveller found); while the code is still it, or
 * empty, it follows the travellers. Typing another one keeps that. */
const blankPayee = (code = '') => ({ code, autoCode: code, traveller: '', amount: '', supplierCode: '', remitPurpose: '', suppliers: null, seq: 0 });

/** The first payee is the first traveller found in OA (学号/工号, paid to their card), unless the user typed another. */
function syncPayeeCode() {
  const payee = state.payees?.[0];
  const traveller = state.travellers?.find(item => item.code.trim());
  if (!payee || !traveller || (payee.code.trim() && payee.code.trim() !== payee.autoCode)) return;
  const code = traveller.code.trim();
  if (payee.code === code && payee.traveller === traveller.name.trim()) return;
  Object.assign(payee, { code, autoCode: code, traveller: traveller.name.trim(), suppliers: null, supplierCode: '' });
  renderPayees();
}
const yuanOf = value => (value / 100).toFixed(2);

function resetMoney() {
  // auto: what the page put in 用途; picked: one chosen from the list (kept like a typed one); model: the school model's
  // answer for the texts of `asked`; failed: why it gave none.
  state.purpose = { auto: '', reasonAuto: '', picked: false, model: '', asked: '', asking: false, failed: '' };
  state.lines = [blankLine()];
  state.payees = [blankPayee(state.account || '')];
  renderLines();
  renderPayees();
}

/** The trip as the page can estimate it: blank 实际补贴 at the standard rate, write-offs at their balance. */
function travelEstimate() {
  let trip = 0, subsidies = 0;
  for (const traveller of state.travellers ?? []) {
    for (const leg of traveller.legs) {
      for (const key of ['trafficExpense', 'hotelExpense', 'meetingAmount', 'otherAmount']) trip += legCents(leg[key]) ?? 0;
      const subsidy = String(leg.subsidyAmount).trim() ? legCents(leg.subsidyAmount) ?? 0 : standardSubsidy(traveller, leg);
      subsidies += subsidy;
      trip += subsidy;
    }
  }
  const reverse = loanCents(state.ctrip?.picked ?? []) + loanCents(state.prepaid?.picked ?? []);
  return { trip, subsidies, reverse, payment: Math.max(0, trip - reverse) };
}

/** Rows given an amount, the rest left to the one blank row; null when they cannot add up to `total`. */
function split(rows, total) {
  const given = rows.filter(row => String(row.amount).trim());
  const sum = given.reduce((acc, row) => acc + (cents(String(row.amount).trim()) ?? NaN), 0);
  const blanks = rows.length - given.length;
  const rest = total - sum;
  return { sum, blanks, rest, ok: Number.isFinite(sum) && blanks <= 1 && (blanks ? rest > 0 : rest === 0) };
}

/** An amount the user types; left empty, it is the row paintAuto fills in. */
function autoAmountInput(row, placeholder) {
  const input = Object.assign(document.createElement('input'), { className: 'num', inputMode: 'decimal', value: row.amount, placeholder });
  input.dataset.placeholder = placeholder;
  input.addEventListener('input', () => { row.amount = input.value; showMoneyTotals(); });
  // An automatic amount is selected on focus, so typing replaces it.
  input.addEventListener('focus', () => { if (!String(row.amount).trim()) input.select(); });
  input.addEventListener('blur', showMoneyTotals);
  return keep(row, 'amount', input);
}

/** The one row left empty shows what it takes: `total` less the other rows. Its amount stays '' and is sent so,
 * so the run takes the rest of OA's own total (this one is the page's estimate); typing a value makes it manual. */
function paintAuto(rows, total) {
  const typed = row => String(row.amount).trim();
  // The first empty row takes the rest; a row added after it waits for its own amount (so adding one never empties the first).
  const autoRow = rows.find(row => !typed(row));
  const rest = total - rows.reduce((sum, row) => sum + (typed(row) ? cents(typed(row)) ?? 0 : 0), 0);
  for (const row of rows) {
    const input = fieldOf(row, 'amount');
    // The field being edited is left alone; it is painted again on blur.
    if (!input || document.activeElement === input || typed(row)) { input?.classList.remove('auto'); continue; }
    const auto = row === autoRow && rest > 0;
    input.classList.toggle('auto', auto);
    input.value = auto ? yuanOf(rest) : '';
    input.placeholder = row === autoRow ? input.dataset.placeholder : '填写金额';
    input.title = auto ? '自动填入：总额减去其他行，按页面估算，保存时以 OA 算出的差旅合计为准；输入金额即改为手填，清空恢复自动' : '';
  }
}

/** Empty rows after the first: each still needs its amount (the first empty one takes the rest). */
const unfilled = rows => rows.filter(row => !String(row.amount).trim()).slice(1);

function renderLines() {
  if (!$('line-rows')) return;
  const subjects = state.subjects ?? [];
  // A budget item of the fund chosen before is not one of this fund's.
  for (const line of state.lines) if (!subjects.some(item => subjectKey(item) === line.subject)) line.subject = '';
  // The first line defaults to the usual 差旅 item: 国内差旅/参会费, or another 国内差旅… of this fund.
  if (state.lines.length === 1 && !state.lines[0].subject) {
    const usual = subjects.find(item => item.name === '国内差旅/参会费') ?? subjects.find(item => item.name.includes('国内差旅'));
    if (usual) state.lines[0].subject = subjectKey(usual);
  }
  $('line-rows').replaceChildren(...state.lines.map((line, index) => {
    const tr = document.createElement('tr');
    const select = document.createElement('select');
    select.append(option('', subjects.length ? '请选择预算项' : '请先选择经费'),
      ...subjects.map(item => Object.assign(option(subjectKey(item), `${item.code} ${item.name}（${item.quotaName}，可用 ${balanceText(item.balance)}）`),
        { disabled: state.lines.some((other, at) => at !== index && other.subject === subjectKey(item)) })));
    select.value = subjects.some(item => subjectKey(item) === line.subject) ? line.subject : '';
    if (!select.value) line.subject = '';
    select.disabled = !subjects.length;
    select.addEventListener('change', () => { line.subject = select.value; renderLines(); });
    keep(line, 'subject', select);
    const amount = autoAmountInput(line, state.lines.length > 1 ? '留空 = 剩余' : '留空 = 差旅合计');
    const purpose = purposeCombo(line, index);
    const actions = document.createElement('td');
    actions.className = 'actions';
    if (state.lines.length > 1) actions.append(rowButton('删除', () => { state.lines.splice(index, 1); renderLines(); }, 'danger'));
    tr.append(...[select, amount, purpose].map(element => { const td = document.createElement('td'); td.append(element); return td; }), actions);
    return tr;
  }));
  $('line-add').disabled = state.lines.length >= Math.min(10, subjects.length || 1);
  showMoneyTotals();
  paintPurpose();
}

/* ---------- 出差事由: the first line's 用途 (and 报销说明 when empty) from the 票据 and the picked loans ---------- */
function purposeSources() {
  const items = (state.itinerary?.files ?? []).filter(entry => entry.status === 'done').flatMap(entry => entry.items);
  return { documents: items.filter(item => item.type === 'document'), ctripItems: items.filter(item => item.tripReason),
    meetings: items.filter(item => item.type === 'meeting_invoice'), ctrip: state.ctrip?.picked ?? [], prepaid: state.prepaid?.picked ?? [],
    names: (state.travellers ?? []).map(traveller => traveller.name.trim()) };
}

/** Puts a 事由 in the first line's 用途, and in 报销说明 while that is empty or still the page's. */
function usePurpose(text) {
  const line = state.lines?.[0];
  if (!line) return;
  line.purpose = text;
  state.purpose.auto = text;
  const input = fieldOf(line, 'purpose');
  if (input) input.value = text;
  const reason = $('reason');
  if (reason && (!reason.value.trim() || reason.value === state.purpose.reasonAuto)) { reason.value = text; state.purpose.reasonAuto = text; }
  paintScenic();
}

/** The 事由 found: the school model's answer first, then the rules', in the order trusted. */
function purposeFound() {
  const found = purposeCandidates(purposeSources());
  const model = state.purpose?.model;
  return model ? [{ text: model, from: '学校大模型' }, ...found.filter(item => item.text !== model)] : found;
}

/** 用途: typed freely, or picked from the 事由 found (a list under the field that shows them all, whatever is typed). */
function purposeCombo(line, index) {
  const box = document.createElement('div');
  box.className = 'combo purpose-combo';
  const input = Object.assign(document.createElement('input'), { maxLength: 200, value: line.purpose, autocomplete: 'off', className: 'combo-input',
    placeholder: '可下拉选择识别出的事由，或直接输入' });
  input.setAttribute('role', 'combobox');
  const list = Object.assign(document.createElement('ul'), { className: 'combo-list', hidden: true });
  list.setAttribute('role', 'listbox');
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const open = () => {
    const found = purposeFound();
    list.replaceChildren(...(found.length ? found.map(item => {
      const row = Object.assign(document.createElement('li'), { className: line.purpose === item.text ? 'current' : '', title: `来自${item.from}` });
      row.setAttribute('role', 'option');
      row.append(item.text, Object.assign(document.createElement('small'), { className: 'purpose-from', textContent: `　${item.from}` }));
      row.addEventListener('mousedown', event => {
        event.preventDefault();
        if (index === 0) { usePurpose(item.text); state.purpose.picked = true; }
        else { line.purpose = item.text; input.value = item.text; paintScenic(); }
        close();
      });
      return row;
    }) : [Object.assign(document.createElement('li'), { className: 'combo-empty', textContent: '没有从会议通知或借款单中识别出事由，请直接输入' })]));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    place();
  };
  // Fixed to the window: the 经费明细 table scrolls sideways, and its box would clip a list hanging below it.
  const place = () => {
    if (list.hidden) return;
    const at = input.getBoundingClientRect();
    const below = window.innerHeight - at.bottom - 8, above = at.top - 8;
    const up = below < 160 && above > below;
    Object.assign(list.style, { position: 'fixed', left: `${Math.max(8, at.left)}px`, right: 'auto', minWidth: `${at.width}px`,
      maxWidth: `${Math.max(240, window.innerWidth - Math.max(8, at.left) - 8)}px`, maxHeight: `${Math.max(120, (up ? above : below) - 4)}px`, overflowY: 'auto',
      top: up ? 'auto' : `${at.bottom + 4}px`, bottom: up ? `${window.innerHeight - at.top + 4}px` : 'auto' });
  };
  window.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);
  input.addEventListener('focus', open);
  input.addEventListener('click', () => { if (list.hidden) open(); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', event => { if (event.key === 'Escape') close(); if (event.key === 'ArrowDown' && list.hidden) open(); });
  input.addEventListener('input', () => { line.purpose = input.value; paintScenic(); if (index === 0) paintPurpose(); });
  keep(line, 'purpose', input);
  box.append(input, list);
  return box;
}

/** The best 事由 (the school model's, else the rules' first) fills the first line's 用途 while nobody typed or picked one;
 * none found leaves it empty. The model is asked by itself whenever what it would read changes. */
function paintPurpose() {
  const box = $('purpose-suggest'), line = state.lines?.[0];
  if (!box || !line || !state.purpose) return;
  const sources = purposeSources();
  const texts = purposeTexts(sources);
  const key = JSON.stringify(texts);
  // Nothing left to read (票据 cleared): the last answer goes too.
  if (!texts.length) Object.assign(state.purpose, { model: '', asked: '', failed: '' });
  if (state.purposeModel && texts.length && key !== state.purpose.asked) askPurposeModel(texts, key, sources.names);
  const found = purposeFound();
  const own = line.purpose.trim() && line.purpose !== state.purpose.auto;
  if (!own && !state.purpose.picked && found[0] && line.purpose !== found[0].text) usePurpose(found[0].text);
  else if (!own && !found.length && state.purpose.auto && line.purpose === state.purpose.auto) usePurpose('');
  const input = fieldOf(line, 'purpose');
  if (input) input.placeholder = state.purpose.asking && !line.purpose ? '正在用学校大模型识别事由…' : '可下拉选择识别出的事由，或直接输入';
  const text = state.purpose.asking ? '正在用学校大模型识别出差事由…'
    : state.purpose.failed ? `学校大模型未能识别事由（${state.purpose.failed}），${found.length ? '已按本机规则填写' : '请直接填写用途'}。`
      : state.purpose.model ? '用途由学校大模型根据会议通知、携程出差原因和借款单摘要识别（已去掉人名和联系方式），可在下拉中换选或直接修改。' : '';
  box.hidden = !text;
  box.textContent = text;
}

/** The school's model reads the texts purposeTexts gives (redacted again on the server); its answer comes first. */
async function askPurposeModel(texts, key, names) {
  state.purpose.asked = key;
  state.purpose.asking = true;
  state.purpose.failed = '';
  try {
    const { purpose } = await api('POST', '/api/travel/purpose', { texts, names }, { timeoutMs: 100_000 });
    if (state.purpose.asked !== key) return;
    state.purpose.model = purpose || '';
    if (!purpose) state.purpose.failed = '材料中没有可判断的事由';
  } catch (error) {
    if (error.status === 401) return leave('学校 OA 登录已失效，请重新登录。');
    if (state.purpose.asked === key) state.purpose.failed = error.message;
  } finally {
    if (state.purpose.asked === key) { state.purpose.asking = false; paintPurpose(); }
  }
}

const payeeIsCard = payee => PERSON_CODE.test(payee.code.trim());

/** 银行汇款 accounts come from OA's supplier register by exact account name, as for 用款申请单. */
function lookupSuppliers(payee) {
  const name = payee.code.trim();
  const seq = ++payee.seq;
  payee.suppliers = name.length >= 2 ? 'loading' : null;
  clearTimeout(payee.timer);
  if (name.length < 2) return renderPayees();
  payee.timer = setTimeout(async () => {
    try {
      const { suppliers } = await api('GET', `/api/oa/payees?name=${encodeURIComponent(name)}`);
      if (seq !== payee.seq) return;
      payee.suppliers = suppliers;
      if (suppliers.length === 1) payee.supplierCode = suppliers[0].supplierCode;
      else if (!suppliers.some(item => item.supplierCode === payee.supplierCode)) payee.supplierCode = '';
    } catch (error) {
      if (seq !== payee.seq) return;
      if (error.status === 401) return leave('学校 OA 登录已失效，请重新登录。');
      payee.suppliers = `查询失败：${error.message}`;
    }
    renderPayees();
  }, 500);
}

function renderPayees() {
  if (!$('payee-rows')) return;
  $('payee-rows').replaceChildren(...state.payees.map((payee, index) => {
    const tr = document.createElement('tr');
    const code = Object.assign(document.createElement('input'), { maxLength: 100, autocomplete: 'off', value: payee.code,
      placeholder: '学号/工号：个人银行卡；单位户名：银行汇款' });
    code.addEventListener('change', () => {
      payee.code = code.value;
      if (payeeIsCard(payee)) { payee.suppliers = null; payee.supplierCode = ''; renderPayees(); } else lookupSuppliers(payee);
    });
    code.addEventListener('input', () => { payee.code = code.value; });
    keep(payee, 'code', code);
    const who = document.createElement('div');
    who.className = 'stack';
    who.append(code);
    const followed = payee.traveller && payee.code.trim() === payee.autoCode;
    code.classList.toggle('auto', Boolean(followed));
    if (followed) who.append(Object.assign(document.createElement('span'), { className: 'note', textContent: `按出差人 ${payee.traveller} 自动填入，可改为其他学号/工号或户名。` }));
    if (payee.code.trim() && payeeIsCard(payee)) {
      who.append(Object.assign(document.createElement('span'), { className: 'note', textContent: '个人银行卡：保存时按学号/工号在 OA 中查询姓名和卡号。' }));
    }
    // The transfer account and purpose only for a 银行汇款 (a name that is not a 学号/工号), at the right.
    const account = document.createElement('div');
    account.className = 'stack';
    if (payee.code.trim() && !payeeIsCard(payee)) {
      const select = document.createElement('select');
      const list = payee.suppliers;
      if (Array.isArray(list) && list.length) {
        select.append(option('', list.length > 1 ? `请选择收款账户（共 ${list.length} 个）` : '请选择收款账户'),
          ...list.map(item => option(item.supplierCode, `${item.bank} ${item.account}（供应商编码 ${item.supplierCode}${item.main ? '' : '，非主数据'}）`)));
        select.value = payee.supplierCode;
      } else if (Array.isArray(list)) select.append(option('', `OA 供应商中没有户名为“${payee.code.trim()}”的银行账户`));
      else if (list === 'loading') select.append(pending(option('', ''), '正在 OA 供应商中查找…'));
      else select.append(option('', list || '户名至少 2 个字符'));
      select.disabled = !Array.isArray(list) || !list.length;
      select.addEventListener('change', () => { payee.supplierCode = select.value; });
      keep(payee, 'supplierCode', select);
      const purpose = Object.assign(document.createElement('input'), { maxLength: 100, value: payee.remitPurpose, placeholder: '汇款用途，例如：会议注册费' });
      purpose.addEventListener('input', () => { payee.remitPurpose = purpose.value; });
      keep(payee, 'remitPurpose', purpose);
      account.append(select, purpose);
    }
    const amount = autoAmountInput(payee, state.payees.length > 1 ? '留空 = 剩余' : '留空 = 应付全额');
    const actions = document.createElement('td');
    actions.className = 'actions';
    if (state.payees.length > 1) actions.append(rowButton('删除', () => { state.payees.splice(index, 1); renderPayees(); }, 'danger'));
    tr.append(...[who, amount, account].map(element => { const td = document.createElement('td'); td.append(element); return td; }), actions);
    // ＋ 增加收款人 right after the last payee's amount: in its empty third cell (个人银行卡), else beside 删除.
    if (index === state.payees.length - 1) (account.childElementCount ? actions : account).append(payeeAdd());
    return tr;
  }));
  $('payee-account-head').textContent = state.payees.some(payee => payee.code.trim() && !payeeIsCard(payee)) ? '银行转账账户与汇款用途' : '';
  payeeAdd().disabled = state.payees.length >= 10;
  // No payee row to hold it: back under the table.
  if (!state.payees.length) $('payee-rows').closest('.money-block').querySelector('.table-scroll').after(payeeAdd());
  showMoneyTotals();
}

/** Whether the lines add up to the trip and the payees to what is left after the write-offs. */
function showMoneyTotals() {
  if (!$('line-total') || !state.lines || !state.payees) return;
  const { trip, payment, reverse } = travelEstimate();
  const lines = split(state.lines, trip), payees = split(state.payees, payment);
  paintAuto(state.lines, trip);
  paintAuto(state.payees, payment);
  const say = (element, text, ok) => { element.textContent = text; element.className = `hint small${ok ? '' : ' error'}`; };
  say($('line-total'), `经费明细合计须等于差旅合计（约 ${yuanOf(trip)} 元）。`
    + (lines.blanks ? `已填 ${yuanOf(lines.sum)} 元，自动填入的一行约 ${yuanOf(lines.rest)} 元（以 OA 算出的差旅合计为准）。`
      : `已填 ${yuanOf(lines.sum)} 元${lines.ok ? '。' : `，相差 ${yuanOf(Math.abs(lines.rest))} 元；可把其中一行留空，自动取剩余。`}`)
    + (lines.blanks > 1 ? `第 ${unfilled(state.lines).map(row => state.lines.indexOf(row) + 1).join('、')} 行还没有金额：填写后，自动填入的一行随之减少。` : ''), lines.ok || !trip);
  say($('payee-total'), `收款人合计须等于差旅合计减去携程冲账（约 ${yuanOf(payment)} 元${reverse ? `，已冲账 ${yuanOf(reverse)} 元` : ''}）。`
    + (payees.blanks ? `已填 ${yuanOf(payees.sum)} 元，自动填入的一位约 ${yuanOf(Math.max(0, payees.rest))} 元。`
      : `已填 ${yuanOf(payees.sum)} 元${payees.ok ? '。' : `，相差 ${yuanOf(Math.abs(payees.rest))} 元。`}`)
    + (payees.blanks > 1 ? `第 ${unfilled(state.payees).map(row => state.payees.indexOf(row) + 1).join('、')} 位还没有金额：填写后，自动填入的一位随之减少。` : ''),
    payees.ok || !trip || (payees.blanks === 1 && payees.rest === 0));
}

/** The page's lines and payees as the API takes them, or the problems found. */
function collectMoney(problems) {
  const subjects = state.subjects ?? [];
  const lines = state.lines.map((line, index) => {
    const subject = subjects.find(item => subjectKey(item) === line.subject);
    const where = `经费明细第 ${index + 1} 行`;
    if (!subject) problems.push(at(`${where}：请选择预算项。`, fieldOf(line, 'subject')));
    else if (subjects.some(item => item !== subject && item.name === subject.name)) problems.push(at(`${where}：预算项名称“${subject.name}”不唯一，程序无法唯一定位。`, fieldOf(line, 'subject')));
    if (String(line.amount).trim() && (!MONEY.test(String(line.amount).trim()) || !(cents(String(line.amount).trim()) > 0))) problems.push(at(`${where}：金额须为正数，最多两位小数。`, fieldOf(line, 'amount')));
    else if (subject && cents(subject.balance) !== null && cents(String(line.amount).trim()) > cents(subject.balance)) problems.push(at(`${where}：金额超过预算项可用余额 ${subject.balance} 元。`, fieldOf(line, 'amount')));
    if (!line.purpose.trim()) problems.push(at(`${where}：请填写用途。`, fieldOf(line, 'purpose')));
    return { budgetName: subject?.name ?? '', amount: String(line.amount).trim(), purpose: line.purpose.trim() };
  });
  const { trip, payment } = travelEstimate();
  const lineSplit = split(state.lines, trip), payeeSplit = split(state.payees, payment);
  const lineAmounts = state.lines.map(line => fieldOf(line, 'amount'));
  if (lineSplit.blanks > 1) for (const line of unfilled(state.lines)) problems.push(at(`经费明细第 ${state.lines.indexOf(line) + 1} 行：请填写金额（留空的第一行自动取剩余）。`, fieldOf(line, 'amount')));
  else if (trip && !lineSplit.ok) problems.push(at(`经费明细合计须等于差旅合计（约 ${yuanOf(trip)} 元）；可把其中一行金额留空，自动取剩余。`, ...lineAmounts));
  const payees = state.payees.filter(payee => payee.code.trim() || String(payee.amount).trim()).map((payee, index) => {
    const where = `收款人第 ${index + 1} 位`;
    if (!payee.code.trim()) problems.push(at(`${where}：请填写学号、工号或银行转账户名。`, fieldOf(payee, 'code')));
    else if (!payeeIsCard(payee)) {
      if (payee.code.trim().length < 2) problems.push(at(`${where}：银行转账户名至少 2 个字符。`, fieldOf(payee, 'code')));
      else if (!payee.supplierCode) problems.push(at(`${where}：请选择 OA 供应商中的收款账户。`, fieldOf(payee, 'supplierCode')));
      if (!payee.remitPurpose.trim()) problems.push(at(`${where}：请填写汇款用途。`, fieldOf(payee, 'remitPurpose')));
    }
    if (String(payee.amount).trim() && (!MONEY.test(String(payee.amount).trim()) || !(cents(String(payee.amount).trim()) > 0))) problems.push(at(`${where}：金额须为正数，最多两位小数。`, fieldOf(payee, 'amount')));
    return payeeIsCard(payee) ? { kind: 'card', code: payee.code.trim(), amount: String(payee.amount).trim() }
      : { kind: 'bank', code: payee.code.trim(), supplierCode: payee.supplierCode, remitPurpose: payee.remitPurpose.trim(), amount: String(payee.amount).trim() };
  });
  const payeeAmounts = state.payees.map(payee => fieldOf(payee, 'amount'));
  if (payeeSplit.blanks > 1) for (const payee of unfilled(state.payees)) problems.push(at(`收款人第 ${state.payees.indexOf(payee) + 1} 位：请填写金额（留空的第一位自动取剩余）。`, fieldOf(payee, 'amount')));
  else if (payment && !payees.length) problems.push(at('请填写收款人。', fieldOf(state.payees[0], 'code')));
  else if (payment && !(payeeSplit.ok || (payeeSplit.blanks === 1 && payeeSplit.rest === 0))) {
    problems.push(at(`收款人合计须等于差旅合计减去携程冲账（约 ${yuanOf(payment)} 元）；可把其中一位金额留空，自动取剩余。`, ...payeeAmounts));
  }
  if (new Set(payees.map(payee => `${payee.kind}|${payee.code}|${payee.supplierCode ?? ''}`)).size !== payees.length) problems.push(at('收款人有重复。', ...state.payees.map(payee => fieldOf(payee, 'code'))));
  return { lines, payees };
}

/** 差旅天数 are checked per traveller only: together they may not exceed the calendar days the trips cover (trips.js: a
 * new trip at each departure from home, a day counted once); fewer is fine, and any one leg may hold them all. The
 * problem as text, or '' (within, or dates / 天数 not all filled in). Shown under the legs while typing and refused on 提交. */
function daysOver(traveller, who) {
  const dated = traveller.legs.length && traveller.legs.every(leg => leg.startDate && leg.arriveDate && daysBetween(leg.startDate, leg.arriveDate) >= 0
    && Number.isInteger(Number(leg.travelDays)) && String(leg.travelDays).trim() !== '');
  if (!dated) return undefined;
  const trips = splitTrips(traveller.legs);
  const total = trips.reduce((acc, trip) => acc + trip.counted, 0), sum = traveller.legs.reduce((acc, leg) => acc + Number(leg.travelDays), 0);
  if (sum <= total) return undefined;
  const span = trip => (trip.from === trip.to ? trip.from : `${trip.from} 至 ${trip.to}`);
  return { advice: `建议将差旅天数合计改为不超过 ${total} 天`, text: trips.length > 1
    ? `${who}：各段差旅天数合计 ${sum} 天，超过 ${trips.length} 次出差覆盖的 ${total} 天（${trips.map(trip => `${span(trip)} ${trip.counted} 天`).join('、')}，含首尾，同一天只算一天）。`
    : `${who}：各段差旅天数合计 ${sum} 天，超过行程总天数 ${total} 天（${span(trips[0])}，含首尾）；天数可以都填在其中一段。` };
}
/** An 实际补贴 typed above the standard × 天数: { text, advice }, or undefined (within, empty, or not an amount). */
function subsidyOver(traveller, leg, where) {
  const standard = standardSubsidy(traveller, leg), actual = legCents(leg.subsidyAmount);
  if (!String(leg.subsidyAmount).trim() || actual === null || actual <= standard) return undefined;
  return { text: `${where}：实际补贴 ${String(leg.subsidyAmount).trim()} 元高于标准 ${yuanOf(standard)} 元（${TRAVELLER_KINDS[traveller.kind]} ${SUBSIDY_RATES[traveller.kind]} 元/天 × ${Number(leg.travelDays) || 0} 天）。`,
    advice: standard ? `建议填入标准 ${yuanOf(standard)} 元，或清空按标准自动填入` : '建议清空实际补贴' };
}
/** Bold, for the advice in a hint: what to fill in instead. */
const strong = text => Object.assign(document.createElement('strong'), { textContent: text });

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** Calendar days of a traveller's whole trip, first start to last arrival, both counted. */
function collectTravel() {
  const problems = [];
  const fund = state.funds.find(item => item.code === $('fund-select').value);
  const attachments = Number($('attachments').value);
  if (!fund) problems.push(at('请选择经费。', 'fund-select'));
  const codes = new Set();
  let legs = 0;
  state.travellers.forEach((traveller, index) => {
    const who = `出差人 ${index + 1}${traveller.name.trim() ? `（${traveller.name.trim()}）` : ''}`;
    if (!traveller.name.trim()) problems.push(at(`${who}：请输入姓名并在 OA 中查找。`, fieldOf(traveller, 'name')));
    else if (Array.isArray(traveller.matches) && !traveller.matches.length && !traveller.code.trim()) {
      problems.push(at(`${who}：未找到出差人，OA 中没有“${traveller.lastQuery ?? traveller.name.trim()}”。请改成中文姓名，或输入学号/工号查找。`, fieldOf(traveller, 'name')));
    } else if (!/^[A-Za-z0-9]{2,32}$/.test(traveller.code.trim())) problems.push(at(`${who}：请在查找结果中选择学号/工号。`, fieldOf(traveller, 'code')));
    else if (codes.has(traveller.code.trim())) problems.push(at(`${who}：学号/工号与其他出差人重复。`, fieldOf(traveller, 'code')));
    codes.add(traveller.code.trim());
    traveller.legs.forEach((leg, legIndex) => {
      legs++;
      const where = `${who}第 ${legIndex + 1} 段行程`;
      const field = key => fieldOf(leg, key);
      const days = leg.travelDays === '' ? NaN : Number(leg.travelDays);
      if (!Number.isInteger(days) || days < 0 || days > 999) problems.push(at(`${where}：差旅天数须为 0–999 的整数。`, field('travelDays')));
      if (!leg.startDate || !leg.arriveDate) {
        problems.push(at(`${where}：请填写启程和到达日期。`, ...['startDate', 'arriveDate'].filter(key => !leg[key]).map(field)));
      } else if (daysBetween(leg.startDate, leg.arriveDate) < 0) problems.push(at(`${where}：到达日期早于启程日期。`, field('arriveDate')));
      if (!leg.startAddress.trim() || !leg.arriveAddress.trim()) {
        problems.push(at(`${where}：请填写出发地和目的地。`, ...['startAddress', 'arriveAddress'].filter(key => !leg[key].trim()).map(field)));
      }
      if (!MONEY.test(leg.trafficExpense.trim())) problems.push(at(`${where}：交通费须为金额（没有填 0）。`, field('trafficExpense')));
      for (const [key, label] of [['subsidyAmount', '实际补贴'], ['hotelExpense', '住宿费'], ['meetingAmount', '会务/注册费'], ['otherAmount', '其他']]) {
        if (String(leg[key]).trim() && !MONEY.test(String(leg[key]).trim())) problems.push(at(`${where}：${label}须为金额。`, field(key)));
      }
      const high = subsidyOver(traveller, leg, where);
      if (high) problems.push(at(`${high.text}${high.advice}。`, field('subsidyAmount')));
    });
    const overDays = daysOver(traveller, who);
    if (overDays) problems.push(at(`${overDays.text}${overDays.advice}。`, ...traveller.legs.map(leg => fieldOf(leg, 'travelDays'))));
  });
  if (!legs) problems.push('请至少填写一段行程。');
  const orders = ctripOrders();
  const assessed = assessInvoices();
  if (state.invoices.some(item => assessed.get(item).status === 'checking')) problems.push('还有发票正在核对，请稍候。');
  else if (state.invoices.some(item => assessed.get(item).status !== 'ok')) problems.push('请先删除或重试列表中标红的发票。');
  if (!Number.isInteger(attachments) || attachments < 0 || attachments > 100) problems.push(at('附件张数应为 0–100 的整数。', 'attachments'));
  const { lines, payees } = collectMoney(problems);
  // A write-off beyond the trip total stops the fill in OA after the legs are written: refused here, before any request.
  const estimate = travelEstimate();
  if (estimate.reverse > estimate.trip) {
    problems.push(`冲账合计 ${yuanOf(estimate.reverse)} 元超过差旅合计 ${yuanOf(estimate.trip)} 元：已勾选的借款单中有费用尚未计入行程`
      + `（${unmatchedPicks().map(row => `携程订单 ${row.order}`).join('、') || '见“出差人与行程”中的冲借款'}）。请上传对应航班的单据、在行程中填入这笔费用，或取消勾选。`);
  }
  const reason = $('reason').value.trim() || lines[0]?.purpose || '';
  if (!reason) problems.push(at('请填写报销说明（报销事由）。', 'reason'));
  const action = document.querySelector('input[name="action"]:checked')?.value;
  if (!action) problems.push('请选择完成方式。');
  if (problems.length) return { problems };
  const trim = value => String(value).trim();
  const documentNumber = $('travel-form-select').value === NEW_FORM ? null : $('travel-form-select').value || null;
  return { fund, action, documentNumber, invoices: state.invoices.map(item => item.folderId ? { folderId: item.folderId, number: item.number } : item.upload),
    input: { fundingKind: $('fund-kind').value, fundingCode: fund.code, lines, payees,
    attachmentCount: attachments, reason, explain: $('travel-explain').value.trim(),
    travellers: state.travellers.map(item => ({ kind: item.kind, code: item.code.trim(), name: item.name.trim(),
      legs: item.legs.map(leg => ({ ...Object.fromEntries(Object.entries(leg).map(([key, value]) => [key, trim(value)])), travelDays: Number(leg.travelDays) })) })),
    ctripOrders: orders, prepaidOrders: state.prepaid.picked.map(item => item.order) } };
}

async function submitTravel() {
  const claim = collectTravel();
  if (claim.problems) return showProblems(claim.problems);
  // Nothing left to fix: the list of the last attempt goes.
  $('claim-error').hidden = true;
  const { input, fund, action, documentNumber, invoices } = claim;
  const { trip, payment } = travelEstimate();
  const summary = [
    `类型：${TRAVEL}`,
    `单据：${documentNumber || '新建境内差旅单'}`,
    `经费：${fund.label}（可用 ${balanceText(state.fundBalance)}）`,
    `经费明细（合计须等于差旅合计，约 ${yuanOf(trip)} 元）：`,
    ...input.lines.map((line, index) => `　${index + 1}. ${line.budgetName}　${line.amount ? `${line.amount} 元` : `自动 约 ${yuanOf(split(state.lines, trip).rest)} 元`}　${line.purpose}`),
    ...input.travellers.flatMap(item => [`出差人：${TRAVELLER_KINDS[item.kind]} ${item.code} ${item.name}，${item.legs.length} 段行程`,
      ...item.legs.map(leg => `　${leg.startDate} ${leg.startAddress} → ${leg.arriveDate} ${leg.arriveAddress}，${VEHICLES[leg.vehicle]} ${leg.trafficExpense} 元，${leg.travelDays} 天`)]),
    `发票：${state.invoices.length ? `${state.invoices.length} 张，合计 ${yuan(invoiceTotal() === null ? '' : (invoiceTotal() / 100).toFixed(2))}（须不少于付款金额减去补贴）` : '无'}`,
    ...state.invoices.map((item, index) => `　${index + 1}. ${item.number}　${yuan(item.balance || item.amount)}　${item.seller || ''}${item.folderId ? '（票夹）' : ''}`),
    `携程冲账：${state.ctrip.picked.length ? '' : '无'}`,
    ...state.ctrip.picked.map(item => `　${item.order}　${item.personName}　${item.outstanding} 元　${item.remark}`),
    `预付借款单冲账：${state.prepaid.picked.length ? '' : '无'}`,
    ...state.prepaid.picked.map(item => `　${item.order}　${item.personName}　${item.outstanding} 元　${item.remark}`),
    `收款人（合计约 ${yuanOf(payment)} 元）：${input.payees.length ? '' : '无'}`,
    ...input.payees.map((payee, index) => `　${index + 1}. ${payee.kind === 'bank' ? `银行汇款给 ${payee.code}（汇款用途：${payee.remitPurpose}）` : `个人银行卡，学号/工号 ${payee.code}`}　${payee.amount ? `${payee.amount} 元` : `自动 约 ${yuanOf(Math.max(0, split(state.payees, payment).rest))} 元`}`),
    `附件 ${input.attachmentCount} 张；报销事由：${input.reason}`,
    ...(() => {
      const { matches } = scenicNow();
      return matches.length ? [`提示：涉及严禁开会的风景名胜区 ${[...new Set(matches.map(row => row.area.name))].join('、')}，请确认会议不在核心景区召开或出差不是为了开会`] : [];
    })(),
    '',
    action === 'submit' ? '将填写、保存，回读核对无误后自动提交流转（审批路线用 OA 自动生成的），提交后不能由程序撤回。'
      : `将${documentNumber ? '填写' : '新建境内差旅单、填写'}并保存，不提交流转。`,
    '确定开始吗？',
  ].join('\n');
  const unmatched = unmatchedPicks();
  const caution = unmatched.length ? `\n注意：携程订单 ${unmatched.map(row => row.order).join('、')} 的借款单已勾选冲账，但没有对应的航班或行程单据，`
    + '请确认这笔费用已填入行程；否则会从付给收款人的金额中扣除。\n' : '';
  // The last run of this page finished: another 提交 makes another form, which is what a double submit looks like.
  const last = state.travelRun;
  const again = last && last.status !== 'running' && last.status !== 'failed' && last.status !== 'cancelled'
    ? `\n⚠ 本页刚才已${last.status === 'completed' ? '保存' : '提交'}差旅单${last.documentNumber ? ` ${last.documentNumber}` : ''}（${TRAVEL_STATUS[last.status]?.[0] ?? last.status}）。`
      + '再次提交会新建另一张差旅单，请确认不是重复提交。\n' : '';
  const warnings = `${again}${caution}`;
  if (!window.confirm(warnings ? summary.replace(/\n确定开始吗？$/, `${warnings}确定开始吗？`) : summary)) return;
  $('submit').disabled = true;
  try {
    const { run } = await busy('正在启动差旅单填写…', () => api('POST', '/api/oa/travel', { confirmed: true, action, input, documentNumber, invoices }));
    // The invoices and the draft now belong to this run; the next claim starts without them.
    state.invoices = [];
    state.folder = null;
    state.folderPicked = new Set();
    $('folder-panel').hidden = true;
    $('invoice-info').textContent = '';
    renderInvoices();
    if (documentNumber) [...$('travel-form-select').options].find(item => item.value === documentNumber)?.remove();
    $('travel-form-select').value = NEW_FORM;
    showTravelRun(run);
    floatTravel(true);
  } catch (error) {
    $('claim-error').textContent = error.message;
    $('claim-error').hidden = false;
  } finally {
    $('submit').disabled = !state.liveEnabled;
    paintSubmitLock();
  }
}

function paintTravelToggle(steps = $('travel-events').children.length) {
  const collapsed = $('travel-card').classList.contains('collapsed');
  $('travel-toggle').textContent = collapsed ? `展开全部 ${steps} 步` : '收起';
  $('travel-toggle').setAttribute('aria-expanded', String(!collapsed));
}

const travelFollow = follower(failures => {
  $('travel-network').hidden = !failures;
  $('travel-network').textContent = failures ? NETWORK_TROUBLE(failures) : '';
});

/** The progress card over the page (a run just started, or still running on a reload) or back in its place. */
function floatTravel(on) {
  const card = $('travel-card');
  if (card.classList.contains('floating') === on) return;
  card.classList.toggle('floating', on);
  $('travel-backdrop').hidden = !on;
  $('travel-close').hidden = !on;
  card.setAttribute('role', on ? 'dialog' : 'region');
  card.setAttribute('aria-modal', String(on));
  if (on) {
    card.classList.remove('collapsed');
    paintTravelToggle();
    $('travel-close').focus();
  } else {
    // Back where it lives on the page, in view.
    card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

/** 提交 waits while a 差旅单 runs: a second click would start another form. */
function paintSubmitLock() {
  const running = state.travelRun?.status === 'running';
  $('travel-busy').hidden = !running;
  if (!isTravel()) return;
  $('submit').disabled = running || !state.liveEnabled;
  $('submit').title = running ? '差旅单正在执行，完成后才能再次提交' : '';
}

function showTravelRun(run) {
  state.travelRun = run;
  const [label, tone] = TRAVEL_STATUS[run.status] || [run.status, ''];
  $('travel-card').hidden = false;
  $('travel-doc').textContent = run.documentNumber || '';
  $('travel-status').textContent = label;
  $('travel-status').className = `badge ${tone}`;
  // A new run opens expanded; collapsed, only its latest step shows.
  if (run.status === 'running' && state.travelShown !== 'running') $('travel-card').classList.remove('collapsed');
  paintTravelToggle(run.events.length);
  $('travel-events').replaceChildren(...run.events.map((event, index) => {
    const item = document.createElement('li');
    const text = `${new Date(event.at).toLocaleTimeString('zh-CN')} ${event.message}`;
    if (run.status === 'running' && index === run.events.length - 1) pending(item, text);
    else item.textContent = text;
    return item;
  }));
  $('travel-stop').hidden = run.status !== 'running';
  // Why it ended, on top: a failure, a stop, or a result to check in OA is not left as the last of many steps.
  const outcome = ['failed', 'cancelled', 'needs_review'].includes(run.status) ? (run.error || run.events.at(-1)?.message || '') : '';
  $('travel-result').hidden = !outcome;
  $('travel-result').textContent = outcome ? `${run.status === 'needs_review' ? '请在 OA 中核对：' : '未完成：'}${outcome.replace(/^已停止：/, '')}` : '';
  $('travel-result').classList.toggle('warn', run.status === 'needs_review');
  if (run.status === 'running') {
    travelFollow.follow(async () => showTravelRun((await api('GET', '/api/oa/travel')).run), 1500);
  } else {
    travelFollow.stop();
  }
  if (run.status !== 'running' && state.travelShown === 'running') {
    toast(`${run.documentNumber ? `差旅单 ${run.documentNumber}` : '差旅单'}：${label}。`, !['completed', 'submitted'].includes(run.status));
    refreshBudgets();
    if (isTravel()) loadTravelForms();
  }
  state.travelShown = run.status;
  paintSubmitLock();
}


/** The overview figures and the 提交前检查 of a 境内差旅单, as the page estimates them (blank 实际补贴 at
 * the standard). Only a summary: collectTravel() still checks everything when 提交 is clicked. */
function travelOverview() {
  const fund = state.funds.find(item => item.code === $('fund-select').value);
  const { trip, subsidies, reverse, payment } = travelEstimate();
  const lines = split(state.lines, trip), payees = split(state.payees, payment);
  const legs = state.travellers.flatMap(item => item.legs);
  const people = state.travellers.filter(item => item.name.trim() && item.code.trim()).length;
  const legsOk = legs.length > 0 && legs.every(leg => leg.startDate && leg.arriveDate && leg.startAddress.trim() && leg.arriveAddress.trim()
    && String(leg.trafficExpense).trim() !== '' && String(leg.travelDays).trim() !== '');
  const assessed = assessInvoices();
  const document = $('travel-form-select').value;
  // Every payee row names someone; a 银行汇款 one also has its account and 汇款用途.
  const payeesFilled = state.payees.length > 0 && state.payees.every(payee => payee.code.trim()
    && (payeeIsCard(payee) || (payee.supplierCode && payee.remitPurpose.trim())));
  return {
    eyebrow: `境内差旅单 · ${!document || document === NEW_FORM ? '新建' : document}`,
    subtitle: fund ? fund.label : '先选择经费',
    stats: [
      { label: '经费可用', value: fund ? balanceText(state.fundBalance) : '—' },
      { label: '差旅合计', value: `${yuanOf(trip)} 元`, note: `补贴 ${yuanOf(subsidies)} 元`, strong: true },
      { label: '冲账', value: `${yuanOf(reverse)} 元`, note: writeOffNote() || '无借款单' },
      { label: '应付收款人', value: `${yuanOf(payment)} 元`, note: `${state.payees.length} 位收款人` },
    ],
    checks: [
      { label: '经费', ok: Boolean(fund), detail: fund ? fund.code : '未选择' },
      { label: '出差人', ok: people === state.travellers.length && people > 0, detail: `${people} / ${state.travellers.length} 位已核对` },
      { label: '行程', ok: legsOk, detail: `${legs.length} 段` },
      { label: '经费明细', ok: trip > 0 && lines.ok && state.lines.every(line => line.subject && line.purpose.trim()),
        detail: trip ? (lines.ok ? `${state.lines.length} 行，合计 ${yuanOf(trip)} 元` : `相差 ${yuanOf(Math.abs(lines.rest))} 元`) : '待填行程' },
      // Nothing to pay is only settled once there is a trip (and the write-offs cover it).
      { label: '收款人', ok: trip > 0 && (payment === 0 || (payeesFilled && (payees.ok || (payees.blanks === 1 && payees.rest === 0)))),
        detail: !trip ? '待填行程' : !payment ? '冲账已覆盖' : payeesFilled ? `应付 ${yuanOf(payment)} 元` : '未填写收款人' },
      // Invoices are optional on a 差旅单 (subsidies need none): shown, not counted, until one is added.
      // Only when the trip names one of the 21 areas.
      ...(() => {
        const { matches } = scenicNow();
        const areas = [...new Set(matches.map(row => row.area.name))].join('、');
        // Shown, not counted: a hint does not hold 提交.
        return matches.length ? [{ label: '风景名胜区', optional: true, ok: false, detail: `${areas}，请核实` }] : [];
      })(),
      { label: '发票', optional: !state.invoices.length, ok: state.invoices.length > 0 && state.invoices.every(item => assessed.get(item)?.status === 'ok'),
        detail: state.invoices.length ? `${state.invoices.length} 张，合计 ${yuan(invoiceTotal() === null ? '' : (invoiceTotal() / 100).toFixed(2))}` : '可选，未添加' },
    ],
  };
}

/** 境内差旅单's own controls: draft list, 携程 picker, travellers, 经费明细, 收款人, the run's stop button. */
function initTravel() {
  $('travel-form-refresh').addEventListener('click', () => loadTravelForms($('travel-form-select').value));
  $('travel-toggle').addEventListener('click', () => { $('travel-card').classList.toggle('collapsed'); paintTravelToggle(); });
  $('travel-close').addEventListener('click', () => floatTravel(false));
  $('travel-backdrop').addEventListener('click', () => floatTravel(false));
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && $('travel-card').classList.contains('floating')) floatTravel(false); });
  searchable($('ctrip-select'), { placeholder: '输入订单号、摘要或借款人筛选', empty: '没有匹配的携程借款单' });
  $('ctrip-select').addEventListener('change', pickBorrow);
  searchable($('prepaid-select'), { placeholder: '输入单号、摘要、借款人或金额筛选', empty: '没有匹配的预付借款单' });
  $('prepaid-select').addEventListener('change', pickPrepaid);
  $('traveller-add').addEventListener('click', () => { state.travellers.push(blankTraveller()); renderTravellers(); });
  for (const id of ['reason', 'travel-explain']) $(id).addEventListener('input', () => { if (isTravel()) paintScenic(); });
  $('line-add').addEventListener('click', () => { state.lines.push(blankLine()); renderLines(); });
  payeeAdd().addEventListener('click', () => { state.payees.push(blankPayee()); renderPayees(); });
  $('travel-stop').addEventListener('click', async () => {
    if (!window.confirm('停止后续自动操作吗？已经写入 OA 的内容不会回滚。')) return;
    try { showTravelRun((await api('POST', '/api/oa/travel/stop')).run); } catch (error) { show(error.message, true); }
  });
  resetTravel();
  registerForm(TRAVEL, {
    title: '填写境内差旅单', moneyLegend: '收款人', invoiceLegend: '票据（发票与行程附件）', layout: 'travel', budgetsPath: '/api/oa/travel/budgets', reset: resetTravel, submit: () => submitTravel(),
    // A run started before a page reload is still followed.
    // A run still going after a reload pops up again, so it is not started twice.
    load: () => api('GET', '/api/oa/travel').then(({ run }) => {
      if (!run) return;
      showTravelRun(run);
      if (run.status === 'running') floatTravel(true);
    }).catch(() => undefined),
    activate: () => { $('attachments').min = '0'; paintSubmitLock(); syncTravelAttachments(); }, onInvoices: syncTravelAttachments, onSelect: () => loadTravelForms(), onFund: () => { loadBorrows(); loadPrepaid(); paintFirstClass(); }, onSubjects: renderLines,
    overview: travelOverview,
  });
}

export { blankLeg, initTravel, lookupTraveller, paintBorrows, paintPrepaid, paintPurpose, renderCtripPicked, renderLines, renderPrepaidPicked, renderTravellers, VEHICLES };
