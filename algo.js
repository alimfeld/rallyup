export const hasScore = v => (typeof v === 'number' || typeof v === 'string') && String(v).trim() !== '' && Number.isFinite(Number(v));
export function isMatchDone(m) {
  return hasScore(m.sa) && hasScore(m.sb);
}

// Ranked by win %, then point difference (draws count as half a win).
function rankRows(rows) {
  const scored = x => x.wins + x.losses + x.draws;
  const same = (x, y) =>
    !!scored(x) === !!scored(y) &&
    Math.abs(x.pct - y.pct) <= 1e-9 && x.diff === y.diff;
  const sorted = rows.sort((x, y) =>
    (scored(y) ? 1 : 0) - (scored(x) ? 1 : 0) ||
    y.pct - x.pct || y.diff - x.diff || x.name.localeCompare(y.name));
  let prev = null, prevRank = 0;
  sorted.forEach((row, i) => {
    if (!prev || !same(row, prev)) { prevRank = i + 1; prev = row; }
    row.rank = prevRank;
  });
  return sorted;
}

// Re-rank a subset (e.g. a filtered standings view) with the same rules.
export function rankStandings(rows) {
  return rankRows(rows);
}

export function computeStandings(players, rounds) {
  const rows = new Map(players.map(p => [p.id, { id: p.id, name: p.name, points: 0, against: 0, wins: 0, losses: 0, draws: 0, played: 0, diff: 0, pct: 0, roundsPlayed: 0, roundsActive: 0 }]));
  for (const r of rounds) {
    const inMatch = new Set();
    for (const m of r.matches) {
      const done = isMatchDone(m);
      const sa = done ? Number(m.sa) : 0, sb = done ? Number(m.sb) : 0;
      const add = (x, sf, sA) => {
        x.played++;
        if (!done) return;
        x.points += sf; x.against += sA;
        if (sf > sA) x.wins++; else if (sf < sA) x.losses++; else x.draws++;
      };
      for (const id of m.a) { const x = rows.get(id); if (x) { add(x, sa, sb); inMatch.add(id); } }
      for (const id of m.b) { const x = rows.get(id); if (x) { add(x, sb, sa); inMatch.add(id); } }
    }
    const bench = new Set(r.bench || []);
    for (const [id, x] of rows) {
      if (!inMatch.has(id) && !bench.has(id)) continue;
      x.roundsActive++;
      if (inMatch.has(id)) x.roundsPlayed++;
    }
  }
  for (const x of rows.values()) {
    x.diff = x.points - x.against;
    const n = x.wins + x.losses + x.draws;
    if (n) x.pct = (x.wins + x.draws / 2) / n;
  }
  return rankRows([...rows.values()]);
}

// Attribute values that can be filtered on standings: keys every active player
// has a value for, with at least two distinct values. Each value aggregates the
// game-weighted win % and point diff of all players holding it.
export function standingsGroups(players, rounds, paused = []) {
  const rows = computeStandings(players, rounds);
  const byId = new Map(players.map(p => [p.id, p]));
  const active = players.filter(p => !paused.includes(p.id));
  const keys = [...new Set(players.flatMap(p => Object.keys(p.keys || {})))].sort((a, b) => a.localeCompare(b));
  const groups = [];
  for (const key of keys) {
    if (!active.every(p => p.keys?.[key])) continue;
    const vals = new Map();
    for (const r of rows) {
      const value = byId.get(r.id)?.keys?.[key];
      if (!value) continue;
      let g = vals.get(value);
      if (!g) vals.set(value, g = { value, wins: 0, losses: 0, draws: 0, scored: 0, diff: 0, pct: 0 });
      g.wins += r.wins; g.losses += r.losses; g.draws += r.draws; g.diff += r.diff;
    }
    if (vals.size < 2) continue;
    const values = [...vals.values()];
    for (const g of values) {
      g.scored = g.wins + g.losses + g.draws;
      if (g.scored) g.pct = (g.wins + g.draws / 2) / g.scored;
    }
    values.sort((x, y) => y.pct - x.pct || y.diff - x.diff || x.value.localeCompare(y.value));
    groups.push({ key, values });
  }
  return groups;
}

export const TAG_RE = /^[\p{L}\p{N}_-]+$/u;

const cleanAttr = v => (typeof v === 'string' && TAG_RE.test(v) ? v.toLowerCase() : null);

function parseDot(token) {
  const i = token.indexOf('.');
  if (i < 1 || i !== token.lastIndexOf('.')) return null;
  const key = cleanAttr(token.slice(0, i)), value = cleanAttr(token.slice(i + 1));
  return key && value ? { key, value } : null;
}
const dotText = t => `${t.key}.${t.value}`;

