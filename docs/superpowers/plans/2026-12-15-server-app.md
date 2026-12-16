# The Blockhaven Server app (multiplayer step 5B) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A desktop app that makes, runs and steers Blockhaven servers on a home computer: pick a game version and mods, start and stop, invites, players, world tools, backups, settings and a console.

**Architecture:** An Electron app shaped like the launcher (`src/core` plain Node and tested, `src/main` Electron, `src/renderer` the window). It depends on the launcher's repository as an npm git dependency and uses its `Launcher` class, with its own data folder, for installing game versions, reading catalogs and matching mods: each server is one launcher installation (profile) whose folder also holds the world. A server runs as a child process started from the installed game version's own `src/server/main.mjs` and is steered over the control channel built in step 5A (`status`, `command`, `settings`, `save`, `invite`, pushed `players`, `log`, `ways`, `ready`, `failed`).

**Tech Stack:** Electron 45, electron-builder, electron-updater, `blockhaven-launcher` (git dependency, pinned commit), node:test, Playwright `_electron` for the window.

**Spec:** `/mnt/project-files/multiplayer/2026-12-12-multiplayer-design.md` section 9 (and "Decided after the review": Windows 11 mini PC, tray, start with Windows). Control channel: game repository `src/server/main.mjs` (`control`), settings keys: `src/server/settings.js`.

## Global Constraints

- Branch `claude/project-thread-0kpgr7` in this repository, the launcher and the game. No pull request, no release, nothing published. `package.json` version is `0.1.0`; the release workflow publishes on a merge to `main`, so say so before any merge.
- Shares the launcher's code rather than copying it: `require('blockhaven-launcher/src/core/...')`.
- Data folder: `%APPDATA%/.blockhaven-server` (Windows), `~/Library/Application Support/blockhaven-server` (macOS), `$XDG_DATA_HOME/blockhaven-server` (Linux); `BLOCKHAVEN_SERVER_HOME` overrides. It never touches the launcher's own folder.
- Everything that crosses from main to the window goes through an `{ ok, value, error }` envelope, as in the launcher.
- Plain words in the window; no code names. Original look in the launcher's style (dark, same fonts and spacing).
- A server only runs on game 2.6.0-snapshot.1 or newer; an older version is refused with the reason.
- The app never edits a world while its server runs, except through the control channel.
- No AI model names in commits, code or docs. One Electron process at a time in a cloud container.

## Review Focus

1. **A server that will not start or dies.** Port in use, a version with no server in it, a broken mod, a crash while running: the list shows "Stopped" or "Stopped by an error" with the last lines of its log and the reason in plain words; nothing hangs in "Starting".
2. **Closing the app with servers running.** The window closes to the tray and servers keep running; Quit asks, then stops each server cleanly (players told, world saved) before the app exits; a second copy of the app focuses the first instead of starting a second set of servers.
3. **Restoring or importing over a world.** Only while the server is stopped; the current world is backed up first; a failed restore leaves the old world in place.
4. **Deleting a server.** Asked twice in words (its name), only when stopped; its folder goes to the data folder's `trash/`, not erased.
5. **Settings typed wrong.** A port of "abc", 0 players, an empty name: the field says what is allowed and nothing is sent; a setting that needs a restart says so.

---

### Task 0 (launcher repository): `Launcher.prepare`

**Files:** Modify `src/core/launcher.js`; test `test/prepare.test.js`.

`async prepare(profileId, { safeMode, ignoreModErrors, matchMods, shownLines, modUpdates })` does everything `launch` does before building the launch plan (resolve and install the version, match mods, resolve mods and write the mods manifest, ensure the runtime) and returns `{ profile, versionId, versionJson, versionDir, gameDir, runtimeDir, modsManifest, recordVersion, modsUpdated, modsUpdateError }`; `launch` calls it and behaves exactly as before (all existing tests pass unchanged). `recordLaunched(gameDir, versionId)` records the launched version (what `launch` does on spawn).

- [ ] Failing test: `prepare` on a dev-repo installation with a mod returns a mods manifest path that exists and starts nothing (`runningGames()` empty). Implement, `npm test`, commit `prepare: everything before starting the game, for the Server app`.

### Task 1: the project and the data folder

**Files:** Create `package.json`, `.gitignore`, `src/core/paths.js`, `src/core/store.js` (servers.json), `test/paths.test.js`, `test/servers.test.js`, `CLAUDE.md`, `README.md`.

