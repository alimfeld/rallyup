export const hasScore = v => (typeof v === 'number' || typeof v === 'string') && String(v).trim() !== '' && Number.isFinite(Number(v));
export function isMatchDone(m) {
  return hasScore(m.sa) && hasScore(m.sb);
}

// Ranked by win %, then point difference (draws count as half a win).
export function computeStandings(players, rounds) {
  const rows = new Map(players.map(p => [p.id, { id: p.id, name: p.name, points: 0, against: 0, wins: 0, losses: 0, draws: 0, played: 0, diff: 0, pct: 0 }]));
  for (const r of rounds) for (const m of r.matches) {
    const done = isMatchDone(m);
    const sa = done ? Number(m.sa) : 0, sb = done ? Number(m.sb) : 0;
    const add = (x, sf, sA) => {
      x.played++;
      if (!done) return;
      x.points += sf; x.against += sA;
      if (sf > sA) x.wins++; else if (sf < sA) x.losses++; else x.draws++;
    };
    for (const id of m.a) { const x = rows.get(id); if (x) add(x, sa, sb); }
    for (const id of m.b) { const x = rows.get(id); if (x) add(x, sb, sa); }
  }
  const scored = x => x.wins + x.losses + x.draws;
  for (const x of rows.values()) {
    x.diff = x.points - x.against;
    if (scored(x)) x.pct = (x.wins + x.draws / 2) / scored(x);
  }
  const same = (x, y) =>
    !!scored(x) === !!scored(y) &&
    Math.abs(x.pct - y.pct) <= 1e-9 && x.diff === y.diff;
  const sorted = [...rows.values()].sort((x, y) =>
    (scored(y) ? 1 : 0) - (scored(x) ? 1 : 0) ||
    y.pct - x.pct || y.diff - x.diff || x.name.localeCompare(y.name));
  let prev = null, prevRank = 0;
  sorted.forEach((row, i) => {
    if (!prev || !same(row, prev)) { prevRank = i + 1; prev = row; }
    row.rank = prevRank;
  });
  return sorted;
}

export const TAG_RE = /^[\p{L}\p{N}_-]+$/u;

function parseTagToken(token) {
  if (!token || token[0] !== '#') return null;
  const body = token.slice(1);
  return TAG_RE.test(body) ? body.toLowerCase() : null;
}

// Rules are one per line, top to bottom = highest to lowest soft priority:
//   [hard:] #a [not] with|against #b
//   equal games | bench fairly | not repeat partner | not repeat opponent
//   spread rule breaks | balance teams | balance matches
const BUILTIN_RULES = {
  'equal games': { type: 'equal-games', label: 'equal games' },
  'bench fairly': { type: 'bench-fairly', label: 'bench fairly' },
  'not repeat partner': { type: 'repeat-partner', label: 'not repeat partner' },
  'not repeat opponent': { type: 'repeat-opponent', label: 'not repeat opponent' },
  'spread rule breaks': { type: 'spread-breaks', label: 'spread rule breaks' },
  'balance teams': { type: 'balance-teams', label: 'balance teams' },
  'balance matches': { type: 'balance-matches', label: 'balance matches' },
};

const DEFAULT_RULES = ['equal games', 'bench fairly', 'not repeat partner', 'not repeat opponent', 'spread rule breaks'];
export function defaultRules(mode = 'rotating') {
  return DEFAULT_RULES.filter(n => mode !== 'fixed' || n !== 'not repeat partner').join('\n');
}

