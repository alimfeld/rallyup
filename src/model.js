import { parseRules, validateRules, needsScores, defaultRules, TAG_RE } from './rules.js';
import { hasScore } from './standings.js';
import { canGenerate, minActiveUnits } from './schedule.js';

export const SAVE_VERSION = 2;

export const MODES = {
  rotating: { name: 'Doubles', desc: 'Two players per side, teams picked each round' },
  fixed: { name: 'Fixed sides', desc: 'One player or pair per side, same sides every round' },
};

/** @returns {import('./types').TournamentState} */
export function emptyState() {
  const rulesText = defaultRules('rotating');
  const { rules, errors } = parseRules(rulesText);
  return {
    version: SAVE_VERSION, mode: 'rotating', courts: 2, players: [], paused: [],
    rulesText, rules, rulesErrors: errors, rounds: [],
  };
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

// --- rules editing surface: text is parsed once on load/edit into canonical rule objects ---

export function setRulesText(s, text) {
  const parsed = parseRules(text);
  s.rulesText = String(text ?? '');
  s.rules = parsed.rules;
  s.rulesErrors = parsed.errors;
  return s;
}

export function rulesInfo(s) {
  const rules = s.rules || [];
  const validation = validateRules(s, rules);
  return {
    rules,
    errors: [...(s.rulesErrors || []), ...validation.errors],
    warnings: validation.warnings,
  };
}

export const minUnitsHint = s => {
  const need = minActiveUnits(s);
  return `Need at least ${need} ${unit(s)}${plural(need)} (not paused).`;
};

const RULE_ERROR_HINT = 'Fix rules or players to continue.';

export function blockReason(s, info = rulesInfo(s)) {
  if (info.errors.length) return RULE_ERROR_HINT;
  const last = s.rounds[s.rounds.length - 1];
  if (last && needsScores(s, info.rules) && !last.matches.every(m => hasScore(m.sa) && hasScore(m.sb))) {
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
  if (!s.rounds.length && s.rulesText === defaultRules(old)) setRulesText(s, defaultRules(mode));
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

export function participated(s, id) {
  return (s.rounds || []).some(r => r.bench.includes(id) || r.matches.some(m => m.a.includes(id) || m.b.includes(id)));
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

/**
 * @param {string} hash
 * @param {boolean} [canPlay]
 * @returns {'setup' | 'play' | 'standings'}
 */
export function parseRoute(hash, canPlay = true) {
  if (!canPlay) return 'setup';
  const r = String(hash || '').replace(/^#/, '').toLowerCase();
  // Only #standings and #setup are routes; Play is the hash-less default.
  return r === 'standings' || r === 'setup' ? r : 'play';
}
