import { emptyState, clampCourts, cleanName, normName, parseAttr, scoreFromInput } from './model.js';
import { MODES, modeOf } from './modes.js';
import { hasScore } from './standings.js';

export const STORE_VERSION = 1;
export const STORE_KEY = 'rallyup';
export const BACKUP_KEY = `${STORE_KEY}-damaged`;

const isObj = v => v != null && typeof v === 'object' && !Array.isArray(v);
const ID_RE = /^[\w-]+$/;
// A stored score is absent (unscored) or exactly what scoreFromInput produces: a rounded score >= 0.
const validScore = v => v === undefined || (hasScore(v) && scoreFromInput(v) === v);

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
          if (typeof rawVal !== 'string') { damaged = true; continue; }
          const attr = parseAttr(`${rawKey}=${rawVal}`);
          if (!attr || Object.hasOwn(keys, attr.key)) { damaged = true; continue; }
          keys[attr.key] = attr.value;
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
  const copyMatch = m => {
    const out = { a: [...m.a], b: [...m.b] };
    if (hasScore(m.sa)) out.sa = m.sa;
    if (hasScore(m.sb)) out.sb = m.sb;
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
    rounds.push({ matches: r.matches.map(copyMatch), bench: [...r.bench] });
  }
  return { rounds, damaged };
}

/**
 * @param {string | null | undefined} raw
 * @returns {{ state: import('./types').TournamentState, damaged: boolean }}
 */
export function parseState(raw) {
  const clean = () => ({ state: emptyState(), damaged: false });
  const damagedState = () => ({ state: emptyState(), damaged: true });
  if (raw == null || raw === '') return clean();
  let saved;
  try { saved = JSON.parse(raw); } catch { return damagedState(); }
  if (!isObj(saved)) return damagedState();
  // Saves without a version predate versioning and match version 1.
  if (saved.version != null && saved.version !== STORE_VERSION) return damagedState();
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
  const rounds = readRounds(saved.rounds, ids, modeOf(s.mode).sideSize);
  s.rounds = rounds.rounds;
  damaged = damaged || rounds.damaged;
  if (!validMode) {
    if (s.rounds.length) damaged = true;
    s.rounds = [];
  }
  return { state: s, damaged };
}

export function serializeState(s) {
  return JSON.stringify({ version: STORE_VERSION, ...s });
}

export function importState(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return { error: 'That file is empty.' };
  const parsed = parseState(raw);
  if (parsed.damaged) return { error: 'That file does not contain valid RallyUp data.' };
  return { state: parsed.state };
}
