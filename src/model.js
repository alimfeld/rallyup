import { compileRules, needsScores, cleanTag } from './rules.js';
import { hasScore } from './standings.js';
import { canGenerate, minActiveUnits } from './schedule.js';
import { MODES, defaultRules } from './modes.js';

export function emptyState() {
  return { mode: 'doubles', courts: 2, players: [], rulesText: defaultRules('doubles'), rounds: [] };
}

export const MAX_COURTS = 10;
// Twice the largest field that can play on 10 courts: 80 players (Doubles) / 40 sides (Fixed).
export const maxUnits = s => MAX_COURTS * 2 * minActiveUnits(s);

export const clampCourts = (v, fallback = 2) => {
  const n = v === '' || v == null ? NaN : Number(v);
  return Math.min(MAX_COURTS, Math.max(1, Math.round(Number.isFinite(n) ? n : fallback)));
};

export const cleanName = s => String(s || '').trim().replace(/\s+/g, ' ');
export const normName = s => cleanName(s).toLowerCase();
export const unit = s => MODES[s.mode].unit;
export const plural = n => (n === 1 ? '' : 's');
export const entryText = p => [p.name, ...Object.entries(p.keys || {}).map(([k, v]) => `${k}=${v}`)].join(' ');
export const playersText = players => players.map(entryText).join('\n');

export function parseAttr(token) {
  const eq = token.indexOf('=');
  const key = cleanTag(token.slice(0, eq)), value = cleanTag(token.slice(eq + 1));
  return key && value ? { key, value } : null;
}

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
    const attr = parseAttr(token);
    if (!attr) return { error: `Invalid attribute ${token}` };
    if (Object.hasOwn(keys, attr.key)) return { error: `Duplicate key ${attr.key}` };
    keys[attr.key] = attr.value;
  }
  return { name, keys };
}

export function parseEntryLines(text) {
  const entries = [];
  const errors = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    if (!cleanName(line)) return;
    const parsed = parseEntryLine(line);
    if ('error' in parsed) errors.push(`Line ${i + 1}: ${parsed.error}`);
    else entries.push(parsed);
  });
  return { entries, errors };
}

export const minUnitsHint = s => {
  const need = minActiveUnits(s);
  return `Need at least ${need} ${unit(s)}${plural(need)} (not paused).`;
};

const RULE_ERROR_HINT = 'Fix rules or players to continue.';

export function blockReason(s, info = compileRules(s)) {
  if (info.errors.length) return RULE_ERROR_HINT;
  const last = s.rounds[s.rounds.length - 1];
  if (last && needsScores(s, info.rules) && !last.matches.every(m => hasScore(m.sa) && hasScore(m.sb))) {
    const done = last.matches.filter(m => hasScore(m.sa) && hasScore(m.sb)).length;
    return `Enter all scores (${done}/${last.matches.length}) to continue.`;
  }
  if (!canGenerate(s)) return minUnitsHint(s);
  return null;
}

export function footerState(s, info = compileRules(s)) {
  const hint = blockReason(s, info);
  return { label: isStarted(s) ? 'Generate next round' : 'Start tournament', disabled: !!hint, hint };
}

export const modeLabel = s => MODES[s.mode].name;

export function entriesError(s, entries, editingId = null) {
  const total = s.players.length - (editingId ? 1 : 0) + entries.length;
  const max = maxUnits(s);
  if (total > max) return `At most ${max} ${unit(s)}${plural(max)} allowed`;
  const names = new Set(s.players.filter(p => p.id !== editingId).map(p => normName(p.name)));
  for (const e of entries) {
    const key = normName(e.name);
    if (names.has(key)) return `A ${unit(s)} with that name already exists`;
    names.add(key);
  }
  return '';
}

export const isStarted = s => (s?.rounds?.length || 0) > 0;

// State transitions are pure: each returns the next state, or null when nothing changes.
export function rulesInput(s, value) {
  if (isStarted(s) || value === s.rulesText) return null;
  return { ...s, rulesText: value };
}

export function setMode(s, mode) {
  if (isStarted(s) || !Object.hasOwn(MODES, mode) || s.mode === mode) return null;
  const rulesText = s.rulesText === defaultRules(s.mode) ? defaultRules(mode) : s.rulesText;
  return { ...s, mode, rulesText };
}

export function setCourts(s, raw) {
  const courts = clampCourts(raw, 1);
  return courts === s.courts ? null : { ...s, courts };
}

export function defaultsRules(s) {
  const text = defaultRules(s.mode);
  return isStarted(s) || s.rulesText === text ? null : { ...s, rulesText: text };
}

export function addPlayers(s, entries) {
  if (!entries?.length || entriesError(s, entries)) return null;
  const players = [...s.players];
  let n = s.players.length + 1;
  for (const e of entries) {
    while (players.some(p => p.id === 'p' + n)) n++;
    players.push({ id: 'p' + n, name: e.name, keys: e.keys, paused: false });
  }
  return { ...s, players };
}

const sameKeys = (a, b) => {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  return [...keys].every(k => a?.[k] === b?.[k]);
};

export function playerEditError(s, id, parsed) {
  const err = entriesError(s, [parsed], id);
  if (err) return err;
  const p = s.players.find(x => x.id === id);
  if (p && participated(s, id) && !sameKeys(p.keys, parsed.keys)) return 'Attributes are fixed once played; only the name can change.';
  return '';
}

