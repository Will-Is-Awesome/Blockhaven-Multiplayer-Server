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
    if (running) items.push({ label: `    Stop ${s.name}`, action: `stop:${s.id}` });
    else if (s.state === 'stopped' || s.state === 'crashed') items.push({ label: `    Start ${s.name}`, action: `start:${s.id}` });
  }
  if (servers.length) items.push({ type: 'separator' });
  items.push({ label: 'Quit', action: 'quit' });
  return items;
}

/** What to ask before quitting with `running` servers going, or null to just quit. */
function quitQuestion(running) {
  if (!(running > 0)) return null;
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

/** An Electron utility process as the Runner's { send, on, kill }; what it prints arrives as log messages. */
function forkShape(proc) {
  const handlers = { message: [], exit: [] };
  const emit = (ev, v) => { for (const cb of handlers[ev]) cb(v); };
  proc.on('message', (m) => emit('message', m));
  proc.on('exit', (code) => emit('exit', code));
  for (const stream of [proc.stdout, proc.stderr]) {
    if (!stream) continue;
    let rest = '';
    stream.on('data', (chunk) => {
      const lines = (rest + String(chunk)).split(/\r?\n/);
      rest = lines.pop();
      for (const text of lines) if (text.trim()) emit('message', { type: 'log', text });
    });
  }
  return {
    send: (m) => proc.postMessage(m),
    on: (ev, cb) => { if (handlers[ev]) handlers[ev].push(cb); },
    kill: () => proc.kill(),
  };
}

module.exports = { APP_NAME, trayModel, quitQuestion, closeAction, autostartEntry, forkShape };
