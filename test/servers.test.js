'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPaths } = require('../src/core/paths');
const { ServerStore, DEFAULT_ENTRY } = require('../src/core/store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bh-srv-'));

test('a server\'s own record starts with the defaults and keeps what is set', () => {
  const paths = createPaths(tmp());
  const s = new ServerStore(paths);
  assert.deepStrictEqual(s.list(), []);
  assert.deepStrictEqual(s.get('a1'), { id: 'a1', ...DEFAULT_ENTRY });
  assert.deepStrictEqual(DEFAULT_ENTRY, { autoStart: false, backup: { everyHours: 0, keep: 5 }, newWorld: null, lastStarted: null });
  s.set('a1', { autoStart: true, newWorld: { seed: 42, type: 'flat' } });
  s.set('a1', { backup: { everyHours: 6 } });
  const again = new ServerStore(paths);
  assert.deepStrictEqual(again.get('a1'), { id: 'a1', autoStart: true, backup: { everyHours: 6, keep: 5 }, newWorld: { seed: 42, type: 'flat' }, lastStarted: null });
  assert.deepStrictEqual(again.list().map((e) => e.id), ['a1']);
  again.remove('a1');
  assert.deepStrictEqual(new ServerStore(paths).list(), []);
});

test('what is read from the file is cleaned', () => {
  const paths = createPaths(tmp());
  fs.writeFileSync(paths.servers, JSON.stringify({ servers: {
    a1: { autoStart: 'yes', backup: { everyHours: 9999, keep: 0 }, newWorld: { seed: 'x', type: 7 }, lastStarted: 'soon', extra: 1 },
    '../bad': { autoStart: true },
    b2: 'junk',
  } }));
  const s = new ServerStore(paths);
  assert.deepStrictEqual(s.get('a1'), { id: 'a1', autoStart: false, backup: { everyHours: 168, keep: 1 }, newWorld: { seed: null, type: 'standard' }, lastStarted: null });
  assert.deepStrictEqual(s.list().map((e) => e.id).sort(), ['a1', 'b2']);
  fs.writeFileSync(paths.servers, '{ broken');
  assert.deepStrictEqual(new ServerStore(paths).list(), [], 'a broken file reads as empty');
});
