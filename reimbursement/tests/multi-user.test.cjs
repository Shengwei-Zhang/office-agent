const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { OaHttpClient } = require('../dist/automation/http-login.js');
const { createApp } = require('../dist/server/app');
const { OaApi } = require('../dist/server/oa-api');
const { deploymentFromEnv } = require('../dist/server/deployment');
const { SessionRegistry } = require('../dist/server/sessions');
const { JobService } = require('../dist/application/job-service');
const { JobStore } = require('../dist/infrastructure/job-store');

const ORIGIN = 'https://reim.test';
const SERVER = { mode: 'server', origins: [ORIGIN], trustProxy: true, idleMinutes: 120, maxSessions: 50, maxActiveJobs: 2, maxParses: 2, admins: [] };

/** A school login that answers for whoever signs in, without any OA. */
const fakeLogin = async username => {
  const client = new OaHttpClient(async () => new Response('', { status: 404 }));
  client.account = { userAccount: username, userName: `用户${username}` };
  return client;
};

/** One request as nginx would forward it: Host of the public site, X-Forwarded-Proto https. */
function proxied(port, method, pathname, { cookie, csrf, body, host = 'reim.test', proto = 'https', origin } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: {
      Host: host, 'X-Forwarded-Proto': proto, ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, data: json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function serverApp(t, extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-user-'));
  const app = createApp({ dataDir, liveEnabled: true, deployment: SERVER, makeOaApi: () => new OaApi(fakeLogin, null), ...extra });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.server.close(resolve)).then(() => fs.rmSync(dataDir, { recursive: true, force: true })));
  const port = app.server.address().port;
  /** A browser: its own cookie and CSRF token from /api/session. */
  const browser = async () => {
    const session = await proxied(port, 'GET', '/api/session');
    assert.equal(session.status, 200);
    const cookie = session.headers['set-cookie'][0].split(';')[0];
    const call = (method, pathname, body) => proxied(port, method, pathname, { cookie, csrf: session.data.csrfToken, body });
    return { cookie, csrf: session.data.csrfToken, setCookie: session.headers['set-cookie'][0], call };
  };
  return { app, port, browser, dataDir };
}

test('deployment settings: local by default; server needs an https public origin', () => {
  assert.equal(deploymentFromEnv({}).mode, 'local');
  assert.equal(deploymentFromEnv({}).maxActiveJobs, 1);
  assert.throws(() => deploymentFromEnv({ REIM_DEPLOYMENT: 'server' }), /REIM_PUBLIC_ORIGIN/);
  assert.throws(() => deploymentFromEnv({ REIM_DEPLOYMENT: 'server', REIM_PUBLIC_ORIGIN: 'http://reim.test' }), /https/);
  assert.throws(() => deploymentFromEnv({ REIM_DEPLOYMENT: 'server', REIM_PUBLIC_ORIGIN: 'https://reim.test/app' }), /不含路径/);
  assert.throws(() => deploymentFromEnv({ REIM_DEPLOYMENT: 'cloud' }), /local 或 server/);
  const server = deploymentFromEnv({ REIM_DEPLOYMENT: 'server', REIM_PUBLIC_ORIGIN: 'https://reim.test, https://reim2.test', REIM_MAX_ACTIVE_JOBS: '8' });
  assert.deepEqual([server.origins, server.trustProxy, server.maxActiveJobs, server.allowHttp], [['https://reim.test', 'https://reim2.test'], true, 8, false]);
  // An intranet address over plain http only when asked for.
  const intranet = deploymentFromEnv({ REIM_DEPLOYMENT: 'server', REIM_PUBLIC_ORIGIN: 'http://10.0.0.5:8080', REIM_ALLOW_HTTP: 'true' });
  assert.deepEqual([intranet.origins, intranet.allowHttp], [['http://10.0.0.5:8080'], true]);
  assert.throws(() => deploymentFromEnv({ REIM_DEPLOYMENT: 'server', REIM_PUBLIC_ORIGIN: 'http://10.0.0.5:8080' }), /REIM_ALLOW_HTTP/);
  assert.throws(() => deploymentFromEnv({ REIM_DEPLOYMENT: 'server', REIM_PUBLIC_ORIGIN: 'ftp://10.0.0.5', REIM_ALLOW_HTTP: 'true' }), /http\(s\)/);
  assert.equal(deploymentFromEnv({ REIM_ALLOW_HTTP: 'true' }).allowHttp, false, 'local is http on 127.0.0.1 anyway');
});

