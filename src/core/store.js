'use strict';
// What the app itself keeps about each server (servers.json), beside the launcher installation of
// the same id: whether it starts with the app, its backup schedule, the world to make on its first
// start, and when it last started. Cleaned on every read: a file edited by hand cannot break the app.
const fs = require('fs');
const path = require('path');
const { safeSegment } = require('./paths');

const DEFAULT_ENTRY = Object.freeze({ autoStart: false, backup: Object.freeze({ everyHours: 0, keep: 5 }), newWorld: null, lastStarted: null });
const WORLD_TYPES = ['standard', 'large_biomes', 'towering', 'archipelago', 'flat'];

const int = (v, lo, hi, def) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.floor(v))) : def);

function clean(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const b = r.backup && typeof r.backup === 'object' ? r.backup : {};
  const w = r.newWorld && typeof r.newWorld === 'object' ? r.newWorld : null;
  return {
    autoStart: r.autoStart === true,
    backup: { everyHours: int(b.everyHours, 0, 168, 0), keep: int(b.keep, 1, 50, 5) },
    newWorld: w ? { seed: Number.isSafeInteger(w.seed) ? w.seed : null, type: WORLD_TYPES.includes(w.type) ? w.type : 'standard' } : null,
    lastStarted: typeof r.lastStarted === 'number' && Number.isFinite(r.lastStarted) ? r.lastStarted : null,
  };
}

class ServerStore {
  constructor(paths) { this.file = paths.servers; }

  read() {
    let data;
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return {}; }
    const out = {};
    for (const [id, raw] of Object.entries((data && data.servers) || {})) {
      try { safeSegment(id); } catch { continue; }
      out[id] = clean(raw);
    }
    return out;
  }

  write(all) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ servers: all }, null, 2));
    fs.renameSync(tmp, this.file);
  }

  list() { return Object.entries(this.read()).map(([id, e]) => ({ id, ...e })); }

  /** A server's record (the defaults for one never set). */
  get(id) { return { id, ...(this.read()[safeSegment(id)] || clean(null)) }; }

  /** Change some of a server's record; `backup` and `newWorld` take part of themselves. */
  set(id, patch) {
    const all = this.read();
    const cur = all[safeSegment(id)] || clean(null);
    const next = { ...cur, ...patch };
    if (patch.backup) next.backup = { ...cur.backup, ...patch.backup };
    all[id] = clean(next);
    this.write(all);
    return { id, ...all[id] };
  }

  remove(id) {
    const all = this.read();
    delete all[id];
    this.write(all);
  }
}

module.exports = { ServerStore, DEFAULT_ENTRY, WORLD_TYPES };
