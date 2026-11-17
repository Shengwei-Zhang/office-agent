const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FailureLog } = require('../dist/infrastructure/failure-log.js');
const { OaSession } = require('../dist/server/oa-session.js');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'failure-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'logs');
}

test('a run that did not go through: one line in the service log, the whole record in this month’s file (0600)', t => {
  const dir = temp(t), printed = [];
  const log = new FailureLog(dir, () => new Date('2026-11-03T01:36:00Z'), line => printed.push(line));
  log.record({ type: '境内差旅单', outcome: 'failed', account: '900001', documentNumber: 'D209900000050', action: 'submit', partial: true,
    reason: '已停止：审批规则或 OA 自动生成的审批人未通过核验，未提交。',
    steps: [{ at: '2026-11-03T01:35:30Z', message: '正在新建境内差旅单。' }, { at: '2026-11-03T01:35:55Z', message: '本单回读一致，正在按页面“提交”的顺序请求审批路线。' }] });
  assert.equal(printed.length, 1);
  assert.match(printed[0], /^报销失败记录 \[境内差旅单\] 失败 D209900000050 账号 900001（保存并提交）：已停止：审批规则/);
  const file = path.join(dir, 'failures-2026-11.jsonl');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const [record] = log.recent();
  assert.deepEqual([record.type, record.outcome, record.account, record.documentNumber, record.action, record.partial],
    ['境内差旅单', 'failed', '900001', 'D209900000050', 'submit', true]);
  assert.equal(record.steps.length, 2);
  assert.match(record.steps[1], /^\d\d:\d\d:\d\d 本单回读一致/);
});

test('recent: newest first across this month and the last; files older than 6 months go when a month starts', t => {
  const dir = temp(t);
  let now = new Date('2026-04-15T00:00:00Z');
  const log = new FailureLog(dir, () => now, () => {});
  log.record({ type: '用款申请单', outcome: 'needs_review', reason: 'A' });
  for (const month of ['10', '11']) {
    now = new Date(`2026-${month}-02T00:00:00Z`);
    log.record({ type: '境内差旅单', outcome: 'failed', reason: `in ${month}` });
  }
  now = new Date('2026-11-20T00:00:00Z');
  log.record({ type: '访问生劳务费', outcome: 'cancelled', reason: 'stopped' });
  assert.deepEqual(log.recent().map(item => item.reason), ['stopped', 'in 11', 'in 10']);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['failures-2026-10.jsonl', 'failures-2026-11.jsonl'], 'April is past six months');
  assert.equal(log.recent(1).length, 1);
});

test('no reason given: the last step is; long text is cut; a log that cannot be written never throws', t => {
  const dir = temp(t);
  const log = new FailureLog(dir, () => new Date('2026-11-03T00:00:00Z'), () => {});
  log.record({ type: '境内差旅单', outcome: 'failed', steps: [{ message: '已停止：网络中断。' }] });
  assert.equal(log.recent()[0].reason, '已停止：网络中断。');
  log.record({ type: '境内差旅单', outcome: 'failed', reason: 'x'.repeat(5000) });
  assert.equal(log.recent()[0].reason.length, 600);
  fs.writeFileSync(path.join(path.dirname(dir), 'file'), '');
  const broken = new FailureLog(path.join(path.dirname(dir), 'file', 'sub'), undefined, () => { throw new Error('no console'); });
  assert.doesNotThrow(() => broken.record({ type: '境内差旅单', outcome: 'failed', reason: 'x' }));
  assert.deepEqual(broken.recent(), []);
});

test('the session logs a form that failed, was stopped or must be checked, under its account; not one that went through', t => {
  const dir = temp(t);
  const session = new OaSession(async () => { throw new Error('no login here'); }, null);
  session.failures = new FailureLog(dir, () => new Date('2026-11-03T00:00:00Z'), () => {});
  for (const outcome of ['saved', 'submitted']) session.formFinished('境内差旅单', outcome, { reason: 'ok' });
  for (const outcome of ['failed', 'cancelled', 'needs_review']) session.formFinished('境内差旅单', outcome, { documentNumber: 'D1', reason: outcome });
  // Without its detail (a caller that has none), only counted.
  session.formFinished('境内差旅单', 'failed');
  assert.deepEqual(session.failures.recent().map(item => item.outcome).sort(), ['cancelled', 'failed', 'needs_review']);
});
