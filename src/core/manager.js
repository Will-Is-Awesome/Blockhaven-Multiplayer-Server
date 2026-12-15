'use strict';
// The servers this app looks after. Each is one installation of the launcher's (in the app's own
// data folder): its game version and mods are handled by the launcher's code, its world and
// server.json are in <installation>/world, and while it runs it is a Runner.
//
// Events: 'changed' (the list or a server's state changed), 'log' { id, line },
// 'status' { id } (who is on a server changed; ask status again), 'progress' (a version downloading).
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const semver = require('semver');
const { Launcher } = require('blockhaven-launcher/src/core/launcher');
const { createPaths } = require('./paths');
const { ServerStore, WORLD_TYPES } = require('./store');
const { Runner } = require('./runner');
const { DEFAULTS, RESTART_KEYS, checkSettings } = require('./settings-info');
const { Backups } = require('./backups');
const { runWorldTool } = require('./worlds');

const FIRST_GAME = '2.6.0-snapshot.1'; // the first game version with a server in it
const FIRST_PORT = 47474;

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

/** Whether a game version can run a server (2.6 or newer). Ids that are not version numbers are let through. */
function canServe(versionId) {
  return !semver.valid(versionId) || semver.gte(versionId, FIRST_GAME);
}

/**
 * The server program inside an installed game version: `file` in its game files
 * (src/server/main.mjs, or worldtool.mjs). Game files are a package on a shared runtime
 * (<version>/<app>), plain files (a development version), or inside a full package's resources.
 */
function serverEntry(versionJson, versionDir, file = 'main.mjs', platform = process.platform) {
  const rel = path.join('src', 'server', file);
  const local = versionJson.localInstall;
  const tries = [];
  if (local && local.mode === 'runtime' && local.app) tries.push(path.join(versionDir, local.app, rel));
  tries.push(path.join(versionDir, rel));
  const exe = versionJson.launch && versionJson.launch.executable;
  const exeRel = typeof exe === 'string' ? exe : exe && (exe[`${platform}-${process.arch}`] || exe[platform] || exe.default);
  if (exeRel && !exeRel.startsWith('$')) {
    const dir = path.dirname(path.join(versionDir, exeRel));
    tries.push(path.join(dir, 'resources', 'app.asar', rel), path.join(dir, '..', 'Resources', 'app.asar', rel));
  }
  return tries.find((p) => fs.existsSync(p)) || null;
}

class ServerManager extends EventEmitter {
  /** home: the data folder. fork(entry, args): starts a server process (see runner.js). */
  constructor({ home, fork, appVersion = '0.0.0', now = () => Date.now(), runnerOptions = {}, runTool = runWorldTool } = {}) {
    super();
    this.paths = createPaths(home);
    this.fork = fork;
    this.now = now;
    this.runnerOptions = runnerOptions;
    // Game versions are asked for as the launcher code this app carries (a version's "needs
    // launcher X" is about that code), not as the app's own version.
    this.appVersion = appVersion;
    this.launcher = new Launcher({ home: this.paths.launcherHome, launcherVersion: require('blockhaven-launcher/package.json').version });
    this.launcher.on('progress', (p) => this.emit('progress', p));
    this.store = new ServerStore(this.paths);
    this.runners = new Map(); // id -> Runner
    this.cache = new Map();   // id -> the last status of a running server
    this.busy = new Set();    // servers being started (their version installing)
    this.cancelled = new Set(); // of those, the ones stopped before their process started
    this.startErrors = new Map(); // id -> why the last start failed before there was a process
    this.work = new Map();    // id -> what is being done to a stopped server's files ('Bringing a world in…')
    this.runTool = runTool;
    this.backups = new Backups({ paths: this.paths, now });
    this.ticking = false;
  }

  // ---------- The list ----------
  profiles() { return this.launcher.profiles.list().filter((p) => !p.builtin); }

  profile(id) {
    const p = this.profiles().find((x) => x.id === id);
    if (!p) throw new Error('That server is not in the list any more.');
    return p;
  }

  worldDir(id) { return this.paths.worldDir(this.launcher.gameDir(id)); }
  serverFile(id) { return path.join(this.worldDir(id), 'server.json'); }
  runner(id) { return this.runners.get(id) || null; }
  stateOf(id) {
    if (this.busy.has(id)) return 'starting';
    const state = this.runner(id)?.state || 'stopped';
    return state === 'stopped' && this.startErrors.has(id) ? 'crashed' : state;
  }
  lastError(id) { return this.startErrors.get(id) || this.runner(id)?.lastError || null; }

