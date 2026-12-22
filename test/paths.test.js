'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { defaultHome, createPaths } = require('../src/core/paths');

test('the data folder is the app\'s own, per platform, never the launcher\'s', () => {
  const home = '/home/sam';
  assert.strictEqual(defaultHome({ platform: 'linux', env: {}, home }), path.join(home, '.local', 'share', 'blockhaven-server'));
  assert.strictEqual(defaultHome({ platform: 'linux', env: { XDG_DATA_HOME: '/data' }, home }), path.join('/data', 'blockhaven-server'));
  assert.strictEqual(defaultHome({ platform: 'darwin', env: {}, home }), path.join(home, 'Library', 'Application Support', 'blockhaven-server'));
  assert.strictEqual(defaultHome({ platform: 'win32', env: { APPDATA: 'C:\\Users\\sam\\AppData\\Roaming' }, home }), path.join('C:\\Users\\sam\\AppData\\Roaming', '.blockhaven-server'));
  assert.strictEqual(defaultHome({ platform: 'linux', env: { BLOCKHAVEN_SERVER_HOME: '/srv/bh', BLOCKHAVEN_HOME: '/launcher' }, home }), path.resolve('/srv/bh'));
});

test('everything lives under the data folder', () => {
  const p = createPaths('/srv/bh');
  assert.strictEqual(p.home, '/srv/bh');
  assert.strictEqual(p.servers, path.join('/srv/bh', 'servers.json'));
  assert.strictEqual(p.launcherHome, path.join('/srv/bh', 'game'));
  assert.strictEqual(p.trash, path.join('/srv/bh', 'trash'));
  assert.strictEqual(p.backupsDir('abc'), path.join('/srv/bh', 'backups', 'abc'));
  assert.strictEqual(p.worldDir('/x/instances/abc'), path.join('/x/instances/abc', 'world'));
  assert.throws(() => p.backupsDir('../up'), /Invalid id/);
});