test('server over intranet http (REIM_ALLOW_HTTP): that address only, a cookie without Secure that works', async t => {
  const { port } = await serverApp(t, { deployment: { ...SERVER, origins: ['http://10.0.0.5:8080'], allowHttp: true } });
  const at = { host: '10.0.0.5:8080', proto: 'http' };
  assert.equal((await proxied(port, 'GET', '/api/session', { ...at, host: '10.0.0.5' })).status, 403, 'the port is part of the address (nginx: Host $http_host)');
  assert.equal((await proxied(port, 'GET', '/api/session', { ...at, proto: 'https' })).status, 403);
  const session = await proxied(port, 'GET', '/api/session', at);
  assert.equal(session.status, 200);
  assert.doesNotMatch(session.headers['set-cookie'][0], /Secure/);
  const cookie = session.headers['set-cookie'][0].split(';')[0];
  const call = (method, pathname, body) => proxied(port, method, pathname, { ...at, cookie, csrf: session.data.csrfToken, body, origin: 'http://10.0.0.5:8080' });
  assert.equal((await call('POST', '/api/oa/login', { username: '200001', password: 'x' })).status, 200);
  assert.equal((await call('GET', '/api/oa/status')).data.loggedIn, true);
});

test('server over https: the session cookie is Secure', async t => {
  const { browser } = await serverApp(t);
  assert.match((await browser()).setCookie, /; Secure/);
});

test('server: each browser has its own session, CSRF token and school login; nothing is shared', async t => {
  const { browser } = await serverApp(t);
  const alice = await browser(), bob = await browser();
  assert.notEqual(alice.cookie, bob.cookie);
  assert.notEqual(alice.csrf, bob.csrf);
  assert.match(alice.setCookie, /HttpOnly; SameSite=Strict; Path=\/; Secure/, 'the cookie is Secure behind https');

  assert.equal((await alice.call('POST', '/api/oa/login', { username: 'alice01', password: 'pw' })).status, 200);
  assert.equal((await bob.call('POST', '/api/oa/login', { username: 'bob0002', password: 'pw' })).status, 200);
  // Bob's login did not end Alice's: each sees only their own.
  assert.equal((await alice.call('GET', '/api/oa/status')).data.login.userAccount, 'alice01');
  assert.equal((await bob.call('GET', '/api/oa/status')).data.login.userAccount, 'bob0002');
  await bob.call('POST', '/api/oa/logout', {});
  assert.equal((await alice.call('GET', '/api/oa/status')).data.loggedIn, true, 'one logout ends one login');
  assert.equal((await bob.call('GET', '/api/oa/status')).data.loggedIn, false);
});

test('server: a token of one browser is refused with another browser\'s cookie', async t => {
  const { port, browser } = await serverApp(t);
  const alice = await browser(), bob = await browser();
  const mixed = await proxied(port, 'POST', '/api/oa/logout', { cookie: alice.cookie, csrf: bob.csrf, body: {} });
  assert.equal(mixed.status, 403);
  const unknown = await proxied(port, 'GET', '/api/oa/status', { cookie: `oa_session=${'0'.repeat(64)}` });
  assert.equal(unknown.status, 401);
});

test('server: only the public origin through https; .env credentials are never offered', async t => {
  const { port, browser } = await serverApp(t);
  assert.equal((await proxied(port, 'GET', '/api/session', { host: 'evil.test' })).status, 403, 'another Host');
  assert.equal((await proxied(port, 'GET', '/api/session', { proto: 'http' })).status, 403, 'plain http');
  assert.equal((await proxied(port, 'GET', '/api/session', { origin: 'https://evil.test' })).status, 403, 'another Origin');
  assert.equal((await proxied(port, 'GET', '/api/session', { host: '127.0.0.1' })).status, 403, 'the local address is not the site');
  const page = await proxied(port, 'GET', '/');
  assert.equal(page.status, 302);

  const alice = await browser();
  const status = await alice.call('GET', '/api/oa/status');
  assert.equal(status.data.savedUsername, null);
  assert.equal((await alice.call('POST', '/api/oa/login', { useSaved: true })).status, 400, '使用已保存账号 is not available');
  // Jobs outside the page (demo, typed credentials for a browser worker) are for one's own computer only.
  assert.equal((await alice.call('POST', '/api/jobs', { mode: 'demo', input: {} })).status, 404);
});