// Rules are one per line, top to bottom = highest to lowest soft priority:
//   team!:|match!: <constraint>
//   team|match: same|different <key>
//   team: key.value [not] with key.value   match: key.value [not] against key.value
//   balance: teams | matches | partners
//   fair: bench | time | burden
//   variety: partner | opponent
const BUILTIN_RULES = {
  'balance:teams': { type: 'balance-teams', category: 'balance', label: 'balance: teams' },
  'balance:matches': { type: 'balance-matches', category: 'balance', label: 'balance: matches' },
  'balance:partners': { type: 'balance-partners', category: 'balance', label: 'balance: partners' },
  'fair:bench': { type: 'bench-fairly', category: 'fair', label: 'fair: bench' },
  'fair:time': { type: 'equal-games', category: 'fair', label: 'fair: time' },
  'fair:burden': { type: 'spread-breaks', category: 'fair', label: 'fair: burden' },
  'variety:partner': { type: 'repeat-partner', category: 'variety', label: 'variety: partner' },
  'variety:opponent': { type: 'repeat-opponent', category: 'variety', label: 'variety: opponent' },
};
// Old saved rules and round snapshots keep parsing.
const LEGACY_RULES = {
  'team:balance': 'balance:teams',
  'match:balance': 'balance:matches',
  'team:not repeat partner': 'variety:partner',
  'match:not repeat opponent': 'variety:opponent',
};

const DEFAULT_RULES = ['fair: time', 'fair: bench', 'variety: partner', 'variety: opponent', 'fair: burden'];
export function defaultRules(mode = 'rotating') {
  return DEFAULT_RULES.filter(n => mode !== 'fixed' || n !== 'variety: partner').join('\n');
}

const ruleCache = new Map();
// Parsing is pure, so cache by text; the editor re-validates on every keystroke.
export function parseRulesCached(text) {
  const key = String(text ?? '');
  let hit = ruleCache.get(key);
  if (!hit) {
    hit = parseRules(key);
    if (ruleCache.size >= 64) ruleCache.clear();
    ruleCache.set(key, hit);
  }
  return hit;
}

export function parseRules(text) {
  const rules = [], errors = [];
  const lines = String(text || '').split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = idx + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const head = trimmed.match(/^(team|match|balance|fair|variety)(!)?:\s*(.*)$/i);
    if (!head) { errors.push({ line, message: 'Rule must start with team:, match:, balance:, fair: or variety:' }); return; }
    const category = head[1].toLowerCase();
    const hard = !!head[2];
    const body = head[3].trim();
    if (!body) { errors.push({ line, message: 'Missing rule' }); return; }
    if (hard && category !== 'team' && category !== 'match') { errors.push({ line, message: 'Only team and match rules can be hard' }); return; }
    const norm = body.toLowerCase().replace(/\s+/g, ' ');
    const key = BUILTIN_RULES[`${category}:${norm}`] ? `${category}:${norm}` : LEGACY_RULES[`${category}:${norm}`];
    const builtin = key && BUILTIN_RULES[key];
    if (builtin) {
      if (hard) { errors.push({ line, message: 'Only team and match rules can be hard' }); return; }
      rules.push({ type: builtin.type, category: builtin.category, hard: false, line, label: builtin.label });
      return;
    }
    const rel = body.match(/^(same|different)\s+(\S+)$/i);
    if (rel) {
      if (category !== 'team' && category !== 'match') { errors.push({ line, message: 'Unknown rule' }); return; }
      const key = cleanAttr(rel[2]);
      if (!key) { errors.push({ line, message: 'Keys use letters, digits, _ or -' }); return; }
      const kind = rel[1].toLowerCase();
      rules.push({ type: kind, scope: category, key, hard, category, line, label: `${category}${hard ? '!' : ''}: ${kind} ${key}` });
      return;
    }
    const parts = body.split(/\s+/);
    const lower = parts.map(x => x.toLowerCase());
    let neg = false, assoc = null;
    if (parts.length === 3 && (lower[1] === 'with' || lower[1] === 'against')) assoc = lower[1];
    else if (parts.length === 4 && lower[1] === 'not' && (lower[2] === 'with' || lower[2] === 'against')) { neg = true; assoc = lower[2]; }
    if (!assoc || (category !== 'team' && category !== 'match')) { errors.push({ line, message: 'Unknown rule' }); return; }
    if ((category === 'team' && assoc !== 'with') || (category === 'match' && assoc !== 'against')) {
      errors.push({ line, message: category === 'team' ? 'team rules use with' : 'match rules use against' });
      return;
    }
    const a = parseDot(parts[0]), b = parseDot(parts[parts.length - 1]);
    if (!a || !b) { errors.push({ line, message: 'Values use key.value with letters, digits, _ or -' }); return; }
    rules.push({
      type: assoc, neg, a, b, hard, category, line,
      label: `${category}${hard ? '!' : ''}: ${dotText(a)}${neg ? ' not' : ''} ${assoc} ${dotText(b)}`,
    });
  });
  return { rules, errors };
}

