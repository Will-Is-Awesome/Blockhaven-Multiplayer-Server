'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { trayModel, quitQuestion, closeAction, autostartEntry, forkShape } = require('../src/main/shell');
const EventEmitter = require('events');

test('the tray menu lists each server with the one thing to do to it', () => {
  const m = trayModel([
    { id: 'a', name: 'Saturday Crew', state: 'running', online: 2, max: 10 },
    { id: 'b', name: 'Test', state: 'stopped', online: 0, max: 10 },
    { id: 'c', name: 'Busy', state: 'starting', online: 0, max: 10 },
    { id: 'd', name: 'Broke', state: 'crashed', online: 0, max: 10 },
  ]);
  assert.deepStrictEqual(m.map((i) => [i.label ?? i.type, i.action ?? null, i.enabled ?? true]), [
    ['Open Block Haven Server', 'open', true],
    ['separator', null, true],
    ['Saturday Crew: running, 2 of 10 online', null, false],
    ['    Stop Saturday Crew', 'stop:a', true],
    ['Test: stopped', null, false],
    ['    Start Test', 'start:b', true],
    ['Busy: starting…', null, false],
    ['Broke: stopped after a problem', null, false],
    ['    Start Broke', 'start:d', true],
    ['separator', null, true],
    ['Quit', 'quit', true],
  ]);
  assert.deepStrictEqual(trayModel([]).map((i) => i.label ?? i.type), ['Open Block Haven Server', 'separator', 'Quit']);
});

test('quitting asks only when servers are running, and says how many', () => {
  assert.strictEqual(quitQuestion(0), null);
  assert.match(quitQuestion(1).message, /^Stop 1 server and quit\?$/);
  assert.match(quitQuestion(3).message, /^Stop 3 servers and quit\?$/);
  assert.deepStrictEqual(quitQuestion(2).buttons, ['Stop and quit', 'Keep running']);
});

test('closing the window hides it while a server runs or the app waits in the tray, else quits', () => {
  assert.strictEqual(closeAction({ running: 1, quitting: false, tray: true }), 'hide');
  assert.strictEqual(closeAction({ running: 0, quitting: false, tray: true }), 'quit');
  assert.strictEqual(closeAction({ running: 2, quitting: true, tray: true }), 'close');
  assert.strictEqual(closeAction({ running: 1, quitting: false, tray: false }), 'ask'); // no tray on this desktop: closing would stop the servers
});

test('the Linux autostart entry starts the app hidden, with spaces in its path kept whole', () => {
  const text = autostartEntry('/opt/Block Haven Server/blockhaven-server');
  assert.match(text, /^\[Desktop Entry\]\nType=Application\nName=Block Haven Server\n/);
  assert.match(text, /\nExec="\/opt\/Block Haven Server\/blockhaven-server" --hidden\n/);
});

test('a utility process is given the runner\'s shape; only its error output becomes lines, whole to the end', () => {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter(); proc.stderr = new EventEmitter();
  const sent = [];
  proc.postMessage = (m) => sent.push(m);
  proc.kill = () => { proc.killed = true; };
  const child = forkShape(proc);
  const got = [];
  child.on('message', (m) => got.push(m));
  child.on('exit', (code) => got.push(['exit', code]));
  child.send({ type: 'status' });
  proc.emit('message', { type: 'ready' });
  proc.stdout.emit('data', Buffer.from('Den: listening on port 1\n')); // the server also says this as a message: not twice
  proc.stderr.emit('data', Buffer.from('Error: boom\n  at x\nlast words'));
  proc.emit('exit', 1);
  child.kill();
  assert.deepStrictEqual(sent, [{ type: 'status' }]);
  assert.deepStrictEqual(got, [{ type: 'ready' }, { type: 'printed', text: 'Error: boom' }, { type: 'printed', text: '  at x' }, { type: 'printed', text: 'last words' }, ['exit', 1]]);
  assert.strictEqual(proc.killed, true);
});
