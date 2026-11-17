'use strict';

/** /admin: usage statistics for the administrator's school account (REIM_ADMIN_ACCOUNTS), using the login of the main page. */
const $ = id => document.getElementById(id);

async function api(path) {
  const response = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function show(text, isError = false) {
  $('message').textContent = text;
  $('message').className = isError ? 'message error' : 'message';
  $('message').hidden = !text;
}

const stat = (label, value, note) => {
  const box = document.createElement('div');
  box.className = 'stat';
  box.append(Object.assign(document.createElement('dt'), { textContent: label }), Object.assign(document.createElement('dd'), { textContent: String(value) }));
  if (note) box.append(Object.assign(document.createElement('dd'), { className: 'note', textContent: note }));
  return box;
};
const cell = (value, numeric = true) => Object.assign(document.createElement('td'), { textContent: String(value), className: numeric ? 'num' : '' });
const row = cells => { const tr = document.createElement('tr'); tr.append(...cells); return tr; };
const sumForms = forms => Object.values(forms).reduce((total, item) => {
  for (const [key, value] of Object.entries(item)) total[key] = (total[key] ?? 0) + value;
  return total;
}, { started: 0, saved: 0, submitted: 0, needs_review: 0, failed: 0, cancelled: 0 });
const rate = item => {
  const ended = item.saved + item.submitted + item.needs_review + item.failed;
  return ended ? `${Math.round((item.saved + item.submitted) / ended * 100)}%` : '—';
};
const FAILURES = { credentials_rejected: '账号或密码错误', login_page_unrecognized: '认证页面无法识别', portal_unverified: '门户未确认账号',
  additional_verification_required: '要求二次认证', password_change_required: '须先修改密码', profile_required: '须先完善信息',
  ids_unexpected_page: '认证返回未知页面', authentication: '登录失效', other: '其他' };

function render(data) {
  const { now, totals, days, since } = data;
  $('admin-updated').textContent = `${new Date().toLocaleTimeString('zh-CN')} 更新，每 30 秒刷新`;
  $('now-stats').replaceChildren(
    stat('在线', now.online, '最近 5 分钟有操作的浏览器'),
    stat('已登录学校 OA', now.loggedIn),
    stat('正在执行', now.jobsRunning + now.travelRunning, `用款申请单 ${now.jobsRunning}，差旅单 ${now.travelRunning}`),
    stat('排队中', now.jobsQueued),
    stat('会话总数', now.sessions, now.mode === 'server' ? '多用户模式' : '本机单用户模式'));
  const all = sumForms(totals.forms);
  $('admin-since').textContent = `自 ${new Date(since).toLocaleDateString('zh-CN')} 起`;
  $('total-stats').replaceChildren(
    stat('服务用户', totals.users, `其中 ${totals.formUsers} 人发起过报销单`),
    stat('处理报销单', all.started),
    stat('成功', all.saved + all.submitted, `已提交 ${all.submitted}，只保存 ${all.saved}`),
    stat('成功率', rate(all), '不计已停止的'),
    stat('登录次数', totals.logins, `验证码 ${totals.captchas} 次`),
    stat('在线峰值', totals.peakOnline));
  const types = Object.entries(totals.forms);
  $('form-rows').replaceChildren(...(types.length ? types.map(([type, item]) => row([cell(type, false), cell(item.started), cell(item.submitted),
    cell(item.saved), cell(item.needs_review), cell(item.failed), cell(item.cancelled), cell(rate(item))]))
    : [row([Object.assign(cell('还没有报销单。', false), { colSpan: 8 })])]));
  const failures = Object.entries(totals.loginFailures);
  $('login-failures').textContent = failures.length ? `登录失败：${failures.map(([code, count]) => `${FAILURES[code] ?? code} ${count} 次`).join('，')}。` : '';
  $('day-rows').replaceChildren(...days.map(day => {
    const forms = sumForms(day.forms);
    const failed = Object.values(day.loginFailures).reduce((total, count) => total + count, 0);
    return row([cell(day.date, false), cell(day.users), cell(day.logins), cell(day.captchas), cell(failed), cell(day.peakOnline),
      cell(forms.started), cell(forms.saved + forms.submitted), cell(forms.failed + forms.needs_review)]);
  }));
  renderQa(data);
  renderFailures(data.failures ?? []);
  for (const id of ['admin-now', 'admin-totals', 'admin-days', 'admin-failures', 'admin-qa']) $(id).hidden = false;
}

const percent = (part, whole) => whole ? `${Math.round(part / whole * 100)}%` : '—';
const qaItem = (record, extra) => {
  const li = document.createElement('li');
  const at = record.at ? new Date(record.at) : null;
  li.append(Object.assign(document.createElement('time'), { textContent: at ? at.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '' }),
    Object.assign(document.createElement('span'), { className: 'q', textContent: record.question }));
  const meta = [extra, record.sources.length ? `检索到 ${record.sources.join('、')}` : '知识库中没有相关条目', record.note ? `备注：${record.note}` : ''].filter(Boolean).join(' · ');
  li.append(Object.assign(document.createElement('span'), { className: 'meta', textContent: meta }));
  return li;
};
const emptyItem = text => Object.assign(document.createElement('li'), { className: 'empty', textContent: text });

/** 财务知识问答: totals, 分类, most-cited entries, the last 30 days, and what it could not answer. */
const OUTCOMES = { failed: '失败', cancelled: '已停止', needs_review: '待核对' };
/** Rows opened to their steps stay open across the 30 s refresh. */
const openFailures = new Set();

/** The failure log: one row a run, its steps under it on a click. */
function renderFailures(records) {
  if (!records.length) {
    $('failure-rows').replaceChildren(row([Object.assign(cell('暂无失败记录。', false), { colSpan: 6 })]));
    return;
  }
  $('failure-rows').replaceChildren(...records.flatMap(record => {
    const key = `${record.at}|${record.type}|${record.documentNumber ?? ''}`;
    const when = new Date(record.at).toLocaleString('zh-CN', { hour12: false });
    const outcome = cell(`${OUTCOMES[record.outcome] ?? record.outcome}${record.partial ? '（已写入部分内容）' : ''}`, false);
    outcome.className = `outcome ${record.outcome}`;
    const head = row([cell(when, false), cell(`${record.type}${record.action === 'submit' ? ' · 提交' : record.action === 'save' ? ' · 只保存' : ''}`, false),
      outcome, cell(record.account ?? '—', false), cell(record.documentNumber ?? '—', false), cell(record.reason, false)]);
    head.className = 'failure-row';
    head.tabIndex = 0;
    head.title = '点击展开每一步';
    const steps = document.createElement('tr');
    steps.className = 'failure-steps';
    steps.hidden = !openFailures.has(key);
    const list = Object.assign(document.createElement('td'), { colSpan: 6 });
    list.append(Object.assign(document.createElement('ol'), { className: 'events' }));
    list.firstChild.append(...(record.steps.length ? record.steps : ['（没有记录步骤）']).map(text => Object.assign(document.createElement('li'), { textContent: text })));
    steps.append(list);
    const toggle = () => { steps.hidden = !steps.hidden; if (steps.hidden) openFailures.delete(key); else openFailures.add(key); };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } });
    return [head, steps];
  }));
}

