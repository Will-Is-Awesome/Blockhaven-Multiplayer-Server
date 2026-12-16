# Block Haven Server

The app that runs Block Haven servers for you and your friends. It works on your own computer, a
friend's, or a spare computer left on as a server.

- **Make a server**: give it a name, pick the game version, and start it. The game version is
  downloaded for you. Run several at once if you like.
- **Invite friends**: make an invite and send it. They paste it into their launcher. Friends on the
  same wifi see the server by itself; others get in through Tailscale, or through your router.
- **Mods**: add the Haven Unbound pack or single mods. Friends' launchers get exactly the same ones.
- **Look after the world**: bring in a single-player world, take it back out, back it up on a
  schedule, and go back to an earlier backup.
- **Options**: max players, PvP, keep inventory, difficulty, spawn protection, and more.
- Close the window and the servers keep running: the app waits by the clock. It can start with the
  computer, and start your servers with it.

Servers need Block Haven 2.6 or newer.

## For developers

```bash
npm install
npm test          # node --test test/*.test.js
npm start         # the app (Electron)
npm run start -- --dev   # data in .dev-home/ instead of the real folder
```

See `CLAUDE.md` for the layout and the pitfalls.