  /** Refuse while something is being done to the server's files. */
  free(id) {
    const what = this.work.get(id);
    if (what) throw new Error(`Wait until this is done: ${what.replace(/…$/, '').toLowerCase()}.`);
  }

  /** Do `fn` holding the server's files: nothing else that changes them, and no start, runs meanwhile. */
  async working(id, what, fn) {
    this.free(id);
    this.work.set(id, what);
    this.changed();
    try { return await fn(); } finally { this.work.delete(id); this.changed(); }
  }
  isRunning(id) { return ['starting', 'running', 'stopping'].includes(this.stateOf(id)); }

  /** A stopped server's settings, from its server.json, with the defaults for what it does not say. */
  savedSettings(id) {
    const saved = readJson(this.serverFile(id))?.settings;
    const s = { ...DEFAULTS, ...(saved && typeof saved === 'object' ? saved : {}) };
    for (const k of Object.keys(s)) if (!(k in DEFAULTS)) delete s[k];
    s.name ||= this.profile(id).name;
    return s;
  }

  list() {
    const manifest = this.launcher.versions.cachedManifest();
    return this.profiles().map((p) => {
      const r = this.runner(p.id), st = this.cache.get(p.id), entry = this.store.get(p.id);
      const state = this.stateOf(p.id);
      const settings = state === 'running' && st ? st.settings : this.savedSettings(p.id);
      return {
        id: p.id, name: settings.name || p.name, version: p.version, versionId: this.launcher.versions.resolveId(p.version, manifest),
        state, port: (state === 'running' && r.port) || settings.port, online: state === 'running' && st ? st.online.length : 0,
        max: settings.maxPlayers, autoStart: entry.autoStart, lastError: this.lastError(p.id), mods: st ? st.mods.length : null,
        work: this.work.get(p.id) || null, failedMods: state === 'running' && st ? st.failedMods || [] : [],
      };
    });
  }

  changed() { this.emit('changed'); }

  // ---------- Game versions ----------
  /** The game versions a server can run, newest first: [{ id, type, installed }]. */
  async serverVersions({ refresh = true } = {}) {
    const { versions, offline, error } = await this.launcher.listVersions({ refresh });
    const list = versions.filter((v) => canServe(v.id) && semver.valid(v.id));
    list.offline = offline;
    list.error = error;
    return list;
  }

  // ---------- Making, naming and deleting ----------
  /** Make a server (nothing is downloaded or started). version: an id; default the newest that can run a server. */
  async create({ name, version = null, seed = null, type = 'standard' } = {}) {
    const clean = checkSettings({ name: typeof name === 'string' ? name : '' }).name;
    if (!version) {
      const list = await this.serverVersions();
      const pick = list.find((v) => v.type === 'release') || list[0];
      if (!pick) throw new Error(list.offline ? 'The list of game versions could not be reached. Check the internet connection and try again.' : 'No game version that can run a server is out yet (it needs Blockhaven 2.6 or newer).');
      version = pick.id;
    }
    const used = new Set(this.profiles().map((p) => this.savedSettings(p.id).port));
    let port = FIRST_PORT;
    while (used.has(port)) port++;
    const p = this.launcher.profiles.create({ name: clean, version, modsEnabled: true });
    this.store.set(p.id, { newWorld: { seed: Number.isSafeInteger(seed) ? seed : null, type: WORLD_TYPES.includes(type) ? type : 'standard' } });
    writeJson(this.serverFile(p.id), { settings: { name: clean, port } });
    this.changed();
    return p.id;
  }

  rename(id, name) { return this.setSettings(id, { name }); }

  /** Delete a stopped server: its folder and backups go to the trash folder, nothing is erased. */
  async remove(id) {
    this.profile(id);
    if (this.isRunning(id)) throw new Error('Stop the server first.');
    this.free(id);
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-');
    const dest = path.join(this.paths.trash, `${id}-${stamp}`);
    fs.mkdirSync(this.paths.trash, { recursive: true });
    const dir = this.launcher.gameDir(id);
    if (fs.existsSync(dir)) fs.renameSync(dir, dest);
    const backups = this.paths.backupsDir(id);
    if (fs.existsSync(backups)) { fs.mkdirSync(dest, { recursive: true }); fs.renameSync(backups, path.join(dest, 'backups')); }
    this.launcher.profiles.remove(id);
    this.store.remove(id);
    this.runners.delete(id);
    this.cache.delete(id);
    this.startErrors.delete(id);
    this.changed();
  }