test('server: jobs belong to the browser that made them', async t => {
  const { app, browser } = await serverApp(t);
  const alice = await browser(), bob = await browser();
  assert.deepEqual((await alice.call('GET', '/api/jobs')).data, { jobs: [] });
  // A job of someone else's in the same store.
  const store = app.store;
  const job = { id: '00000000-0000-4000-8000-000000000001', ownerId: 'nobody', mode: 'live', action: 'save', status: 'draft',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), input: {}, invoice: null, checks: [], events: [] };
  store.save(job);
  assert.equal((await alice.call('GET', `/api/jobs/${job.id}`)).status, 404, 'another owner\'s job is not found');
  assert.equal((await bob.call('POST', `/api/jobs/${job.id}/cancel`, {})).status, 404);
  assert.deepEqual((await bob.call('GET', '/api/jobs')).data.jobs, []);
});

test('sessions: idle ones end with their school login; the oldest gives way at the limit', () => {
  let now = 0;
  const made = [];
  const registry = new SessionRegistry(() => { const api = new OaApi(fakeLogin, null); made.push(api); return api; },
    { shared: false, idleMs: 1000, max: 2 }, () => now);
  registry.close();
  const a = registry.open(''), b = registry.open('');
  assert.equal(registry.size, 2);
  now = 500;
  assert.equal(registry.require(a.id), a, 'a live session is found and kept alive');
  now = 1400;
  registry.sweep();
  assert.equal(registry.size, 1, 'b was idle for 1400 ms');
  assert.throws(() => registry.require(b.id), { status: 401 });
  const c = registry.open('');
  const d = registry.open('');
  assert.equal(registry.size, 2, 'at the limit the oldest idle one ends');
  assert.throws(() => registry.require(a.id), { status: 401 });
  assert.equal(registry.open(c.id), c, 'a page reload keeps its session');
  assert.notEqual(d.api, c.api, 'each browser its own OaApi');
});

test('local: one shared session for every tab, as before; the .env account is offered', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-user-local-'));
  const app = createApp({ dataDir, oaApi: new OaApi(fakeLogin, { username: 'me00001', password: 'secret' }) });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.server.close(resolve)).then(() => fs.rmSync(dataDir, { recursive: true, force: true })));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const first = await fetch(`${base}/api/session`), second = await fetch(`${base}/api/session`);
  assert.equal(first.headers.get('set-cookie'), second.headers.get('set-cookie'), 'the same session for every tab');
  assert.doesNotMatch(first.headers.get('set-cookie'), /Secure/, 'plain http on 127.0.0.1');
  const cookie = first.headers.get('set-cookie').split(';')[0];
  assert.equal((await (await fetch(`${base}/api/oa/status`, { headers: { Cookie: cookie } })).json()).savedUsername, 'me00001');
  // fetch drops a custom Host header; a raw request carries it.
  assert.equal((await proxied(app.server.address().port, 'GET', '/api/session', { host: 'reim.test' })).status, 403, 'only this computer');
});

