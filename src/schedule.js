import {
  RULE_TYPES, validateRules, countRuleViolations, cloneRule,
  withOffends, againstOffence, teamRelOffence, matchRelOffence,
} from './rules.js';
import { pairHistory, attrGetter } from './history.js';
import { computeStandings, hasScore } from './standings.js';
import { roundChargesWithHistory } from './derive.js';

// shortcut: exact enumeration below EXACT_BUDGET candidates; larger fields use
// randomized sampling capped by SAMPLE_TRIALS, plus a backtracking feasibility
// search capped by HARD_STEPS for hard rules. Budgets are deterministic (no wall
// clock), so results depend only on the rng. Upgrade to a real local search if
// soft-rule optimization on large fields matters.
const EXACT_BUDGET = 60000;
const SAMPLE_TRIALS = 4000;
const HARD_STEPS = 200000;

// Deterministic PRNG so a generated round can be reproduced from its stored seed.
export function rngFromSeed(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function tupleCompare(a, b) {
  if (a.length !== b.length) throw new Error('cost vectors differ in length');
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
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
    /** @type {number[] | null} */
    let strengths = null;
    const getStrengths = () => {
      if (!strengths) {
        strengths = [];
        for (const m of matches) { strengths.push(strength(m.a)); strengths.push(strength(m.b)); }
      }
      return strengths;
    };
    const ec = { matches, activeIds, selected, missed, preferPlay, lastBench, ranks, getAttr, history, chargeTeam, getStrengths };
    const blocks = [];
    for (const r of rules) {
      const desc = RULE_TYPES[r.type];
      blocks.push(desc?.score ? desc.score(r, ec) : [0]);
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

// Shared by generation and post-hoc rule checks so both judge rules identically.
function buildContext(state, rounds) {
  const rules = state.rules || [];
  if ((state.rulesErrors || []).length) return null;
  if (validateRules(state, rules).errors.length) return null;
  const mode = state.mode === 'fixed' ? 'fixed' : 'rotating';
  const active = activeUnits(state);
  const activeIds = active.map(p => p.id);
  const hardRules = rules.filter(r => r.hard);
  const softRules = rules.filter(r => !r.hard);

  const counts = new Map();
  const lastBench = new Map();
  const histBurden = new Map();
  // Rounds missed while eligible, seeded across late joiners and returning players
  // so they start level with the current roster instead of entering with a 0 backlog.
  const missed = new Map(activeIds.map(id => [id, 0]));
  const wasPresent = new Map(activeIds.map(id => [id, false]));
  const priorHistory = pairHistory([]);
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
    const charges = roundChargesWithHistory(r, state, priorHistory);
    for (const [id, n] of Object.entries(charges)) histBurden.set(id, (histBurden.get(id) || 0) + n);
    priorHistory.addRound(r);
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
  const getAttr = attrGetter(null, state);
  const standings = computeStandings(active, rounds);
  const ranks = new Map(standings.map(row => [row.id, row.rank]));
  const evaluate = makeEvaluator({
    rules: softRules, getAttr, history, ranks, activeIds, missed, preferPlay, lastBench, histBurden,
  });
  return {
    mode, activeIds, evaluate, counts, rules, hardRules, getAttr, history,
    hardOk: matches => hardRules.every(r => !countRuleViolations(r, matches, getAttr, history).count),
  };
}

/**
 * @param {import('./types').TournamentState} state
 * @param {() => number} rng
 * @returns {import('./types').Round | null}
 */
export function generateRound(state, rng = Math.random) {
  const rounds = state.rounds || [];
  const ctx = buildContext(state, rounds);
  if (!ctx) return null;
  const { mode, activeIds, evaluate, counts, rules, hardRules, hardOk, getAttr } = ctx;
  const maxK = Math.floor(Math.min(state.courts ?? 2, Math.floor(activeIds.length / (mode === 'fixed' ? 2 : 4))));
  if (maxK < 1) return null;
  /** @type {any} */
  let findHard = null;

  for (let k = maxK; k >= 1; k--) {
    const exactCount = mode === 'fixed'
      ? choose(activeIds.length, 2 * k) * pairingCount(2 * k)
      : choose(activeIds.length, 4 * k) * pairingCount(4 * k) * pairingCount(2 * k);
    /** @type {any} */
    let best = null;
    let ties = 0;
    // Reservoir-sample equally optimal arrangements so the seed varies ties while staying reproducible.
    const consider = matches => {
      const res = evaluate(matches);
      const cmp = best ? tupleCompare(res.cost, best.cost) : -1;
      if (cmp < 0) {
        best = { matches, cost: res.cost, selected: res.selected, charges: res.charges };
        ties = 1;
      } else if (cmp === 0) {
        ties++;
        if (rng() < 1 / ties) best = { matches, cost: res.cost, selected: res.selected, charges: res.charges };
      }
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
      rules: rules.map(cloneRule),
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
  if (!round || !Array.isArray(round.rules)) return false;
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