function renderQa(data) {
  const qa = data.totals.qa, extra = data.qa;
  const answered = qa.grounded + qa.uncited, rated = qa.helpful + qa.unhelpful;
  const knowledge = extra.knowledge;
  $('qa-knowledge').textContent = knowledge.ready ? `知识库 ${knowledge.entries} 条（${knowledge.source}）· 模型 ${knowledge.model || '未配置'}` : '知识库尚未导入';
  $('qa-stats').replaceChildren(
    stat('提问', qa.questions, `被限流 ${qa.limited} 次`),
    stat('访客（逐日合计）', qa.visitors, `当前在线会话 ${data.now.qaVisitors}`),
    stat('有依据的回答', percent(qa.grounded, qa.grounded + qa.uncited + qa.noSources), `${qa.grounded} 条；未引用 ${qa.uncited}，未找到 ${qa.noSources}`),
    stat('失败', qa.failed, '模型出错或回答中断'),
    stat('好评率', percent(qa.helpful, rated), `👍 ${qa.helpful} · 👎 ${qa.unhelpful}`),
    stat('平均回答时间', answered ? `${(qa.answerMs / answered / 1000).toFixed(1)} 秒` : '—',
      Object.entries(qa.models).map(([model, count]) => `${model} ${count}`).join('，') || '还没有调用模型'));
  const topics = Object.entries(qa.topics).sort((a, b) => b[1] - a[1]);
  const topicTotal = topics.reduce((sum, [, count]) => sum + count, 0);
  $('qa-topic-rows').replaceChildren(...(topics.length ? topics.map(([topic, count]) => row([cell(topic, false), cell(count), cell(percent(count, topicTotal))]))
    : [row([Object.assign(cell('还没有有依据的回答。', false), { colSpan: 3 })])]));
  $('qa-entry-rows').replaceChildren(...(extra.topEntries.length ? extra.topEntries.map(item => {
    const link = Object.assign(document.createElement('a'), { href: `${knowledge.page || ''}#${item.id}`, textContent: `${item.id} ${item.question}`, target: '_blank', rel: 'noopener' });
    const name = cell('', false);
    name.append(link);
    return row([name, cell(item.count)]);
  }) : [row([Object.assign(cell('还没有引用。', false), { colSpan: 2 })])]));
  $('qa-day-rows').replaceChildren(...data.days.map(day => row([cell(day.date, false), cell(day.qa.questions), cell(day.qa.visitors), cell(day.qa.grounded),
    cell(day.qa.uncited), cell(day.qa.noSources), cell(day.qa.failed), cell(day.qa.limited), cell(day.qa.helpful), cell(day.qa.unhelpful)])));
  $('qa-unanswered').replaceChildren(...(extra.unanswered.length ? extra.unanswered.map(record => qaItem(record, record.failed ? '回答失败' : ''))
    : [emptyItem('暂无。')]));
  $('qa-unhelpful').replaceChildren(...(extra.unhelpful.length ? extra.unhelpful.map(record => qaItem(record, record.model)) : [emptyItem('暂无。')]));
}

async function load() {
  try {
    render(await api('/api/admin/stats'));
    show('');
  } catch (error) {
    for (const id of ['admin-now', 'admin-totals', 'admin-days', 'admin-qa']) $(id).hidden = true;
    show(error.status === 404 || error.status === 401
      ? '请先在报销助手页面用管理员的学校账号登录，再打开本页。' : `统计读取失败：${error.message}`, true);
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  // The local session cookie comes from /api/session, as on the main page.
  try { await api('/api/session'); } catch { /* shown by load */ }
  $('admin-refresh').addEventListener('click', load);
  await load();
  setInterval(load, 30_000);
});
