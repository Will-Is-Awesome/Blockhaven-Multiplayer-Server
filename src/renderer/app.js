'use strict';
// The window. It keeps no truth of its own: everything shown comes from the main process
// (window.bhs, see preload.js) and is asked again when the main process says something changed.

// ---------- Small helpers ----------
const $ = (id) => document.getElementById(id);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'readOnly') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
async function call(method, ...args) {
  const r = await window.bhs[method](...args);
  if (r.ok) return r.value;
  throw Object.assign(new Error(r.error.message), r.error);
}
function toast(text, kind = '') {
  const el = h('div', { class: `toast ${kind}`, text });
  $('toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 9000 : 4500);
}
/** Run something the person asked for; a failure is said in its own words. */
async function act(fn, done) {
  try {
    const r = await fn();
    if (done) toast(typeof done === 'function' ? done(r) : done);
    return r;
  } catch (err) { toast(err.message, 'error'); return undefined; }
}
function confirmBox({ title, body = '', lines = null, yes = 'OK', danger = false }) {
  return new Promise((resolve) => {
    const dlg = $('dlg-confirm');
    $('confirm-title').textContent = title;
    $('confirm-body').replaceChildren(body, lines && lines.length ? h('ul', {}, lines.map((l) => h('li', { text: l }))) : '');
    const ok = $('confirm-yes'), no = $('confirm-no');
    ok.textContent = yes;
    ok.className = `btn ${danger ? 'danger' : 'primary'}`;
    const end = (v) => { ok.onclick = no.onclick = dlg.oncancel = null; dlg.close(); resolve(v); };
    ok.onclick = () => end(true);
    no.onclick = () => end(false);
    dlg.oncancel = () => end(false);
    dlg.showModal();
  });
}
/** Ask for one short piece of text; resolves to it, or null when cancelled. */
function askBox({ title, label, value = '', yes = 'OK' }) {
  return new Promise((resolve) => {
    const dlg = $('dlg-ask'), input = $('ask-input');
    $('ask-title').textContent = title;
    $('ask-label').textContent = label;
    $('ask-yes').textContent = yes;
    input.value = value;
    const end = (v) => { $('ask-form').onsubmit = $('ask-no').onclick = dlg.oncancel = null; dlg.close(); resolve(v); };
    $('ask-form').onsubmit = (e) => { e.preventDefault(); end(input.value.trim() || null); };
    $('ask-no').onclick = () => end(null);
    dlg.oncancel = () => end(null);
    dlg.showModal();
    input.select();
  });
}
const STATE = { running: 'Running', starting: 'Starting…', stopping: 'Stopping…', stopped: 'Stopped', crashed: 'Stopped after a problem' };
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
const size = (n) => (n === null || n === undefined ? '' : n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- What the window knows ----------
const S = { info: null, servers: [], sel: null, tab: 'overview', status: null, progress: null, invite: null, consoleLines: new Map() };
const current = () => S.servers.find((s) => s.id === S.sel) || null;

// ---------- The list ----------
function renderList() {
  $('server-list').replaceChildren(...S.servers.map((s) => h('button', { class: `server-item ${s.id === S.sel ? 'active' : ''}`, onclick: () => select(s.id) },
    h('span', { class: `dot ${s.state}` }),
    h('span', { class: 'min0' }, h('div', { class: 'n', text: s.name }),
      h('div', { class: 's', text: s.state === 'running' ? `${s.online} of ${s.max} online` : STATE[s.state] || s.state })))));
  $('empty').classList.toggle('hidden', S.servers.length > 0);
  $('server').classList.toggle('hidden', !current());
}

function renderHead() {
  const s = current();
  if (!s) return;
  $('s-name').textContent = s.name;
  const mods = s.mods === null ? '' : ` · ${plural(s.mods, 'mod')}`;
  $('s-sub').textContent = `Blockhaven ${s.versionId || s.version}${mods} · ${s.state === 'running' ? `${s.online} of ${s.max} online · ` : ''}port ${s.port}`;
  const pill = $('s-state');
  pill.textContent = STATE[s.state] || s.state;
  pill.className = `pill ${s.state}`;
  const idle = s.state === 'stopped' || s.state === 'crashed';
  $('s-start').classList.toggle('hidden', !idle);
  $('s-start').disabled = !!s.work;
  $('s-stop').classList.toggle('hidden', s.state !== 'running' && s.state !== 'starting');
  $('s-restart').classList.toggle('hidden', s.state !== 'running');
  const err = $('s-error');
  err.classList.toggle('hidden', !(s.state === 'crashed' && s.lastError));
  err.textContent = s.lastError ? `The server stopped: ${s.lastError}` : '';
  const p = $('s-progress');
  const say = s.work || (s.state === 'starting' && S.progress) || null;
  p.classList.toggle('hidden', !say);
  if (say) p.textContent = say;
}

async function select(id) {
  S.sel = id;
  S.status = null;
  S.invite = null;
  renderList();
  renderHead();
  await loadStatus();
  renderTab();
}
async function loadStatus() {
  if (!S.sel) return;
  const id = S.sel;
  try { const st = await call('status', id); if (id === S.sel) S.status = st; } catch { /* the server went away */ }
}
function setTab(tab) {
  S.tab = tab;
  for (const b of $('tabs').children) b.classList.toggle('active', b.dataset.tab === tab);
  renderTab();
}

// ---------- Tabs ----------
const TABS = {};
function renderTab() {
  const s = current(), st = S.status;
  const body = $('tab-body');
  if (!s || !st) { body.replaceChildren(); return; }
  const out = TABS[S.tab](s, st);
  Promise.resolve(out).then((nodes) => { if (current() === s || current()?.id === s.id) body.replaceChildren(...[nodes].flat().filter(Boolean)); });
}
const needsRunning = (s) => (s.state === 'running' ? null : 'Start the server first.');
const card = (title, ...kids) => h('div', { class: 'card' }, title ? h('h3', { text: title }) : null, ...kids);

function wayLines(st) {
  const list = st.ways?.list || [], port = st.port;
  const wifi = list.filter((a) => a.kind === 'wifi'), ts = list.filter((a) => a.kind === 'tailscale');
  const out = [];
  if (wifi.length) for (const a of wifi) out.push({ kind: 'Home wifi', addr: `${a.label}:${port}`, ok: true, why: 'Friends on the same wifi see this server by itself in their launcher.' });
  else out.push({ kind: 'Home wifi', ok: false, why: 'This computer is not on a home network.' });
  if (ts.length) for (const a of ts) out.push({ kind: 'Tailscale', addr: `${a.label}:${port}`, ok: true });
  else out.push({ kind: 'Tailscale', ok: false, why: 'Tailscale is not running on this computer. Friends in your tailnet could join through it.' });
  const net = st.ways?.internet || { state: 'off' };
  if (net.state === 'open') out.push({ kind: 'Internet', addr: net.external ? `${net.external}:${port}` : '', ok: true, why: net.external ? null : 'The router opened the port, but did not say its public address.' });
  else if (net.state === 'checking') out.push({ kind: 'Internet', ok: null, why: 'Asking the router to let friends in…' });
  else out.push({ kind: 'Internet', ok: false, fix: true, why: st.settings.upnp ? 'The router did not open the port. Friends outside your home can join only if the router lets them in.' : 'Opening the port automatically is turned off (Settings).' });
  return out;
}

TABS.overview = (s, st) => {
  if (!st.running) {
    return [card('This server is not running',
      h('p', { class: 'muted', text: st.world.made ? 'Start it and your friends can join. Everything is as you left it.' : 'Start it to make its world. The game version is downloaded the first time.' }),
      st.lastLog && st.lastLog.length && s.state === 'crashed' ? h('div', { class: 'console', text: st.lastLog.join('\n') }) : null)];
  }
  const ways = card('Ways in', ...wayLines(st).map((w) => h('div', { class: 'row' },
    h('span', { class: `mark ${w.ok ? 'ok' : w.ok === null ? 'wait' : 'no'}`, text: w.ok ? '✓' : w.ok === null ? '…' : '✗' }),
    h('span', { class: 'k', text: w.kind }),
    h('span', { class: 'v' }, w.addr ? h('code', { text: w.addr }) : null, w.addr && w.why ? ' ' : null, w.why ? h('span', { class: 'muted', text: w.why }) : null,
      w.fix ? h('div', { class: 'small muted', text: `How to fix: in your router's settings, forward port ${st.port} (TCP) to this computer, or use Tailscale, which needs no router changes.` }) : null),
    w.addr ? h('button', { class: 'btn small', text: 'Copy', onclick: () => act(() => call('copy', w.addr), 'Copied.') }) : null)),
  h('p', { class: 'muted small', text: 'An invite holds every address that works, so friends only need the invite.' }));

  const nameIn = h('input', { placeholder: 'Friend\'s name (optional)', maxlength: 24 });
  const box = h('div', {});
  const showInvite = () => {
    box.replaceChildren(...(S.invite ? [
      h('textarea', { class: 'invite', readOnly: true, value: S.invite }),
      h('div', { class: 'inline' }, h('button', { class: 'btn primary small', text: 'Copy invite', onclick: () => act(() => call('copy', S.invite), 'Invite copied. Send it to your friend.') }),
        h('span', { class: 'muted small', text: `Works once, for ${plural(st.settings.inviteDays, 'day')}. They paste it into their launcher's Servers page.` })),
    ] : []));
  };
  showInvite();
  const invite = card('Invite a friend',
    h('div', { class: 'inline' }, nameIn, h('button', { class: 'btn primary', text: 'Make an invite', onclick: async () => {
      const text = await act(() => call('invite', s.id, { name: nameIn.value.trim() || null }));
      if (text) { S.invite = text; showInvite(); }
    } })), box);

  const online = card(`Playing now (${st.online.length} of ${st.settings.maxPlayers})`,
    st.online.length ? st.online.map((p) => h('div', { class: 'row' }, h('span', { class: 'v', text: p.name }), h('span', { class: 'tag', text: p.mode }))) : h('p', { class: 'muted', text: 'Nobody yet.' }));
  return [s.failedModsNote ? h('div', { class: 'banner error', text: s.failedModsNote }) : null, ways, h('div', { class: 'grid2' }, invite, online)];
};

TABS.players = (s, st) => {
  const off = needsRunning(s);
  const run = (text, said) => act(async () => { const lines = await call('command', s.id, text); await loadStatus(); renderTab(); return lines; }, (lines) => said || (lines && lines.join('\n')) || 'Done.');
  const people = [...st.players].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  const rows = people.map((p) => {
    const isHost = p.id === 'host';
    const mode = st.online.find((o) => o.id === p.id)?.mode;
    return h('div', { class: 'row' },
      h('span', { class: `dot ${p.online ? 'running' : ''}` }),
      h('span', { class: 'v' }, h('b', { text: p.name }), ' ', p.admin ? h('span', { class: 'tag on', text: 'admin' }) : null, ' ', mode ? h('span', { class: 'tag', text: mode }) : null,
        h('div', { class: 'small muted', text: p.online ? 'Playing now' : `Last here ${when(p.last)}` })),
      isHost ? h('span', { class: 'muted small', text: 'The host of the world this came from' }) : h('span', { class: 'acts' },
        h('button', { class: 'btn small', disabled: !!off, text: p.admin ? 'Remove admin' : 'Make admin', onclick: () => run(`${p.admin ? 'unadmin' : 'admin'} ${p.name}`) }),
        p.online ? h('button', { class: 'btn small', disabled: !!off, text: mode === 'creative' ? 'Set survival' : 'Set creative', onclick: () => run(`mode ${p.name} ${mode === 'creative' ? 'survival' : 'creative'}`) }) : null,
        h('button', { class: 'btn small', disabled: !!off, text: 'Rename', onclick: async () => {
          const name = await askBox({ title: `Rename ${p.name}`, label: 'New name', value: p.name, yes: 'Rename' });
          if (name && name !== p.name) run(`rename ${p.name} ${name}`);
        } }),
        p.online ? h('button', { class: 'btn small', disabled: !!off, text: 'Kick', onclick: () => run(`kick ${p.name}`) }) : null,
        h('button', { class: 'btn small danger', disabled: !!off, text: 'Remove', onclick: async () => {
          if (await confirmBox({ title: `Remove ${p.name}?`, body: 'They can no longer join this server. Their things stay in the world, and a new invite lets them back in.', yes: 'Remove', danger: true })) run(`remove ${p.name}`);
        } })));
  });
  const waiting = st.invites.filter((i) => !i.used && !(i.expires && Date.now() > i.expires));
  return [
    off ? h('div', { class: 'banner', text: 'Start the server to change who may play. The list below is from its last run.' }) : null,
    card(`Everyone who has joined (${people.length})`, rows.length ? rows : h('p', { class: 'muted', text: 'Nobody has joined yet. Make an invite on the Overview tab.' })),
    card(`Invites waiting (${waiting.length})`,
      waiting.length ? waiting.map((i) => h('div', { class: 'row' },
        h('span', { class: 'v' }, h('b', { text: i.name || 'For anyone' }), h('div', { class: 'small muted', text: i.expires ? `Until ${when(i.expires)}` : 'Does not run out' })),
        i.name ? h('button', { class: 'btn small', disabled: !!off, text: 'Revoke', onclick: () => run(`revoke ${i.name}`) }) : null)) : h('p', { class: 'muted', text: 'No invites are waiting.' }),
      waiting.length ? h('div', { class: 'inline' }, h('button', { class: 'btn small danger', disabled: !!off, text: 'Revoke all', onclick: () => run('revoke all') })) : null),
  ];
};

TABS.world = async (s, st) => {
  const stopped = s.state === 'stopped' || s.state === 'crashed';
  const w = st.world;
  const [opts, backups] = await Promise.all([call('options', s.id), call('backups', s.id)]);
  const again = async () => { await loadStatus(); renderTab(); };
  const facts = card('The world',
    h('div', { class: 'row' }, h('span', { class: 'k', text: 'Seed' }), h('span', { class: 'v', text: w.seed === null || w.seed === undefined ? 'Random, chosen at the first start' : String(w.seed) })),
    h('div', { class: 'row' }, h('span', { class: 'k', text: 'Type' }), h('span', { class: 'v', text: String(w.type).replace(/_/g, ' ') })),
    w.difficulty ? h('div', { class: 'row' }, h('span', { class: 'k', text: 'Difficulty' }), h('span', { class: 'v', text: w.difficulty })) : null,
    st.running ? h('div', { class: 'row' }, h('span', { class: 'k', text: 'Saved' }), h('span', { class: 'v', text: when(st.saved) }),
      h('button', { class: 'btn small', text: 'Save now', onclick: () => act(() => call('save', s.id).then(again), 'Saved.') })) : null,
    w.made === false ? h('p', { class: 'muted', text: 'The world is made when the server first starts.' }) : null);

  const bringIn = async (kind) => {
    if (w.made !== false && !await confirmBox({ title: 'Replace this server\'s world?', body: 'The world it has now becomes a backup first, so you can go back. Its settings and who may join stay.', yes: 'Bring the world in' })) return;
    const r = await act(() => call('importWorld', s.id, kind));
    if (!r) return;
    toast(`"${r.name}" is now this server's world.${r.kept ? ' The old world is in Backups.' : ''}`);
    if (r.fromOldFile) await confirmBox({ title: 'A note about mods', body: 'This was a world file from Block Haven 2.5. What mods kept outside the world file (machines\' contents, waystones) is not in it. To keep that, open the world once in the 2.6 game first, then bring in the folder it makes.', yes: 'Understood' });
    again();
  };
  const who = h('select', {}, h('option', { value: '', text: 'the host' }), st.players.filter((p) => p.id !== 'host').map((p) => h('option', { value: p.name, text: p.name })));
  const moving = card('Bring a world in or take it out',
    h('div', { class: 'row' }, h('span', { class: 'v' }, h('b', { text: 'Bring in a single-player world' }), h('div', { class: 'small muted', text: stopped ? 'A world folder from game 2.6, or a world file from 2.5.' : 'Stop the server first.' })),
      h('span', { class: 'acts' }, h('button', { class: 'btn small', disabled: !stopped, text: 'Choose a folder…', onclick: () => bringIn('folder') }), h('button', { class: 'btn small', disabled: !stopped, text: 'Choose a 2.5 file…', onclick: () => bringIn('file') }))),
    h('div', { class: 'row' }, h('span', { class: 'v' }, h('b', { text: 'Take the world out for single-player' }), h('div', { class: 'small muted' }, 'A copy is made; the server keeps its world. It is played with the things of ', who)),
      h('button', { class: 'btn small', disabled: w.made === false, text: 'Choose where…', onclick: async () => {
        const r = await act(() => call('exportWorld', s.id, who.value || null));
        if (r) toast(`A single-player copy is in ${r.folder}`);
      } })));

  const every = h('input', { type: 'number', min: 0, max: 168, value: opts.backup.everyHours });
  const keep = h('input', { type: 'number', min: 1, max: 50, value: opts.backup.keep });
  const saveSchedule = () => act(() => call('setOptions', s.id, { backup: { everyHours: Number(every.value) || 0, keep: Number(keep.value) || 5 } }));
  every.onchange = keep.onchange = saveSchedule;
  const WHY = { auto: 'automatic', 'before-restore': 'kept before a restore', 'before-import': 'kept before a world was brought in' };
  const list = backups.map((b) => h('div', { class: 'row' },
    h('span', { class: 'v' }, h('b', { text: when(b.at) }), ' ', h('span', { class: 'tag', text: WHY[b.reason] || 'made by hand' }), ' ', h('span', { class: 'muted small', text: size(b.bytes) })),
    h('span', { class: 'acts' },
      h('button', { class: 'btn small', disabled: !stopped, title: stopped ? '' : 'Stop the server first', text: 'Restore', onclick: async () => {
        if (!await confirmBox({ title: `Go back to the world of ${when(b.at)}?`, body: 'The world as it is now is kept as a backup first. Who may join and the settings stay as they are.', yes: 'Restore' })) return;
        await act(() => call('restoreBackup', s.id, b.name), 'The world is restored.');
        again();
      } }),
      h('button', { class: 'btn small danger', text: 'Delete', onclick: async () => {
        if (!await confirmBox({ title: 'Delete this backup?', body: `The copy of ${when(b.at)} is erased for good.`, yes: 'Delete', danger: true })) return;
        await act(() => call('removeBackup', s.id, b.name));
        again();
      } }))));
  const bk = card('Backups',
    h('div', { class: 'inline' }, 'Make one every', every, 'hours while it runs (0 for never), and keep the newest', keep, 'automatic ones.'),
    h('div', { class: 'inline' }, h('button', { class: 'btn', disabled: w.made === false, text: 'Back up now', onclick: async () => { await act(() => call('backup', s.id), 'Backup made.'); again(); } }),
      h('button', { class: 'btn', text: 'Open the backups folder', onclick: () => act(() => call('openFolder', 'backups', s.id)) })),
    list.length ? list : h('p', { class: 'muted', text: 'No backups yet.' }));
  return [facts, moving, bk];
};

TABS.mods = async (s, st) => {
  let m, cat = null, catError = null;
  try { m = await call('mods', s.id); } catch (err) { return [h('div', { class: 'banner error', text: err.message })]; }
  try { cat = await call('browse', s.id, {}); } catch (err) { catError = err.message; }
  const again = () => renderTab();
  const running = s.state === 'running';
  const packIds = new Set(m.modpack ? m.modpack.mods.map((x) => x.id) : []);
  const rows = m.mods.map((mod) => h('div', { class: 'row' },
    h('span', { class: 'v' }, h('b', { text: mod.manifest?.name || mod.file }), ' ', h('span', { class: 'muted small', text: mod.manifest?.version || '' }), ' ',
      mod.manifest && packIds.has(mod.manifest.id) ? h('span', { class: 'tag', text: m.modpack.name }) : null, ' ',
      mod.enabled ? null : h('span', { class: 'tag warn', text: 'turned off' }),
      mod.errors?.length ? h('div', { class: 'small muted', text: mod.errors.join(' ') }) : null),
    h('span', { class: 'acts' },
      h('button', { class: 'btn small', text: mod.enabled ? 'Turn off' : 'Turn on', onclick: () => act(() => call('setModEnabled', s.id, mod.file, !mod.enabled)).then(again) }),
      h('button', { class: 'btn small danger', text: 'Remove', onclick: () => act(() => call('removeMod', s.id, mod.file, mod.enabled)).then(again) }))));
  const installed = card(`Mods on this server (${m.mods.length})`,
    m.modsSupported ? null : h('p', { class: 'muted', text: 'This game version does not run mods.' }),
    m.modpack ? h('div', { class: 'inline' }, h('span', {}, 'Pack: ', h('b', { text: `${m.modpack.name} ${m.modpack.version}` })),
      h('button', { class: 'btn small danger', text: 'Remove the pack', onclick: async () => {
        if (await confirmBox({ title: `Remove ${m.modpack.name}?`, body: 'Its mods are taken off this server. The world keeps what they put in it, shown as missing blocks until the pack is back.', yes: 'Remove', danger: true })) act(() => call('removePack', s.id)).then(again);
      } })) : null,
    rows.length ? rows : h('p', { class: 'muted', text: 'No mods. Friends join with the plain game.' }),
    m.issues?.length ? h('div', { class: 'banner warn' }, m.issues.map((i) => h('div', { text: typeof i === 'string' ? i : i.message || JSON.stringify(i) }))) : null,
    h('div', { class: 'inline' }, h('button', { class: 'btn', text: 'Add mod files…', onclick: async () => {
      const r = await act(() => call('addModFiles', s.id));
      if (!r) return;
      if (r.added.length) toast(`Added ${r.added.join(', ')}.`);
      if (r.failed.length) toast(r.failed.join('\n'), 'error');
      again();
    } }), h('button', { class: 'btn', text: 'Open the mods folder', onclick: () => act(() => call('openFolder', 'mods', s.id)) })));

  const browse = cat ? card('Add from the catalog',
    cat.modpacks.map((p) => {
      const here = m.modpack && m.modpack.id === p.id;
      return h('div', { class: 'row' },
        h('span', { class: 'v' }, h('b', { text: p.name }), ' ', h('span', { class: 'tag on', text: 'pack' }), ' ', h('span', { class: 'muted small', text: p.best ? `${p.best.version} · ${plural(p.best.mods, 'mod')}` : 'none for this game version' }),
          h('div', { class: 'small muted', text: p.description || '' })),
        h('button', { class: 'btn small primary', disabled: !p.best || (here && m.modpack.version === p.best.version), text: here ? (p.best && m.modpack.version !== p.best.version ? 'Update' : 'Added') : 'Add the pack', onclick: () => act(() => call('installPack', s.id, p.id), `${p.name} added.`).then(again) }));
    }),
    cat.mods.map((x) => h('div', { class: 'row' },
      h('span', { class: 'v' }, h('b', { text: x.name }), ' ', h('span', { class: 'muted small', text: x.best ? x.best.version : 'none for this game version' }), h('div', { class: 'small muted', text: x.description || '' })),
      h('button', { class: 'btn small', disabled: !x.best || (x.installed && !x.update), text: x.installed ? (x.update ? 'Update' : 'Added') : 'Add', onclick: () => act(() => call('installMod', s.id, x.id), `${x.name} added.`).then(again) }))),
    !cat.mods.length && !cat.modpacks.length ? h('p', { class: 'muted', text: 'The catalog has nothing yet.' }) : null)
    : card('Add from the catalog', h('p', { class: 'muted', text: `The catalog could not be reached${catError ? `: ${catError}` : '.'}` }));

  const clientMods = h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: st.settings.allowClientMods, onchange: (e) => act(() => call('setSettings', s.id, { allowClientMods: e.target.checked }).then(loadStatus)) }),
    'Allow screen-only mods ', h('span', { class: 'muted small', text: '(players may add mods that only change their own screen, like a minimap)' }));
  return [
    s.failedModsNote ? h('div', { class: 'banner error', text: s.failedModsNote }) : null,
    h('div', { class: `banner ${running ? 'warn' : ''}`, text: running ? 'Changes to mods take effect when the server restarts.' : 'Friends get exactly these mods from their launcher when they join.' }),
    installed, card(null, clientMods), browse,
  ];
};