export const doublesOnlyRule = r =>
  r.category === 'team' || ['balance-teams', 'balance-partners', 'repeat-partner'].includes(r.type);

export function validateRules(state, parsed = parseRulesCached(state.rules), opts = {}) {
  const mode = state.mode === 'fixed' ? 'fixed' : 'rotating';
  const errors = [...parsed.errors];
  for (const r of parsed.rules) {
    if (mode === 'fixed' && doublesOnlyRule(r)) errors.push({ line: r.line, message: 'Rule requires Doubles' });
  }
  const active = (state.players || []).filter(p => !(state.paused || []).includes(p.id));
  const unit = mode === 'fixed' ? 'side' : 'player';
  const warnings = [];
  const seenKey = new Set(), seenVal = new Set();
  const names = list => {
    const shown = list.slice(0, 3).join(', ');
    return list.length > 3 ? `${shown} and ${list.length - 3} more` : shown;
  };
  for (const r of parsed.rules) {
    if (r.type === 'same' || r.type === 'different') {
      if (seenKey.has(r.key)) continue;
      seenKey.add(r.key);
      if (opts.skipRoster) continue;
      const missing = active.filter(p => p.keys?.[r.key] === undefined).map(p => p.name);
      if (missing.length) {
        errors.push({ line: r.line, message: `${missing.length} active ${unit}${missing.length === 1 ? '' : 's'} ${missing.length === 1 ? 'has' : 'have'} no ${r.key}: ${names(missing)}` });
      }
    } else if (r.type === 'with' || r.type === 'against') {
      for (const tok of [r.a, r.b]) {
        const id = dotText(tok);
        if (seenVal.has(id)) continue;
        seenVal.add(id);
        if (!active.some(p => p.keys?.[tok.key] === tok.value)) {
          warnings.push({ line: r.line, message: `No active ${unit} has ${id}` });
        }
      }
    }
  }
  return { errors, warnings };
}

export function needsScores(state, parsed = parseRulesCached(state.rules)) {
  return parsed.rules.some(r => r.type === 'balance-teams' || r.type === 'balance-matches' || r.type === 'balance-partners');
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function choose(n, k) {
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 1; i <= k; i++) r = r * (n - k + i) / i;
  return Math.round(r);
}

function pairingCount(n) {
  let r = 1;
  for (let x = n - 1; x > 1; x -= 2) r *= x;
  return r;
}

function pairHistory(rounds) {
  const partner = new Map(), opp = new Map();
  const key = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  const inc = (map, a, b) => { const k = key(a, b); map.set(k, (map.get(k) || 0) + 1); };
  const addRound = r => { for (const m of r.matches) {
    if (m.a.length > 1) inc(partner, m.a[0], m.a[1]);
    if (m.b.length > 1) inc(partner, m.b[0], m.b[1]);
    for (const x of m.a) for (const y of m.b) inc(opp, x, y);
  } };
  for (const r of rounds) addRound(r);
  return {
    partner: (a, b) => partner.get(key(a, b)) || 0,
    opp: (a, b) => opp.get(key(a, b)) || 0,
    addRound,
  };
}

function* pairings(list) {
  if (!list.length) { yield []; return; }
  const [first, ...rest] = list;
  for (let i = 0; i < rest.length; i++) {
    const next = rest[i];
    const rem = rest.slice(0, i).concat(rest.slice(i + 1));
    for (const p of pairings(rem)) yield [[first, next], ...p];
  }
}

function* combinations(arr, k, start = 0, out = []) {
  if (out.length === k) { yield out.slice(); return; }
  for (let i = start; i <= arr.length - (k - out.length); i++) {
    out.push(arr[i]);
    yield* combinations(arr, k, i + 1, out);
    out.pop();
  }
}

// All size-k matchings (k disjoint pairs) from list.
function* matchings(list, k) {
  if (k === 0) { yield []; return; }
  if (list.length < 2 * k) return;
  const [first, ...rest] = list;
  if (rest.length >= 2 * k) yield* matchings(rest, k);
  for (let j = 0; j < rest.length; j++) {
    const rem = rest.slice(0, j).concat(rest.slice(j + 1));
    if (rem.length < 2 * (k - 1)) continue;
    for (const m of matchings(rem, k - 1)) yield [[first, rest[j]], ...m];
  }
}

function* fixedCandidates(items, k) {
  for (const matching of matchings(items, k)) {
    yield matching.map(([u, v]) => ({ a: [u], b: [v] }));
  }
}

