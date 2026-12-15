'use strict';
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const { Runner } = require('../src/core/runner');

// A stand-in for the server process: what it is sent is kept, and the test speaks for it.
function fake() {
  const child = new EventEmitter();
  child.sent = [];
  child.killed = false;
  child.send = (m) => child.sent.push(m);
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('exit', null)); };
  child.say = (m) => child.emit('message', m);
  return child;
}
function setup(opts = {}) {
  let child = null;
  const forked = [];
  const r = new Runner({ fork: (entry, args) => { forked.push([entry, args]); child = fake(); return child; }, ...opts });
  const states = [];
  r.on('state', (s) => states.push(s));
  return { r, states, forked, get child() { return child; } };
}
const READY = { type: 'ready', port: 47474, fingerprint: 'bh:abc', ways: { list: [] } };

test('a server that says ready is running', async () => {
  const t = setup();
  assert.strictEqual(t.r.state, 'stopped');
  const started = t.r.start({ entry: '/v/main.mjs', args: ['--world', '/w'] });
  assert.strictEqual(t.r.state, 'starting');
  assert.deepStrictEqual(t.forked, [['/v/main.mjs', ['--world', '/w']]]);
  t.child.say({ type: 'log', text: 'Den: listening on port 47474' });
  t.child.say(READY);
  assert.deepStrictEqual(await started, { port: 47474, fingerprint: 'bh:abc', ways: { list: [] } });
  assert.strictEqual(t.r.state, 'running');
  assert.deepStrictEqual(t.states, ['starting', 'running']);
  assert.deepStrictEqual(t.r.log, ['Den: listening on port 47474']);
  await assert.rejects(t.r.start({ entry: 'x', args: [] }), /already/);
});

test('a server that cannot start gives its reason and is stopped by an error', async () => {
  const t = setup();
  const started = t.r.start({ entry: 'e', args: [] });
  t.child.say({ type: 'failed', error: 'Port 47474 is already in use on this computer.' });
  t.child.emit('exit', 1);
  await assert.rejects(started, /Port 47474 is already in use/);
  assert.strictEqual(t.r.state, 'crashed');
  assert.strictEqual(t.r.lastError, 'Port 47474 is already in use on this computer.');

  const u = setup();
  const s2 = u.r.start({ entry: 'e', args: [] });
  u.child.say({ type: 'log', text: 'Mod gears did not load: boom' });
  u.child.emit('exit', 1);
  await assert.rejects(s2, /Mod gears did not load: boom/);
  assert.strictEqual(u.r.state, 'crashed');

  const v = setup({ startWaitMs: 20 });
  const s3 = v.r.start({ entry: 'e', args: [] });
  await assert.rejects(s3, /did not start in time/);
  assert.ok(v.child.killed);
  assert.strictEqual(v.r.state, 'crashed');

  const w = setup();
  w.r.fork = () => { throw new Error('no such file'); };
  await assert.rejects(w.r.start({ entry: 'e', args: [] }), /no such file/);
  assert.strictEqual(w.r.state, 'crashed');
});

test('a question is answered by the answer with its id', async () => {
  const t = setup();
  const started = t.r.start({ entry: 'e', args: [] });
  t.child.say(READY);
  await started;
  const a = t.r.ask({ type: 'status' }), b = t.r.ask({ type: 'command', text: 'list' });
  const [qa, qb] = t.child.sent;
  assert.strictEqual(qa.type, 'status');
  assert.notStrictEqual(qa.id, qb.id);
  t.child.say({ type: 'command', id: qb.id, lines: ['0 of 10 playing.'] });
  t.child.say({ type: 'status', id: qa.id, name: 'Den' });
  assert.deepStrictEqual((await b).lines, ['0 of 10 playing.']);
  assert.strictEqual((await a).name, 'Den');
  const bad = t.r.ask({ type: 'settings', settings: 'x' });
  t.child.say({ type: 'error', id: t.child.sent[2].id, error: 'Settings are an object.' });
  await assert.rejects(bad, /Settings are an object/);
  await assert.rejects(t.r.ask({ type: 'status' }, 20), /did not answer/);
  const pending = t.r.ask({ type: 'status' });
  t.child.emit('exit', 1);
  await assert.rejects(pending, /The server stopped/);
  await assert.rejects(t.r.ask({ type: 'status' }), /not running/);
});

