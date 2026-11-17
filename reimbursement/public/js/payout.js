/** 访问生劳务费: a 薪资系统 发放单 becomes one 用款申请单 per person — no invoice, no write-off, 银行汇款 to the person's
 * OA supplier found by name. Each person has a block: fund, budget item, amount, payee, 汇款用途, 用途, each editable.
 * The fund and budget item above are only the default for every block not changed by hand. */
import { $, api, balanceText, busy, cents, currentType, dropZone, droppedFiles, follower, leave, NETWORK_TROUBLE, option, pending, readFile,
  registerForm, rowButton, showProblems, state, toast, yuan } from './core.js';
import { budgetsOf, selectedSubject, subjectKey } from './funding.js';

const PAYOUT = '访问生劳务费';
const MONEY = /^(0|[1-9]\d{0,8})(\.\d{1,2})?$/;

state.payout = { slip: null, people: [], run: null };

const blankPerson = (person, slip) => ({ name: person.name, kind: person.kind, amount: person.amount,
  fundCode: '', fundEdited: false, subjects: [], subjectKey: '', subjectEdited: false,
  suppliers: null, supplierCode: '', lookup: 'idle', lookupError: '', seq: 0,
  remitPurpose: slip.content || '劳务费', purpose: `${slip.content || '劳务费'} ${person.name}`.slice(0, 200),
  status: '', message: '', documentNumber: '' });

/** The default fund and budget item (the pickers above), for every block not changed by hand. */
function applyDefaults() {
  const fund = $('fund-select').value, subject = selectedSubject();
  for (const person of state.payout.people) {
    if (!person.fundEdited && fund && person.fundCode !== fund) { person.fundCode = fund; person.subjects = []; person.subjectKey = ''; }
    if (!person.subjectEdited && subject && person.fundCode === fund) { person.subjects = state.subjects; person.subjectKey = subjectKey(subject); }
  }
  renderPeople();
  for (const person of state.payout.people) if (person.fundCode && !person.subjects.length) loadSubjects(person);
}

async function loadSubjects(person) {
  const code = person.fundCode;
  try {
    const { subjects } = await budgetsOf(code);
    if (person.fundCode !== code) return;
    person.subjects = subjects;
    // The default budget item when this fund has one of the same name.
    const wanted = selectedSubject();
    if (!person.subjectKey && wanted) person.subjectKey = subjects.find(item => item.name === wanted.name) ? subjectKey(subjects.find(item => item.name === wanted.name)) : '';
    renderPeople();
  } catch (error) {
    if (error.status === 401) return leave('学校 OA 登录已失效，请重新登录。');
    person.subjects = [];
    renderPeople();
  }
}

/** The person's OA suppliers whose account name is exactly the name; one with an account is chosen by itself. */
async function lookupPayee(person) {
  const seq = ++person.seq;
  person.lookup = 'loading';
  person.suppliers = null;
  person.supplierCode = '';
  renderPeople();
  try {
    const { suppliers } = await api('GET', `/api/oa/payees?name=${encodeURIComponent(person.name)}`);
    if (seq !== person.seq) return;
    person.suppliers = suppliers;
    person.lookup = 'done';
    if (suppliers.length === 1) person.supplierCode = suppliers[0].supplierCode;
  } catch (error) {
    if (seq !== person.seq) return;
    if (error.status === 401) return leave('学校 OA 登录已失效，请重新登录。');
    person.lookup = 'error';
    person.lookupError = error.message;
  }
  renderPeople();
}

function field(label, control) {
  const box = Object.assign(document.createElement('label'), { className: 'field' });
  box.append(label, control);
  return box;
}