TABS.settings = async (s, st) => {
  const info = S.info.settingsInfo;
  const running = s.state === 'running', stopped = s.state === 'stopped' || s.state === 'crashed';
  const values = st.settings;
  const [opts, vers] = await Promise.all([call('options', s.id), call('versions', { refresh: false }).catch(() => ({ versions: [] }))]);
  const change = async (key, value, el) => {
    const r = await act(() => call('setSettings', s.id, { [key]: value }));
    if (!r) { await loadStatus(); renderTab(); return; }
    await loadStatus();
    if (r.restart && r.restart.length) toast('Restart the server for this to take effect.');
    if (el) el.classList.add('saved');
  };
  const control = (d) => {
    const v = values[d.key];
    if (d.type === 'bool') return h('input', { type: 'checkbox', checked: v, onchange: (e) => change(d.key, e.target.checked) });
    if (d.type === 'number') return h('input', { type: 'number', min: d.min, max: d.max, value: v, onchange: (e) => change(d.key, Number(e.target.value), e.target) });
    if (d.type === 'choice') return h('select', { onchange: (e) => change(d.key, e.target.value === '' ? null : e.target.value) }, d.choices.map(([c, l]) => h('option', { value: c === null ? '' : c, text: l, selected: c === v })));
    return h('input', { type: 'text', maxlength: d.max, value: v || '', onchange: (e) => change(d.key, e.target.value) });
  };
  const groups = [...new Set(info.map((d) => d.group))].filter((g) => g !== 'Mods');
  const cards = groups.map((g) => card(g, info.filter((d) => d.group === g).map((d) => h('div', { class: 'set' },
    h('div', { class: 'lbl' }, d.label, ' ', d.restart && running ? h('span', { class: 'tag warn', text: 'needs a restart' }) : null,
      h('div', { class: 'hint', text: [d.hint, d.type === 'number' ? `${d.min} to ${d.max}` : null].filter(Boolean).join(' · ') })),
    control(d)))));

  const sel = h('select', { disabled: !stopped }, vers.versions.map((v) => h('option', { value: v.id, text: `${v.id}${v.type === 'snapshot' ? ' (snapshot)' : ''}`, selected: v.id === s.versionId })));
  if (!vers.versions.some((v) => v.id === s.versionId)) sel.prepend(h('option', { value: s.versionId || s.version, text: s.versionId || s.version, selected: true }));
  const app = card('This server',
    h('div', { class: 'set' }, h('div', { class: 'lbl' }, 'Game version', h('div', { class: 'hint', text: stopped ? 'Friends need the same version; their launcher gets it for them.' : 'Stop the server to change it.' })), sel,
      h('button', { class: 'btn small', disabled: !stopped, text: 'Change', onclick: async () => {
        if (sel.value === s.versionId) return;
        const plan = await act(() => call('planVersion', s.id, sel.value));
        if (!plan) return;
        const lines = plan.lines || [];
        if (!await confirmBox({ title: `Move this server to Blockhaven ${sel.value}?`, body: lines.length ? 'Its mods change with it:' : 'Make a backup first if the world matters: a world opened in a newer version may not open in an older one.', lines, yes: 'Change version' })) return;
        await act(() => call('setVersion', s.id, sel.value, { plan }), `Now on Blockhaven ${sel.value}.`);
        await refreshList();
      } })),
    h('div', { class: 'set' }, h('div', { class: 'lbl' }, 'Start this server when the app starts'), h('input', { type: 'checkbox', checked: opts.autoStart, onchange: (e) => act(() => call('setOptions', s.id, { autoStart: e.target.checked })) })),
    h('div', { class: 'set' }, h('div', { class: 'lbl' }, 'Delete this server', h('div', { class: 'hint', text: 'Its world, mods and backups are moved to the app\'s trash folder, not erased.' })),
      h('button', { class: 'btn small danger', disabled: !stopped, text: 'Delete…', onclick: async () => {
        if (!await confirmBox({ title: `Delete ${s.name}?`, body: 'It leaves the list and nobody can join it. Its files go to the trash folder inside the app\'s data folder.', yes: 'Delete', danger: true })) return;
        await act(() => call('remove', s.id), `${s.name} was deleted.`);
        S.sel = null;
        await refreshList();
      } })),
    h('div', { class: 'inline' }, h('button', { class: 'btn small', text: 'Open this server\'s folder', onclick: () => act(() => call('openFolder', 'server', s.id)) })));
  return [...cards, app];
};

