'use strict';
// Worlds brought in and taken out, and backups, through the manager with a real server.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { ServerManager } = require('../src/core/manager');
const { tmpDir, hasGame, gameRepo, nodeFork, freePort } = require('./helpers');

const skip = hasGame ? false : 'needs a game checkout (2.6) beside this repository';
const HOUR = 3600e3;
const json = (...p) => JSON.parse(fs.readFileSync(path.join(...p), 'utf8'));

async function setup() {
  const clock = { t: Date.now() };
  const m = new ServerManager({ home: tmpDir(), fork: nodeFork, appVersion: '0.1.0-test', now: () => clock.t });
  m.launcher.settings.update({ manifestUrl: gameRepo(), showSnapshots: true, contentSources: [] });
  const make = async (name, seed) => {
    const id = await m.create({ name, type: 'flat', seed });
    await m.setSettings(id, { upnp: false, announce: false, port: await freePort() });
    return id;
  };
  return { m, clock, make };
}

test('a world is taken out of one server and brought into another, which keeps its own settings', { skip }, async () => {
  const { m, make } = await setup();
  try {
    const a = await make('From', 77), b = await make('Into', 5);
    await assert.rejects(m.exportWorld(a, path.join(tmpDir(), 'x')), /no world yet/);
    await m.start(a);
    const out = path.join(tmpDir(), 'copy');
    const ex = await m.exportWorld(a, out); // running: saved first, then copied
    assert.deepStrictEqual([ex.ok, ex.seed], [true, 77]);
    assert.strictEqual(json(out, 'world.json').seed, 77);
    assert.strictEqual(fs.existsSync(path.join(out, 'server.json')), false, 'a world taken out carries no key or invites');
    await assert.rejects(m.exportWorld(a, out), /not empty/);
    await assert.rejects(m.exportWorld(a, path.join(tmpDir(), 'y'), { player: 'Nobody' }), /Nobody called Nobody has played/);

    // Into a server that never started: no backup to make, its settings stay.
    await m.setSettings(b, { pvp: true });
    const first = await m.importWorld(b, out);
    assert.deepStrictEqual([first.seed, first.fromOldFile, first.kept], [77, false, null]);
    assert.strictEqual(json(m.worldDir(b), 'world.json').seed, 77);
    assert.strictEqual((await m.settings(b)).pvp, true);
    await m.start(b);
    assert.strictEqual((await m.status(b)).world.seed, 77);
    await assert.rejects(m.importWorld(b, out), /Stop the server first/);
    const key = (await m.status(b)).fingerprint;
    await m.stop(b);

    // Over a world that is there: it becomes a backup first, and the server keeps its key.
    const other = path.join(tmpDir(), 'other');
    await m.stop(a);
    fs.cpSync(out, other, { recursive: true });
    fs.writeFileSync(path.join(other, 'world.json'), JSON.stringify({ ...json(other, 'world.json'), seed: 123 }));
    const second = await m.importWorld(b, other);
    assert.match(second.kept, /-before-import$/);
    assert.strictEqual(json(m.worldDir(b), 'world.json').seed, 123);
    assert.strictEqual(json(m.backups.dir(b), second.kept, 'world.json').seed, 77);
    await m.start(b);
    assert.strictEqual((await m.status(b)).fingerprint, key);

    // What cannot be brought in says why and changes nothing.
    await m.stop(b);
    await assert.rejects(m.importWorld(b, path.join(tmpDir(), 'nothing')), /There is nothing at/);
    assert.strictEqual(json(m.worldDir(b), 'world.json').seed, 123);
    assert.deepStrictEqual(fs.readdirSync(path.dirname(m.worldDir(b))).filter((n) => n.startsWith('world')), ['world']);
  } finally { await m.stopAll(); }
});

test('backups: by hand while running, on the schedule, restored only while stopped', { skip }, async () => {
  const { m, clock, make } = await setup();
  try {
    const id = await make('Kept', 9);
    await assert.rejects(m.backup(id), /no world to back up yet/);
    await m.start(id);
    const one = await m.backup(id);
    assert.strictEqual(one.reason, null);
    assert.strictEqual(json(m.backups.dir(id), one.name, 'world.json').seed, 9);
    assert.deepStrictEqual(m.backupList(id).map((b) => b.name), [one.name]);
    await assert.rejects(m.restoreBackup(id, one.name), /Stop the server first/);

    // The schedule: nothing while it is off or not due; one when due, and old ones pruned.
    assert.deepStrictEqual(await m.backupTick(), []);
    m.setOptions(id, { backup: { everyHours: 2, keep: 1 } });
    assert.deepStrictEqual(await m.backupTick(), []);
    clock.t += 2 * HOUR + 1000;
    const made = await m.backupTick();
    assert.strictEqual(made.length, 1);
    assert.match(made[0].name, /-auto$/);
    clock.t += 2 * HOUR + 1000;
    await m.backupTick();
    assert.deepStrictEqual(m.backupList(id).map((b) => b.reason), ['auto', null], 'one automatic backup kept, the one made by hand untouched');

    await m.stop(id);
    clock.t += 5 * HOUR;
    assert.deepStrictEqual(await m.backupTick(), [], 'a stopped server is not backed up again and again');
    const r = await m.restoreBackup(id, one.name);
    assert.match(r.kept, /-before-restore$/);
    await m.removeBackup(id, r.kept);
    assert.ok(!m.backupList(id).some((b) => b.name === r.kept));
    await m.start(id);
    assert.strictEqual((await m.status(id)).world.seed, 9);
  } finally { await m.stopAll(); }
});

test('while a world is being brought in, the server cannot be started or deleted', { skip }, async () => {
  const { m, make } = await setup();
  try {
    const a = await make('From', 7), b = await make('Into', 8);
    await m.start(a);
    const out = path.join(tmpDir(), 'copy');
    await m.exportWorld(a, out);
    await m.stop(a);
    const bringing = m.importWorld(b, out);
    assert.strictEqual(m.list().find((s) => s.id === b).work, 'Bringing a world in…');
    await assert.rejects(m.start(b), /Wait until.*bringing a world in/i);
    await assert.rejects(m.remove(b), /Wait until/);
    await assert.rejects(m.importWorld(b, out), /Wait until/);
    await bringing;
    assert.strictEqual(m.list().find((s) => s.id === b).work, null);
    assert.strictEqual(m.list().find((s) => s.id === b).state, 'stopped');
    await m.start(b);
    assert.strictEqual((await m.status(b)).world.seed, 7);
    // And the other way round: nothing is brought in while it is getting ready to start.
    await m.stop(b);
    const starting = m.start(b);
    await assert.rejects(m.importWorld(b, out), /Stop the server first/);
    await starting;
  } finally { await m.stopAll(); }
});
