'use strict';
// Electron main process: the window, the tray, and the bridge from the window to the manager.
// Servers run in utility processes of this app, so they stop when the app quits; closing the
// window only hides it while a server runs.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow, Menu, Tray, Notification, ipcMain, dialog, shell, clipboard, utilityProcess, nativeImage, powerMonitor } = require('electron');

const DEV = process.argv.includes('--dev');
const HIDDEN = process.argv.includes('--hidden');
if (DEV && !process.env.BLOCKHAVEN_SERVER_HOME) process.env.BLOCKHAVEN_SERVER_HOME = path.join(__dirname, '..', '..', '.dev-home');

const pkg = require('../../package.json');
const { ServerManager } = require('../core/manager');
const { SETTINGS } = require('../core/settings-info');
const { WORLD_TYPES } = require('../core/store');
const { APP_NAME, trayModel, quitQuestion, closeAction, autostartEntry, forkShape, problemNotice, installing, failedModsLine } = require('./shell');

// One copy of the app looks after the servers; starting it again shows the window of the first.
if (!app.requestSingleInstanceLock()) { app.quit(); return; }
if (process.platform === 'win32') app.setAppUserModelId('com.blockhaven.server');

const ASSETS = path.join(__dirname, '..', 'assets');
const ICON = path.join(ASSETS, process.platform === 'win32' ? 'icon.ico' : 'icon.png');

const manager = new ServerManager({
  appVersion: pkg.version,
  fork: (entry, args) => forkShape(utilityProcess.fork(entry, args, { serviceName: 'Block Haven server', stdio: 'pipe' })),
});
const launcher = manager.launcher;

// What the app itself remembers (app.json).
const readApp = () => { try { return JSON.parse(fs.readFileSync(manager.paths.appSettings, 'utf8')) || {}; } catch { return {}; } };
function writeApp(patch) {
  const next = { ...readApp(), ...patch };
  fs.mkdirSync(path.dirname(manager.paths.appSettings), { recursive: true });
  fs.writeFileSync(manager.paths.appSettings, JSON.stringify(next, null, 2));
  return next;
}

let win = null;
let tray = null;
let quitting = false;
let sessionEnding = false;

// What the window is told about the servers: the manager's list, with a line about mods that failed.
const listForWindow = () => manager.list().map((s) => ({ ...s, failedModsNote: failedModsLine(s.failedMods) }));
const windowShown = () => !!(win && !win.isDestroyed() && win.isVisible());

/** A server could not start and nobody pressed Start in the window: say so where it will be seen. */
function problem(id, message) {
  if (windowShown()) return send('problem', { id, message });
  if (!Notification.isSupported()) return;
  const n = new Notification({ ...problemNotice(manager.list(), { id, message }), icon: ICON });
  n.on('click', showWindow);
  n.show();
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(`bhs:${channel}`, payload);
}

function showWindow() {
  if (!win || win.isDestroyed()) return makeWindow(true);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function makeWindow(show) {
  win = new BrowserWindow({
    show,
    width: 1100, height: 720, minWidth: 940, minHeight: 600,
    backgroundColor: '#14161c', title: APP_NAME, icon: ICON, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    const what = closeAction({ running: manager.running().length, quitting, tray: !!tray });
    if (what === 'close') return;
    e.preventDefault();
    if (what === 'hide') {
      win.hide();
      if (!readApp().trayNoticeShown && Notification.isSupported()) {
        new Notification({ title: `${APP_NAME} is still running`, body: 'Your servers keep going. Open it again from its icon by the clock, or quit from there.', icon: ICON }).show();
        writeApp({ trayNoticeShown: true });
      }
    } else askToQuit();
  });
  win.on('closed', () => { win = null; });
  // Windows tells a window, not the app, that the computer is shutting down or the person is
  // logging off. Nothing is asked then: the servers save and stop in the time Windows gives.
  win.on('query-session-end', endOfSession);
  win.on('session-end', endOfSession);
}

function endOfSession() {
  if (sessionEnding) return;
  sessionEnding = true;
  quitting = true;
  manager.stopAll().catch(() => {}).finally(() => app.quit());
}

async function askToQuit() {
  if (quitting) return;
  const q = quitQuestion(manager.running().length, { sessionEnding });
  if (q) {
    const opts = { type: 'question', message: q.message, detail: q.detail, buttons: q.buttons, defaultId: 1, cancelId: 1 };
    const r = await (win && !win.isDestroyed() && win.isVisible() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
    if (r.response !== 0) return;
  }
  quitting = true;
  send('quitting', true);
  await manager.stopAll().catch(() => {});
  app.quit();
}

// ---------- The tray ----------
function refreshTray() {
  if (!tray) return;
  const servers = manager.list();
  const act = (action) => () => {
    if (action === 'open') return showWindow();
    if (action === 'quit') return askToQuit();
    const [verb, id] = action.split(':');
    const done = verb === 'start' ? manager.start(id) : manager.stop(id, 'The server closed.');
    done.catch((err) => problem(id, err.message));
  };
  tray.setContextMenu(Menu.buildFromTemplate(trayModel(servers).map((i) => (i.type ? { type: i.type } : { label: i.label, enabled: i.enabled !== false, click: i.action ? act(i.action) : undefined }))));
  const on = servers.filter((s) => s.state === 'running');
  tray.setToolTip(on.length ? `${APP_NAME}: ${on.length} running, ${on.reduce((n, s) => n + s.online, 0)} playing` : `${APP_NAME}: nothing running`);
}

function makeTray() {
  try {
    const image = nativeImage.createFromPath(path.join(ASSETS, process.platform === 'win32' ? 'icon.ico' : process.platform === 'darwin' ? 'tray.png' : 'tray-large.png'));
    tray = new Tray(image);
    tray.on('click', showWindow);
    refreshTray();
  } catch { tray = null; }
}

// ---------- Starting with the computer ----------
const autostartFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'blockhaven-server.desktop');
function startsWithComputer() {
  if (process.platform === 'linux') return fs.existsSync(autostartFile());
  return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
}
function setStartsWithComputer(on) {
  if (process.platform === 'linux') {
    if (on) {
      fs.mkdirSync(path.dirname(autostartFile()), { recursive: true });
      fs.writeFileSync(autostartFile(), autostartEntry(process.env.APPIMAGE || process.execPath));
    } else fs.rmSync(autostartFile(), { force: true });
  } else app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] });
  return startsWithComputer();
}

