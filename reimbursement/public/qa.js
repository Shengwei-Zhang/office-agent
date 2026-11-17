'use strict';

/** 财务知识问答: ask (streamed answer with numbered sources), browse the knowledge base, and the 办事指南.
 * Text from the model and the knowledge base is always set as text, never as HTML. */

const EXAMPLES = ['学生出国开会的伙食费和公杂费标准是多少？', '怎么下载报销单的银行回单？', '校外专家劳务费怎么报销？',
  '会议注册费超过 500 元没有对公转账怎么办？', '报销助手提示发票已被报销怎么办？', '报销助手的任务显示“需人工核对”是什么意思？'];
const KEEP_TURNS = 3;

const $ = id => document.getElementById(id);
const el = (tag, props = {}, children = []) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of [].concat(children)) if (child != null) node.append(child);
  return node;
};

let csrf = '', entries = [], history = [], busy = false;

function showMessage(text, error = true) {
  const box = $('message');
  box.textContent = text;
  box.className = `message${error ? ' error' : ''}`;
  box.hidden = !text;
}

async function api(path, options = {}, renewed = false) {
  const response = await fetch(path, { credentials: 'same-origin', ...options,
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } : {}), ...options.headers } });
  // The page stayed open past the visitor's idle day, or the server restarted: a new visitor, and the request once more.
  if (response.status === 401 && !renewed && path !== '/api/qa/session') {
    csrf = (await (await api('/api/qa/session', {}, true)).json()).csrfToken;
    return api(path, options, true);
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `请求失败（HTTP ${response.status}）`);
  }
  return response;
}

// ---- text: paragraphs, “- ” lists, **bold**, [n] citations and https links, all as DOM nodes ----

function inline(text, cite) {
  const parts = [];
  const pattern = /\*\*([^*]+)\*\*|\[(\d+(?:\s*[,，、]\s*\d+)*)\]|(https?:\/\/[^\s，。；、)）"“”<>]+)/g;
  let last = 0, match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    if (match[1]) parts.push(el('strong', { textContent: match[1] }));
    else if (match[2]) {
      for (const value of match[2].split(/[,，、]/)) {
        const n = Number(value.trim());
        parts.push(cite && cite(n) ? cite(n) : `[${n}]`);
      }
    } else {
      const link = el('a', { href: match[3], textContent: match[3], target: '_blank', rel: 'noopener noreferrer' });
      parts.push(/^https:\/\//.test(match[3]) ? link : match[3]);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function rich(text, cite) {
  const box = el('div', { className: 'answer' });
  let list = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const item = line.match(/^(?:[-•*]|\d+[.、)])\s+(.*)$/);
    if (item) {
      if (!list) box.append(list = el('ul'));
      list.append(el('li', {}, inline(item[1], cite)));
      continue;
    }
    list = null;
    if (!line) continue;
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    box.append(el('p', {}, heading ? [el('strong', { textContent: heading[1] })] : inline(line, cite)));
  }
  return box;
}

// ---- an entry, as a source of an answer or in the lists ----

function tagBadges(entry) {
  const values = [entry.tags.topic, entry.tags.nature, entry.tags.stage, ...entry.tags.forms].filter(Boolean);
  return values.length ? el('div', { className: 'tags' }, values.map(value => el('span', { className: 'badge', textContent: value }))) : null;
}

function entryCard(entry, label) {
  const pictures = entry.images.length ? el('div', { className: 'pictures' }, entry.images.map(name => {
    const src = `/api/qa/media/${encodeURIComponent(name)}`;
    return el('a', { href: src, target: '_blank', rel: 'noopener' }, el('img', { src, alt: `${entry.question} 示意图`, loading: 'lazy' }));
  })) : null;
  const link = el('a', { className: 'entry-link', href: `#${entry.id}`, textContent: `条目 ${entry.id}` });
  const card = el('details', { className: 'entry', id: label ? undefined : `entry-${entry.id}` }, [
    el('summary', {}, [label ? el('span', { className: 'n', textContent: label }) : null, el('span', { className: 'q', textContent: entry.question })]),
    el('div', { className: 'entry-body' }, [el('p', { className: 'a', textContent: entry.answer }), tagBadges(entry), pictures, link]),
  ]);
  return card;
}

// ---- the conversation, kept in this browser (localStorage) so a refresh or a closed tab continues it ----

const STORE_KEY = 'qa-conversation-v1', KEEP_SAVED = 10, SAVED_DAYS = 7;
/** Finished turns: { question, text, sources, done } as shown, the newest last. */
let saved = [];

function loadSaved() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!data || !Array.isArray(data.turns) || Date.now() - Number(data.savedAt) > SAVED_DAYS * 86_400_000) return [];
    return data.turns.filter(turn => typeof turn?.question === 'string' && typeof turn.text === 'string' && Array.isArray(turn.sources));
  } catch { return []; }
}
function storeSaved() {
  try {
    if (saved.length) localStorage.setItem(STORE_KEY, JSON.stringify({ savedAt: Date.now(), turns: saved.slice(-KEEP_SAVED) }));
    else localStorage.removeItem(STORE_KEY);
  } catch { /* storage full or blocked: the conversation stays on this page only */ }
}

