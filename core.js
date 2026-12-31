import {
  canGenerate, minActiveUnits, needsScores, parseRules, validateRules, defaultRules, hasScore, TAG_RE,
} from './algo.js';

export const STORE_KEY = 'rallyup-v7';
export const BACKUP_KEY = 'rallyup-v7-damaged';
export const SAVE_VERSION = 1;

export const MODES = {
  rotating: { name: 'Doubles', desc: 'Two players per side, teams picked each round' },
  fixed: { name: 'Fixed sides', desc: 'One player or pair per side, same sides every round' },
};

export function emptyState() {
  return { version: SAVE_VERSION, mode: 'rotating', courts: 2, players: [], paused: [], rules: defaultRules('rotating'), rounds: [] };
}

export const clampCourts = (v, fallback = 2) => {
  const n = v === '' || v == null ? NaN : Number(v);
  return Math.min(10, Math.max(1, Math.round(Number.isFinite(n) ? n : fallback)));
};

const cleanName = s => String(s || '').trim().replace(/\s+/g, ' ');
const normName = s => cleanName(s).toLowerCase();
const cleanTag = t => (typeof t === 'string' && TAG_RE.test(t) ? t.toLowerCase() : null);
export const unit = s => (s.mode === 'fixed' ? 'side' : 'player');
export const plural = n => (n === 1 ? '' : 's');
export const entryText = p => [p.name, ...Object.entries(p.keys || {}).map(([k, v]) => `${k}=${v}`)].join(' ');
export const playersText = players => players.map(entryText).join('\n');

export function parseEntryLine(line) {
  const s = cleanName(line);
  if (!s) return { error: 'Enter a name' };
  const tokens = s.split(' ');
  const raw = [];
  while (tokens.length && tokens[tokens.length - 1].includes('=')) raw.unshift(tokens.pop());
  const name = tokens.join(' ').trim();
  if (!name) return { error: 'Enter a name' };
  if (name.includes('=')) return { error: 'Attributes must be trailing key=value words' };
  const keys = {};
  for (const token of raw) {
    const eq = token.indexOf('=');
    const k = cleanTag(token.slice(0, eq)), v = cleanTag(token.slice(eq + 1));
    if (!k || !v) return { error: `Invalid attribute ${token}` };
    if (Object.hasOwn(keys, k)) return { error: `Duplicate key ${k}` };
    keys[k] = v;
  }
  return { name, keys };
}

export function parseEntryLines(text) {
  const entries = [];
  const errors = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    if (!cleanName(line)) return;
    const parsed = parseEntryLine(line);
    if (parsed.error) errors.push(`Line ${i + 1}: ${parsed.error}`);
    else entries.push(parsed);
  });
  return { entries, errors };
}

// --- persisted schema ---

function readPlayers(raw) {
  let damaged = false;
  const players = [], seen = new Set(), seenIds = new Set();
  if (raw != null && !Array.isArray(raw)) damaged = true;
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!p || typeof p.id !== 'string' || !/^[\w-]+$/.test(p.id) || typeof p.name !== 'string') { damaged = true; continue; }
    if (seenIds.has(p.id)) { damaged = true; continue; }
    const name = cleanName(p.name);
    if (!name || name.includes('=') || seen.has(normName(name))) { damaged = true; continue; }
    const keys = {};
    if (p.keys != null) {
      if (typeof p.keys !== 'object' || Array.isArray(p.keys)) damaged = true;
      else {
        for (const [rawKey, rawVal] of Object.entries(p.keys)) {
          const key = cleanTag(rawKey), val = cleanTag(rawVal);
          if (!key || !val || Object.hasOwn(keys, key)) { damaged = true; continue; }
          keys[key] = val;
        }
      }
    }
    seen.add(normName(name));
    seenIds.add(p.id);
    players.push({ id: p.id, name, keys });
  }
  return { players, damaged };
}

function readPaused(raw, ids) {
  let damaged = false;
  if (raw != null && !Array.isArray(raw)) damaged = true;
  const list = Array.isArray(raw) ? raw : [];
  const paused = [...new Set(list.filter(id => ids.has(id)))];
  if (paused.length !== list.length) damaged = true;
  return { paused, damaged };
}

