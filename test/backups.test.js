'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Backups, stampOf } = require('../src/core/backups');
const { createPaths } = require('../src/core/paths');
const { tmpDir } = require('./helpers');

const HOUR = 3600e3, DAY = 24 * HOUR;
function setup() {
  const home = tmpDir();
  const world = path.join(home, 'game', 'instances', 'a', 'world');
  fs.mkdirSync(path.join(world, 'chunks'), { recursive: true });
  fs.writeFileSync(path.join(world, 'world.json'), '{"seed":1}');
  fs.writeFileSync(path.join(world, 'chunks', '0.0'), 'first');
  fs.writeFileSync(path.join(world, 'server.json'), '{"key":"k1"}');
  const clock = { t: Date.UTC(2026, 11, 15, 12, 0, 0) };
  const b = new Backups({ paths: createPaths(home), now: () => clock.t });
  return { home, world, clock, b };
}
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

test('a backup is a copy of the world, named by its time and reason, newest first in the list', () => {
  const { world, clock, b } = setup();
  const one = b.create('a', world);
  assert.strictEqual(one.name, stampOf(clock.t));
  assert.match(one.name, /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d$/);
  assert.ok(one.bytes >= 5);
  clock.t += HOUR;
  fs.writeFileSync(path.join(world, 'chunks', '0.0'), 'second');
  const two = b.create('a', world, { reason: 'auto' });
  assert.strictEqual(two.name, `${stampOf(clock.t)}-auto`);
  const three = b.create('a', world, { reason: 'auto' }); // the same second: its own folder
  assert.notStrictEqual(three.name, two.name);
  assert.deepStrictEqual(b.list('a').map((x) => [x.name, x.reason, x.at]), [[three.name, 'auto', clock.t], [two.name, 'auto', clock.t], [one.name, null, clock.t - HOUR]]);
  assert.strictEqual(read(b.dir('a'), one.name, 'chunks', '0.0'), 'first');
  assert.strictEqual(read(b.dir('a'), two.name, 'chunks', '0.0'), 'second');
  assert.deepStrictEqual(b.list('nobody'), []);
  assert.throws(() => b.create('a', path.join(world, 'nope')), /no world to back up yet/);
  assert.throws(() => b.create('a', world, { reason: '../x' }), /reason/);
});

test('restoring puts the copy back, keeps what was there as a backup, and leaves who may join alone', () => {
  const { world, clock, b } = setup();
  const one = b.create('a', world);
  clock.t += HOUR;
  fs.writeFileSync(path.join(world, 'chunks', '0.0'), 'ruined');
  fs.writeFileSync(path.join(world, 'chunks', '1.0'), 'new');
  fs.writeFileSync(path.join(world, 'server.json'), '{"key":"k1","players":{"sam":{}}}');
  const r = b.restore('a', world, one.name);
  assert.strictEqual(r.kept, `${stampOf(clock.t)}-before-restore`);
  assert.strictEqual(read(world, 'chunks', '0.0'), 'first');
  assert.strictEqual(fs.existsSync(path.join(world, 'chunks', '1.0')), false);
  assert.strictEqual(read(world, 'server.json'), '{"key":"k1","players":{"sam":{}}}');
  assert.strictEqual(read(b.dir('a'), r.kept, 'chunks', '0.0'), 'ruined');
  assert.deepStrictEqual(fs.readdirSync(world).sort(), ['chunks', 'server.json', 'world.json']);
  assert.strictEqual(fs.existsSync(path.join(b.dir('a'), one.name)), true); // a backup is not used up
  for (const bad of ['..', '../a', 'nope', '', null, `${one.name}/chunks`]) assert.throws(() => b.restore('a', world, bad), /is not in the list/);
});

test('a restore that fails halfway leaves the world as it was', () => {
  const { home, world, clock } = setup();
  let fail = false;
  const b = new Backups({
    paths: createPaths(home), now: () => clock.t,
    copy: (from, to) => { fs.cpSync(from, to, { recursive: true }); if (fail) throw new Error('disk full'); },
  });
  const one = b.create('a', world);
  fs.writeFileSync(path.join(world, 'chunks', '0.0'), 'current');
  fail = true;
  assert.throws(() => b.restore('a', world, one.name), /could not be restored: disk full/);
  assert.strictEqual(read(world, 'chunks', '0.0'), 'current');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(world)), ['world']); // nothing half-copied left beside it
  assert.deepStrictEqual(b.list('a').map((x) => x.name), [one.name]);
  // A backup that fails halfway leaves no half backup in the list either.
  assert.throws(() => b.create('a', world), /could not be made: disk full/);
  assert.deepStrictEqual(b.list('a').map((x) => x.name), [one.name]);
});

test('pruning keeps the newest automatic backups, every one made by hand, and recent safety copies', () => {
  const { world, clock, b } = setup();
  const hand = b.create('a', world).name;
  const old = b.create('a', world, { reason: 'before-restore' }).name;
  const autos = [];
  for (let i = 0; i < 4; i++) { clock.t += DAY; autos.push(b.create('a', world, { reason: 'auto' }).name); }
  clock.t += DAY;
  const recent = b.create('a', world, { reason: 'before-import' }).name;
  clock.t += 3 * DAY; // old is 8 days old, recent 3
  assert.deepStrictEqual(b.prune('a', 2).sort(), [autos[0], autos[1], old].sort());
  assert.deepStrictEqual(b.list('a').map((x) => x.name), [recent, autos[3], autos[2], hand]);
  assert.deepStrictEqual(b.prune('a', 2), []);
});

test('a backup is due when the newest is older than the schedule; never when the schedule is off', () => {
  const { world, clock, b } = setup();
  assert.strictEqual(b.due('a', 0), false);
  assert.strictEqual(b.due('a', 6), true);
  b.create('a', world, { reason: 'auto' });
  assert.strictEqual(b.due('a', 6), false);
  clock.t += 6 * HOUR + 1;
  assert.strictEqual(b.due('a', 6), true);
  b.remove('a', b.list('a')[0].name);
  assert.deepStrictEqual(b.list('a'), []);
});
