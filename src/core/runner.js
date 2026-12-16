'use strict';
// One server process: started from a game version's src/server/main.mjs, and steered over the
// messages that file answers (the game repository's `control`): status, command, settings, save,
// invite. The process tells us `log`, `ready`, `ways`, `players` and, when it cannot start, `failed`.
//
// fork(entry, args) starts the process and returns { send(msg), on('message' | 'exit', cb), kill() }
// (Electron's utilityProcess in the app, child_process.fork in tests).
//
// state: 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed' (it ended without being asked;
// lastError says why, in the server's own last words).
const EventEmitter = require('events');

class Runner extends EventEmitter {
  constructor({ fork, stopWaitMs = 8000, startWaitMs = 60000, logLines = 500 }) {
    super();
    this.fork = fork;
    this.stopWaitMs = stopWaitMs;
    this.startWaitMs = startWaitMs;
    this.logLines = logLines;
    this.state = 'stopped';
    this.log = [];
    this.lastError = null;
    this.port = null;
    this.fingerprint = null;
    this.ways = null;
    this.child = null;
    this.waiting = new Map(); // id -> { resolve, reject, timer }
    this.nextId = 1;
    this.exited = null;
  }

  setState(state) {
    if (state === this.state) return;
    this.state = state;
    this.emit('state', state);
  }

  addLog(text) {
    for (const line of String(text).split(/\r?\n/)) {
      if (!line.trim()) continue;
      this.log.push(line);
      if (this.log.length > this.logLines) this.log.shift();
      this.emit('log', line);
    }
  }

  /** Start the process; resolves to { port, fingerprint, ways } once it says it is ready. */
  start({ entry, args }) {
    if (this.state !== 'stopped' && this.state !== 'crashed') return Promise.reject(new Error('This server is already running.'));
    this.lastError = null;
    this.port = null;
    this.fingerprint = null;
    this.ways = null;
    this.setState('starting');
    let child;
    try { child = this.fork(entry, args); } catch (err) {
      this.lastError = err.message;
      this.setState('crashed');
      return Promise.reject(err);
    }
    this.child = child;
    let failed = null, settle = null, asked = false;
    let said = null, printed = null; // its last own words, and the first thing it printed as an error
    const started = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    const timer = setTimeout(() => {
      if (!settle) return;
      failed = 'The server did not start in time.';
      child.kill();
    }, this.startWaitMs);
    this.exited = new Promise((resolve) => child.on('exit', (code) => {
      if (this.child !== child) { resolve(code); return; }
      clearTimeout(timer);
      this.child = null;
      for (const w of this.waiting.values()) { clearTimeout(w.timer); w.reject(new Error('The server stopped.')); }
      this.waiting.clear();
      asked = this.state === 'stopping';
      if (asked) this.setState('stopped');
      else {
        this.lastError = failed || (/stopped because of an error/.test(said || '') ? said : printed || said) || 'The server stopped.';
        this.setState('crashed');
      }
      if (settle) { settle.reject(new Error(asked ? 'The server was stopped.' : this.lastError)); settle = null; }
      resolve(code);
    }));
    child.on('message', (m) => {
      if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
      if (m.id !== undefined && this.waiting.has(m.id)) {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        clearTimeout(w.timer);
        if (m.type === 'error') w.reject(new Error(String(m.error || 'The server could not do that.')));
        else w.resolve(m);
        return;
      }
      switch (m.type) {
        case 'log': said = String(m.text).split(/\r?\n/).filter((l) => l.trim()).pop() || said; this.addLog(m.text); break;
        case 'printed': printed ??= String(m.text); this.addLog(m.text); break;
        case 'failed': failed = String(m.error || 'The server could not start.'); this.addLog(failed); break;
        case 'ways': this.ways = m.ways || null; this.emit('ways', this.ways); break;
        case 'players': this.emit('players'); break;
        case 'ready':
          clearTimeout(timer);
          this.port = m.port;
          this.fingerprint = m.fingerprint;
          this.ways = m.ways || null;
          if (this.state === 'starting') this.setState('running');
          if (settle) { settle.resolve({ port: m.port, fingerprint: m.fingerprint, ways: this.ways }); settle = null; }
          break;
        default: break;
      }
    });
    return started;
  }

  /** Ask the running server something; resolves with its answer. */
  ask(msg, timeoutMs = 10000) {
    if (!this.child || (this.state !== 'running' && this.state !== 'stopping')) return Promise.reject(new Error('This server is not running.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error('The server did not answer.')); }, timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      try { this.child.send({ ...msg, id }); } catch (err) { clearTimeout(timer); this.waiting.delete(id); reject(err); }
    });
  }

  /** Tell every player, save, and end the process (ended by force if it takes too long). */
  async stop(reason) {
    const child = this.child;
    if (!child || this.state === 'stopped' || this.state === 'crashed') return;
    if (this.state !== 'stopping') {
      this.setState('stopping');
      try { child.send({ type: 'stop', ...(reason ? { reason } : {}) }); } catch { /* it is going anyway */ }
    }
    const timer = setTimeout(() => child.kill(), this.stopWaitMs);
    await this.exited;
    clearTimeout(timer);
  }
}

module.exports = { Runner };