  // ---------- Running ----------
  /** Start a server: its game version is installed if need be, its mods readied, its process started. */
  async start(id) {
    const profile = this.profile(id);
    if (this.isRunning(id)) throw new Error('This server is already running.');
    this.free(id);
    this.startErrors.delete(id);
    this.cancelled.delete(id);
    const stopped = () => { if (this.cancelled.has(id)) throw new Error('The server was stopped.'); };
    this.busy.add(id);
    this.changed();
    let runner = null;
    try {
      const versionId = this.launcher.versions.resolveId(profile.version) || profile.version;
      if (!canServe(versionId)) throw new Error(`Blockhaven ${versionId} cannot run a server. Pick 2.6 or newer.`);
      await null; // a stop asked for in the same breath is heard
      stopped();
      const ready = await this.launcher.prepare(id, { matchMods: 'apply' });
      stopped();
      const entry = serverEntry(ready.versionJson, ready.versionDir);
      if (!entry) throw new Error(`Blockhaven ${ready.versionId} has no server in it. Pick 2.6 or newer.`);
      const world = this.paths.worldDir(ready.gameDir);
      const args = ['--world', world, '--game-version', ready.versionId];
      if (ready.modsManifest) args.push('--mods', ready.modsManifest);
      const fresh = this.store.get(id).newWorld;
      if (fresh && !fs.existsSync(path.join(world, 'world.json'))) {
        if (fresh.seed !== null) args.push('--seed', String(fresh.seed));
        args.push('--type', fresh.type);
      }
      runner = this.runnerFor(id);
      this.busy.delete(id);
      await runner.start({ entry, args });
      this.launcher.recordLaunched(ready.gameDir, ready.versionId);
      this.store.set(id, { lastStarted: this.now() });
      await this.refresh(id);
    } catch (err) {
      this.busy.delete(id);
      // No process to say why: the manager remembers (a stop the person asked for is not a problem).
      if (!this.cancelled.delete(id) && !this.runner(id)?.lastError) this.startErrors.set(id, err.message);
      this.changed();
      throw err;
    }
    this.changed();
  }

  runnerFor(id) {
    let r = this.runners.get(id);
    if (r) return r;
    r = new Runner({ fork: this.fork, ...this.runnerOptions });
    r.on('state', (state) => { if (state !== 'running') this.cache.delete(id); this.changed(); });
    r.on('log', (line) => this.emit('log', { id, line }));
    r.on('players', () => { this.refresh(id).catch(() => {}); });
    r.on('ways', () => { this.refresh(id).catch(() => {}); });
    this.runners.set(id, r);
    return r;
  }

  /** Ask a running server for its status and keep it (the list reads who is on from it). */
  async refresh(id) {
    const r = this.runner(id);
    if (!r || r.state !== 'running') return null;
    const { type: _t, id: _i, ...st } = await r.ask({ type: 'status' });
    this.cache.set(id, st);
    this.emit('status', { id });
    this.changed();
    return st;
  }

  async stop(id, reason) {
    if (this.busy.has(id)) { this.cancelled.add(id); return; } // still getting ready: it will not start
    const r = this.runner(id);
    if (r) await r.stop(reason);
  }

  async restart(id, reason = 'The server is restarting.') {
    await this.stop(id, reason);
    await this.start(id);
  }

  /** Stop every server (the app is quitting). */
  async stopAll(reason = 'The server closed.') {
    for (const id of this.busy) this.cancelled.add(id);
    await Promise.all([...this.runners.values()].map((r) => r.stop(reason).catch(() => {})));
  }

  running() { return this.profiles().filter((p) => this.isRunning(p.id)).map((p) => p.id); }

  ask(id, msg, timeoutMs) {
    const r = this.runner(id);
    if (!r || r.state !== 'running') return Promise.reject(new Error('Start the server first.'));
    return r.ask(msg, timeoutMs);
  }

