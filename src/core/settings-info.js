'use strict';
// A server's settings as the app shows and checks them. The game's server cleans whatever it is
// sent (src/server/settings.js in the game); this table is for the window: labels, limits to tell
// the person about before anything is sent, and which settings wait for a restart. Keep it in step
// with the game's DEFAULTS.
const SETTINGS = [
  { key: 'name', label: 'Server name', type: 'text', max: 40, def: null, group: 'Server' },
  { key: 'welcome', label: 'Welcome message', type: 'text', max: 200, def: '', group: 'Server', hint: 'Shown to each player when they join.' },
  { key: 'maxPlayers', label: 'Max players', type: 'number', min: 1, max: 50, def: 10, group: 'Server' },
  { key: 'inviteDays', label: 'Invites last (days)', type: 'number', min: 1, max: 365, def: 7, group: 'Server' },
  { key: 'port', label: 'Port', type: 'number', min: 1024, max: 65535, def: 47474, group: 'Network', restart: true },
  { key: 'upnp', label: 'Open the port on the router automatically', type: 'bool', def: true, group: 'Network', restart: true },
  { key: 'announce', label: 'Show on the home wifi', type: 'bool', def: true, group: 'Network', restart: true },
  { key: 'difficulty', label: 'Difficulty', type: 'choice', choices: [[null, 'As the world has it'], ['peaceful', 'Peaceful'], ['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']], def: null, group: 'Game' },
  { key: 'defaultMode', label: 'Game mode for new players', type: 'choice', choices: [[null, 'As the world has it'], ['survival', 'Survival'], ['creative', 'Creative']], def: null, group: 'Game' },
  { key: 'pvp', label: 'Players can hurt each other (PvP)', type: 'bool', def: false, group: 'Game' },
  { key: 'keepInventory', label: 'Keep inventory on death', type: 'bool', def: false, group: 'Game' },
  { key: 'mobSpawning', label: 'Creatures appear', type: 'bool', def: true, group: 'Game' },
  { key: 'dayCycle', label: 'Day and night pass', type: 'bool', def: true, group: 'Game' },
  { key: 'weatherCycle', label: 'Weather changes', type: 'bool', def: true, group: 'Game' },
  { key: 'spawnProtection', label: 'Spawn protection (blocks, 0 for none)', type: 'number', min: 0, max: 64, def: 0, group: 'Game', hint: 'Only admins build this near the spawn.' },
  { key: 'viewDistance', label: 'How far players see (chunks)', type: 'number', min: 2, max: 12, def: 8, group: 'Performance' },
  { key: 'saveEvery', label: 'Save every (seconds)', type: 'number', min: 10, max: 3600, def: 30, group: 'Performance' },
  { key: 'allowClientMods', label: 'Allow screen-only mods', type: 'bool', def: false, group: 'Mods', hint: 'Players may add mods that only change their own screen, like a minimap.' },
];
const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));
const DEFAULTS = Object.freeze(Object.fromEntries(SETTINGS.map((s) => [s.key, s.def])));
const RESTART_KEYS = SETTINGS.filter((s) => s.restart).map((s) => s.key);

/**
 * Check a patch of settings before it is sent or written. Returns the patch with texts trimmed, or
 * throws an Error that says what is allowed, in the setting's own words.
 */
function checkSettings(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Settings are missing.');
  const out = {};
  for (const [key, v] of Object.entries(patch)) {
    const s = BY_KEY.get(key);
    if (!s) throw new Error(`${key} is not a setting.`);
    const label = s.label.replace(/ \(.*\)$/, '');
    if (s.type === 'number') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < s.min || v > s.max) throw new Error(`${label} must be a whole number from ${s.min} to ${s.max}.`);
      out[key] = v;
    } else if (s.type === 'bool') {
      if (typeof v !== 'boolean') throw new Error(`${label} is on or off.`);
      out[key] = v;
    } else if (s.type === 'choice') {
      if (!s.choices.some(([c]) => c === v)) throw new Error(`${label} must be one of: ${s.choices.map(([, l]) => l).join(', ')}.`);
      out[key] = v;
    } else {
      if (v !== null && typeof v !== 'string') throw new Error(`${label} is text.`);
      const text = (v || '').trim();
      if (text.length > s.max) throw new Error(`${label} can be at most ${s.max} characters.`);
      if (key === 'name' && !text) throw new Error('The server needs a name.');
      out[key] = text;
    }
  }
  return out;
}

module.exports = { SETTINGS, DEFAULTS, RESTART_KEYS, checkSettings };