function personBlock(person, index) {
  const id = name => `payout-${index}-${name}`;
  const block = Object.assign(document.createElement('div'), { className: 'payout-person' });
  const head = Object.assign(document.createElement('div'), { className: 'payout-head' });
  head.append(Object.assign(document.createElement('strong'), { textContent: `${index + 1}. ${person.name}` }),
    Object.assign(document.createElement('span'), { className: 'hint small', textContent: `${person.kind || ''} 实发 ${person.amount} 元` }));
  if (person.status) head.append(Object.assign(document.createElement('span'), { className: 'status', textContent: person.message }));
  if (!state.payout.run || state.payout.run.status !== 'running') {
    head.append(rowButton('删除此人', () => { state.payout.people.splice(index, 1); renderPeople(); }));
  }

  const fund = Object.assign(document.createElement('select'), { id: id('fund') });
  fund.append(option('', state.funds.length ? '请选择经费' : '正在加载经费…'),
    ...state.funds.map(item => option(item.code, item.department ? `${item.label}（${item.department}）` : item.label)));
  fund.value = person.fundCode;
  fund.addEventListener('change', () => {
    person.fundCode = fund.value; person.fundEdited = true; person.subjects = []; person.subjectKey = ''; person.subjectEdited = false;
    renderPeople();
    if (person.fundCode) loadSubjects(person);
  });
  const subject = Object.assign(document.createElement('select'), { id: id('subject'), disabled: !person.subjects.length });
  subject.append(option('', !person.fundCode ? '请先选择经费' : person.subjects.length ? '请选择预算项' : '正在查询预算项…'),
    ...person.subjects.map(item => option(subjectKey(item), `${item.code} ${item.name}（可用 ${balanceText(item.balance)}）`)));
  subject.value = person.subjectKey;
  subject.addEventListener('change', () => { person.subjectKey = subject.value; person.subjectEdited = true; });
  const amount = Object.assign(document.createElement('input'), { id: id('amount'), inputMode: 'decimal', value: person.amount, className: 'num' });
  amount.addEventListener('input', () => { person.amount = amount.value.trim(); showTotal(); });
  const row1 = Object.assign(document.createElement('div'), { className: 'payout-grid' });
  row1.append(field('经费', fund), field('预算项', subject), field('金额（元）', amount));

  const payee = Object.assign(document.createElement('select'), { id: id('payee'), disabled: !(person.suppliers?.length) });
  const suppliers = person.suppliers ?? [];
  payee.append(option('', person.lookup === 'loading' ? '正在 OA 供应商中查找…' : suppliers.length ? '请选择收款账户' : '未找到收款人'),
    ...suppliers.map(item => option(item.supplierCode, `${item.name}　${item.bank}　账号尾号 ${String(item.account).slice(-4)}`)));
  payee.value = person.supplierCode;
  payee.addEventListener('change', () => { person.supplierCode = payee.value; renderNote(); });
  const again = Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: '重新查找' });
  again.addEventListener('click', () => lookupPayee(person));
  const payeeBox = Object.assign(document.createElement('div'), { className: 'with-button' });
  payeeBox.append(payee, again);
  const remit = Object.assign(document.createElement('input'), { id: id('remit'), maxLength: 100, value: person.remitPurpose });
  remit.addEventListener('input', () => { person.remitPurpose = remit.value; });
  const purpose = Object.assign(document.createElement('input'), { id: id('purpose'), maxLength: 200, value: person.purpose });
  purpose.addEventListener('input', () => { person.purpose = purpose.value; });
  const row2 = Object.assign(document.createElement('div'), { className: 'payout-grid-2' });
  const payeeField = Object.assign(document.createElement('div'), { className: 'field' });
  payeeField.append('收款人（银行汇款，OA 供应商）', payeeBox);
  row2.append(payeeField, field('汇款用途', remit), field('用途（经费明细）', purpose));

  const note = Object.assign(document.createElement('p'), { className: 'payee-note hint' });
  const renderNote = () => {
    if (person.lookup === 'error') { note.className = 'payee-note error'; note.textContent = `收款人查询失败：${person.lookupError}，请点“重新查找”。`; return; }
    if (person.lookup !== 'done') { note.textContent = ''; return; }
    if (!suppliers.length) {
      note.className = 'payee-note error';
      note.textContent = `OA 供应商中没有户名为“${person.name}”的收款人：请先在 OA 中新建收款人（户名与姓名一致，填好开户行和账号），建好后点“重新查找”。`;
      return;
    }
    const chosen = suppliers.find(item => item.supplierCode === person.supplierCode);
    note.className = 'payee-note hint';
    note.textContent = chosen ? `银行汇款给 ${chosen.name}（${chosen.bank}，账号尾号 ${String(chosen.account).slice(-4)}）。`
      : `找到 ${suppliers.length} 个同名收款人，请选择其一。`;
  };
  renderNote();
  block.classList.toggle('bad', person.lookup === 'done' && !suppliers.length || person.status === 'failed');
  block.classList.toggle('done', person.status === 'saved' || person.status === 'submitted');
  block.append(head, row1, row2, note);
  return block;
}

function renderPeople() {
  const { people } = state.payout;
  $('payout-people').replaceChildren(...people.map(personBlock));
  showTotal();
}

function showTotal() {
  const { people } = state.payout;
  const total = people.reduce((sum, person) => sum + (cents(person.amount) ?? 0), 0);
  const found = people.filter(person => person.supplierCode).length;
  $('payout-total').textContent = people.length ? `共 ${people.length} 人，合计 ${(total / 100).toFixed(2)} 元；已选收款人 ${found} / ${people.length}。` : '';
}