  // ---------- What a server says and takes ----------
  /**
   * A server as the window shows it. Running: what the server itself says, with running: true.
   * Stopped: its settings, the people who have played and its invites from its files, with
   * running: false. Never a key or an invite's secret.
   */
  async status(id) {
    this.profile(id);
    const r = this.runner(id);
    const log = r ? r.log : [];
    if (r && r.state === 'running') {
      const st = (await this.refresh(id)) || this.cache.get(id);
      return { running: true, state: 'running', lastError: null, failedMods: [], ...st };
    }
    const file = readJson(this.serverFile(id)) || {};
    const now = this.now();
    const open = (i) => !i.used && !(i.expires && now > i.expires);
    const invites = (Array.isArray(file.invites) ? file.invites : []).filter((i) => i && typeof i === 'object');
    const world = readJson(path.join(this.worldDir(id), 'world.json'));
    const fresh = this.store.get(id).newWorld;
    return {
      running: false, state: this.stateOf(id), lastError: this.lastError(id), failedMods: [], lastLog: log.slice(-8),
      name: this.savedSettings(id).name, settings: this.savedSettings(id), online: [],
      players: Object.entries(file.players && typeof file.players === 'object' ? file.players : {}).map(([pid, p]) => ({
        id: pid, name: String(p?.name ?? pid), admin: pid === 'host' || p?.admin === true, first: p?.first ?? null, last: p?.last ?? null, online: false,
      })),
      invites: invites.sort((a, b) => Number(open(b)) - Number(open(a))).map((i) => ({ name: i.name ?? null, expires: i.expires ?? null, used: i.used ?? null })),
      world: world ? { seed: world.seed, type: world.gen?.type || 'standard', difficulty: world.difficulty || 'normal', made: true }
        : { seed: fresh?.seed ?? null, type: fresh?.type || 'standard', made: false },
    };
  }

  log(id) { return this.runner(id)?.log || []; }

  async settings(id) {
    this.profile(id);
    const st = this.cache.get(id);
    return this.stateOf(id) === 'running' && st ? st.settings : this.savedSettings(id);
  }

  /**
   * Change some settings (checked first; a wrong value says what is allowed). Running: the server
   * takes them now. Stopped: they are written for its next start. Returns { settings, changed, restart }.
   */
  async setSettings(id, patch) {
    const clean = checkSettings(patch);
    const before = await this.settings(id);
    let result;
    if (this.stateOf(id) === 'running') {
      const a = await this.ask(id, { type: 'settings', settings: clean });
      result = { settings: a.settings, changed: a.changed, restart: a.restart };
      await this.refresh(id);
    } else {
      if (this.isRunning(id)) throw new Error('Wait until the server has started or stopped.');
      const file = readJson(this.serverFile(id)) || {};
      file.settings = { ...(file.settings && typeof file.settings === 'object' ? file.settings : {}), ...clean };
      writeJson(this.serverFile(id), file);
      const changed = Object.keys(clean).filter((k) => clean[k] !== before[k]);
      result = { settings: this.savedSettings(id), changed, restart: [] };
    }
    if (clean.name && clean.name !== this.profile(id).name) this.launcher.profiles.update(id, { name: clean.name });
    this.changed();
    return result;
  }

  async command(id, text) { return (await this.ask(id, { type: 'command', text: String(text) })).lines; }
  async invite(id, { name = null, days = null } = {}) {
    const a = await this.ask(id, { type: 'invite', name: name || null, days });
    return a.text;
  }
  async save(id) { return (await this.ask(id, { type: 'save' }, 30000)).at; }

  // ---------- Worlds in and out ----------
  hasWorld(id) { return fs.existsSync(path.join(this.worldDir(id), 'world.json')); }

  /** The world tool of the server's game version (installed first if need be). */
  async worldTool(id) {
    const ready = await this.launcher.prepare(id, { matchMods: 'apply' });
    const entry = serverEntry(ready.versionJson, ready.versionDir, 'worldtool.mjs');
    if (!entry) throw new Error(`Blockhaven ${ready.versionId} cannot bring worlds in or out. Pick 2.6 or newer.`);
    return entry;
  }

  /**
   * Take the server's world out as a single-player world in the new or empty folder `to`.
   * player: whose things the single-player player gets (a name; default the host's). Running: saved first.
   */
  async exportWorld(id, to, { player = null } = {}) {
    this.profile(id);
    if (!this.hasWorld(id)) throw new Error('This server has no world yet. Start it once first.');
    this.free(id);
    const tool = await this.worldTool(id);
    if (this.stateOf(id) === 'running') await this.save(id);
    const args = ['export', '--from', this.worldDir(id), '--to', String(to)];
    if (player) args.push('--player', String(player));
    const r = await this.runTool(tool, args);
    if (!r.ok) throw new Error(r.error || 'The world could not be taken out.');
    return r;
  }