// ---- asking ----

function addTurn(question) {
  $('welcome').hidden = true;
  const bot = el('div', { className: 'bubble bot pending' });
  const turn = el('div', { className: 'turn' }, [el('div', { className: 'bubble user', textContent: question }), bot]);
  $('conversation').append(turn);
  return { turn, bot };
}

/** The answer's [n] as a button that opens source n below it. */
function citations(sources, cards) {
  return n => {
    if (!cards.has(n)) return null;
    return el('button', { type: 'button', className: 'cite', textContent: String(n), title: sources[n - 1].question,
      onclick: () => { const card = cards.get(n); card.open = true; card.classList.add('flash'); card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        setTimeout(() => card.classList.remove('flash'), 1200); } });
  };
}

function addSources(turn, sources, cards) {
  if (!sources.length) return;
  const list = el('div', { className: 'sources' }, el('p', { className: 'sources-title', textContent: '参考资料' }));
  for (const source of sources) { const card = entryCard(source, `[${source.n}]`); cards.set(source.n, card); list.append(card); }
  turn.append(list);
}

/** 参考资料 are the sources the answer cites; the other search results fold away below them. Then the note and rating. */
function finishTurn(turn, cards, done, sourceCount, restored) {
  const list = turn.querySelector('.sources'), rest = [...cards].filter(([n]) => !done.cited.includes(n)).map(([, card]) => card);
  if (list && rest.length) {
    list.append(el('details', { className: 'more-sources' }, [el('summary', { textContent: `其他相关条目（${rest.length}）` }), ...rest]));
    if (!done.cited.length) list.querySelector('.sources-title').remove();
  }
  turn.append(feedbackRow(done, sourceCount, restored));
}

function restoreTurn(item) {
  const { turn, bot } = addTurn(item.question);
  const cards = new Map();
  addSources(turn, item.sources, cards);
  bot.classList.remove('pending');
  bot.replaceChildren(rich(item.text, citations(item.sources, cards)));
  if (item.done) finishTurn(turn, cards, item.done, item.sources.length, true);
  history.push({ role: 'user', content: item.question }, { role: 'assistant', content: item.text });
}

async function ask(question) {
  if (busy || !question.trim()) return;
  busy = true;
  $('ask').disabled = true;
  showMessage('');
  const { turn, bot } = addTurn(question);
  turn.scrollIntoView({ behavior: 'smooth', block: 'start' });
  let sources = [], text = '', done = null, failed = '';
  const cards = new Map();
  const render = () => bot.replaceChildren(rich(text, citations(sources, cards)));
  try {
    const response = await api('/api/qa/ask', { method: 'POST', headers: { Accept: 'text/event-stream' },
      body: JSON.stringify({ question, history: history.slice(-KEEP_TURNS * 2) }) });
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done: ended } = await reader.read();
      if (ended) break;
      buffer += decoder.decode(value, { stream: true });
      let split;
      while ((split = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('');
        if (!data) continue;
        const event = JSON.parse(data);
        if (event.type === 'sources') { sources = event.sources; addSources(turn, sources, cards); }
        else if (event.type === 'delta') { text += event.text; render(); }
        else if (event.type === 'done') done = event;
        else if (event.type === 'error') failed = event.message;
      }
    }
  } catch (error) {
    failed = error.message || '回答失败，请稍后重试。';
  }
  bot.classList.remove('pending');
  if (failed && !text) { bot.classList.add('error'); bot.textContent = failed; }
  else {
    render();
    if (failed) bot.append(el('p', { className: 'hint error small', textContent: `回答中断：${failed}` }));
    history.push({ role: 'user', content: question }, { role: 'assistant', content: text });
    $('new-chat').hidden = false;
  }
  if (done) {
    finishTurn(turn, cards, done, sources.length, false);
    saved.push({ question, text, sources, done });
    if (saved.length > KEEP_SAVED) saved = saved.slice(-KEEP_SAVED);
    storeSaved();
  }
  busy = false;
  $('ask').disabled = false;
}