function readRounds(raw, ids, sideSize) {
  let damaged = false;
  if (raw != null && !Array.isArray(raw)) damaged = true;
  const validScore = v => v == null || v === '' || hasScore(v);
  const copyMatch = m => {
    const out = { a: [...m.a], b: [...m.b] };
    if (hasScore(m.sa)) out.sa = Number(m.sa);
    if (hasScore(m.sb)) out.sb = Number(m.sb);
    return out;
  };
  const validMatch = m => m && Array.isArray(m.a) && Array.isArray(m.b) &&
    m.a.length === sideSize && m.b.length === sideSize &&
    [...m.a, ...m.b].every(id => ids.has(id)) && validScore(m.sa) && validScore(m.sb);
  const validRound = r => {
    if (!r || !Array.isArray(r.matches) || !Array.isArray(r.bench)) return false;
    if (!r.matches.every(validMatch) || !r.bench.every(id => ids.has(id))) return false;
    const used = [...r.bench, ...r.matches.flatMap(m => [...m.a, ...m.b])];
    return new Set(used).size === used.length;
  };
  const rounds = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!validRound(r)) { damaged = true; continue; }
    if (typeof r.rules !== 'string') damaged = true;
    let keys;
    if (r.keys != null) {
      if (typeof r.keys !== 'object' || Array.isArray(r.keys)) damaged = true;
      else {
        keys = {};
        for (const [id, obj] of Object.entries(r.keys)) {
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { damaged = true; continue; }
          if (!ids.has(id)) continue; // removed player: stale snapshot entry
          const clean = {};
          for (const [rawKey, rawVal] of Object.entries(obj)) {
            const key = cleanTag(rawKey), val = cleanTag(rawVal);
            if (!key || !val) { damaged = true; continue; }
            clean[key] = val;
          }
          keys[id] = clean;
        }
      }
    }
    const out = { matches: r.matches.map(copyMatch), bench: [...r.bench] };
    if (typeof r.rules === 'string') out.rules = r.rules;
    if (keys) out.keys = keys;
    rounds.push(out);
  }
  return { rounds, damaged };
}

// Migrations take a plain parsed object and return it upgraded to SAVE_VERSION.
// v0 (unversioned) stored derived per-round charges/violations; drops them.
const MIGRATIONS = [
  saved => {
    if (Array.isArray(saved.rounds)) {
      saved = { ...saved, rounds: saved.rounds.map(r => {
        if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
        const { charges, violations, ...rest } = r;
        return rest;
      }) };
    }
    return saved;
  },
];

export function parseState(raw) {
  const damagedState = () => ({ ...emptyState(), damaged: true });
  if (raw == null || raw === '') return emptyState();
  let saved;
  try { saved = JSON.parse(raw); } catch { return damagedState(); }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return damagedState();
  let damaged = false;
  const version = saved.version ?? 0;
  if (!Number.isInteger(version) || version < 0 || version > SAVE_VERSION) return damagedState();
  for (let v = version; v < SAVE_VERSION; v++) saved = MIGRATIONS[v](saved);

  const s = emptyState();
  const validMode = Object.hasOwn(MODES, saved.mode);
  if (validMode) s.mode = saved.mode;
  else if (saved.mode != null) damaged = true;
  s.courts = clampCourts(saved.courts);
  if (saved.rules != null && typeof saved.rules !== 'string') damaged = true;
  s.rules = typeof saved.rules === 'string' ? saved.rules : '';

  const players = readPlayers(saved.players);
  s.players = players.players;
  damaged = damaged || players.damaged;
  const ids = new Set(s.players.map(p => p.id));
  const paused = readPaused(saved.paused, ids);
  s.paused = paused.paused;
  damaged = damaged || paused.damaged;
  const rounds = readRounds(saved.rounds, ids, s.mode === 'fixed' ? 1 : 2);
  s.rounds = rounds.rounds;
  damaged = damaged || rounds.damaged;
  if (!validMode) {
    if (s.rounds.length) damaged = true;
    s.rounds = [];
  }
  if (damaged) s.damaged = true;
  return s;
}

export function serializeState(s) {
  return JSON.stringify({ ...s, version: SAVE_VERSION, damaged: undefined });
}

export function importState(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return { error: 'That file is empty.' };
  const parsed = parseState(raw);
  if (parsed.damaged) return { error: 'That file does not contain valid RallyUp data.' };
  return { state: parsed };
}

// --- pure state transitions ---

export function rulesInfo(s) {
  const parsed = parseRules(s.rules || '');
  const validation = validateRules(s, parsed);
  return { parsed, errors: validation.errors, warnings: validation.warnings };
}

export const minUnitsHint = s => {
  const need = minActiveUnits(s);
  return `Need at least ${need} ${unit(s)}${plural(need)} (not paused).`;
};

const RULE_ERROR_HINT = 'Fix rules or players to continue.';

