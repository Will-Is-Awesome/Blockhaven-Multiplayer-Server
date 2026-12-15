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
    ['    Stop Busy', 'stop:c', true],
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

const { problemNotice, installing, failedModsLine } = require('../src/main/shell');

test('nobody is asked when the computer itself is shutting down or the person is logging off', () => {
  assert.strictEqual(quitQuestion(2, { sessionEnding: true }), null);
  assert.ok(quitQuestion(2, { sessionEnding: false }));
});

test('a server that is starting can be stopped from the tray', () => {
  const m = trayModel([{ id: 'c', name: 'Busy', state: 'starting', online: 0, max: 10 }]);
  assert.deepStrictEqual(m.filter((i) => i.action && i.action.startsWith('stop')).map((i) => [i.label, i.action]), [['    Stop Busy', 'stop:c']]);
});

test('a problem with no window to show it in becomes a notice that names the server', () => {
  const servers = [{ id: 'a', name: 'Saturday Crew' }];
  assert.deepStrictEqual(problemNotice(servers, { id: 'a', message: 'Port 47474 is in use.' }),
    { title: 'Saturday Crew did not start', body: 'Port 47474 is in use.' });
  assert.deepStrictEqual(problemNotice(servers, { id: 'gone', message: 'x' }), { title: 'A server did not start', body: 'x' });
});

test('an update that does not install leaves the app able to quit and to ask again', () => {
  const seen = [];
  let later = null;
  const wait = (fn, ms) => { later = [fn, ms]; return { unref() {} }; };
  assert.throws(() => installing({ install: () => { throw new Error('No update is ready to install'); }, setQuitting: (v) => seen.push(v), wait }), /No update is ready/);
  assert.deepStrictEqual(seen, [true, false]);
  assert.strictEqual(later, null);
  seen.length = 0;
  installing({ install: () => {}, setQuitting: (v) => seen.push(v), wait });
  assert.deepStrictEqual(seen, [true]);
  assert.strictEqual(later[1], 30000);
  later[0]();
  assert.deepStrictEqual(seen, [true, false]);
});

test('mods a server could not load are said by name with the reason', () => {
  assert.strictEqual(failedModsLine([]), null);
  assert.strictEqual(failedModsLine([{ id: 'brassworks', name: 'Brassworks', error: 'made for mod API 1.4' }]),
    '1 mod could not be loaded and is not running: Brassworks (made for mod API 1.4).');
  assert.strictEqual(failedModsLine([{ id: 'a', name: 'A', error: 'x' }, { id: 'b', error: 'y' }]),
    '2 mods could not be loaded and are not running: A (x); b (y).');
});
