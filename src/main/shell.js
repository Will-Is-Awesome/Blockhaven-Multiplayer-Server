'use strict';
// The parts of the app's shell that need no Electron, so they can be tested: what the tray menu
// says, what closing and quitting do, the Linux autostart file, and a utility process in the
// shape the Runner wants.
const APP_NAME = 'Block Haven Server';

const STATE_WORDS = { starting: 'starting…', stopping: 'stopping…', stopped: 'stopped', crashed: 'stopped after a problem' };

/** The tray menu for these servers (manager.list()): [{ label, action?, enabled? } | { type: 'separator' }]. */
function trayModel(servers) {
  const items = [{ label: `Open ${APP_NAME}`, action: 'open' }, { type: 'separator' }];
  for (const s of servers) {
    const running = s.state === 'running';
    items.push({ label: `${s.name}: ${running ? `running, ${s.online} of ${s.max} online` : STATE_WORDS[s.state] || s.state}`, enabled: false });
    if (running || s.state === 'starting') items.push({ label: `    Stop ${s.name}`, action: `stop:${s.id}` });
    else if (s.state === 'stopped' || s.state === 'crashed') items.push({ label: `    Start ${s.name}`, action: `start:${s.id}` });
  }
  if (servers.length) items.push({ type: 'separator' });
  items.push({ label: 'Quit', action: 'quit' });
  return items;
}

/**
 * What to ask before quitting with `running` servers going, or null to just quit. Nothing is asked
 * while the computer shuts down or the person logs off: a question would hold that up.
 */
function quitQuestion(running, { sessionEnding = false } = {}) {
  if (!(running > 0) || sessionEnding) return null;
  return {
    message: `Stop ${running} server${running === 1 ? '' : 's'} and quit?`,
    detail: 'Everyone playing is told the server closed, and the worlds are saved first.',
    buttons: ['Stop and quit', 'Keep running'],
  };
}

/**
 * What closing the window does: 'hide' (servers keep running, the app waits in the tray), 'quit'
 * (nothing is running), 'close' (the app is already quitting), or 'ask' (servers are running and
 * this desktop has no tray to wait in, so closing would stop them).
 */
function closeAction({ running, quitting, tray }) {
  if (quitting) return 'close';
  if (!(running > 0)) return 'quit';
  return tray ? 'hide' : 'ask';
}

/** The file that starts the app, hidden, when someone logs in on Linux (~/.config/autostart/). */
function autostartEntry(exe) {
  return `[Desktop Entry]\nType=Application\nName=${APP_NAME}\nExec="${String(exe).replace(/(["\\`$])/g, '\\$1')}" --hidden\nX-GNOME-Autostart-enabled=true\n`;
}

/**
 * An Electron utility process as the Runner's { send, on, kill }. The server says its log lines as
 * messages, so its ordinary output is not read again; what it prints as errors (a stack trace when
 * it dies) arrives as { type: 'printed', text } lines, the last one even without a line end.
 */
function forkShape(proc) {
  const handlers = { message: [], exit: [] };
  const emit = (ev, v) => { for (const cb of handlers[ev]) cb(v); };
  let rest = '';
  const printed = (text) => { if (text.trim()) emit('message', { type: 'printed', text }); };
  proc.on('message', (m) => emit('message', m));
  proc.on('exit', (code) => { printed(rest); rest = ''; emit('exit', code); });
  if (proc.stdout) proc.stdout.on('data', () => {}); // drained, so the process never waits on it
  if (proc.stderr) {
    proc.stderr.on('data', (chunk) => {
      const lines = (rest + String(chunk)).split(/\r?\n/);
      rest = lines.pop();
      for (const text of lines) printed(text);
    });
  }
  return {
    send: (m) => proc.postMessage(m),
    on: (ev, cb) => { if (handlers[ev]) handlers[ev].push(cb); },
    kill: () => proc.kill(),
  };
}

/** What a notification says about a server that could not start, when no window is there to say it. */
function problemNotice(servers, { id, message }) {
  const s = servers.find((x) => x.id === id);
  return { title: `${s ? s.name : 'A server'} did not start`, body: String(message) };
}

/**
 * Restart into a downloaded update. The app counts as quitting only while that is under way: if
 * the update will not install, or the app is still here after `ms`, closing and quitting work as before.
 */
function installing({ install, setQuitting, wait = setTimeout, ms = 30000 }) {
  setQuitting(true);
  try { install(); } catch (err) { setQuitting(false); throw err; }
  const t = wait(() => setQuitting(false), ms);
  if (t && t.unref) t.unref();
}

/** One line about the mods a running server could not load ([{ id, name, error }]), or null. */
function failedModsLine(failed) {
  if (!failed || !failed.length) return null;
  const one = failed.length === 1;
  return `${failed.length} mod${one ? '' : 's'} could not be loaded and ${one ? 'is' : 'are'} not running: ${failed.map((m) => `${m.name || m.id} (${m.error})`).join('; ')}.`;
}

module.exports = { problemNotice, installing, failedModsLine, APP_NAME, trayModel, quitQuestion, closeAction, autostartEntry, forkShape };
