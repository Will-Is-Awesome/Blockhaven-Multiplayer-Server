# Block Haven Server (the Server app)

Electron app that makes, runs and looks after Block Haven servers on this computer. The server
itself is part of the game (Minecraft-2, `src/server/main.mjs`, game 2.6 and newer): this app
installs a game version with the launcher's code and runs that file. Core logic in `src/core/`
(plain Node, tested), Electron main process in `src/main/`, the window in `src/renderer/`.

## Commands

```bash
npm test                                         # node --test test/*.test.js
xvfb-run -a node test/window.electron.mjs [dir]  # drives the real app, writes screenshots (by hand)
npm start                                        # the app; --dev keeps data in .dev-home/, --hidden opens no window
node tools/icons.mjs                             # redraw every icon file (needs Playwright)
```

- `test/manager.test.js` and `test/worlds.test.js` run a real server: they pack the game checkout
  beside this repository (`../Minecraft-2`, or `BLOCKHAVEN_GAME`, with its `npm install` done) as
  version `2.6.0-snapshot.1`, and are skipped without one.
- The window has no automated tests in `npm test`. Check window changes with
  `test/window.electron.mjs` and look at the screenshots.

## Pitfalls

- The launcher is a dependency pinned to a commit (`blockhaven-launcher` in `package.json`). Its
  `src/core` must stay free of Electron; `Launcher.prepare`, `recordLaunched`, the mods methods and
  `src/main/self-update.js` are used here. Move the pin when the launcher changes something this
  app needs.
- `src/core/settings-info.js` mirrors the game's `src/server/settings.js` (defaults, limits, which
  settings wait for a restart). A new server setting needs a row here or the window cannot show it.
- Everything that crosses from main to the window goes through the envelope in `preload.js`
  (`{ok, value, error}`): a thrown Error keeps only its message across Electron's bridge.
- The window never handles file paths: the main process opens the file pickers.
- Servers are utility processes of the app, so quitting the app stops them. Closing the window
  only hides it while a server runs (`closeAction` in `src/main/shell.js`).
- One Electron or browser process at a time in a cloud container.

## Layout

- `src/core/manager.js`: `ServerManager`, the facade the window calls. Each server is one launcher
  installation in the app's own data folder (`<home>/game`, never the launcher's folder); its world
  and `server.json` are in `<installation>/world`. `runner.js`: one server process and the messages
  it answers (the game's `control`). `store.js`: what the app keeps per server (`servers.json`).
  `backups.js`: copies of a world. `worlds.js`: runs the game's world tool. `paths.js`: the layout
  of the data folder.
- `src/main/main.js`: window, tray, start with the computer, the app's own updates, IPC.
  `shell.js`: the parts of that with no Electron in them (tested).
- `docs/superpowers/plans`: the plan this was built from. The design is in the game repository's
  multiplayer design (section 9, the Server app).

## Publishing

Merging a change to `version` in `package.json` into `main` releases the app: the Release workflow
builds Windows, macOS and Linux and creates release `v<version>`. Installed copies update
themselves from it. The first merge to `main` releases 0.1.0. Don't bump the version unless asked.

## The whole project

This repository is one of six. The shared picture (how they fit, where things stand, what is
parked, decisions made and why) is in the game repository: [docs/handoff.md](https://github.com/Will-Is-Awesome/Minecraft-2/blob/main/docs/handoff.md).
Read it when a task touches more than this repository.

## Working with the owner

- Open a pull request only when asked. Never create releases or tags by hand unless asked.
- Don't watch or subscribe to pull requests; the owner reports problems.
- Merging to `main` can publish to players (see "Publishing" above). Say so before asking for a merge.
- When you settle something the owner didn't decide, list it in your final message as a ruling,
  with what it costs if wrong, and list what you did not verify.
- All art, names and content are original. Never recreate a specific existing game's content.
- No AI model names in commits, code or docs.

## Keep this file current

This file and `docs/handoff.md` in the game repository are how the next session learns the
project. In the same pull request as your work, update this file when commands, layout, publishing
steps or pitfalls here change, and update the handoff's "Where things stand", "Parked" and
"Decisions" sections when a version ships, something is parked or picked up, or a decision is made.
Keep both short: state facts that will still be true next month, link to docs for detail, and
delete what stopped being true.