test('job service: HTTP jobs of different users all run at once; browser jobs are capped; one user\'s jobs stay in order', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-user-jobs-'));
  try {
    const store = new JobStore(path.join(dataDir, 'jobs'));
    const running = [];
    const launcher = (request, onEvent, onExit) => { running.push({ owner: request.job.ownerId, id: request.job.id, onExit }); return { stop() {} }; };
    // Jobs whose purpose says 浏览器 stand for ones that start a browser; the rest go over HTTP.
    const heavy = job => job.input.purpose === '浏览器';
    const service = new JobService(store, { review: async () => ({}) }, false, launcher, 60_000, undefined, 1, heavy);
    const demo = purpose => ({ mode: 'demo', input: { fundingKindKeyword: '被授权的项目', fundingKeyword: 'P001', budgetKeyword: '委托服务费',
      amount: '10', attachmentCount: 1, payeeCode: '900001', purpose } });
    const make = async (owner, purpose = '接口') => {
      const id = (await service.create(demo(purpose), {}, owner)).id;
      return { id, owner };
    };
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const owners = () => running.map(item => item.owner);
    const a1 = await make('a'), b1 = await make('b'), c1 = await make('c'), d1 = await make('d'), a2 = await make('a');
    for (const job of [a1, b1, c1, d1, a2]) service.start(job.id, { confirmed: true }, undefined, job.owner);
    assert.deepEqual(owners(), ['a', 'b', 'c', 'd'], 'four users at once over HTTP, no global cap; a\'s second waits for a\'s first');
    assert.equal(service.running, 4);
    running[0].onExit();
    await settle();
    assert.deepEqual(owners(), ['a', 'b', 'c', 'd', 'a'], 'a\'s second follows its first');

    // Browser jobs: at most maxActive (1) at once, and a waiting one holds back its owner's later jobs only.
    const e1 = await make('e', '浏览器'), f1 = await make('f', '浏览器'), f2 = await make('f'), g1 = await make('g');
    for (const job of [e1, f1, f2, g1]) service.start(job.id, { confirmed: true }, undefined, job.owner);
    assert.deepEqual(owners().slice(5), ['e', 'g'], 'f waits for the browser slot, f\'s HTTP job waits behind it, g runs');
    running.find(item => item.id === e1.id).onExit();
    await settle();
    assert.deepEqual(owners().slice(5), ['e', 'g', 'f'], 'the freed slot goes to f');
    assert.throws(() => service.cancel(g1.id, 'a'), { status: 404 }, 'one owner cannot stop another\'s job');
    service.shutdown();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('limiter: at most N tasks at once, the rest in order', async () => {
  const { Limiter } = require('../dist/server/sessions');
  const limiter = new Limiter(2);
  let now = 0, peak = 0;
  const order = [];
  const task = name => limiter.run(async () => { peak = Math.max(peak, ++now); await new Promise(r => setTimeout(r, 5)); order.push(name); now--; });
  await Promise.all(['a', 'b', 'c', 'd'].map(task));
  assert.equal(peak, 2);
  assert.deepEqual(order.slice(0, 2).sort(), ['a', 'b']);
  assert.equal(new Limiter(0).run(async () => 'unlimited') instanceof Promise, true);
});

const { UsageStats } = require('../dist/infrastructure/usage-stats');

test('usage stats: users counted by a keyed hash, forms by type and outcome, kept across restarts; no account in the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  try {
    let now = new Date('2026-10-22T02:00:00Z');
    const stats = new UsageStats(dir, () => now);
    stats.login('900001'); stats.login('900001'); stats.login('2020000001');
    stats.captcha(); stats.loginFailed('credentials_rejected'); stats.loginFailed('../weird');
    stats.formStarted('用款申请单', '900001'); stats.formFinished('用款申请单', 'submitted');
    stats.formStarted('境内差旅单', '900001'); stats.formFinished('境内差旅单', 'failed');
    stats.online(3); stats.online(2);
    now = new Date('2026-10-22T17:00:00Z'); // 01:00 on the 23rd in Shanghai: a new day
    stats.login('900001');
    const again = new UsageStats(dir, () => now).report();
    assert.equal(again.totals.users, 2, 'two different accounts');
    assert.equal(again.totals.formUsers, 1);
    assert.equal(again.totals.logins, 4);
    assert.deepEqual(again.totals.loginFailures, { credentials_rejected: 1, other: 1 });
    assert.deepEqual(again.totals.forms['用款申请单'], { started: 1, saved: 0, submitted: 1, needs_review: 0, failed: 0, cancelled: 0 });
    assert.equal(again.totals.forms['境内差旅单'].failed, 1);
    assert.equal(again.totals.peakOnline, 3);
    assert.deepEqual(again.days.map(day => [day.date, day.users, day.logins]), [['2026-10-23', 1, 1], ['2026-10-22', 2, 3]]);
    const file = fs.readFileSync(path.join(dir, 'stats.json'), 'utf8');
    for (const secret of ['900001', '2020000001']) assert.ok(!file.includes(secret), 'no account in the stats file');
    assert.equal(fs.statSync(path.join(dir, 'stats.json')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(dir, 'salt')).mode & 0o777, 0o600);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('admin stats: only REIM_ADMIN_ACCOUNTS see them; the counts follow logins and online browsers', async t => {
  const { browser } = await serverApp(t, { deployment: { ...SERVER, admins: ['900001'] } });
  const admin = await browser(), other = await browser();
  assert.equal((await admin.call('GET', '/api/admin/stats')).status, 404, 'not before logging in');
  await admin.call('POST', '/api/oa/login', { username: '900001', password: 'pw' });
  await other.call('POST', '/api/oa/login', { username: '2020000001', password: 'pw' });
  assert.equal((await other.call('GET', '/api/admin/stats')).status, 404, 'another account is told it does not exist');
  assert.equal((await other.call('GET', '/api/oa/status')).data.admin, false);
  assert.equal((await admin.call('GET', '/api/oa/status')).data.admin, true);
  const stats = await admin.call('GET', '/api/admin/stats');
  assert.equal(stats.status, 200);
  assert.deepEqual([stats.data.now.online, stats.data.now.loggedIn, stats.data.now.jobsRunning], [2, 2, 0]);
  assert.equal(stats.data.totals.users, 2);
  assert.equal(stats.data.totals.logins, 2);
  assert.deepEqual(stats.data.failures, [], 'the failure log, empty: nothing failed');
  assert.ok(!JSON.stringify(stats.data).includes('2020000001'), 'no account in the answer');
});

test('财务知识问答 counts: per day in stats.json, visitors by keyed hash, no question text', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-stats-'));
  try {
    let now = new Date('2026-10-28T02:00:00Z');
    const stats = new UsageStats(dir, () => now);
    const visitor = 'ab'.repeat(32);
    stats.qaAsked(visitor);
    stats.qaAsked(visitor);
    stats.qaAsked('cd'.repeat(32));
    stats.qaAnswered({ grounded: true, sources: 3, model: 'deepseek-pro', ms: 4000, topic: '报销助手', cited: ['s04', 's03'] });
    stats.qaAnswered({ grounded: false, sources: 2, model: 'deepseek-pro', ms: 2000, topic: '', cited: [] });
    stats.qaAnswered({ grounded: false, sources: 0, model: '', ms: 1, topic: '', cited: [] });
    stats.qaFailed();
    stats.qaLimited();
    stats.qaRated(true);
    now = new Date('2026-10-29T02:00:00Z');
    stats.qaAsked(visitor);
    stats.qaAnswered({ grounded: true, sources: 1, model: 'qwen-instruct', ms: 1000, topic: '报销助手', cited: ['s04'] });
    stats.qaRated(false);
    const report = new UsageStats(dir, () => now).report();
    const { visitors, ...totals } = report.totals.qa;
    assert.equal(visitors, 3, 'two the first day, one the second (a visitor is counted per day)');
    assert.deepEqual(totals, { questions: 4, grounded: 2, uncited: 1, noSources: 1, failed: 1, limited: 1, helpful: 1, unhelpful: 1, answerMs: 7000,
      models: { 'deepseek-pro': 2, 'qwen-instruct': 1 }, topics: { 报销助手: 2 }, cited: { s04: 2, s03: 1 } });
    assert.deepEqual(report.days.map(day => [day.date, day.qa.questions, day.qa.visitors]), [['2026-10-29', 1, 1], ['2026-10-28', 3, 2]]);
    assert.ok(!fs.readFileSync(path.join(dir, 'stats.json'), 'utf8').includes(visitor), 'no cookie in the stats file');
    // Days from before 财务知识问答 have no qa counts: zeros.
    fs.writeFileSync(path.join(dir, 'stats.json'), JSON.stringify({ version: 1, since: '2026-10-01', users: [], formUsers: [],
      days: { '2026-10-01': { users: [], formUsers: [], logins: 1, captchas: 0, loginFailures: {}, forms: {}, peakOnline: 1 } } }));
    assert.equal(new UsageStats(dir, () => now).report().days[0].qa.questions, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('admin stats show 财务知识问答: counts, the most-cited entries and what it could not answer', async t => {
  const { port, browser } = await serverApp(t, { deployment: { ...SERVER, admins: ['900001'] } });
  const admin = await browser();
  await admin.call('POST', '/api/oa/login', { username: '900001', password: 'pw' });
  // A visitor of the Q&A page (no model configured: the closest entries are shown, nothing cited).
  const visitor = await proxied(port, 'GET', '/api/qa/session');
  const cookie = visitor.headers['set-cookie'][0].split(';')[0], csrf = visitor.data.csrfToken;
  const ask = question => proxied(port, 'POST', '/api/qa/ask', { cookie, csrf, body: { question } });
  await ask('登录时要求输入验证码怎么办？');
  await ask('帮我写一首诗');
  const stats = await admin.call('GET', '/api/admin/stats');
  assert.equal(stats.status, 200);
  const qa = stats.data.totals.qa;
  assert.deepEqual([qa.questions, qa.visitors, qa.grounded, qa.uncited, qa.noSources], [2, 1, 0, 1, 1]);
  assert.equal(stats.data.days[0].qa.questions, 2);
  assert.equal(stats.data.now.qaVisitors, 1);
  assert.deepEqual(stats.data.qa.unanswered.map(item => item.question), ['帮我写一首诗', '登录时要求输入验证码怎么办？'], 'newest first');
  assert.equal(stats.data.qa.unanswered[0].sources.length, 0);
  assert.equal(stats.data.qa.knowledge.ready, true);
  assert.equal(stats.data.qa.knowledge.page, '/Reim-QA');
  assert.deepEqual(stats.data.qa.topEntries, []);
  // A visitor is no administrator: the Q&A cookie opens no statistics.
  assert.equal((await proxied(port, 'GET', '/api/admin/stats', { cookie: cookie.replace('qa_session', 'oa_session') })).status, 401);
});

test('admin stats on a server without REIM_ADMIN_ACCOUNTS: nobody', async t => {
  const { browser } = await serverApp(t);
  const someone = await browser();
  await someone.call('POST', '/api/oa/login', { username: '900001', password: 'pw' });
  assert.equal((await someone.call('GET', '/api/admin/stats')).status, 404);
});

test('job service: each job\'s end is reported once, a job stopped in the queue too', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-user-settled-'));
  try {
    const store = new JobStore(path.join(dataDir, 'jobs'));
    const exits = [];
    const service = new JobService(store, { review: async () => ({}) }, false, (request, onEvent, onExit) => { exits.push(onExit); return { stop() {} }; });
    const settled = [];
    service.onSettled = job => settled.push(job.status);
    const demo = { mode: 'demo', input: { fundingKindKeyword: '被授权的项目', fundingKeyword: 'P001', budgetKeyword: '委托服务费', amount: '10',
      attachmentCount: 1, payeeCode: '900001', purpose: '测试' } };
    const first = await service.create(demo), second = await service.create(demo);
    service.start(first.id, { confirmed: true });
    service.start(second.id, { confirmed: true });
    service.cancel(second.id);
    assert.deepEqual(settled, ['cancelled'], 'the queued one, at once');
    exits[0]();
    assert.deepEqual(settled, ['cancelled', 'interrupted'], 'the running one when its worker exits');
    service.shutdown();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('footer: the same text on every page; the contact comes from REIM_CONTACT_EMAIL and needs no session', async t => {
  assert.equal(deploymentFromEnv({ REIM_CONTACT_EMAIL: ' a.b@reimbursement-copilot.invalid ' }).contact, 'a.b@reimbursement-copilot.invalid');
  assert.throws(() => deploymentFromEnv({ REIM_CONTACT_EMAIL: 'not an address' }), /邮箱/);
  const { port } = await serverApp(t, { deployment: { ...SERVER, contact: 'help@reimbursement-copilot.invalid' } });
  const site = await proxied(port, 'GET', '/site.json');
  const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.deepEqual(site.data, { contact: 'help@reimbursement-copilot.invalid', version, qaPath: '/Reim-QA' }, 'the version of package.json');
  assert.equal(site.headers['set-cookie'], undefined, 'no session is opened for the footer');
  for (const file of ['easy-v2.html', 'print-list.html', 'admin.html', 'qa.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
    assert.match(html, /<footer class="site-footer">[\s\S]*本项目旨在帮助各位同事便捷制作各种报销单。通过封装真实的 egate 数据接口/, file);
    assert.match(html, /<script src="\/footer.js" defer><\/script>/, file);
    // The 财务知识问答 entry in the corner, on every page but the Q&A page itself.
    assert.equal(/<script src="\/qa-entry.js" defer><\/script>/.test(html), file !== 'qa.html', file);
    assert.ok(!/@/.test(html.replace(/<[^>]+>/g, '')), `${file}: no address in the page itself`);
  }
  assert.equal((await proxied(port, 'GET', '/footer.js')).status, 200);
});