export function parseRules(text) {
  const rules = [], errors = [];
  const lines = String(text || '').split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = idx + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    let hard = false, body = trimmed;
    const prefix = trimmed.match(/^hard\s*:\s*(.*)$/i);
    if (prefix) { hard = true; body = prefix[1].trim(); }
    if (!body) { errors.push({ line, message: 'Missing rule' }); return; }
    const parts = body.split(/\s+/);
    const lower = parts.map(x => x.toLowerCase());
    const t1 = parseTagToken(parts[0]);
    const t2 = parseTagToken(parts[parts.length - 1]);
    const looksTagged = parts[0][0] === '#' || parts[parts.length - 1][0] === '#';
    let rule = null;
    if (looksTagged) {
      let neg = false, assoc = null;
      if (parts.length === 3 && (lower[1] === 'with' || lower[1] === 'against')) assoc = lower[1];
      else if (parts.length === 4 && lower[1] === 'not' && (lower[2] === 'with' || lower[2] === 'against')) { neg = true; assoc = lower[2]; }
      if (!assoc) errors.push({ line, message: 'Expected #a [not] with|against #b' });
      else if (!t1 || !t2) errors.push({ line, message: 'Tags use letters, digits, _ or - after #' });
      else {
        rule = { type: assoc, a: t1, b: t2, neg, hard, line, label: `#${t1}${neg ? ' not' : ''} ${assoc} #${t2}` };
      }
    } else {
      const builtin = BUILTIN_RULES[lower.join(' ')];
      if (!builtin) errors.push({ line, message: 'Unknown rule' });
      else if (hard) errors.push({ line, message: 'Objectives cannot be hard' });
      else rule = { type: builtin.type, hard: false, line, label: builtin.label };
    }
    if (rule) rules.push(rule);
  });
  return { rules, errors };
}

export function validateRules(state, parsed = parseRules(state.rules)) {
  const mode = state.mode === 'fixed' ? 'fixed' : 'rotating';
  const errors = [...parsed.errors];
  for (const r of parsed.rules) {
    if (mode === 'fixed' && (r.type === 'with' || r.type === 'repeat-partner')) {
      errors.push({ line: r.line, message: 'Partner rules require Doubles' });
    } else if (mode === 'fixed' && r.type === 'balance-teams') {
      errors.push({ line: r.line, message: 'balance teams requires Doubles' });
    }
  }
  const activeTags = new Set();
  for (const p of state.players || []) {
    if ((state.paused || []).includes(p.id)) continue;
    for (const t of p.tags || []) activeTags.add(t);
  }
  const missing = new Map();
  for (const r of parsed.rules) {
    for (const t of [r.a, r.b]) {
      if (t && !activeTags.has(t) && !missing.has(t)) missing.set(t, r.line);
    }
  }
  const unit = mode === 'fixed' ? 'side' : 'player';
  const warnings = [...missing].map(([tag, line]) => ({ line, message: `No active ${unit} has #${tag}` }));
  return { errors, warnings };
}