TABS.console = async (s) => {
  const lines = await call('log', s.id).catch(() => []);
  const extra = S.consoleLines.get(s.id) || [];
  const box = h('div', { class: 'console', id: 'console-box' });
  for (const l of lines) box.append(h('div', { text: l }));
  for (const [cls, l] of extra) box.append(h('div', { class: cls, text: l }));
  const input = h('input', { placeholder: s.state === 'running' ? 'Type a command (help lists them) and press Enter' : 'Start the server to type commands', disabled: s.state !== 'running' });
  const send = async () => {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    addConsole(s.id, 'me', `> ${text}`);
    try { for (const l of await call('command', s.id, text)) addConsole(s.id, '', l); } catch (err) { addConsole(s.id, '', err.message); }
  };
  input.onkeydown = (e) => { if (e.key === 'Enter') send(); };
  setTimeout(() => { box.scrollTop = box.scrollHeight; input.focus(); }, 0);
  return [box, h('div', { class: 'console-line' }, input, h('button', { class: 'btn', text: 'Send', disabled: s.state !== 'running', onclick: send }))];
};
function addConsole(id, cls, line) {
  if (cls !== 'log') {
    const arr = S.consoleLines.get(id) || [];
    arr.push([cls, line]);
    if (arr.length > 200) arr.shift();
    S.consoleLines.set(id, arr);
  }
  const box = $('console-box');
  if (!box || id !== S.sel || S.tab !== 'console') return;
  const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.append(h('div', { class: cls === 'log' ? '' : cls, text: line }));
  if (stick) box.scrollTop = box.scrollHeight;
}

