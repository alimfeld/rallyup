import { emptyState, setRulesText, SAVE_VERSION, MODES, clampCourts } from './model.js';
import { parseRules, normalizeStoredRule } from './rules.js';
import { hasScore } from './standings.js';

export const STORE_KEY = 'rallyup-v7';
export const BACKUP_KEY = 'rallyup-v7-damaged';
export const UNDO_KEY = 'rallyup-v7-undo';

// --- persisted schema ---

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
    if (!p || typeof p.id !== 'string' || !/^[\w-]+$/.test(p.id) || typeof p.name !== 'string') { damaged = true; continue; }
    if (seenIds.has(p.id)) { damaged = true; continue; }
    const name = String(p.name).trim().replace(/\s+/g, ' ');
    if (!name || name.includes('=') || seen.has(name.toLowerCase())) { damaged = true; continue; }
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
    seen.add(name.toLowerCase());
    seenIds.add(p.id);
    players.push({ id: p.id, name, keys });
  }
  return { players, damaged };
}

const cleanTag = t => (typeof t === 'string' && /^[\p{L}\p{N}_-]+$/u.test(t) ? t.toLowerCase() : null);

/**
 * @param {any} raw
 * @param {Set<string>} ids
 * @returns {{ paused: string[], damaged: boolean }}
 */
function readPaused(raw, ids) {
  let damaged = false;
  if (raw != null && !Array.isArray(raw)) damaged = true;
  const list = Array.isArray(raw) ? raw : [];
  const paused = [...new Set(list.filter(id => ids.has(id)))];
  if (paused.length !== list.length) damaged = true;
  return { paused, damaged };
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
    if (!r.matches.every(validMatch) || !r.bench.every(id => ids.has(id))) return false;
    const used = [...r.bench, ...r.matches.flatMap(m => [...m.a, ...m.b])];
    return new Set(used).size === used.length;
  };
  /** @type {import('./types').Round[]} */
  const rounds = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!validRound(r)) { damaged = true; continue; }
    let rules;
    if (Array.isArray(r.rules)) {
      rules = [];
      r.rules.forEach((rawRule, i) => {
        const rule = normalizeStoredRule(rawRule, i + 1);
        if (rule) rules.push(rule);
        else damaged = true;
      });
    } else {
      damaged = true;
    }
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
    if (rules !== undefined) out.rules = rules;
    if (keys) out.keys = keys;
    if (r.seed != null) {
      if (Number.isFinite(r.seed)) out.seed = r.seed;
      else damaged = true;
    }
    rounds.push(out);
  }
  return { rounds, damaged };
}

// Migrations take a plain parsed object and return it upgraded one version.
// v0 (unversioned) stored derived per-round charges/violations; drop them.
const MIGRATIONS = [
  saved => {
    let damaged = false;
    if (Array.isArray(saved.rounds)) {
      saved = { ...saved, rounds: saved.rounds.map(r => {
        if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
        const { charges, violations, ...rest } = r;
        return rest;
      }) };
    }
    return { saved, damaged };
  },
  // v1 stored rules as text (top level and per round); v2 stores canonical rule objects per round
  // and keeps the editor text in rulesText.
  saved => {
    let damaged = false;
    let rulesText = '';
    if (typeof saved.rulesText === 'string') rulesText = saved.rulesText;
    else if (typeof saved.rules === 'string') rulesText = saved.rules;
    else if (saved.rules != null || saved.rulesText != null) damaged = true;
    let rounds = saved.rounds;
    if (Array.isArray(saved.rounds)) {
      rounds = saved.rounds.map(r => {
        if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
        const { rules, ...rest } = r;
        if (typeof rules === 'string') return { ...rest, rules: parseRules(rules).rules };
        if (Array.isArray(rules)) return { ...rest, rules };
        if (rules != null) damaged = true;
        return rest;
      });
    }
    const { rules: _old, ...rest } = saved;
    return { saved: { ...rest, rulesText, rounds }, damaged };
  },
];

/**
 * @param {string | null | undefined} raw
 * @returns {import('./types').TournamentState}
 */
export function parseState(raw) {
  const damagedState = () => ({ ...emptyState(), damaged: true });
  if (raw == null || raw === '') return emptyState();
  let saved;
  try { saved = JSON.parse(raw); } catch { return damagedState(); }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return damagedState();
  let damaged = false;
  const version = saved.version ?? 0;
  if (!Number.isInteger(version) || version < 0 || version > SAVE_VERSION) return damagedState();
  for (let v = version; v < SAVE_VERSION; v++) {
    const res = MIGRATIONS[v](saved);
    saved = res.saved;
    damaged = damaged || res.damaged;
  }

  const s = emptyState();
  const validMode = Object.hasOwn(MODES, saved.mode);
  if (validMode) s.mode = saved.mode;
  else if (saved.mode != null) damaged = true;
  s.courts = clampCourts(saved.courts);
  if (saved.rulesText != null && typeof saved.rulesText !== 'string') damaged = true;
  setRulesText(s, typeof saved.rulesText === 'string' ? saved.rulesText : '');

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
  return JSON.stringify({
    ...s, version: SAVE_VERSION, damaged: undefined, rules: undefined, rulesErrors: undefined,
  });
}

export function importState(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return { error: 'That file is empty.' };
  const parsed = parseState(raw);
  if (parsed.damaged) return { error: 'That file does not contain valid RallyUp data.' };
  return { state: parsed };
}

/**
 * @param {string | null | undefined} raw
 * @returns {import('./types').UndoEntry | null}
 */
export function parseUndoEntry(raw) {
  try {
    const e = JSON.parse(raw || 'null');
    if (!e || typeof e.state !== 'string' || typeof e.label !== 'string') return null;
    if (parseState(e.state).damaged) return null;
    return { state: e.state, label: e.label };
  } catch { return null; }
}