function* rotatingCandidates(items, k) {
  for (const subset of combinations(items, 4 * k)) {
    for (const teams of pairings(subset)) {
      for (const matching of pairings(teams)) {
        yield matching.map(([t1, t2]) => ({ a: t1, b: t2 }));
      }
    }
  }
}

function randomPairs(items, rng) {
  const a = shuffle(items.slice(), rng);
  const pairs = [];
  for (let i = 0; i < a.length; i += 2) pairs.push([a[i], a[i + 1]]);
  return pairs;
}

function sampleCandidate(items, k, mode, counts, rng) {
  const need = mode === 'fixed' ? 2 * k : 4 * k;
  let chosen;
  // Mix pure random picks with least-played picks; the small count noise keeps ties rotating.
  if (rng() < 0.55) {
    chosen = shuffle(items.slice(), rng).slice(0, need);
  } else {
    const keyed = items.map(id => ({ id, key: (counts.get(id) || 0) + rng() * 1.5 }));
    keyed.sort((a, b) => a.key - b.key);
    chosen = keyed.slice(0, need).map(x => x.id);
  }
  if (mode === 'fixed') {
    return randomPairs(chosen, rng).map(([u, v]) => ({ a: [u], b: [v] }));
  }
  const teams = randomPairs(chosen, rng);
  return randomPairs(teams, rng).map(([t1, t2]) => ({ a: t1, b: t2 }));
}

// shortcut: exact enumeration below EXACT_BUDGET candidates; larger fields use
// randomized sampling capped by SAMPLE_TRIALS, plus a backtracking feasibility
// search capped by HARD_STEPS for hard rules. Budgets are deterministic (no wall
// clock), so results depend only on the rng. Upgrade to a real local search if
// soft-rule optimization on large fields matters.
const EXACT_BUDGET = 60000;
const SAMPLE_TRIALS = 4000;
const HARD_STEPS = 200000;

