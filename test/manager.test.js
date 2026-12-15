'use strict';
// The manager with a real server: a game checkout packed as a version, installed through the
// launcher's code, and run by Node. Skipped without a game checkout beside this repository.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { ServerManager } = require('../src/core/manager');
const { tmpDir, hasGame, gameRepo, nodeFork, freePort } = require('./helpers');

const skip = hasGame ? false : 'needs a game checkout (2.6) beside this repository';

function newManager(home = tmpDir()) {
  const m = new ServerManager({ home, fork: nodeFork, appVersion: '0.1.0-test' });
  m.launcher.settings.update({ manifestUrl: gameRepo(), showSnapshots: true, contentSources: [] });
  return m;
}
const quiet = async () => ({ upnp: false, announce: false, port: await freePort() });

test('a server is made, started, steered and stopped; its settings and key stay with it', { skip }, async () => {
  const m = newManager();
  const changes = [];
  m.on('changed', () => changes.push(m.list().map((s) => s.state).join()));
  assert.deepStrictEqual(m.list(), []);
  const id = await m.create({ name: 'Saturday Crew', type: 'flat', seed: 42 });
  await m.setSettings(id, await quiet());
  let [s] = m.list();
  assert.deepStrictEqual([s.name, s.state, s.versionId, s.online, s.max], ['Saturday Crew', 'stopped', '2.6.0-snapshot.1', 0, 10]);
  assert.strictEqual((await m.settings(id)).name, 'Saturday Crew');

  const logs = [];
  m.on('log', (e) => logs.push(e));
  await m.start(id);
  try {
    [s] = m.list();
    assert.strictEqual(s.state, 'running');
    assert.ok(s.port > 0);
    const st = await m.status(id);
    assert.strictEqual(st.running, true);
    assert.strictEqual(st.name, 'Saturday Crew');
    assert.deepStrictEqual([st.world.seed, st.world.type], [42, 'flat']);
    assert.deepStrictEqual(st.online, []);
    assert.match(st.fingerprint, /\S/);
    assert.ok(logs.some((e) => e.id === id && /listening on port/.test(e.line)));
    const invite = await m.invite(id, { name: 'Sam' });
    assert.match(invite, /^bh-invite/);
    assert.deepStrictEqual((await m.status(id)).invites.map((i) => i.name), ['Sam']);
    const r = await m.setSettings(id, { pvp: true, maxPlayers: 4 });
    assert.deepStrictEqual(r.changed.sort(), ['maxPlayers', 'pvp']);
    assert.strictEqual(m.list()[0].max, 4);
    assert.deepStrictEqual(await m.command(id, 'list'), ['0 of 4 playing.']);
    assert.ok((await m.save(id)) > 0);
    await assert.rejects(m.remove(id), /Stop the server first/);
    await assert.rejects(m.start(id), /already running/);
    const fingerprint = st.fingerprint;
    await m.stop(id);
    assert.strictEqual(m.list()[0].state, 'stopped');
    const world = path.join(m.launcher.gameDir(id), 'world');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(world, 'server.json'), 'utf8')).settings.pvp, true);
    // Stopped, the app still shows who has played, the invites and the settings, from its files.
    const off = await m.status(id);
    assert.strictEqual(off.running, false);
    assert.strictEqual(off.settings.pvp, true);
    assert.deepStrictEqual(off.invites.map((i) => i.name), ['Sam']);
    assert.ok(!JSON.stringify(off).includes('privateKey'));
    // A name changed while stopped is the server's name when it starts again, with the same key.
    await m.setSettings(id, { name: 'Sunday Crew' });
    assert.strictEqual(m.list()[0].name, 'Sunday Crew');
    await m.start(id);
    const again = await m.status(id);
    assert.strictEqual(again.fingerprint, fingerprint);
    assert.strictEqual(again.name, 'Sunday Crew');
    assert.strictEqual(again.world.seed, 42, 'the world is the same one');
    assert.ok(changes.includes('running') && changes.includes('stopped'));
  } finally { await m.stopAll(); }
});