// ---------- The app's own updates ----------
let selfUpdate = null;
function makeSelfUpdate() {
  const { SelfUpdate } = require('blockhaven-launcher/src/main/self-update');
  const words = (s) => (typeof s === 'string' ? s.replace(/launcher updates/g, 'updates') : s);
  selfUpdate = new SelfUpdate({
    repo: `${pkg.build.publish.owner}/${pkg.build.publish.repo}`,
    currentVersion: pkg.version,
    send: (state) => send('appUpdate', { ...state, error: words(state.error) }),
  });
}
const checkAppUpdate = () => { if (selfUpdate && selfUpdate.mode !== 'none' && readApp().checkUpdates !== false) selfUpdate.check(); };

// ---------- The window's calls ----------
// Errors cross as plain objects ({ ok, value, error }): a thrown Error keeps only its message.
function handle(name, fn) {
  ipcMain.handle(`bhs:${name}`, async (_event, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (err) {
      return { ok: false, error: { message: err.message, code: err.code || null, plan: err.plan ? { ...err.plan, lines: describe(err.plan) } : null } };
    }
  });
}
const { describeModMatch } = require('blockhaven-launcher/src/core/mod-match');
const describe = (plan) => { try { return describeModMatch(plan); } catch { return []; } };
const withLines = (plan) => (plan ? { ...plan, lines: describe(plan) } : plan);

handle('info', () => ({
  version: pkg.version, dev: DEV, home: manager.paths.home, platform: process.platform, settingsInfo: SETTINGS, worldTypes: WORLD_TYPES,
  startsWithComputer: startsWithComputer(), checkUpdates: readApp().checkUpdates !== false,
}));
handle('setStartsWithComputer', (on) => setStartsWithComputer(on));
handle('setCheckUpdates', (on) => writeApp({ checkUpdates: !!on }).checkUpdates);

handle('list', () => listForWindow());
handle('versions', (opts) => manager.serverVersions(opts).then((l) => ({ versions: l, offline: !!l.offline, error: l.error || null })));
handle('create', (input) => manager.create(input));
handle('remove', (id) => manager.remove(id));
handle('start', (id) => manager.start(id));
handle('stop', (id) => manager.stop(id, 'The server closed.'));
handle('restart', (id) => manager.restart(id));
handle('status', (id) => manager.status(id));
handle('log', (id) => manager.log(id));
handle('settings', (id) => manager.settings(id));
handle('setSettings', (id, patch) => manager.setSettings(id, patch));
handle('command', (id, text) => manager.command(id, text));
handle('invite', (id, opts) => manager.invite(id, opts));
handle('save', (id) => manager.save(id));
handle('options', (id) => manager.options(id));
handle('setOptions', (id, patch) => manager.setOptions(id, patch));
handle('copy', (text) => { clipboard.writeText(String(text)); });