**Interfaces — Produces:**
- `createPaths(home?) -> { home, servers: <home>/servers.json, launcherHome: <home>/game, trash: <home>/trash, backupsDir(id), worldDir(gameDir) = <gameDir>/world }`.
- `ServerStore(paths)`: `list()`, `get(id)`, `set(id, patch)`, `remove(id)`; an entry is `{ id (the launcher profile id), autoStart: false, backup: { everyHours: 0, keep: 5 }, newWorld: { seed: null, type: 'standard' } | null, lastStarted: null }`. Clean on read: unknown keys dropped, `everyHours` 0–168, `keep` 1–50.

- [ ] Failing tests for the paths per platform, the env override, and the store's cleaning. Implement, `npm test`, commit.

### Task 2: running one server (`src/core/runner.js`)

**Interfaces — Produces:** `class Runner extends EventEmitter` with `constructor({ fork, stopWaitMs = 8000, startWaitMs = 60000 })`, `fork(modulePath, args) -> { send(msg), on('message'|'exit'), kill() }`.
- `start({ entry, args }) -> Promise<{ port, fingerprint, ways }>`; rejects with the server's `failed` reason, or its last log line, or "The server did not start in time."
- `ask(msg, timeoutMs = 10000) -> Promise<answer>`: adds an `id`, resolves with the answer of that id, rejects on `{ type: 'error' }` (its `error`), on exit ("The server stopped.") and on timeout.
- `stop(reason)`, `state`: `'stopped' | 'starting' | 'running' | 'stopping' | 'crashed'`, `log` (last 500 lines), `lastError`.
- Events: `state`, `log` (line), `players` (the server's people changed), `ways`.

- [ ] Failing tests with a fake child (an EventEmitter): ready resolves start; `failed` rejects with its text; exit before ready rejects with the last log line; an answer is matched by id; `error` rejects; exit while running without stop gives `crashed` and `lastError`; stop sends `{ type: 'stop' }` and kills after `stopWaitMs`. Implement, commit.

### Task 3: the manager (`src/core/manager.js`) and a real server in a test

**Interfaces — Produces:** `class ServerManager extends EventEmitter({ home, fork, appVersion, now })` with `launcher` (the launcher's `Launcher` on `paths.launcherHome`), and:
- `list() -> [{ id, name, version, versionId, state, port, online, max, autoStart, lastError }]`
- `create({ name, version = 'latest-release', seed = null, type = 'standard' }) -> id`; `rename(id, name)`; `remove(id)` (stopped only; folder to `trash/<id>-<stamp>`); `setVersion(id, version, { plan })` (stopped only; mod match as the launcher's `updateProfileVersion`).
- `start(id)`: `launcher.prepare`, refuse a game older than 2.6.0-snapshot.1 ("Blockhaven <v> cannot run a server. Pick 2.6 or newer."), find the entry (`serverEntry(versionJson, versionDir)`: runtime mode `<versionDir>/<app>/src/server/main.mjs`; a dev version `<versionDir>/src/server/main.mjs`; a full package the `app.asar` under its `resources`), args `--world <gameDir>/world --game-version <id> [--mods <manifest>] [--seed N] [--type T]` (seed and type only while the folder has no world), then `runner.start`. `stop(id, reason)`, `restart(id)`, `stopAll()`.
- `status(id)`: the running server's status, or when stopped `{ settings, players, invites }` read from its `server.json` (no keys).
- `command(id, text)`, `invite(id, { name, days })`, `save(id)`.
- `settings(id)` and `setSettings(id, patch)`: running → control; stopped → merged into `server.json`'s `settings`. The server's name in the list is `settings.name` (kept in step with the installation's name).
- Events: `changed` (list), `log` ({ id, line }), `status` ({ id }).

- [ ] Failing integration test (skipped unless a game checkout with `src/server/main.mjs` is beside this repository): pack the game checkout (`src`, `desktop/launch-args.js`, `package.json`, `node_modules/ws`) as version `2.6.0-snapshot.1` into a temporary version list with the launcher's `tools/pack-version.js`, point the manager's launcher at it, then: create a flat world server on port 0... (the port setting is written first), start, status shows the name and 0 players, an invite text starts with the game's invite prefix, `setSettings({ pvp: true })` answers with `changed: ['pvp']`, `command('list')`, stop → state `stopped`, `server.json` holds `pvp: true`; started again it keeps its fingerprint. A second test: a game version `2.5.3` is refused with the words above.
- [ ] Implement with `fork` = `child_process.fork` in tests. `npm test`, commit.

### Task 4: world tools and backups (`src/core/worlds.js`, `src/core/backups.js`)

- `importWorld(id, from)` and `exportWorld(id, to, { player })` run the installed version's `src/server/worldtool.mjs` through `fork` (its one JSON line arrives as stdout; under Node IPC tests capture stdout) — stopped only for import; import first moves an existing world to a backup; the answer's `fromOldFile` is passed on so the window can warn.
- Backups: `backups.create(id, { reason })` copies `<gameDir>/world` to `<home>/backups/<id>/<YYYY-MM-DD_HH-mm-ss>[-reason]/` (running: `save` first); `list(id)`, `restore(id, name)` (stopped only: current world is backed up as `-before-restore`, then replaced; on failure the old world is put back), `prune(id)` keeps the newest `keep` automatic ones (never `-before-restore` younger than 7 days); `tick()` makes one for each running server whose last is older than `everyHours`.

- [ ] Failing tests on temporary folders with a fake clock, including a restore that fails halfway (the copy throws) leaving the old world. Implement, commit.

### Task 5: the Electron shell (`src/main/main.js`, `preload.js`, `tray.js`)

- Single instance; `--hidden` starts with no window; the window closes to the tray while any server runs (first time, a notice says so); tray menu: Open, each server with Start/Stop, Quit. Quit with servers running asks "Stop N servers and quit?", then `stopAll()`.
- "Start with this computer" (`app.setLoginItemSettings({ openAtLogin, args: ['--hidden'] })`; on Linux an autostart `.desktop` file) and per-server "Start when the app starts".
- `fork` = `utilityProcess.fork(file, args, { serviceName, stdio: 'pipe' })` wrapped to the Runner's shape; stdout/stderr lines go to the server's log.
- IPC methods mirror the manager; events `changed`, `log`, `status`, `progress`, `appUpdate`. Self-update with the launcher's `SelfUpdate` (`repo: 'Will-Is-Awesome/Blockhaven-Multiplayer-Server'`).
- `.github/workflows/release.yml` as the launcher's (build on merge to `main` when the version has no release).

- [ ] No unit tests for Electron glue beyond `test/shell.test.js` for the pure helpers (tray menu model from a server list; quit decision). Checked by driving the app in Task 6.

### Task 6: the window (`src/renderer/index.html`, `app.js`, `styles.css`)

Left: the servers and "+ New server" (name, game version from the launcher's list with snapshots shown, world: new with seed and type, or import). Right, for the selected server: name, state, Start/Stop/Restart, "Game <v> · <n> mods · <online>/<max> online", and tabs:
- **Overview:** ways in (home wifi, Tailscale, internet with ✓/✗ and "How to fix" for a closed port), Make an invite (name optional; the text with Copy), who is online.
- **Players:** everyone who has joined (online first), waiting invites with Revoke, per player: Make admin / Remove admin, Game mode, Rename, Kick, Remove (asks). Actions need the server running and say so when it is not.
- **World:** seed and type, Save now, Import a single-player world (file or folder), Export (choose who plays it), Backups (every N hours, keep M, list with Restore, Back up now).
- **Mods:** the installed mods and pack, Add the Haven Unbound pack, Browse the catalog, Add mod files, remove; "Allow screen-only mods"; a note that changes take effect when the server restarts.
- **Settings:** every setting of design section 9 with its limits; "needs a restart" shown where true; Start when the app starts; game version (change runs the launcher's mod match and shows what changes).
- **Console:** the log (follows the end) and a line to type commands.

- [ ] Drive it with Playwright `_electron` under `xvfb-run` against the packed game version of Task 3 (`test/window.electron.mjs`, run by hand): make a server, start it, see "Running", make an invite, change max players, type `list` in the console, stop it. Look at screenshots of every tab at 1100×720 and fix what is cramped, cut off or unclear.
- [ ] `CLAUDE.md`, `README.md`, the game repository's `docs/handoff.md`. Final whole-branch review by a fresh reviewer, one fix pass, push.