test('a game version from before multiplayer is refused in plain words', { skip }, async () => {
  const m = newManager();
  const id = await m.create({ name: 'Old', version: '2.5.3' });
  await assert.rejects(m.start(id), /Blockhaven 2\.5\.3 cannot run a server\. Pick 2\.6 or newer\./);
  assert.notStrictEqual(m.list()[0].state, 'starting');
  assert.deepStrictEqual((await m.serverVersions()).map((v) => v.id), ['2.6.0-snapshot.1'], 'only versions that can run a server are offered');
});

test('a server that cannot start says why and is not left starting', { skip }, async () => {
  const m = newManager();
  const net = require('net');
  const taken = net.createServer();
  await new Promise((r) => taken.listen(0, r));
  try {
    const id = await m.create({ name: 'Clash', type: 'flat' });
    await m.setSettings(id, { ...(await quiet()), port: taken.address().port });
    await assert.rejects(m.start(id), new RegExp(`Port ${taken.address().port} is already in use`));
    const [s] = m.list();
    assert.strictEqual(s.state, 'crashed');
    assert.match(s.lastError, /already in use/);
  } finally { taken.close(); await m.stopAll(); }
});

test('servers get their own ports and names; a deleted server goes to the trash', { skip }, async () => {
  const home = tmpDir();
  const m = newManager(home);
  const a = await m.create({ name: 'One' }), b = await m.create({ name: 'Two' });
  assert.deepStrictEqual([(await m.settings(a)).port, (await m.settings(b)).port], [47474, 47475]);
  await assert.rejects(m.create({ name: '   ' }), /needs a name/);
  await assert.rejects(m.setSettings(a, { port: 'abc' }), /Port must be a whole number from 1024 to 65535/);
  await assert.rejects(m.setSettings(a, { maxPlayers: 0 }), /Max players must be a whole number from 1 to 50/);
  await assert.rejects(m.setSettings(a, { nonsense: 1 }), /not a setting/);
  await m.rename(a, 'Uno');
  assert.strictEqual((await m.settings(a)).name, 'Uno');
  const dir = m.launcher.gameDir(a);
  fs.mkdirSync(path.join(dir, 'world'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'world', 'marker.txt'), 'x');
  await m.remove(a);
  assert.deepStrictEqual(m.list().map((s) => s.name), ['Two']);
  assert.ok(!fs.existsSync(dir));
  const trashed = fs.readdirSync(path.join(home, 'trash'));
  assert.strictEqual(trashed.length, 1);
  assert.ok(fs.existsSync(path.join(home, 'trash', trashed[0], 'world', 'marker.txt')), 'nothing is erased');
  // Another manager on the same folder sees the same servers.
  assert.deepStrictEqual(newManager(home).list().map((s) => s.name), ['Two']);
});

test('stopping a server that is still getting ready stops it; it does not start anyway', { skip }, async () => {
  const m = newManager();
  try {
    const id = await m.create({ name: 'Changed my mind', type: 'flat' });
    await m.setSettings(id, await quiet());
    const started = m.start(id);
    assert.strictEqual(m.list()[0].state, 'starting');
    await m.stop(id);
    await assert.rejects(started, /was stopped/);
    assert.deepStrictEqual([m.list()[0].state, m.list()[0].lastError], ['stopped', null]);
    // Quitting the app does the same for every server getting ready.
    const again = m.start(id);
    await m.stopAll();
    await assert.rejects(again, /was stopped/);
    assert.strictEqual(m.list()[0].state, 'stopped');
  } finally { await m.stopAll(); }
});

test('a server that could not even be got ready shows why, until it is started again', { skip }, async () => {
  const m = newManager();
  const id = await m.create({ name: 'Old', version: '2.5.3' });
  await assert.rejects(m.start(id));
  const [s] = m.list();
  assert.deepStrictEqual([s.state, s.lastError], ['crashed', 'Blockhaven 2.5.3 cannot run a server. Pick 2.6 or newer.']);
  assert.strictEqual((await m.status(id)).lastError, s.lastError);
});

test('game versions are asked for as the launcher code this app carries, not as the app', { skip }, () => {
  const m = newManager();
  assert.strictEqual(m.launcher.launcherVersion, require('blockhaven-launcher/package.json').version);
});