// ---------- Making a server ----------
async function openNew() {
  $('new-error').classList.add('hidden');
  $('new-name').value = '';
  $('new-seed').value = '';
  $('new-type').replaceChildren(...S.info.worldTypes.map((t) => h('option', { value: t, text: t.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) })));
  $('new-version').replaceChildren(h('option', { text: 'Looking…' }));
  $('new-version-note').textContent = '';
  $('dlg-new').showModal();
  let v;
  try { v = await call('versions', {}); } catch (err) { v = { versions: [], error: err.message }; }
  $('new-version').replaceChildren(...v.versions.map((x) => h('option', { value: x.id, text: `${x.id}${x.type === 'snapshot' ? ' (snapshot)' : ''}` })));
  $('new-ok').disabled = !v.versions.length;
  $('new-version-note').textContent = v.versions.length ? '' : v.offline ? 'The list of game versions could not be reached. Check the internet connection.' : 'No game version that can run a server is out yet (it needs Blockhaven 2.6 or newer).';
}
$('new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const seedText = $('new-seed').value.trim();
  const seed = seedText === '' ? null : Number(seedText);
  const err = $('new-error');
  if (seed !== null && !Number.isSafeInteger(seed)) { err.textContent = 'A seed is a whole number.'; err.classList.remove('hidden'); return; }
  try {
    const id = await call('create', { name: $('new-name').value, version: $('new-version').value, type: $('new-type').value, seed });
    $('dlg-new').close();
    await refreshList();
    select(id);
  } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); }
});
$('new-cancel').onclick = () => $('dlg-new').close();
$('new-server').onclick = openNew;
$('first-server').onclick = openNew;