async function readSlip(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name)) return toast('请选择薪资系统导出的发放单 PDF。', true);
  $('payout-slip').hidden = false;
  pending($('payout-slip'), `正在读取 ${file.name}…`);
  try {
    const { slip } = await api('POST', '/api/oa/payout/parse', { name: file.name, base64: await readFile(file) });
    state.payout.slip = slip;
    state.payout.people = slip.people.map(person => blankPerson(person, slip));
    $('payout-slip').textContent = `${slip.title || '发放单'}${slip.documentNumber ? ` ${slip.documentNumber}` : ''}：${slip.content || ''} ${slip.people.length} 人，`
      + `实发合计 ${slip.total} 元${slip.fundingCode ? `；发放单上的经费卡号 ${slip.fundingCode}（经费请在上方自行选择）` : ''}。`
      + (slip.warnings.length ? ` ${slip.warnings.join(' ')}` : '');
    if (!$('reason').value.trim() && slip.content) $('reason').value = `${slip.content}${slip.documentNumber ? `（发放单 ${slip.documentNumber}）` : ''}`;
    applyDefaults();
    for (const person of state.payout.people) await lookupPayee(person);
  } catch (error) {
    $('payout-slip').textContent = `发放单读取失败：${error.message}`;
  }
}

function collect() {
  const problems = [];
  const { people } = state.payout;
  const action = document.querySelector('input[name="action"]:checked')?.value;
  const attachments = Number($('attachments').value);
  if (!people.length) problems.push('请先上传劳务发放单。');
  if (!Number.isInteger(attachments) || attachments < 1 || attachments > 100) problems.push({ text: '附件张数应为 1–100 的整数。', field: 'attachments' });
  const items = people.map((person, index) => {
    const where = `${person.name}：`, id = name => `payout-${index}-${name}`;
    const fund = state.funds.find(item => item.code === person.fundCode);
    const subject = person.subjects.find(item => subjectKey(item) === person.subjectKey);
    if (!fund) problems.push({ text: `${where}请选择经费。`, field: id('fund') });
    else if (state.funds.some(item => item !== fund && `${item.label} ${item.code}`.includes(fund.code))) {
      problems.push({ text: `${where}所选经费编号同时出现在其他经费中，程序无法唯一定位。`, field: id('fund') });
    }
    if (!subject) problems.push({ text: `${where}请选择预算项。`, field: id('subject') });
    else if (person.subjects.some(item => item !== subject && `${item.name} ${item.quotaName}`.includes(subject.name))) {
      problems.push({ text: `${where}预算项名称“${subject.name}”不唯一，程序无法唯一定位。`, field: id('subject') });
    }
    if (!MONEY.test(person.amount) || Number(person.amount) <= 0) problems.push({ text: `${where}金额须为正数，最多两位小数。`, field: id('amount') });
    else if (subject && cents(subject.balance) !== null && cents(person.amount) > cents(subject.balance)) {
      problems.push({ text: `${where}金额超过预算项可用余额（${subject.balance} 元）。`, field: id('amount') });
    }
    if (!person.supplierCode) problems.push({ text: person.lookup === 'done' && !(person.suppliers ?? []).length
      ? `${where}OA 中没有这个收款人，请先在 OA 新建收款人后点“重新查找”。` : `${where}请选择收款账户。`, field: id('payee') });
    if (!person.remitPurpose.trim()) problems.push({ text: `${where}请填写汇款用途。`, field: id('remit') });
    if (!person.purpose.trim()) problems.push({ text: `${where}请填写用途。`, field: id('purpose') });
    return { name: person.name, amount: person.amount, fundingKind: $('fund-kind').value, fundingCode: person.fundCode,
      budgetName: subject?.name ?? '', supplierCode: person.supplierCode, remitPurpose: person.remitPurpose.trim(), purpose: person.purpose.trim(),
      reason: $('reason').value.trim() || person.purpose.trim(), attachmentCount: attachments };
  });
  if (!action) problems.push('请选择完成方式。');
  return problems.length ? { problems } : { items, action };
}

async function submitPayout() {
  $('claim-error').hidden = true;
  const claim = collect();
  if (claim.problems) return showProblems(claim.problems);
  const { items, action } = claim;
  const total = items.reduce((sum, item) => sum + cents(item.amount), 0);
  const summary = [
    `类型：${PAYOUT}（每人一张用款申请单，不关联发票、不冲借款）`,
    `人数：${items.length}，合计 ${(total / 100).toFixed(2)} 元，每张附件 ${items[0].attachmentCount} 张`,
    ...items.map((item, index) => {
      const supplier = state.payout.people[index].suppliers?.find(row => row.supplierCode === item.supplierCode);
      return `　${index + 1}. ${item.name}　${item.amount} 元　${item.fundingCode}／${item.budgetName}　银行汇款至${supplier ? `${supplier.bank} 尾号 ${String(supplier.account).slice(-4)}` : '所选账户'}　${item.purpose}`;
    }),
    '',
    action === 'submit' ? '将逐张新建、保存，回读核对无误后自动提交流转，提交后不能由程序撤回。'
      : '将逐张新建并保存，不提交流转（建议先只保存一张核对无误后再批量提交）。',
    '确定开始吗？',
  ].join('\n');
  if (!window.confirm(summary)) return;
  try {
    const { run } = await busy('正在启动…', () => api('POST', '/api/oa/payout', { confirmed: true, action, items }));
    followRun(run);
  } catch (error) {
    $('claim-error').textContent = error.message;
    $('claim-error').hidden = false;
  }
}