export function needsScores(state, parsed = parseRules(state.rules)) {
  return parsed.rules.some(r => r.type === 'balance-teams' || r.type === 'balance-matches');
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
  for (const r of rounds) for (const m of r.matches) {
    if (m.a.length > 1) inc(partner, m.a[0], m.a[1]);
    if (m.b.length > 1) inc(partner, m.b[0], m.b[1]);
    for (const x of m.a) for (const y of m.b) inc(opp, x, y);
  }
  return {
    partner: (a, b) => partner.get(key(a, b)) || 0,
    opp: (a, b) => opp.get(key(a, b)) || 0,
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

export function minActiveUnits(state) {
  return state.mode === 'fixed' ? 2 : 4;
}

export function canGenerate(state) {
  return (state.courts ?? 2) >= 1 && activeUnits(state).length >= minActiveUnits(state);
}

function teamHas(team, tag, hasTag) {
  return team.some(id => hasTag(id, tag));
}

function withOffends(rule, team, hasTag) {
  if (team.length < 2) return false;
  const [x, y] = team;
  const xa = hasTag(x, rule.a), xb = hasTag(x, rule.b);
  const ya = hasTag(y, rule.a), yb = hasTag(y, rule.b);
  return rule.neg
    ? (xa && yb) || (ya && xb)
    : (xa && !yb) || (xb && !ya) || (ya && !xb) || (yb && !xa);
}

function againstOffence(rule, A, B, hasTag) {
  if (!rule.neg) {
    const offA = (teamHas(A, rule.a, hasTag) && !teamHas(B, rule.b, hasTag)) ||
      (teamHas(A, rule.b, hasTag) && !teamHas(B, rule.a, hasTag));
    const offB = (teamHas(B, rule.a, hasTag) && !teamHas(A, rule.b, hasTag)) ||
      (teamHas(B, rule.b, hasTag) && !teamHas(A, rule.a, hasTag));
    return { offA, offB };
  }
  const both = (teamHas(A, rule.a, hasTag) && teamHas(B, rule.b, hasTag)) ||
    (teamHas(A, rule.b, hasTag) && teamHas(B, rule.a, hasTag));
  return { offA: both, offB: both };
}

// Round tag snapshots are plain { id: [tag] } objects; anything else falls back to live players.
function roundSnapshot(round) {
  return round?.tags && typeof round.tags === 'object' && !Array.isArray(round.tags) ? round.tags : null;
}

function tagHasher(snapshot, state) {
  const tagSets = snapshot
    ? new Map(Object.entries(snapshot).map(([id, tags]) => [id, new Set(tags || [])]))
    : new Map((state?.players || []).map(p => [p.id, new Set(p.tags || [])]));
  return (id, tag) => !!tagSets.get(id)?.has(tag);
}

// marks, when given, collects per-match/per-side { rule, count } entries for roundViolationMarks.
function countRuleViolations(rule, matches, hasTag, history, marks = null) {
  let count = 0;
  const unitCharges = [];
  const addCharge = (team, n = 1) => unitCharges.push([team, n]);
  const mark = (mi, where, n = 1) => { if (marks) marks[mi][where].push({ rule, count: n }); };

  if (rule.type === 'with') {
    matches.forEach((m, mi) => {
      for (const side of ['a', 'b']) {
        if (withOffends(rule, m[side], hasTag)) {
          count++;
          addCharge(m[side]);
          mark(mi, side);
        }
      }
    });
  } else if (rule.type === 'against') {
    matches.forEach((m, mi) => {
      const { offA, offB } = againstOffence(rule, m.a, m.b, hasTag);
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
      for (const x of m.a) for (const y of m.b) n += history.opp(x, y);
      if (n) { count += n; addCharge(m.a, n); addCharge(m.b, n); mark(mi, 'match', n); }
    });
  }
  return { count, unitCharges };
}

// Attribute each rule break to a match (against / repeat-opponent rules) or a side
// (with / repeat-partner rules), using the round's rules/tags snapshot and prior rounds.
export function roundViolationMarks(round, state, priorRounds = []) {
  const matches = round?.matches || [];
  const hasTag = tagHasher(roundSnapshot(round), state);
  const marks = matches.map(() => ({ match: [], a: [], b: [] }));
  const history = pairHistory(priorRounds);
  for (const r of parseRules(round?.rules || '').rules) countRuleViolations(r, matches, hasTag, history, marks);
  return marks;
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
  const { rules, hasTag, history, ranks, activeIds, missed, preferPlay, lastBench, histBurden } = ctx;
  const strength = team => team.reduce((s, id) => s + (ranks.get(id) || 0), 0);

  // Each rule contributes one block of cost entries, blocks compared in rule order.
  return function evaluate(matches, withSummary = false) {
    const selected = new Set();
    for (const m of matches) {
      for (const id of m.a) selected.add(id);
      for (const id of m.b) selected.add(id);
    }
    const charges = new Map();
    const chargeTeam = (team, n = 1) => { for (const id of team) charges.set(id, (charges.get(id) || 0) + n); };
    const outcomes = withSummary ? [] : null;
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
      } else if (r.type === 'spread-breaks') {
        blocks.push(null); // filled in once all charges are known
      } else {
        const { count, unitCharges } = countRuleViolations(r, matches, hasTag, history);
        if (r.hard) {
          if (!count) continue;
          if (!outcomes) return null;
          outcomes.push({ rule: r.label, count, hard: true });
          continue;
        }
        if (count) {
          for (const [team, n] of unitCharges) chargeTeam(team, n);
          if (outcomes) outcomes.push({ rule: r.label, count });
        }
        blocks.push([count]);
      }
    }

    const burdens = activeIds.map(id => (histBurden.get(id) || 0) + (charges.get(id) || 0));
    burdens.sort((a, b) => b - a);
    const cost = [];
    for (const block of blocks) cost.push(...(block || burdens));
    return { cost, charges, outcomes, selected };
  };
}