// ---------- Buttons at the top ----------
$('s-start').onclick = () => act(() => call('start', S.sel));
$('s-stop').onclick = async () => {
  const s = current();
  if (s.online > 0 && !await confirmBox({ title: `Stop ${s.name}?`, body: `${plural(s.online, 'player is', 'players are')} on it. They are told the server closed, and the world is saved first.`, yes: 'Stop', danger: true })) return;
  act(() => call('stop', s.id));
};
$('s-restart').onclick = () => act(() => call('restart', S.sel));
for (const b of $('tabs').children) b.onclick = () => setTab(b.dataset.tab);

// ---------- App settings and the app's own updates ----------
$('open-app-settings').onclick = async () => {
  S.info = await call('info');
  $('app-autostart').checked = S.info.startsWithComputer;
  $('app-updates').checked = S.info.checkUpdates;
  $('app-version').textContent = `Block Haven Server ${S.info.version}. Data folder: ${S.info.home}`;
  $('dlg-app').showModal();
};
$('app-autostart').onchange = (e) => act(() => call('setStartsWithComputer', e.target.checked));
$('app-updates').onchange = (e) => act(() => call('setCheckUpdates', e.target.checked));
$('app-folder').onclick = () => act(() => call('openFolder', 'home'));
$('app-check').onclick = () => act(() => call('checkAppUpdate')).then((st) => { if (st && st.status === 'none') toast('This is the newest version.'); });
$('app-quit').onclick = () => { $('dlg-app').close(); call('quit'); };
$('app-close').onclick = () => $('dlg-app').close();
function renderUpdate(st) {
  const box = $('update-box');
  const show = st && ['available', 'downloading', 'ready'].includes(st.status);
  box.classList.toggle('hidden', !show);
  if (!show) return;
  if (st.status === 'available') box.replaceChildren(`Version ${st.version} of this app is out.`, h('button', { class: 'btn small primary', text: st.mode === 'auto' ? 'Download' : 'Open the download page', onclick: () => act(() => call('downloadAppUpdate')) }));
  else if (st.status === 'downloading') box.replaceChildren(`Downloading version ${st.version}… ${st.percent || 0}%`);
  else box.replaceChildren(`Version ${st.version} is ready.`, h('button', { class: 'btn small primary', text: 'Restart to update', onclick: () => act(() => call('installAppUpdate')) }));
}