test('a server that ends by itself while running is stopped by an error, with its last words', async () => {
  const t = setup();
  const started = t.r.start({ entry: 'e', args: [] });
  t.child.say(READY);
  await started;
  t.child.say({ type: 'log', text: 'The server stopped because of an error: out of memory' });
  t.child.emit('exit', 1);
  assert.strictEqual(t.r.state, 'crashed');
  assert.strictEqual(t.r.lastError, 'The server stopped because of an error: out of memory');
  // It can be started again.
  const again = t.r.start({ entry: 'e', args: [] });
  t.child.say(READY);
  await again;
  assert.strictEqual(t.r.state, 'running');
  assert.strictEqual(t.r.lastError, null);
});

test('stop asks the server to stop and waits; one that does not is ended', async () => {
  const t = setup({ stopWaitMs: 30 });
  const started = t.r.start({ entry: 'e', args: [] });
  t.child.say(READY);
  await started;
  const stopping = t.r.stop('Closing for the night');
  assert.strictEqual(t.r.state, 'stopping');
  assert.deepStrictEqual(t.child.sent.at(-1), { type: 'stop', reason: 'Closing for the night' });
  const c = t.child;
  setImmediate(() => c.emit('exit', 0));
  await stopping;
  assert.strictEqual(t.r.state, 'stopped');
  assert.strictEqual(c.killed, false);
  assert.strictEqual(t.r.lastError, null);

  const again = t.r.start({ entry: 'e', args: [] });
  t.child.say(READY);
  await again;
  await t.r.stop();
  assert.ok(t.child.killed, 'ended after the wait');
  assert.strictEqual(t.r.state, 'stopped');
  await t.r.stop(); // stopping a stopped server does nothing
});

test('the log keeps its newest lines, and the server\'s news is passed on', async () => {
  const t = setup({ logLines: 3 });
  const lines = [], news = [];
  t.r.on('log', (l) => lines.push(l));
  t.r.on('players', () => news.push('players'));
  t.r.on('ways', (w) => news.push(w));
  const started = t.r.start({ entry: 'e', args: [] });
  for (let i = 0; i < 5; i++) t.child.say({ type: 'log', text: `line ${i}` });
  t.child.say(READY);
  await started;
  t.child.say({ type: 'players' });
  t.child.say({ type: 'ways', ways: { list: [1] } });
  t.child.say(null);
  t.child.say({ type: 7 });
  t.child.say({ type: 'log', text: 'two\nlines' });
  assert.deepStrictEqual(t.r.log, ['line 4', 'two', 'lines']);
  assert.strictEqual(lines.length, 7);
  assert.deepStrictEqual(news, ['players', { list: [1] }]);
  assert.deepStrictEqual(t.r.ways, { list: [1] });
});

test('the reason a server died is what it said, not the last line of a stack trace it printed', async () => {
  for (const order of ['said-first', 'printed-first']) {
    const t = setup();
    const started = t.r.start({ entry: 'x', args: [] });
    t.child.say(READY);
    await started;
    const said = () => t.child.say({ type: 'log', text: 'The server stopped because of an error: out of memory' });
    const printed = () => { t.child.say({ type: 'printed', text: 'Error: out of memory' }); t.child.say({ type: 'printed', text: '    at tick (main.mjs:1:1)' }); };
    if (order === 'said-first') { said(); printed(); } else { printed(); said(); }
    t.child.emit('exit', 1);
    assert.strictEqual(t.r.lastError, 'The server stopped because of an error: out of memory', order);
    assert.ok(t.r.log.includes('    at tick (main.mjs:1:1)'), 'what it printed is still in the log');
  }
  // A process that only printed before dying: the first thing it printed, not the last frame.
  const u = setup();
  const s = u.r.start({ entry: 'x', args: [] });
  s.catch(() => {});
  u.child.say({ type: 'printed', text: 'SyntaxError: bad file' });
  u.child.say({ type: 'printed', text: '    at load (x.mjs:2:2)' });
  u.child.emit('exit', 1);
  await assert.rejects(s);
  assert.strictEqual(u.r.lastError, 'SyntaxError: bad file');
});
