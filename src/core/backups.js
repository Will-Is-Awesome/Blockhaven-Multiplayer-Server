'use strict';
// Copies of a server's world: <home>/backups/<server id>/<name>/ is the world folder as it was,
// and <name>.json beside it says when and why it was made. A name is the time it was made
// (2026-12-15_18-04-05), then why when the app made it by itself: -auto (the schedule),
// -before-restore and -before-import (what was there before the app replaced the world).
const fs = require('fs');
const path = require('path');

const DAY = 24 * 3600e3;
const SAFETY_DAYS = 7; // a -before-... copy is kept at least this long
const REASON = /^[a-z][a-z-]{0,23}$/;
const NAME = /^(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)(?:_\d+)?(?:-([a-z][a-z-]*))?$/;

const two = (n) => String(n).padStart(2, '0');
/** A time as a folder name, in the computer's own time: 2026-12-15_18-04-05. */
function stampOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
}

function sizeOf(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += sizeOf(p);
    else if (e.isFile()) n += fs.statSync(p).size;
  }
  return n;
}
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

class Backups {
  /** copy(from, to): copies a folder (tests make it fail). */
  constructor({ paths, now = () => Date.now(), copy = (from, to) => fs.cpSync(from, to, { recursive: true }) }) {
    this.paths = paths;
    this.now = now;
    this.copy = copy;
  }

  dir(id) { return this.paths.backupsDir(id); }

  /** A server's backups, newest first: [{ name, at, reason, bytes }]. reason null: made by hand. */
  list(id) {
    let names;
    try { names = fs.readdirSync(this.dir(id), { withFileTypes: true }); } catch { return []; }
    const out = [];
    for (const e of names) {
      const m = e.isDirectory() && NAME.exec(e.name);
      if (!m) continue;
      const meta = readJson(path.join(this.dir(id), `${e.name}.json`)) || {};
      const at = Number.isFinite(meta.at) ? meta.at : new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
      out.push({ name: e.name, at, reason: m[7] || null, bytes: Number.isFinite(meta.bytes) ? meta.bytes : null });
    }
    return out.sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1));
  }

  /** A name nothing has yet, for a backup made now. */
  freeName(id, reason) {
    const stamp = stampOf(this.now()), tail = reason ? `-${reason}` : '';
    for (let n = 1; ; n++) {
      const name = `${stamp}${n > 1 ? `_${n}` : ''}${tail}`;
      if (!fs.existsSync(path.join(this.dir(id), name))) return name;
    }
  }

  note(id, name, bytes) {
    fs.writeFileSync(path.join(this.dir(id), `${name}.json`), JSON.stringify({ at: this.now(), bytes }));
  }

  /** Copy the world at worldDir. A copy that fails leaves nothing behind. */
  create(id, worldDir, { reason = null } = {}) {
    if (reason !== null && !REASON.test(String(reason))) throw new Error('A backup\'s reason is a short word.');
    if (!fs.existsSync(path.join(worldDir, 'world.json'))) throw new Error('This server has no world to back up yet. Start it once first.');
    fs.mkdirSync(this.dir(id), { recursive: true });
    const name = this.freeName(id, reason);
    const dest = path.join(this.dir(id), name), part = `${dest}.partial`;
    rm(part);
    let bytes;
    try {
      this.copy(worldDir, part);
      bytes = sizeOf(part);
      fs.renameSync(part, dest);
    } catch (err) {
      rm(part);
      throw new Error(`The backup could not be made: ${err.message}`, { cause: err });
    }
    this.note(id, name, bytes);
    return { name, at: this.now(), reason, bytes };
  }

  has(id, name) { return typeof name === 'string' && this.list(id).some((b) => b.name === name); }

  /**
   * Put a backup back as the world at worldDir (the server must be stopped; the caller checks).
   * What was there becomes a -before-restore backup. The server's own file (who may join, its
   * settings and key) stays as it is now. A failure leaves the world as it was.
   * Returns { restored, kept } (kept: the name of the safety copy, or null when there was no world).
   */
  restore(id, worldDir, name) {
    if (!this.has(id, name)) throw new Error('That backup is not in the list any more.');
    const tmp = `${worldDir}.restoring`;
    rm(tmp);
    try {
      fs.mkdirSync(path.dirname(worldDir), { recursive: true });
      this.copy(path.join(this.dir(id), name), tmp);
      const own = path.join(worldDir, 'server.json');
      if (fs.existsSync(own)) fs.copyFileSync(own, path.join(tmp, 'server.json'));
    } catch (err) {
      rm(tmp);
      throw new Error(`That backup could not be restored: ${err.message}`, { cause: err });
    }
    let kept = null;
    try {
      kept = this.setAside(id, worldDir, 'before-restore');
      fs.renameSync(tmp, worldDir);
    } catch (err) {
      if (kept && !fs.existsSync(worldDir)) this.putBack(id, worldDir, kept);
      rm(tmp);
      throw new Error(`That backup could not be restored: ${err.message}`, { cause: err });
    }
    return { restored: name, kept };
  }

  /** Move the world at worldDir into the backups under `reason` (nothing is copied). Returns its name, or null when there is none. */
  setAside(id, worldDir, reason) {
    if (!fs.existsSync(worldDir)) return null;
    fs.mkdirSync(this.dir(id), { recursive: true });
    const name = this.freeName(id, reason);
    const bytes = sizeOf(worldDir);
    fs.renameSync(worldDir, path.join(this.dir(id), name));
    this.note(id, name, bytes);
    return name;
  }

  /** Undo setAside: move that backup back as the world at worldDir. */
  putBack(id, worldDir, name) {
    fs.renameSync(path.join(this.dir(id), name), worldDir);
    rm(path.join(this.dir(id), `${name}.json`));
  }

  remove(id, name) {
    if (!this.has(id, name)) throw new Error('That backup is not in the list any more.');
    rm(path.join(this.dir(id), name));
    rm(path.join(this.dir(id), `${name}.json`));
  }

  /**
   * Delete what the schedule no longer needs: automatic backups beyond the newest `keep`, and
   * -before-... copies older than a week. A backup made by hand is never deleted. Returns the names.
   */
  prune(id, keep) {
    const gone = [];
    let autos = 0;
    for (const b of this.list(id)) {
      const drop = b.reason === 'auto' ? ++autos > keep : b.reason?.startsWith('before-') ? this.now() - b.at > SAFETY_DAYS * DAY : false;
      if (drop) { this.remove(id, b.name); gone.push(b.name); }
    }
    return gone;
  }

  /** Whether the schedule (a backup every `everyHours`, 0: none) asks for one now. */
  due(id, everyHours) {
    if (!(everyHours > 0)) return false;
    const [newest] = this.list(id);
    return !newest || this.now() - newest.at > everyHours * 3600e3;
  }
}

module.exports = { Backups, stampOf, SAFETY_DAYS };
