'use strict';
// Runs the game's world tool (src/server/worldtool.mjs of an installed version), which brings a
// single-player world into a server's shape and takes a server's world back out. It prints one
// line of JSON: { ok: true, name, seed, players, ... } or { ok: false, error }.
const { execFile } = require('child_process');

/** Run the tool at `entry` with `args`; resolves with what it printed. Inside the app the program is Electron, run as plain Node. */
function runWorldTool(entry, args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [entry, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 1 << 20, windowsHide: true }, (err, stdout) => {
      const line = String(stdout || '').trim().split('\n').pop();
      try {
        const r = JSON.parse(line);
        if (r && typeof r === 'object') return resolve(r);
      } catch { /* not the tool's line */ }
      resolve({ ok: false, error: `The world tool did not answer${err ? `: ${err.message}` : '.'}` });
    });
  });
}

module.exports = { runWorldTool };