/** What the answer rests on, and 👍 / 👎 (not for a restored answer: the server no longer knows it after a while). */
function feedbackRow(done, sourceCount, restored) {
  const note = done.grounded ? `依据 ${done.cited.length} 条资料` : sourceCount ? '回答未引用资料，请谨慎参考' : '知识库中没有相关资料';
  const row = el('div', { className: 'turn-foot' }, el('span', { textContent: `${note}${done.truncated ? ' · 回答过长已截断' : ''}` }));
  if (!done.answerId || restored) return row;
  const rate = helpful => async () => {
    for (const button of row.querySelectorAll('button')) button.disabled = true;
    try {
      await api('/api/qa/feedback', { method: 'POST', body: JSON.stringify({ answerId: done.answerId, helpful }) });
      (helpful ? up : down).setAttribute('aria-pressed', 'true');
      row.append(el('span', { textContent: '感谢反馈' }));
    } catch (error) { row.append(el('span', { textContent: error.message })); }
  };
  const up = el('button', { type: 'button', textContent: '👍 有用', onclick: rate(true) });
  const down = el('button', { type: 'button', textContent: '👎 没用', onclick: rate(false) });
  row.append(up, down);
  return row;
}

// ---- browsing ----

function fillSelect(select, values) {
  for (const value of [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'))) select.append(el('option', { value, textContent: value }));
}

function renderBrowse() {
  const words = $('browse-search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const topic = $('browse-topic').value, form = $('browse-form').value;
  const shown = entries.filter(entry => entry.kind === 'qa' && (!topic || entry.tags.topic === topic) && (!form || entry.tags.forms.includes(form))
    && words.every(word => `${entry.question}\n${entry.answer}`.toLowerCase().includes(word)));
  $('browse-count').textContent = `共 ${shown.length} 条`;
  $('browse-list').replaceChildren(...shown.map(entry => entryCard(entry)));
}

function selectTab(name) {
  for (const tab of ['ask', 'browse', 'guides']) {
    $(`tab-${tab}`).setAttribute('aria-selected', String(tab === name));
    $(`panel-${tab}`).hidden = tab !== name;
  }
}

/** #q42 / #g9: that entry, open, in its list. */
function openFromHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  const entry = entries.find(item => item.id === id);
  if (!entry) return;
  selectTab(entry.kind === 'guide' ? 'guides' : 'browse');
  if (entry.kind === 'qa') { $('browse-search').value = ''; $('browse-topic').value = ''; $('browse-form').value = ''; renderBrowse(); }
  const card = $(`entry-${id}`);
  if (card) { card.open = true; card.scrollIntoView({ block: 'center' }); }
}

document.addEventListener('DOMContentLoaded', async () => {
  for (const tab of ['ask', 'browse', 'guides']) $(`tab-${tab}`).addEventListener('click', () => selectTab(tab));
  $('examples').append(...EXAMPLES.map(text => el('button', { type: 'button', textContent: text, onclick: () => ask(text) })));
  $('ask-form').addEventListener('submit', event => {
    event.preventDefault();
    const question = $('question').value;
    $('question').value = '';
    ask(question);
  });
  $('question').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('ask-form').requestSubmit(); }
  });
  $('new-chat').addEventListener('click', () => {
    history = [];
    saved = [];
    storeSaved();
    $('conversation').replaceChildren($('welcome'));
    $('welcome').hidden = false;
    $('new-chat').hidden = true;
  });
  for (const id of ['browse-search', 'browse-topic', 'browse-form']) $(id).addEventListener('input', renderBrowse);
  window.addEventListener('hashchange', openFromHash);
  try {
    csrf = (await (await api('/api/qa/session')).json()).csrfToken;
    const status = await (await api('/api/qa/status')).json();
    if (!status.ready) { showMessage('知识库尚未导入，暂时无法提问。请管理员运行 npm run qa:import。'); $('ask').disabled = true; return; }
    $('model-note').textContent = status.modelConfigured ? `知识库 ${status.entries} 条 · 模型 ${status.model}` : `知识库 ${status.entries} 条 · 模型未配置，只显示检索结果`;
    entries = (await (await api('/api/qa/entries')).json()).entries;
    fillSelect($('browse-topic'), entries.filter(entry => entry.kind === 'qa').map(entry => entry.tags.topic));
    fillSelect($('browse-form'), entries.flatMap(entry => entry.tags.forms));
    renderBrowse();
    saved = loadSaved();
    for (const item of saved) restoreTurn(item);
    if (saved.length) { $('new-chat').hidden = false; $('conversation').lastElementChild.scrollIntoView({ block: 'end' }); }
    $('guide-list').replaceChildren(...entries.filter(entry => entry.kind === 'guide').map(entry => entryCard(entry)));
    openFromHash();
  } catch (error) {
    showMessage(error.message || '无法连接服务，请刷新页面重试。');
  }
});
