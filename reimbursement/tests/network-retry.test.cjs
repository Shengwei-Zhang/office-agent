const test = require('node:test');
const assert = require('node:assert/strict');
const { OaSession, transientError } = require('../dist/server/oa-session.js');

/** An OaSession whose one try of a read fails as told, without any OA. */
function session(failures) {
  const s = new OaSession(async () => { throw new Error('no login in this test'); }, null);
  const waits = [];
  s.pause = async ms => { waits.push(ms); };
  let calls = 0;
  s.readOnce = async task => {
    calls += 1;
    const failure = failures[calls - 1];
    if (failure) throw Object.assign(new Error(failure), { code: failure });
    return task('client', 'page');
  };
  return { s, waits, calls: () => calls };
}

test('a read that got no answer is tried again, waiting a little longer each time, up to 3 tries', async () => {
  const one = session(['request_failed', 'timeout']);
  assert.equal(await one.s.read(async () => 'rows'), 'rows');
  assert.equal(one.calls(), 3);
  assert.deepEqual(one.waits, [1000, 2000]);
  const none = session(['request_failed', 'request_failed', 'request_failed']);
  await assert.rejects(none.s.read(async () => 'rows'), { code: 'request_failed' });
  assert.equal(none.calls(), 3);
});

test('a read OA answered with a refusal or a lost login is not tried again', async () => {
  for (const code of ['authentication', 'response_invalid', 'http_error']) {
    const one = session([code]);
    await assert.rejects(one.s.read(async () => 'rows'), { code });
    assert.equal(one.calls(), 1, code);
  }
  assert.equal(transientError({ code: 'timeout' }), true);
  assert.equal(transientError(new Error('x')), false);
  assert.equal(transientError(undefined), false);
});