// ---------- Keeping up with the main process ----------
async function refreshList(list) {
  const before = current()?.state;
  S.servers = list || await call('list');
  if (!current()) S.sel = S.servers[0]?.id || null;
  renderList();
  renderHead();
  const now = current()?.state;
  if (now !== before) { await loadStatus(); renderTab(); }
}
let statusTimer = null;
window.bhs.on('changed', (list) => { refreshList(list); });
window.bhs.on('status', ({ id }) => {
  if (id !== S.sel) return;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(async () => { await loadStatus(); if (S.tab === 'overview' || S.tab === 'players') renderTab(); }, 150);
});
window.bhs.on('log', ({ id, line }) => addConsole(id, 'log', line));
window.bhs.on('progress', (p) => {
  const pct = p.total ? ` ${Math.round(100 * (p.done || p.received || 0) / p.total)}%` : '';
  S.progress = `Getting Blockhaven ${p.versionId || ''} ready…${pct}`;
  renderHead();
});
window.bhs.on('problem', ({ message }) => toast(message, 'error'));
window.bhs.on('appUpdate', renderUpdate);
window.bhs.on('quitting', () => toast('Stopping the servers…'));

(async () => {
  S.info = await call('info');
  setTab('overview');
  await refreshList();
  if (S.sel) await select(S.sel);
  renderUpdate(await call('appUpdateState').catch(() => null));
})();
