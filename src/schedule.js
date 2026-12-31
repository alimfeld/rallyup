import { parseRulesCached, validateRules, evaluateRules } from './rules.js';
import { modeOf } from './modes.js';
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

// Compare hard breaks first, then per-rule cost blocks in rule order (element-wise within a block).
function compareCosts(a, b) {
  if (a.hard !== b.hard) return a.hard < b.hard ? -1 : 1;
  for (let i = 0; i < a.blocks.length; i++) {
    const x = a.blocks[i] || [], y = b.blocks[i] || [];
    for (let j = 0; j < Math.max(x.length, y.length); j++) {
      const d = (x[j] ?? 0) - (y[j] ?? 0);
      if (d) return d < 0 ? -1 : 1;
    }
  }
  return 0;
}

function activeUnits(state) {
  return (state.players || []).filter(p => !p.paused);
}

export function minActiveUnits(state) {
  return modeOf(state?.mode).minUnits;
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
  const parsed = parseRulesCached(state.rulesText ?? '');
  if (parsed.errors.length) return null;
  if (validateRules(state, parsed.rules).errors.length) return null;
  const activeIds = activeUnits(state).map(p => p.id);
  const ctx = { ...deriveHistory(state, rounds), activeIds, getAttr: attrGetter(state) };
  const evaluate = matches => evaluateRules(parsed.rules, matches, ctx);
  return { sideSize: modeOf(state.mode).sideSize, activeIds, evaluate };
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
  const { sideSize, activeIds, evaluate } = ctx;
  const perMatch = sideSize * 2;
  const maxK = Math.floor(Math.min(state.courts ?? 2, Math.floor(activeIds.length / perMatch)));
  if (maxK < 1) return null;

  for (let k = maxK; k >= 1; k--) {
    const score = arr => {
      const res = evaluate(toMatches(arr, k, perMatch));
      return { hard: res.hard, blocks: res.blocks };
    };
    /** @type {string[] | null} */
    let best = null;
    /** @type {{ hard: number, blocks: number[][] } | null} */
    let bestCost = null;
    let ties = 0;
    const consider = (arr, cost) => {
      if (cost.hard > 0) return;
      // Reservoir-sample equally good arrangements so the rng varies ties.
      const cmp = bestCost ? compareCosts(cost, bestCost) : -1;
      if (cmp < 0) { best = arr.slice(); bestCost = cost; ties = 1; }
      else if (cmp === 0) { ties++; if (rng() < 1 / ties) { best = arr.slice(); bestCost = cost; } }
    };
    for (let restart = 0; restart < RESTARTS; restart++) {
      const arr = shuffle(activeIds.slice(), rng);
      let cost = score(arr);
      consider(arr, cost);
      for (let step = 0; step < STEPS; step++) {
        let bi = -1, bj = -1;
        /** @type {{ hard: number, blocks: number[][] } | null} */
        let bc = null;
        for (let n = 0; n < NEIGHBORS; n++) {
          const i = Math.floor(rng() * arr.length), j = Math.floor(rng() * arr.length);
          if (i === j) continue;
          swap(arr, i, j);
          const c = score(arr);
          swap(arr, i, j);
          if (compareCosts(c, cost) < 0 && (!bc || compareCosts(c, bc) < 0)) { bi = i; bj = j; bc = c; }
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

// Manually swap two slots in any round, returning the next state (or null if nothing changes).
// Only bench and unscored-match slots are swappable; same-team pairs are ignored.
// Violations are derived, so nothing to recheck.
export function swapRound(state, ri, a, b) {
  const round = state.rounds?.[ri];
  if (!round) return null;
  const slot = s => {
    if (!s) return null;
    if (s.bench !== undefined) {
      return s.bench >= 0 && s.bench < round.bench.length ? { bench: s.bench, idx: s.bench } : null;
    }
    const m = round.matches[s.mi];
    if (!m || (s.side !== 'a' && s.side !== 'b') || hasScore(m['s' + s.side])) return null;
    if (s.idx < 0 || s.idx >= m[s.side].length) return null;
    return { mi: s.mi, side: s.side, idx: s.idx };
  };
  const ra = slot(a), rb = slot(b);
  if (!ra || !rb) return null;
  const group = s => (s.bench !== undefined ? 'bench' : `${s.mi}-${s.side}`);
  if (group(ra) === group(rb)) return null;
  const matches = round.matches.map(m => ({ ...m, a: [...m.a], b: [...m.b] }));
  const bench = [...round.bench];
  const arrOf = s => (s.bench !== undefined ? bench : matches[s.mi][s.side]);
  const [arrA, arrB] = [arrOf(ra), arrOf(rb)];
  [arrA[ra.idx], arrB[rb.idx]] = [arrB[rb.idx], arrA[ra.idx]];
  return { ...state, rounds: state.rounds.map((r, i) => (i === ri ? { ...round, matches, bench } : r)) };
}