// Worlds: the window never handles paths. The main process asks where, and does it.
handle('importWorld', async (id, kind) => {
  const r = await dialog.showOpenDialog(win, kind === 'file'
    ? { title: 'Choose a world file from Block Haven 2.5', properties: ['openFile'], filters: [{ name: 'Block Haven world', extensions: ['json'] }] }
    : { title: 'Choose a world folder', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  return manager.importWorld(id, r.filePaths[0]);
});
handle('exportWorld', async (id, player) => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose where the world goes', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const base = String(manager.profile(id).name).replace(/[^A-Za-z0-9 _.-]+/g, '').trim() || 'world';
  let to = path.join(r.filePaths[0], base);
  for (let n = 2; fs.existsSync(to); n++) to = path.join(r.filePaths[0], `${base} ${n}`);
  const out = await manager.exportWorld(id, to, { player: player || null });
  shell.showItemInFolder(to);
  return { ...out, folder: to };
});
handle('backups', (id) => manager.backupList(id));
handle('backup', (id) => manager.backup(id));
handle('restoreBackup', (id, name) => manager.restoreBackup(id, name));
handle('removeBackup', (id, name) => manager.removeBackup(id, name));

// Mods and game versions: the launcher's own code, on this server's installation.
handle('mods', (id) => launcher.modsFor(id));
handle('setModEnabled', (id, file, enabled) => launcher.mods.setEnabled(launcher.gameDir(id), file, enabled));
handle('removeMod', (id, file, enabled) => launcher.removeMod(id, file, enabled));
handle('addModFiles', async (id) => {
  const r = await dialog.showOpenDialog(win, { title: 'Add mods', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Block Haven mods', extensions: ['bhmod'] }] });
  const added = [], failed = [];
  for (const file of r.canceled ? [] : r.filePaths) {
    try { added.push(launcher.installModFile(id, file).manifest.name); } catch (err) { failed.push(`${path.basename(file)}: ${err.message}`); }
  }
  return { added, failed };
});
handle('browse', (id, opts) => launcher.browse(id, opts));
handle('installMod', (id, modId) => launcher.installCatalogMod(id, modId));
handle('installPack', async (id, packId) => { const r = await launcher.installCatalogModpack(packId, { profileId: id }); return { result: r.result }; });
handle('removePack', (id) => launcher.removeModpack(id));
handle('planVersion', async (id, version) => withLines(await launcher.previewModMatch(id, { version })));
handle('setVersion', async (id, version, opts) => {
  if (manager.isRunning(id)) throw new Error('Stop the server first.');
  const r = await launcher.updateProfileVersion(id, version, opts || {});
  manager.changed();
  return r;
});

handle('openFolder', async (which, id) => {
  const target = { home: manager.paths.home, server: id && launcher.gameDir(id), mods: id && path.join(launcher.gameDir(id), 'mods'), backups: id && manager.paths.backupsDir(id) }[which];
  if (!target) throw new Error('That folder is not known.');
  fs.mkdirSync(target, { recursive: true });
  const err = await shell.openPath(target);
  if (err) throw new Error(err);
});
handle('openExternal', async (url) => {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) throw new Error('Only https links can be opened');
  await shell.openExternal(url);
});
handle('quit', () => { askToQuit(); });

handle('appUpdateState', () => selfUpdate?.state || { status: 'none', mode: 'none', current: pkg.version });
handle('checkAppUpdate', () => selfUpdate?.check());
handle('downloadAppUpdate', () => selfUpdate?.download());
handle('installAppUpdate', () => {
  if (manager.running().length) throw new Error('Stop the servers first: restarting the app would stop them.');
  installing({ install: () => selfUpdate.install(), setQuitting: (v) => { quitting = v; } });
});

// ---------- What the manager tells the window ----------
manager.on('changed', () => { send('changed', listForWindow()); refreshTray(); });
manager.on('log', (e) => send('log', e));
manager.on('status', (e) => send('status', e));
manager.on('progress', (p) => send('progress', p));

app.on('second-instance', showWindow);
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  askToQuit();
});
// The app lives in the tray: a closed window is not the end of it.
app.on('window-all-closed', () => {});

app.whenReady().then(() => {
  makeTray();
  try { makeSelfUpdate(); } catch { selfUpdate = null; }
  // Started with the computer there is no window to look at. On Windows one is still made, unseen,
  // because only a window hears that the computer is shutting down.
  if (!HIDDEN) showWindow();
  else if (process.platform === 'win32') makeWindow(false);
  // macOS and Linux say it here; logging off must not wait on a question.
  powerMonitor.on('shutdown', endOfSession);
  // Servers marked "start when the app starts".
  for (const s of manager.list()) {
    if (s.autoStart) manager.start(s.id).catch((err) => problem(s.id, err.message));
  }
  setInterval(() => { manager.backupTick().catch(() => {}); }, 5 * 60 * 1000).unref();
  setTimeout(checkAppUpdate, 5000);
  setInterval(checkAppUpdate, 6 * 60 * 60 * 1000).unref();
  app.on('activate', showWindow);
});