export function blockReason(s, info = rulesInfo(s)) {
  if (info.errors.length) return RULE_ERROR_HINT;
  const last = s.rounds[s.rounds.length - 1];
  if (last && needsScores(s, info.parsed) && !last.matches.every(m => hasScore(m.sa) && hasScore(m.sb))) {
    const done = last.matches.filter(m => hasScore(m.sa) && hasScore(m.sb)).length;
    return `Enter all scores (${done}/${last.matches.length}) to continue.`;
  }
  if (!canGenerate(s)) return minUnitsHint(s);
  return null;
}

export function footerState(s, info = rulesInfo(s)) {
  const hint = blockReason(s, info);
  return { label: s.rounds.length ? 'Generate next round' : 'Start tournament', disabled: !!hint, hint };
}

export const modeLabel = s => MODES[s?.mode]?.name || MODES.rotating.name;

export function addPlayers(s, entries) {
  const names = new Set(s.players.map(p => normName(p.name)));
  for (const e of entries) {
    const key = normName(e.name);
    if (names.has(key)) return `A ${unit(s)} with that name already exists`;
    names.add(key);
  }
  let n = s.players.length + 1;
  for (const e of entries) {
    while (s.players.some(p => p.id === 'p' + n)) n++;
    s.players.push({ id: 'p' + n, name: e.name, keys: e.keys });
  }
  return '';
}

export function editPlayer(s, id, parsed) {
  const p = s.players.find(x => x.id === id);
  if (!p) return '';
  if (s.players.some(x => x.id !== id && normName(x.name) === normName(parsed.name))) {
    return `A ${unit(s)} with that name already exists`;
  }
  p.name = parsed.name;
  p.keys = parsed.keys;
  return '';
}

export function removePlayer(s, id) {
  s.players = s.players.filter(x => x.id !== id);
  s.paused = s.paused.filter(x => x !== id);
}

export function togglePaused(s, id) {
  s.paused = s.paused.includes(id) ? s.paused.filter(x => x !== id) : [...s.paused, id];
}

export function setMode(s, mode) {
  const old = s.mode;
  s.mode = mode;
  if (!s.rounds.length && s.rules === defaultRules(old)) s.rules = defaultRules(mode);
}

export function setScore(s, ri, mi, side, raw) {
  const m = s.rounds[ri]?.matches[mi];
  if (!m) return null;
  const score = scoreFromInput(raw);
  m['s' + side] = score;
  return score !== null && raw !== String(score) ? String(score) : null;
}

export function deleteRound(s, ri) {
  if (!s.rounds[ri]) return false;
  s.rounds.splice(ri, 1);
  return true;
}

export function clearRounds(s) {
  s.rounds = [];
  s.paused = [];
}

export const scoreFromInput = v => {
  if (v === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, n) : null;
};

export const sortPlayers = list => [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));

export function playSummary(s) {
  const n = s.players.length;
  const paused = s.paused.length;
  return `${modeLabel(s)} · ${s.courts} court${plural(s.courts)} · ${n} ${unit(s)}${plural(n)}${paused ? ` · ${paused} paused` : ''}`;
}

// Slot keys are "match-side-index" for players and "b-index" for the bench.
export const parseSlot = k => {
  const [a, b, c] = k.split('-');
  return a === 'b' ? { bench: Number(b) } : { mi: Number(a), side: b, idx: Number(c) };
};
const slotGroup = k => {
  const s = parseSlot(k);
  return s.bench !== undefined ? 'b' : `${s.mi}-${s.side}`;
};

function swapGroups(round) {
  const groups = [];
  round.matches.forEach((m, mi) => {
    for (const side of ['a', 'b']) {
      if (!hasScore(m['s' + side])) groups.push(`${mi}-${side}`);
    }
  });
  if (round.bench.length) groups.push('b');
  return groups;
}

export function swapGroupsFor(round) {
  return swapGroups(round);
}

// A slot can be swapped only with a different unscored team or the bench.
export function swapSlotEnabled(round, selectedSlot, key) {
  const groups = swapGroups(round);
  const g = slotGroup(key);
  if (groups.length < 2 || !groups.includes(g)) return false;
  return !selectedSlot || key === selectedSlot || g !== slotGroup(selectedSlot);
}

export function parseRoute(hash, canPlay = true) {
  if (!canPlay) return 'setup';
  const r = String(hash || '').replace(/^#/, '').toLowerCase();
  // Only #standings and #setup are routes; Play is the hash-less default.
  return r === 'standings' || r === 'setup' ? r : 'play';
}