  /**
   * Make the world at `from` (a world folder, or a 2.5 world file) this stopped server's world.
   * The world it had becomes a -before-import backup; its settings, key and who may join stay.
   * Returns the tool's answer with kept (that backup's name, or null) and fromOldFile.
   */
  async importWorld(id, from) {
    this.profile(id);
    if (this.isRunning(id)) throw new Error('Stop the server first.');
    return this.working(id, 'Bringing a world in…', () => this.bringIn(id, from));
  }

  async bringIn(id, from) {
    const tool = await this.worldTool(id);
    const world = this.worldDir(id), tmp = `${world}.importing`;
    fs.rmSync(tmp, { recursive: true, force: true });
    const r = await this.runTool(tool, ['import', '--from', String(from), '--to', tmp]);
    if (!r.ok) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw new Error(r.error || 'The world could not be brought in.');
    }
    let kept = null;
    try {
      if (fs.existsSync(this.serverFile(id))) fs.copyFileSync(this.serverFile(id), path.join(tmp, 'server.json'));
      if (this.hasWorld(id)) kept = this.backups.setAside(id, world, 'before-import');
      else fs.rmSync(world, { recursive: true, force: true });
      fs.renameSync(tmp, world);
    } catch (err) {
      // Put the old world back where it was (a rename, as it left).
      try { if (kept && !fs.existsSync(world)) this.backups.putBack(id, world, kept); } catch { /* it stays in Backups, named -before-import */ }
      fs.rmSync(tmp, { recursive: true, force: true });
      throw new Error(`The world could not be brought in: ${err.message}`, { cause: err });
    }
    this.store.set(id, { newWorld: null });
    this.changed();
    return { ...r, kept };
  }

  // ---------- Backups ----------
  backupList(id) { this.profile(id); return this.backups.list(id); }

  /** Copy the server's world now (running: saved first). */
  async backup(id, { reason = null } = {}) {
    this.profile(id);
    if (!this.hasWorld(id)) throw new Error('This server has no world to back up yet. Start it once first.');
    this.free(id);
    if (this.stateOf(id) === 'running') await this.save(id);
    const b = this.backups.create(id, this.worldDir(id), { reason });
    this.changed();
    return b;
  }

  async restoreBackup(id, name) {
    this.profile(id);
    if (this.isRunning(id)) throw new Error('Stop the server first.');
    return this.working(id, 'Restoring a backup…', async () => this.backups.restore(id, this.worldDir(id), name));
  }

  async removeBackup(id, name) {
    this.profile(id);
    this.backups.remove(id, name);
    this.changed();
  }

  /**
   * The schedule (the app calls this every few minutes): each running server whose newest backup
   * is older than its "every N hours" gets one, and what its "keep" no longer covers is deleted.
   * Returns the backups made: [{ id, name }].
   */
  async backupTick() {
    if (this.ticking) return [];
    this.ticking = true;
    const made = [];
    try {
      for (const p of this.profiles()) {
        const { everyHours, keep } = this.store.get(p.id).backup;
        if (this.stateOf(p.id) !== 'running' || !this.backups.due(p.id, everyHours)) continue;
        try {
          const b = await this.backup(p.id, { reason: 'auto' });
          this.backups.prune(p.id, keep);
          made.push({ id: p.id, name: b.name });
          this.emit('log', { id: p.id, line: `Backup made: ${b.name}` });
        } catch (err) {
          this.emit('log', { id: p.id, line: `The backup failed: ${err.message}` });
        }
      }
    } finally { this.ticking = false; }
    return made;
  }

  // ---------- What the app keeps about a server ----------
  options(id) { this.profile(id); return this.store.get(id); }
  setOptions(id, patch) {
    this.profile(id);
    const allowed = {};
    if (patch.autoStart !== undefined) allowed.autoStart = patch.autoStart === true;
    if (patch.backup) allowed.backup = patch.backup;
    const r = this.store.set(id, allowed);
    this.changed();
    return r;
  }
}

module.exports = { ServerManager, serverEntry, canServe, FIRST_GAME, RESTART_KEYS };
