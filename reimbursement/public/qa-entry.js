'use strict';

/** The 财务知识问答 entry in the bottom-right corner of every 报销助手 page: a greeting on hover, the Q&A page (its
 * address follows the branch, from /site.json) in a new tab on click, so a half-filled form stays as it is. */
document.addEventListener('DOMContentLoaded', async () => {
  let qaPath = '';
  try { qaPath = (await (await fetch('/site.json', { credentials: 'same-origin', headers: { Accept: 'application/json' } })).json()).qaPath; }
  catch { return; }
  if (typeof qaPath !== 'string' || !/^\/[\w-]+$/.test(qaPath)) return;
  const link = Object.assign(document.createElement('a'), { className: 'qa-entry', href: qaPath, target: '_blank', rel: 'noopener' });
  link.setAttribute('aria-label', '财务知识问答（新标签页打开）');
  const tip = Object.assign(document.createElement('span'), { className: 'qa-entry-tip' });
  tip.append('你好，我是财务问答助理。', document.createElement('br'), '可以解答报销、经费、发票和本系统使用问题。');
  const logo = Object.assign(document.createElement('img'), { src: '/qa-logo.svg', alt: '', width: 56, height: 56 });
  link.append(tip, logo);
  document.body.append(link);
  // Opened in a new tab, the link would keep the focus here: back on this tab, the next key (⌘W closing the Q&A tab)
  // makes it :focus-visible and the greeting stays. A click leaves no focus behind; Tab still shows it.
  link.addEventListener('click', () => { link.classList.remove('greet'); link.blur(); });
  // The greeting shows by itself once per browser, for a few seconds.
  try {
    if (!localStorage.getItem('qa-entry-greeted')) {
      localStorage.setItem('qa-entry-greeted', '1');
      link.classList.add('greet');
      setTimeout(() => link.classList.remove('greet'), 6000);
    }
  } catch { /* no storage: only on hover */ }
});
