// Drives the real app (run by hand; `npm test` does not run it):
//   xvfb-run -a node test/window.electron.mjs [folder for screenshots]
// BHS_APP=<a packaged build's program> and BHS_MANIFEST=<version_manifest.json> drive a packaged build.
// Needs a game checkout (2.6) beside this repository, Playwright, and an Electron binary
// (ELECTRON=<path>; default this repository's, else the game checkout's).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { _electron } = require('playwright');
const { gameRepo, GAME, hasGame, freePort } = require('./helpers.js');
const { Launcher } = require('blockhaven-launcher/src/core/launcher');
if (!hasGame) { console.log('SKIP: needs a game checkout beside this repository'); process.exit(0); }

const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'bh-server-shots-'));
fs.mkdirSync(shots, { recursive: true });
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-server-home-'));
// The app reads game versions through the launcher's settings: point them at the packed checkout.
// BHS_MANIFEST: another version list (e.g. one holding a packaged game) in place of the checkout.
new Launcher({ home: path.join(home, 'game') }).settings.update({ manifestUrl: process.env.BHS_MANIFEST || gameRepo(), contentSources: [], showSnapshots: true });

const candidates = [process.env.ELECTRON, path.join(root, 'node_modules/electron/dist/electron'), path.join(GAME, 'node_modules/electron/dist/electron')].filter(Boolean);
const executablePath = candidates.find((p) => fs.existsSync(p));
let passed = 0, failed = 0;
const check = (name, ok, extra = '') => { console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`); ok ? passed++ : failed++; };

// BHS_APP: a packaged build's program to drive in place of this checkout.
const app = await _electron.launch({ executablePath: process.env.BHS_APP || executablePath, args: process.env.BHS_APP ? ['--no-sandbox'] : [root, '--no-sandbox'], env: { ...process.env, BLOCKHAVEN_SERVER_HOME: home, XDG_CONFIG_HOME: path.join(home, 'config') } });
const errors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewportSize({ width: 1100, height: 720 }).catch(() => {});
  const shot = (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });
  const tab = async (name) => { await page.click(`#tabs [data-tab="${name}"]`); await page.waitForTimeout(400); };

  await page.waitForSelector('#first-server', { state: 'visible' });
  check('with no servers the window offers to make the first', true);
  await shot('01-empty');

  await page.click('#first-server');
  await page.waitForFunction(() => document.querySelector('#new-version option')?.value === '2.6.0-snapshot.1');
  check('only game versions that can run a server are offered', await page.$$eval('#new-version option', (o) => o.map((x) => x.value).join()) === '2.6.0-snapshot.1');
  await page.fill('#new-name', 'Saturday Crew');
  await page.selectOption('#new-type', 'flat');
  await page.fill('#new-seed', '42');
  await shot('02-new-server');
  await page.click('#new-ok');
  await page.waitForFunction(() => document.querySelector('#s-name')?.textContent === 'Saturday Crew');
  check('the new server is in the list, stopped', (await page.textContent('#s-state')) === 'Stopped');
  await shot('03-stopped-overview');

  // Quiet for a test machine: its own port, no router, no wifi announcements.
  await tab('settings');
  const port = await freePort();
  const setNumber = async (label, value) => { const el = page.locator('.set', { hasText: new RegExp(`^${label}`) }).locator('input'); await el.fill(String(value)); await el.dispatchEvent('change'); await page.waitForTimeout(300); };
  await setNumber('Port', port);
  for (const label of ['Open the port on the router automatically', 'Show on the home wifi']) { await page.locator('.set', { hasText: label }).locator('input').uncheck(); await page.waitForTimeout(300); }
  await shot('04-settings-stopped');

  await page.click('#s-start');
  await page.waitForFunction(() => document.querySelector('#s-state')?.textContent === 'Running', null, { timeout: 90000 });
  check('Start runs the server', true, await page.textContent('#s-sub'));
  await tab('overview');
  await page.waitForSelector('text=Ways in');
  await shot('05-running-overview');
  await page.fill('.card input[placeholder^="Friend"]', 'Sam');
  await page.click('text=Make an invite');
  await page.waitForSelector('textarea.invite');
  check('an invite is made and shown', /^bh-invite/.test(await page.inputValue('textarea.invite')));
  await shot('06-invite');

  await tab('players');
  check('the waiting invite is listed with its name', await page.locator('.card', { hasText: 'Invites waiting (1)' }).locator('text=Sam').count() === 1);
  await shot('07-players');

  await tab('settings');
  await setNumber('Max players', 4);
  await page.waitForFunction(() => /of 4 online/.test(document.querySelector('#s-sub')?.textContent || ''));
  check('max players changes on the running server', true, await page.textContent('#s-sub'));
  check('settings that wait for a restart say so while it runs', await page.locator('.set', { hasText: /^Port/ }).locator('.tag.warn').count() === 1);
  await shot('08-settings-running');

  await tab('console');
  await page.fill('.console-line input', 'list');
  await page.keyboard.press('Enter');
  await page.waitForSelector('text=0 of 4 playing.');
  check('a command typed in the console is answered', true);
  await shot('09-console');

  await tab('world');
  await page.waitForSelector('text=Back up now');
  await page.click('text=Back up now');
  await page.waitForSelector('text=made by hand');
  check('Back up now makes a backup that is listed', true);
  await shot('10-world');

  await tab('mods');
  await page.waitForSelector('text=Mods on this server');
  await shot('11-mods');

  await page.click('#open-app-settings');
  await page.waitForSelector('#dlg-app[open]');
  await shot('12-app-settings');
  await page.check('#app-autostart');
  await page.waitForTimeout(300);
  if (process.platform === 'linux') check('"start with this computer" writes the autostart file', fs.existsSync(path.join(home, 'config', 'autostart', 'blockhaven-server.desktop')));
  await page.uncheck('#app-autostart');
  await page.click('#app-close');

  // Closing the window while a server runs hides it; the server keeps running.
  const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await page.waitForTimeout(500);
  check('closing the window with a server running only hides it', JSON.stringify(await visible()) === '[false]');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());

  await page.click('#s-stop');
  await page.waitForFunction(() => document.querySelector('#s-state')?.textContent === 'Stopped', null, { timeout: 20000 });
  check('Stop stops the server', true);
  await tab('overview');
  await shot('13-stopped-again');
  check('the page reported no errors', errors.length === 0, errors.join(' | '));
} catch (err) {
  check(`the run finished (${err.message.split('\n')[0]})`, false, errors.join(' | '));
  try { await (await app.firstWindow()).screenshot({ path: path.join(shots, 'failure.png') }); } catch { /* no window */ }
} finally {
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
  await app.close().catch(() => {});
}
console.log(`${passed} passed, ${failed} failed; screenshots in ${shots}`);
process.exit(failed ? 1 : 0);
