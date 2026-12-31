import { parseRules, validateRules, evaluateRules } from './rules.js';
import { attrGetter, deriveHistory } from './derive.js';
import { hasScore } from './standings.js';

// shortcut: random restarts + hill climbing with swap moves; deterministic budgets so results
// depend only on the rng. Upgrade to exact search if optimality on small fields matters.
const RESTARTS = 8;
const STEPS = 25;
const NEIGHBORS = 6;

// Deterministic PRNG so a generated round can be reproduced from its seed.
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
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

function activeUnits(state) {
  return (state.players || []).filter(p => !p.paused);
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

// A candidate round is a flat permutation of active player ids: the first k * perMatch
// slots are the match slots in order, the rest is the bench.
function toMatches(arr, k, perMatch) {
  const matches = [];
  for (let i = 0; i < k; i++) {
    const o = i * perMatch;
    matches.push(perMatch === 2
      ? { a: [arr[o]], b: [arr[o + 1]] }
      : { a: [arr[o], arr[o + 1]], b: [arr[o + 2], arr[o + 3]] });
  }
  return matches;
}

function swap(arr, i, j) {
  [arr[i], arr[j]] = [arr[j], arr[i]];
}

// Shared by generation and post-hoc rule checks so both judge rules identically.
function buildContext(state, rounds) {
  const parsed = parseRules(state.rulesText ?? '');
  if (parsed.errors.length) return null;
  if (validateRules(state, parsed.rules).errors.length) return null;
  const mode = state.mode === 'fixed' ? 'fixed' : 'rotating';
  const activeIds = activeUnits(state).map(p => p.id);
  const ctx = { ...deriveHistory(state, rounds), activeIds, getAttr: attrGetter(state) };
  const evaluate = matches => evaluateRules(parsed.rules, matches, ctx);
  return { mode, activeIds, evaluate };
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
  const { mode, activeIds, evaluate } = ctx;
  const perMatch = mode === 'fixed' ? 2 : 4;
  const maxK = Math.floor(Math.min(state.courts ?? 2, Math.floor(activeIds.length / perMatch)));
  if (maxK < 1) return null;

  for (let k = maxK; k >= 1; k--) {
    const score = arr => {
      const res = evaluate(toMatches(arr, k, perMatch));
      return [res.hard, ...res.cost];
    };
    /** @type {string[] | null} */
    let best = null;
    /** @type {number[] | null} */
    let bestCost = null;
    let ties = 0;
    const consider = (arr, cost) => {
      if (cost[0] > 0) return;
      // Reservoir-sample equally good arrangements so the rng varies ties.
      const cmp = bestCost ? tupleCompare(cost, bestCost) : -1;
      if (cmp < 0) { best = arr.slice(); bestCost = cost; ties = 1; }
      else if (cmp === 0) { ties++; if (rng() < 1 / ties) { best = arr.slice(); bestCost = cost; } }
    };
    for (let restart = 0; restart < RESTARTS; restart++) {
      const arr = shuffle(activeIds.slice(), rng);
      let cost = score(arr);
      consider(arr, cost);
      for (let step = 0; step < STEPS; step++) {
        let bi = -1, bj = -1;
        /** @type {number[] | null} */
        let bc = null;
        for (let n = 0; n < NEIGHBORS; n++) {
          const i = Math.floor(rng() * arr.length), j = Math.floor(rng() * arr.length);
          if (i === j) continue;
          swap(arr, i, j);
          const c = score(arr);
          swap(arr, i, j);
          if (tupleCompare(c, cost) < 0 && (!bc || tupleCompare(c, bc) < 0)) { bi = i; bj = j; bc = c; }
        }
        if (bc) { swap(arr, bi, bj); cost = bc; }
        else {
          // Kick: accept a random swap to leave a local minimum.
          const i = Math.floor(rng() * arr.length), j = Math.floor(rng() * arr.length);
          if (i === j) continue;
          swap(arr, i, j);
          cost = score(arr);
        }
        consider(arr, cost);
      }
    }
    if (!best || !bestCost) continue;

    const chosen = /** @type {string[]} */ (best);
    const used = new Set(chosen.slice(0, k * perMatch));
    return { matches: toMatches(chosen, k, perMatch), bench: activeIds.filter(id => !used.has(id)) };
  }
  return null;
}

// Manually swap two player slots in any round. Only bench and unscored-match slots
// are swappable; same-team pairs are ignored. Violations are derived, so nothing to recheck.
export function swapRound(state, ri, a, b) {
  const rounds = state.rounds || [];
  const round = rounds[ri];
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
  return true;
}
