import { emptyState, MODES, clampCourts, cleanName, normName } from './model.js';
import { cleanTag } from './rules.js';
import { hasScore } from './standings.js';

export const STORE_KEY = 'rallyup';
export const LEGACY_STORE_KEYS = ['rallyup-v8'];
export const BACKUP_KEY = `${STORE_KEY}-damaged`;
export const SCHEMA_VERSION = 2;

// --- persisted schema: { mode, courts, players, rulesText, rounds } ---

const isObj = v => v != null && typeof v === 'object' && !Array.isArray(v);
const ID_RE = /^[\w-]+$/;

/**
 * @param {any} raw
 * @returns {{ players: import('./types').Player[], damaged: boolean }}
 */
function readPlayers(raw) {
  let damaged = false;
  /** @type {import('./types').Player[]} */
  const players = [];
  const seen = new Set(), seenIds = new Set();
  if (raw != null && !Array.isArray(raw)) damaged = true;
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!p || typeof p.id !== 'string' || !ID_RE.test(p.id) || typeof p.name !== 'string') { damaged = true; continue; }
    if (seenIds.has(p.id)) { damaged = true; continue; }
    const name = cleanName(p.name);
    if (!name || name.includes('=') || seen.has(normName(name))) { damaged = true; continue; }
    const keys = {};
    if (p.keys != null) {
      if (!isObj(p.keys)) damaged = true;
      else {
        for (const [rawKey, rawVal] of Object.entries(p.keys)) {
          const key = cleanTag(rawKey), val = cleanTag(rawVal);
          if (!key || !val || Object.hasOwn(keys, key)) { damaged = true; continue; }
          keys[key] = val;
        }
      }
    }
    if (p.paused != null && typeof p.paused !== 'boolean') damaged = true;
    seen.add(normName(name));
    seenIds.add(p.id);
    players.push({ id: p.id, name, keys, paused: p.paused === true });
  }
  return { players, damaged };
}

/**
 * @param {any} raw
 * @param {Set<string>} ids
 * @param {number} sideSize
 * @returns {{ rounds: import('./types').Round[], damaged: boolean }}
 */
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
    if (typeof r.rulesText !== 'string') return false;
    if (!r.matches.every(validMatch) || !r.bench.every(id => ids.has(id))) return false;
    const used = [...r.bench, ...r.matches.flatMap(m => [...m.a, ...m.b])];
    return new Set(used).size === used.length;
  };
  /** @type {import('./types').Round[]} */
  const rounds = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!validRound(r)) { damaged = true; continue; }
    let keys;
    if (r.keys != null) {
      if (!isObj(r.keys)) damaged = true;
      else {
        keys = {};
        for (const [id, obj] of Object.entries(r.keys)) {
          if (!isObj(obj)) { damaged = true; continue; }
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
    const out = { matches: r.matches.map(copyMatch), bench: [...r.bench], rulesText: r.rulesText };
    if (keys) out.keys = keys;
    if (r.seed != null) {
      if (Number.isFinite(r.seed)) out.seed = r.seed;
      else damaged = true;
    }
    rounds.push(out);
  }
  return { rounds, damaged };
}

// Each entry migrates version N to N+1; add steps here when the shape changes.
const MIGRATIONS = {};

function migrate(saved) {
  let version = saved.version == null ? 1 : saved.version;
  if (!Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION) return null;
  let cur = saved;
  while (version < SCHEMA_VERSION) {
    const step = MIGRATIONS[version];
    cur = step ? step(cur) : cur;
    version++;
  }
  return cur;
}

/**
 * @param {string | null | undefined} raw
 * @returns {import('./types').TournamentState}
 */
export function parseState(raw) {
  const damagedState = () => ({ ...emptyState(), damaged: true });
  if (raw == null || raw === '') return emptyState();
  let saved;
  try { saved = JSON.parse(raw); } catch { return damagedState(); }
  if (!isObj(saved)) return damagedState();
  saved = migrate(saved);
  if (!saved) return damagedState();
  let damaged = false;

  const s = emptyState();
  const validMode = Object.hasOwn(MODES, saved.mode);
  if (validMode) s.mode = saved.mode;
  else if (saved.mode != null) damaged = true;
  s.courts = clampCourts(saved.courts);
  if (saved.rulesText != null && typeof saved.rulesText !== 'string') damaged = true;
  s.rulesText = typeof saved.rulesText === 'string' ? saved.rulesText : '';

  const players = readPlayers(saved.players);
  s.players = players.players;
  damaged = damaged || players.damaged;
  const ids = new Set(s.players.map(p => p.id));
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
  return JSON.stringify({
    version: SCHEMA_VERSION,
    mode: s.mode, courts: s.courts, players: s.players, rulesText: s.rulesText, rounds: s.rounds,
  });
}

export function importState(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return { error: 'That file is empty.' };
  const parsed = parseState(raw);
  if (parsed.damaged) return { error: 'That file does not contain valid RallyUp data.' };
  return { state: parsed };
}
