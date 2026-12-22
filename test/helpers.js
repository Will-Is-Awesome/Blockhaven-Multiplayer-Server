'use strict';
// Test helpers: a temporary folder, and a real game version packed from a game checkout beside
// this repository (the launcher's dev version shape: plain files run by Node).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const { packVersion } = require('blockhaven-launcher/tools/pack-version');

const tmpDir = (prefix = 'bh-server-test-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const GAME = process.env.BLOCKHAVEN_GAME || path.join(__dirname, '..', '..', 'Minecraft-2');
const hasGame = fs.existsSync(path.join(GAME, 'src', 'server', 'main.mjs')) && fs.existsSync(path.join(GAME, 'node_modules', 'ws'));

let repo = null;
/** A version list with the game checkout as `id` (2.6.0-snapshot.1) and a stand-in 2.5.3. Returns the manifest's path. */
function gameRepo(id = '2.6.0-snapshot.1') {
  if (repo) return repo;
  const dir = tmpDir('bh-game-repo-');
  const stage = path.join(dir, 'stage');
  fs.cpSync(path.join(GAME, 'src'), path.join(stage, 'src'), { recursive: true });
  fs.mkdirSync(path.join(stage, 'desktop'), { recursive: true });
  fs.copyFileSync(path.join(GAME, 'desktop', 'launch-args.js'), path.join(stage, 'desktop', 'launch-args.js'));
  const pkg = JSON.parse(fs.readFileSync(path.join(GAME, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ ...pkg, version: id }));
  fs.cpSync(path.join(GAME, 'node_modules', 'ws'), path.join(stage, 'node_modules', 'ws'), { recursive: true });
  const out = path.join(dir, 'repo');
  packVersion({ src: stage, repo: out, id, type: 'snapshot', modApi: '2.0.0', executable: '${launcher_node}', script: 'desktop/main.js', releaseTime: '2026-12-15T00:00:00.000Z' });
  const old = path.join(dir, 'old');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'game.js'), '');
  packVersion({ src: old, repo: out, id: '2.5.3', type: 'release', modApi: '1.4.0', executable: '${launcher_node}', script: 'game.js', releaseTime: '2026-12-09T00:00:00.000Z' });
  repo = path.join(out, 'version_manifest.json');
  return repo;
}

/** The Runner's fork for tests: Node's own, with the child's output kept quiet. */
function nodeFork(entry, args) {
  const child = fork(entry, args, { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  return { send: (m) => child.send(m), on: (ev, cb) => child.on(ev, cb), kill: () => child.kill() };
}

/** A port nothing is listening on right now (above 1024, as a server's settings need). */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = require('net').createServer();
    s.once('error', reject);
    s.listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

module.exports = { tmpDir, GAME, hasGame, gameRepo, nodeFork, freePort };