function tupleLess(a, b) {
  if (a.length !== b.length) throw new Error('cost vectors differ in length');
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

function activeUnits(state) {
  const paused = state.paused || [];
  return (state.players || []).filter(p => !paused.includes(p.id));
}

const modeSpec = state => (state.mode === 'fixed'
  ? { sideSize: 1, minUnits: 2, pairsPerMatch: 2 }
  : { sideSize: 2, minUnits: 4, pairsPerMatch: 4 });

export function minActiveUnits(state) {
  return modeSpec(state).minUnits;
}

export function canGenerate(state) {
  return (state.courts ?? 2) >= 1 && activeUnits(state).length >= minActiveUnits(state);
}

const tokenHas = (id, tok, getAttr) => getAttr(id, tok.key) === tok.value;
const teamHas = (team, tok, getAttr) => team.some(id => tokenHas(id, tok, getAttr));

function withOffends(rule, team, getAttr) {
  if (team.length < 2) return false;
  const [x, y] = team;
  const xa = tokenHas(x, rule.a, getAttr), xb = tokenHas(x, rule.b, getAttr);
  const ya = tokenHas(y, rule.a, getAttr), yb = tokenHas(y, rule.b, getAttr);
  return rule.neg
    ? (xa && yb) || (ya && xb)
    : (xa && !yb) || (xb && !ya) || (ya && !xb) || (yb && !xa);
}

function againstOffence(rule, A, B, getAttr) {
  if (!rule.neg) {
    const offA = (teamHas(A, rule.a, getAttr) && !teamHas(B, rule.b, getAttr)) ||
      (teamHas(A, rule.b, getAttr) && !teamHas(B, rule.a, getAttr));
    const offB = (teamHas(B, rule.a, getAttr) && !teamHas(A, rule.b, getAttr)) ||
      (teamHas(B, rule.b, getAttr) && !teamHas(A, rule.a, getAttr));
    return { offA, offB };
  }
  const both = (teamHas(A, rule.a, getAttr) && teamHas(B, rule.b, getAttr)) ||
    (teamHas(A, rule.b, getAttr) && teamHas(B, rule.a, getAttr));
  return { offA: both, offB: both };
}

// Round key snapshots are plain { id: { key: value } } objects; anything else falls back to live players.
function roundSnapshot(round) {
  return round?.keys && typeof round.keys === 'object' && !Array.isArray(round.keys) ? round.keys : null;
}

function attrGetter(snapshot, state) {
  const map = snapshot
    ? new Map(Object.entries(snapshot).map(([id, keys]) => [id, keys && typeof keys === 'object' ? keys : {}]))
    : new Map((state?.players || []).map(p => [p.id, p.keys || {}]));
  return (id, key) => map.get(id)?.[key];
}

// Team-scope relative rule: missing values are offences; otherwise compare the partners.
function teamRelOffence(rule, team, getAttr) {
  if (team.length < 2) return null;
  const missing = team.filter(id => getAttr(id, rule.key) === undefined);
  if (missing.length) return { missing };
  const vals = team.map(id => getAttr(id, rule.key));
  const allSame = vals.every(v => v === vals[0]);
  return (rule.type === 'same' ? !allSame : allSame) ? {} : null;
}

// Match-scope relative rule over every opposing pair: missing values are offences.
function matchRelOffence(rule, A, B, getAttr) {
  const missing = [...A, ...B].filter(id => getAttr(id, rule.key) === undefined);
  if (missing.length) return { missing };
  for (const x of A) for (const y of B) {
    const eq = getAttr(x, rule.key) === getAttr(y, rule.key);
    if (rule.type === 'same' ? !eq : eq) return {};
  }
  return null;
}

// marks, when given, collects per-match/per-side { rule, count, ... } entries for roundViolationMarks.
function countRuleViolations(rule, matches, getAttr, history, marks = null) {
  let count = 0;
  const unitCharges = [];
  const addCharge = (team, n = 1) => unitCharges.push([team, n]);
  const mark = (mi, where, n = 1, extra = null) => {
    if (marks) marks[mi][where].push({ rule, count: n, ...(extra || {}) });
  };

  if (rule.type === 'with') {
    matches.forEach((m, mi) => {
      for (const side of ['a', 'b']) {
        if (withOffends(rule, m[side], getAttr)) {
          count++;
          addCharge(m[side]);
          mark(mi, side);
        }
      }
    });
  } else if (rule.type === 'against') {
    matches.forEach((m, mi) => {
      const { offA, offB } = againstOffence(rule, m.a, m.b, getAttr);
      if (offA || offB) {
        mark(mi, 'match');
        if (rule.neg) { count++; addCharge(m.a); addCharge(m.b); }
        else {
          count++;
          if (offA) addCharge(m.a);
          if (offB) addCharge(m.b);
        }
      }
    });
  } else if (rule.type === 'same' || rule.type === 'different') {
    if (rule.scope === 'team') {
      matches.forEach((m, mi) => {
        for (const side of ['a', 'b']) {
          const off = teamRelOffence(rule, m[side], getAttr);
          if (off) {
            count++;
            addCharge(m[side]);
            mark(mi, side, 1, off.missing ? { kind: 'missing', missing: off.missing } : null);
          }
        }
      });
    } else {
      matches.forEach((m, mi) => {
        const off = matchRelOffence(rule, m.a, m.b, getAttr);
        if (!off) return;
        count++;
        if (off.missing) {
          if (m.a.some(id => off.missing.includes(id))) addCharge(m.a);
          if (m.b.some(id => off.missing.includes(id))) addCharge(m.b);
          mark(mi, 'match', 1, { kind: 'missing', missing: off.missing });
        } else {
          addCharge(m.a); addCharge(m.b);
          mark(mi, 'match');
        }
      });
    }
  } else if (rule.type === 'repeat-partner') {
    matches.forEach((m, mi) => {
      for (const side of ['a', 'b']) {
        const team = m[side];
        const n = team.length === 2 ? history.partner(team[0], team[1]) : 0;
        if (n) { count += n; addCharge(team, n); mark(mi, side, n); }
      }
    });
  } else if (rule.type === 'repeat-opponent') {
    matches.forEach((m, mi) => {
      let n = 0;
      const met = marks ? [] : null;
      for (const x of m.a) for (const y of m.b) {
        const k = history.opp(x, y);
        if (k) { n += k; if (met) met.push([x, y, k]); }
      }
      if (n) { count += n; addCharge(m.a, n); addCharge(m.b, n); mark(mi, 'match', n, met ? { met } : null); }
    });
  }
  return { count, unitCharges };
}

function marksForRound(round, state, history) {
  const matches = round?.matches || [];
  const getAttr = attrGetter(roundSnapshot(round), state);
  const marks = matches.map(() => ({ match: [], a: [], b: [] }));
  for (const r of parseRulesCached(round?.rules || '').rules) countRuleViolations(r, matches, getAttr, history, marks);
  return marks;
}

// Attribute each rule break to a match (against / repeat-opponent rules) or a side
// (with / repeat-partner rules), using the round's rules/keys snapshot and prior rounds.
export function roundViolationMarks(round, state, priorRounds = []) {
  return marksForRound(round, state, pairHistory(priorRounds));
}

// Marks for every round in one incremental pass so rendering stays linear.
export function roundViolationMarksAll(rounds, state) {
  const history = pairHistory([]);
  return rounds.map(round => {
    const marks = marksForRound(round, state, history);
    history.addRound(round);
    return marks;
  });
}

function balanceValue(rule, strengths) {
  if (rule.type === 'balance-matches') {
    let value = 0;
    for (let i = 0; i < strengths.length; i += 2) value += Math.abs(strengths[i] - strengths[i + 1]);
    return value;
  }
  const arr = strengths.slice().sort((a, b) => a - b);
  let prefix = 0, spread = 0;
  for (let i = 0; i < arr.length; i++) { spread += arr[i] * i - prefix; prefix += arr[i]; }
  return spread;
}

function makeEvaluator(ctx) {
  const { rules, getAttr, history, ranks, activeIds, missed, preferPlay, lastBench, histBurden } = ctx;
  const strength = team => team.reduce((s, id) => s + (ranks.get(id) || 0), 0);

  // Each soft rule contributes one block of cost entries, blocks compared in rule order.
  // Hard feasibility is checked separately before a candidate is scored.
  return function evaluate(matches) {
    const selected = new Set();
    for (const m of matches) {
      for (const id of m.a) selected.add(id);
      for (const id of m.b) selected.add(id);
    }
    const charges = new Map();
    const chargeTeam = (team, n = 1) => { for (const id of team) charges.set(id, (charges.get(id) || 0) + n); };
    const blocks = [];
    let strengths = null;
    const getStrengths = () => {
      if (!strengths) {
        strengths = [];
        for (const m of matches) { strengths.push(strength(m.a)); strengths.push(strength(m.b)); }
      }
      return strengths;
    };

    for (const r of rules) {
      if (r.type === 'equal-games') {
        const list = activeIds.map(id => (missed.get(id) || 0) + (selected.has(id) ? 0 : 1));
        list.sort((a, b) => b - a);
        blocks.push(list);
      } else if (r.type === 'bench-fairly') {
        let pref = 0;
        for (const id of preferPlay) if (selected.has(id)) pref++;
        let benchSum = 0;
        for (const id of activeIds) if (!selected.has(id)) benchSum += lastBench.get(id) || 0;
        blocks.push([-pref, benchSum]);
      } else if (r.type === 'balance-teams' || r.type === 'balance-matches') {
        blocks.push([balanceValue(r, getStrengths())]);
      } else if (r.type === 'balance-partners') {
        let value = 0;
        for (const m of matches) for (const team of [m.a, m.b]) {
          const rs = team.map(id => ranks.get(id) || 0);
          value += Math.max(...rs) - Math.min(...rs);
        }
        blocks.push([value]);
      } else if (r.type === 'spread-breaks') {
        blocks.push(null); // filled in once all charges are known
      } else {
        const { count, unitCharges } = countRuleViolations(r, matches, getAttr, history);
        if (count) for (const [team, n] of unitCharges) chargeTeam(team, n);
        blocks.push([count]);
      }
    }

    const burdens = activeIds.map(id => (histBurden.get(id) || 0) + (charges.get(id) || 0));
    burdens.sort((a, b) => b - a);
    const cost = [];
    for (const block of blocks) cost.push(...(block || burdens));
    return { cost, charges, selected };
  };
}

// Find a hard-feasible round for large fields when random sampling misses it.
function makeHardFinder(activeIds, mode, hardRules, getAttr) {
  const withRules = hardRules.filter(r => r.type === 'with');
  const teamRel = hardRules.filter(r => (r.type === 'same' || r.type === 'different') && r.scope === 'team');
  const againstRules = hardRules.filter(r => r.type === 'against');
  const matchRel = hardRules.filter(r => (r.type === 'same' || r.type === 'different') && r.scope === 'match');
  let units;
  if (mode === 'fixed') {
    units = activeIds.map(id => [id]);
  } else {
    units = [];
    for (let i = 0; i < activeIds.length; i++) {
      for (let j = i + 1; j < activeIds.length; j++) {
        const team = [activeIds[i], activeIds[j]];
        if (withRules.some(r => withOffends(r, team, getAttr))) continue;
        if (teamRel.some(r => teamRelOffence(r, team, getAttr))) continue;
        units.push(team);
      }
    }
  }
  const compatible = (a, b) =>
    !againstRules.some(r => {
      const { offA, offB } = againstOffence(r, a, b, getAttr);
      return offA || offB;
    }) && !matchRel.some(r => matchRelOffence(r, a, b, getAttr));

  return function find(k, rng) {
    if (units.length < 2 * k) return null;
    const order = shuffle(units.slice(), rng);
    const used = new Set();
    const picked = [];
    let steps = 0;
    const overlaps = unit => unit.some(id => used.has(id));
    const exhausted = () => steps > HARD_STEPS;

    function search(start) {
      if (picked.length === k) return true;
      for (let i = start; i < order.length; i++) {
        if (++steps > HARD_STEPS) return false;
        const a = order[i];
        if (overlaps(a)) continue;
        for (const id of a) used.add(id);
        for (let j = i + 1; j < order.length; j++) {
          if (++steps > HARD_STEPS) {
            for (const id of a) used.delete(id);
            return false;
          }
          const b = order[j];
          if (overlaps(b) || !compatible(a, b)) continue;
          for (const id of b) used.add(id);
          picked.push({ a, b });
          if (search(i + 1)) return true;
          picked.pop();
          for (const id of b) used.delete(id);
          if (exhausted()) {
            for (const id of a) used.delete(id);
            return false;
          }
        }
        for (const id of a) used.delete(id);
      }
      return false;
    }

    return search(0) ? picked.map(m => ({ a: m.a.slice(), b: m.b.slice() })) : null;
  };
}

// Requested round charges, derived from the round's own rules/attribute snapshot and prior rounds.
export function roundCharges(round, state, priorRounds = []) {
  const charges = {};
  if (typeof round?.rules !== 'string') return charges;
  const getAttr = attrGetter(roundSnapshot(round), state);
  const history = pairHistory(priorRounds);
  const inRound = new Set([...(round.bench || []), ...(round.matches || []).flatMap(m => [...m.a, ...m.b])]);
  for (const rule of parseRulesCached(round.rules).rules) {
    if (rule.hard) continue;
    const { unitCharges } = countRuleViolations(rule, round.matches || [], getAttr, history);
    for (const [team, n] of unitCharges) {
      for (const id of team) if (inRound.has(id)) charges[id] = (charges[id] || 0) + n;
    }
  }
  return charges;
}

// Requested round rule violations, aggregated per rule and derived from the same marks the UI shows.
export function roundViolations(round, state, priorRounds = []) {
  const marks = roundViolationMarks(round, state, priorRounds);
  const out = new Map();
  const add = (mi, where) => {
    for (const e of marks[mi][where] || []) {
      const key = `${e.rule.hard ? 1 : 0}|${e.rule.label}`;
      let o = out.get(key);
      if (!o) out.set(key, o = { rule: e.rule.label, count: 0, hard: !!e.rule.hard, line: e.rule.line });
      o.count += e.count;
    }
  };
  marks.forEach((_, mi) => { for (const where of ['match', 'a', 'b']) add(mi, where); });
  return [...out.values()]
    .sort((x, y) => (y.hard ? 1 : 0) - (x.hard ? 1 : 0) || x.line - y.line)
    .map(({ rule, count, hard }) => (hard ? { rule, count, hard: true } : { rule, count }));
}

// Shared by generation and post-hoc rule checks so both judge rules identically.
function buildContext(state, rounds, rulesText = state.rules, keySnapshot = null) {
  const text = rulesText || '';
  const parsed = parseRulesCached(text);
  const validation = validateRules(state, parsed, { skipRoster: !!keySnapshot });
  if (validation.errors.length) return null;
  const mode = state.mode === 'fixed' ? 'fixed' : 'rotating';
  const active = activeUnits(state);
  const activeIds = active.map(p => p.id);
  const activeSet = new Set(activeIds);
  const rules = parsed.rules;
  const hardRules = rules.filter(r => r.hard);
  const softRules = rules.filter(r => !r.hard);

  const counts = new Map();
  const lastBench = new Map();
  const histBurden = new Map();
  // Rounds missed while eligible, seeded across late joiners and returning players
  // so they start level with the current roster instead of entering with a 0 backlog.
  const missed = new Map(activeIds.map(id => [id, 0]));
  const wasPresent = new Map(activeIds.map(id => [id, false]));
  rounds.forEach((r, i) => {
    const present = new Set(r.bench || []);
    const played = new Set();
    for (const m of r.matches) {
      for (const id of m.a) { counts.set(id, (counts.get(id) || 0) + 1); present.add(id); played.add(id); }
      for (const id of m.b) { counts.set(id, (counts.get(id) || 0) + 1); present.add(id); played.add(id); }
    }
    for (const id of r.bench || []) lastBench.set(id, i + 1);
    const here = activeIds.filter(id => present.has(id));
    const level = here.reduce((max, id) => (wasPresent.get(id) ? Math.max(max, missed.get(id)) : max), 0);
    for (const id of here) {
      if (!wasPresent.get(id)) missed.set(id, level);
      if (!played.has(id)) missed.set(id, missed.get(id) + 1);
      wasPresent.set(id, true);
    }
    for (const id of activeIds) if (!present.has(id)) wasPresent.set(id, false);
    const charges = roundCharges(r, state, rounds.slice(0, i));
    for (const [id, n] of Object.entries(charges)) histBurden.set(id, (histBurden.get(id) || 0) + n);
  });
  const lastRound = rounds[rounds.length - 1];
  const presentLast = lastRound
    ? new Set([...(lastRound.bench || []), ...lastRound.matches.flatMap(m => [...m.a, ...m.b])])
    : null;
  if (presentLast) {
    // Anyone absent from the latest round (new or back from a pause) counts as just rested.
    for (const id of activeIds) if (!presentLast.has(id)) lastBench.set(id, rounds.length);
    const peers = activeIds.filter(id => presentLast.has(id));
    const level = peers.reduce((m, id) => Math.max(m, missed.get(id)), 0);
    for (const id of activeIds) if (!presentLast.has(id)) missed.set(id, level);
  }
  const preferPlay = new Set(rounds.length ? (rounds[rounds.length - 1].bench || []) : []);
  const history = pairHistory(rounds);
  const getAttr = attrGetter(keySnapshot, state);
  const standings = computeStandings(active, rounds);
  const ranks = new Map(standings.map(row => [row.id, row.rank]));
  const evaluate = makeEvaluator({
    rules: softRules, getAttr, history, ranks, activeIds, missed, preferPlay, lastBench, histBurden,
  });
  return {
    mode, active, activeIds, activeSet, evaluate, counts, rules, softRules, hardRules, rulesText: text, getAttr, history,
    hardOk: matches => hardRules.every(r => !countRuleViolations(r, matches, getAttr, history).count),
  };
}

export function generateRound(state, rng = Math.random) {
  const rounds = state.rounds || [];
  const ctx = buildContext(state, rounds);
  if (!ctx) return null;
  const { mode, activeIds, activeSet, evaluate, counts, rulesText, hardRules, hardOk, getAttr } = ctx;
  const maxK = Math.floor(Math.min(state.courts ?? 2, Math.floor(activeIds.length / (mode === 'fixed' ? 2 : 4))));
  if (maxK < 1) return null;
  let findHard = null;

  for (let k = maxK; k >= 1; k--) {
    const exactCount = mode === 'fixed'
      ? choose(activeIds.length, 2 * k) * pairingCount(2 * k)
      : choose(activeIds.length, 4 * k) * pairingCount(4 * k) * pairingCount(2 * k);
    let best = null;
    const consider = matches => {
      const res = evaluate(matches);
      if (!best || tupleLess(res.cost, best.cost)) best = { matches, cost: res.cost, selected: res.selected, charges: res.charges };
    };
    if (exactCount <= EXACT_BUDGET) {
      const gen = mode === 'fixed' ? fixedCandidates(activeIds, k) : rotatingCandidates(activeIds, k);
      for (const matches of gen) if (hardOk(matches)) consider(matches);
    } else {
      let feasibleSeen = false;
      // Rejection-sample hard-feasible arrangements, then optimize soft rules over them.
      for (let trial = 0; trial < SAMPLE_TRIALS; trial++) {
        const matches = sampleCandidate(activeIds, k, mode, counts, rng);
        if (!hardOk(matches)) continue;
        feasibleSeen = true;
        consider(matches);
      }
      if (!feasibleSeen && hardRules.length) {
        if (!findHard) findHard = makeHardFinder(activeIds, mode, hardRules, getAttr);
        for (let trial = 0; trial < SAMPLE_TRIALS; trial++) {
          const matches = findHard(k, rng);
          if (!matches) break;
          consider(matches);
        }
      }
    }
    if (!best) continue;

    return {
      matches: best.matches.map(m => ({ a: m.a.slice(), b: m.b.slice() })),
      bench: activeIds.filter(id => !best.selected.has(id)),
      rules: rulesText,
      keys: Object.fromEntries((state.players || []).map(p => [p.id, { ...(p.keys || {}) }])),
    };
  }
  return null;
}

// Manually swap two player slots in any round. Only bench and unscored-match slots
// are swappable; same-team pairs are ignored. Violations are derived, so nothing to recheck.
export function swapRound(state, ri, a, b) {
  const rounds = state.rounds || [];
  const round = rounds[ri];
  if (!round || typeof round.rules !== 'string') return false;
  const slot = s => {
    if (!s) return null;
    if (s.bench !== undefined) {
      return s.bench >= 0 && s.bench < round.bench.length ? { arr: round.bench, idx: s.bench } : null;
    }
    const m = round.matches[s.mi];
    if (!m || (s.side !== 'a' && s.side !== 'b') || hasScore(m['s' + s.side])) return null;
    const arr = m[s.side];
    return s.idx >= 0 && s.idx < arr.length ? { arr, idx: s.idx } : null;
  };
  const ra = slot(a), rb = slot(b);
  if (!ra || !rb || ra.arr === rb.arr) return false;
  [ra.arr[ra.idx], rb.arr[rb.idx]] = [rb.arr[rb.idx], ra.arr[ra.idx]];
  return true;
}