// Find a hard-feasible round for large fields when random sampling misses it.
function makeHardFinder(activeIds, mode, hardRules, hasTag) {
  const withRules = hardRules.filter(r => r.type === 'with');
  const againstRules = hardRules.filter(r => r.type === 'against');
  let units;
  if (mode === 'fixed') {
    units = activeIds.map(id => [id]);
  } else {
    units = [];
    for (let i = 0; i < activeIds.length; i++) {
      for (let j = i + 1; j < activeIds.length; j++) {
        const team = [activeIds[i], activeIds[j]];
        if (!withRules.some(r => withOffends(r, team, hasTag))) units.push(team);
      }
    }
  }
  const compatible = (a, b) => !againstRules.some(r => {
    const { offA, offB } = againstOffence(r, a, b, hasTag);
    return offA || offB;
  });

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

// Shared by generation and manual-edit re-checks so both judge rules identically.
function buildContext(state, rounds, rulesText = state.rules, tagSnapshot = null) {
  const text = rulesText || '';
  const parsed = parseRules(text);
  const validation = validateRules(state, parsed);
  if (validation.errors.length) return null;
  const mode = state.mode === 'fixed' ? 'fixed' : 'rotating';
  const active = activeUnits(state);
  const activeIds = active.map(p => p.id);
  const activeSet = new Set(activeIds);
  const rules = parsed.rules;
  const hardRules = rules.filter(r => r.hard);

  const counts = new Map();
  const eligible = new Map();
  const lastBench = new Map();
  const histBurden = new Map();
  rounds.forEach((r, i) => {
    const present = new Set(r.bench || []);
    for (const m of r.matches) {
      for (const id of m.a) { counts.set(id, (counts.get(id) || 0) + 1); present.add(id); }
      for (const id of m.b) { counts.set(id, (counts.get(id) || 0) + 1); present.add(id); }
    }
    for (const id of present) eligible.set(id, (eligible.get(id) || 0) + 1);
    for (const id of r.bench || []) lastBench.set(id, i + 1);
    for (const [id, n] of Object.entries(r.charges || {})) {
      if (Number.isInteger(n) && n > 0) histBurden.set(id, (histBurden.get(id) || 0) + n);
    }
  });
  // Rounds missed while eligible, so late joiners and paused players start level.
  const missed = new Map(activeIds.map(id => [id, (eligible.get(id) || 0) - (counts.get(id) || 0)]));
  // Anyone absent from the latest round (new or back from a pause) counts as just rested.
  const lastRound = rounds[rounds.length - 1];
  if (lastRound) {
    const present = new Set([...(lastRound.bench || []), ...lastRound.matches.flatMap(m => [...m.a, ...m.b])]);
    for (const id of activeIds) if (!present.has(id)) lastBench.set(id, rounds.length);
  }
  const preferPlay = new Set(rounds.length ? (rounds[rounds.length - 1].bench || []) : []);
  const history = pairHistory(rounds);
  const hasTag = tagHasher(tagSnapshot, state);
  const standings = computeStandings(active, rounds);
  const ranks = new Map(standings.map(row => [row.id, row.rank]));
  const evaluate = makeEvaluator({
    rules, hasTag, history, ranks, activeIds, missed, preferPlay, lastBench, histBurden,
  });
  return { mode, active, activeIds, activeSet, evaluate, counts, rules, rulesText: text, hardRules, hasTag };
}

export function generateRound(state, rng = Math.random) {
  const rounds = state.rounds || [];
  const ctx = buildContext(state, rounds);
  if (!ctx) return null;
  const { mode, active, activeIds, activeSet, evaluate, counts, rulesText, hardRules, hasTag } = ctx;
  const maxK = Math.floor(Math.min(state.courts ?? 2, Math.floor(active.length / (mode === 'fixed' ? 2 : 4))));
  if (maxK < 1) return null;
  let findHard = null;

  for (let k = maxK; k >= 1; k--) {
    const exactCount = mode === 'fixed'
      ? choose(activeIds.length, 2 * k) * pairingCount(2 * k)
      : choose(activeIds.length, 4 * k) * pairingCount(4 * k) * pairingCount(2 * k);
    let best = null;
    const consider = matches => {
      const res = evaluate(matches);
      if (res && (!best || tupleLess(res.cost, best.cost))) best = { matches, cost: res.cost };
    };
    if (exactCount <= EXACT_BUDGET) {
      const gen = mode === 'fixed' ? fixedCandidates(activeIds, k) : rotatingCandidates(activeIds, k);
      for (const matches of gen) consider(matches);
    } else {
      for (let trial = 0; trial < SAMPLE_TRIALS; trial++) consider(sampleCandidate(activeIds, k, mode, counts, rng));
      if (!best && hardRules.length) {
        if (!findHard) findHard = makeHardFinder(activeIds, mode, hardRules, hasTag);
        for (let trial = 0; trial < SAMPLE_TRIALS; trial++) {
          const matches = findHard(k, rng);
          if (!matches) break;
          consider(matches);
        }
      }
    }
    if (!best) continue;

    const res = evaluate(best.matches, true);
    const charges = {};
    for (const [id, n] of res.charges) if (n > 0 && activeSet.has(id)) charges[id] = n;
    return {
      matches: best.matches.map(m => ({ a: m.a.slice(), b: m.b.slice() })),
      bench: activeIds.filter(id => !res.selected.has(id)),
      violations: res.outcomes || [],
      charges,
      rules: rulesText,
      tags: Object.fromEntries((state.players || []).map(p => [p.id, (p.tags || []).slice()])),
    };
  }
  return null;
}

// Recompute a round's violations/charges against its rules snapshot and the rounds
// before it, so deleted earlier rounds stay consistent.
function roundCheck(state, ri) {
  const rounds = state.rounds || [];
  const round = rounds[ri];
  if (!round || typeof round.rules !== 'string') return null;
  const ctx = buildContext(state, rounds.slice(0, ri), round.rules, roundSnapshot(round));
  if (!ctx) return null;
  const res = ctx.evaluate(round.matches, true);
  const inRound = new Set([...round.bench, ...round.matches.flatMap(m => [...m.a, ...m.b])]);
  const charges = {};
  for (const [id, n] of res.charges) if (n > 0 && inRound.has(id)) charges[id] = n;
  return { violations: res.outcomes || [], charges };
}

export function recheckRounds(state, from = 0) {
  const rounds = state.rounds || [];
  for (let ri = from; ri < rounds.length; ri++) {
    const check = roundCheck(state, ri);
    if (!check) continue;
    rounds[ri].violations = check.violations;
    rounds[ri].charges = check.charges;
  }
}

// Manually swap two player slots in the last round. Only bench and unscored-match slots
// are swappable; same-team pairs are ignored.
export function swapLastRound(state, a, b) {
  const rounds = state.rounds || [];
  const round = rounds[rounds.length - 1];
  if (!round) return false;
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
  const check = roundCheck(state, rounds.length - 1);
  if (!check) {
    [ra.arr[ra.idx], rb.arr[rb.idx]] = [rb.arr[rb.idx], ra.arr[ra.idx]];
    return false;
  }
  round.violations = check.violations;
  round.charges = check.charges;
  return true;
}