export function updatePlayer(s, id, parsed) {
  const p = s.players.find(x => x.id === id);
  if (!p || playerEditError(s, id, parsed)) return null;
  if (p.name === parsed.name && sameKeys(p.keys, parsed.keys)) return null;
  return { ...s, players: s.players.map(x => (x.id === id ? { ...x, name: parsed.name, keys: parsed.keys } : x)) };
}

export function removePlayer(s, id) {
  if (!s.players.some(p => p.id === id) || participated(s, id)) return null;
  return { ...s, players: s.players.filter(x => x.id !== id) };
}

export function clearPlayers(s) {
  return !s.players.length || isStarted(s) ? null : { ...s, players: [] };
}

export function togglePaused(s, id) {
  if (!s.players.some(p => p.id === id)) return null;
  return { ...s, players: s.players.map(p => (p.id === id ? { ...p, paused: !p.paused } : p)) };
}

// Any active player → pause everyone; everyone already paused → resume all.
export function pauseAll(s) {
  if (!s.players.length) return null;
  const paused = s.players.some(p => !p.paused);
  return { ...s, players: s.players.map(p => (!!p.paused === paused ? p : { ...p, paused })) };
}

export function setScore(s, ri, mi, side, raw) {
  const m = s.rounds[ri]?.matches[mi];
  if (!m) return null;
  const score = scoreFromInput(raw);
  const field = 's' + side;
  if ((m[field] ?? null) === score) return null;
  const match = { ...m };
  if (score === null) delete match[field]; else match[field] = score;
  return {
    ...s,
    rounds: s.rounds.map((r, i) => (i === ri ? { ...r, matches: r.matches.map((x, j) => (j === mi ? match : x)) } : r)),
  };
}

// Only the last round can be deleted: an earlier round is history the later rounds were generated from.
export function deleteRound(s, ri) {
  return ri === s.rounds.length - 1 ? { ...s, rounds: s.rounds.slice(0, -1) } : null;
}

export function clearRounds(s) {
  if (!isStarted(s) && !s.players.some(p => p.paused)) return null;
  return { ...s, rounds: [], players: s.players.map(p => (p.paused ? { ...p, paused: false } : p)) };
}

export const scoreFromInput = v => {
  if (v === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, n) : null;
};

export const sortPlayers = list => [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));

export function playSummary(s) {
  const n = s.players.length;
  const paused = s.players.filter(p => p.paused).length;
  const active = paused ? `${n - paused}/${n}` : `${n}`;
  return `${modeLabel(s)} · ${s.courts} court${plural(s.courts)} · ${active} ${unit(s)}${plural(n)}`;
}

export function participated(s, id) {
  return (s.rounds || []).some(r => r.bench.includes(id) || r.matches.some(m => m.a.includes(id) || m.b.includes(id)));
}

export const slotActionLabel = (can, on, name) => (can ? `${on ? 'Deselect' : 'Select'} ${name}` : name);

// A slot addresses one position in a round: { mi, side, idx } in a match or { bench: idx }.
export const slotKey = slot => (slot.bench !== undefined ? `b-${slot.bench}` : `${slot.mi}-${slot.side}-${slot.idx}`);
export const sameSlot = (a, b) => !!a && !!b && slotKey(a) === slotKey(b);
const slotGroup = slot => (slot.bench !== undefined ? 'b' : `${slot.mi}-${slot.side}`);

export function swapGroups(round) {
  const groups = [];
  round.matches.forEach((m, mi) => {
    for (const side of ['a', 'b']) {
      if (!hasScore(m['s' + side])) groups.push(`${mi}-${side}`);
    }
  });
  if (round.bench.length) groups.push('b');
  return groups;
}

// Canonical slot when it can be swapped in this round (unscored team or occupied bench), else null.
function swappableSlot(round, s) {
  if (!s) return null;
  if (s.bench !== undefined) {
    return Number.isInteger(s.bench) && s.bench >= 0 && s.bench < round.bench.length
      ? { bench: s.bench, idx: s.bench } : null;
  }
  const m = round.matches[s.mi];
  if (!m || (s.side !== 'a' && s.side !== 'b') || hasScore(m['s' + s.side])) return null;
  return Number.isInteger(s.idx) && s.idx >= 0 && s.idx < m[s.side].length
    ? { mi: s.mi, side: s.side, idx: s.idx } : null;
}

// A slot can be swapped only with a different unscored team or the bench.
export function swapSlotEnabled(round, selectedSlot, slot) {
  if (swapGroups(round).length < 2 || !swappableSlot(round, slot)) return false;
  return !selectedSlot || sameSlot(selectedSlot, slot) || slotGroup(slot) !== slotGroup(selectedSlot);
}

// Manual swap of two slots in a round; violations are derived, so nothing to recheck.
export function swapRound(state, ri, a, b) {
  const round = state.rounds?.[ri];
  if (!round || ri !== state.rounds.length - 1) return null;
  const ra = swappableSlot(round, a), rb = swappableSlot(round, b);
  if (!ra || !rb || slotGroup(ra) === slotGroup(rb)) return null;
  const matches = round.matches.map(m => ({ ...m, a: [...m.a], b: [...m.b] }));
  const bench = [...round.bench];
  const arrOf = s => (s.bench !== undefined ? bench : matches[s.mi][s.side]);
  [arrOf(ra)[ra.idx], arrOf(rb)[rb.idx]] = [arrOf(rb)[rb.idx], arrOf(ra)[ra.idx]];
  return { ...state, rounds: state.rounds.map((r, i) => (i === ri ? { ...round, matches, bench } : r)) };
}
