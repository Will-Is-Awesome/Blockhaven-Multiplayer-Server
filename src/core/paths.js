'use strict';
// Layout of the Server app's data folder. It is the app's own: the launcher's folder is never used.
//
//   <home>/servers.json          what the app keeps about each server (see store.js)
//   <home>/game/                 a launcher data folder (versions, runtimes, cache, profiles.json):
//                                each server is one installation there, <home>/game/instances/<id>/,
//                                holding its mods and, in world/, its world and server.json
//   <home>/backups/<id>/<name>/  copies of a server's world
//   <home>/trash/                deleted servers' folders
const os = require('os');
const path = require('path');
const { safeSegment } = require('blockhaven-launcher/src/core/paths');

function defaultHome({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (env.BLOCKHAVEN_SERVER_HOME) return path.resolve(env.BLOCKHAVEN_SERVER_HOME);
  switch (platform) {
    case 'win32': return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), '.blockhaven-server');
    case 'darwin': return path.join(home, 'Library', 'Application Support', 'blockhaven-server');
    default: return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'blockhaven-server');
  }
}

function createPaths(home = defaultHome()) {
  return {
    home,
    servers: path.join(home, 'servers.json'),
    appSettings: path.join(home, 'app.json'),
    launcherHome: path.join(home, 'game'),
    trash: path.join(home, 'trash'),
    backups: path.join(home, 'backups'),
    backupsDir: (id) => path.join(home, 'backups', safeSegment(id)),
    worldDir: (gameDir) => path.join(gameDir, 'world'),
  };
}

module.exports = { defaultHome, createPaths, safeSegment };