const payoutFollow = follower(failures => {
  $('payout-network').hidden = !failures;
  $('payout-network').textContent = failures ? NETWORK_TROUBLE(failures) : '';
});
function followRun(run) {
  state.payout.run = run;
  run.items.forEach((item, index) => {
    const person = state.payout.people[index];
    if (person && person.name === item.name) Object.assign(person, { status: item.status, message: item.message, documentNumber: item.documentNumber ?? '' });
  });
  renderPeople();
  if (run.status === 'running') {
    payoutFollow.follow(async () => followRun((await api('GET', '/api/oa/payout')).run), 2000);
    return;
  }
  payoutFollow.stop();
  const done = run.items.filter(item => item.status === 'saved' || item.status === 'submitted').length;
  toast(`访问生用款申请单：${done} / ${run.items.length} 张已${run.action === 'submit' ? '提交或保存' : '保存'}。`, done !== run.items.length, done !== run.items.length);
}

function resetPayout() {
  state.payout = { slip: null, people: [], run: null };
  if (!$('payout-people')) return;
  $('payout-slip').hidden = true;
  $('payout-slip').textContent = '';
  renderPeople();
}

function payoutOverview() {
  const { people, slip } = state.payout;
  const total = people.reduce((sum, person) => sum + (cents(person.amount) ?? 0), 0);
  const found = people.filter(person => person.supplierCode).length;
  const funded = people.filter(person => person.fundCode && person.subjectKey).length;
  return {
    eyebrow: `${PAYOUT} · ${slip?.documentNumber ? `发放单 ${slip.documentNumber}` : '新建'}`,
    subtitle: slip ? `${slip.title} ${slip.content}`.trim() : '上传薪资系统的劳务发放单',
    stats: [
      { label: '人数', value: String(people.length), note: '每人一张用款申请单' },
      { label: '合计', value: `${yuan((total / 100).toFixed(2))}`, strong: true },
      { label: '收款人', value: `${found} / ${people.length}`, note: '已在 OA 供应商中选定' },
      { label: '经费', value: `${funded} / ${people.length}`, note: '已选经费和预算项' },
    ],
    checks: [
      { label: '发放单', ok: people.length > 0, detail: people.length ? `${people.length} 人` : '未上传' },
      { label: '经费与预算项', ok: people.length > 0 && funded === people.length, detail: `${funded} / ${people.length}` },
      { label: '收款人', ok: people.length > 0 && found === people.length, detail: `${found} / ${people.length}` },
    ],
  };
}

function initPayout() {
  $('payout-pick').addEventListener('click', () => $('payout-file').click());
  // The default budget item above, picked after its fund: passed on to every block not changed by hand.
  $('subject-select').addEventListener('change', () => { if (currentType() === PAYOUT) applyDefaults(); });
  $('payout-file').addEventListener('change', () => { readSlip($('payout-file').files[0]); $('payout-file').value = ''; });
  dropZone($('payout-drop'), async transfer => readSlip((await droppedFiles(transfer))[0]), error => toast(`未能读取拖入的文件：${error.message}`, true));
  registerForm(PAYOUT, {
    title: '访问生劳务费发放', moneyLegend: '每人一张用款申请单（无发票）', invoiceLegend: '劳务发放单', layout: 'payout',
    reset: resetPayout, submit: submitPayout, onFund: applyDefaults, onSubjects: applyDefaults, overview: payoutOverview,
    // A run started before a page reload is still followed.
    load: () => api('GET', '/api/oa/payout').then(({ run }) => { if (run?.status === 'running') followRun(run); }).catch(() => undefined),
    // 只保存 first: a 用款申请单 without invoices has not been submitted to OA by this program yet; check one, then submit.
    activate: () => {
      $('attachments').min = '1';
      const save = document.querySelector('input[name="action"][value="save"]');
      if (save && !state.payout.people.length) save.checked = true;
      renderPeople();
    },
  });
  resetPayout();
}

export { initPayout };
