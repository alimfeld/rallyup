import { compileRules, evaluateRules } from './rules.js';
import { MODES } from './modes.js';
import { attrGetter, deriveHistory, nameGetter } from './derive.js';

// shortcut: random restarts + downhill hill climbing with swap moves; deterministic budgets so
// results depend only on the rng. Upgrade to exact search if optimality on small fields matters.
const RESTARTS = 8;
const STEPS = 25;
// Sample budget grows with the field so uniform swaps still see enough pairs at 40-80 players.
const neighborsFor = n => Math.min(16, Math.max(6, Math.ceil(n / 4)));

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
  return (MODES[state.mode] ?? MODES.doubles).sideSize * 2;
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
function toMatches(arr, k, sideSize) {
  const perMatch = sideSize * 2;
  const matches = [];
  for (let i = 0; i < k; i++) {
    const o = i * perMatch;
    matches.push({ a: arr.slice(o, o + sideSize), b: arr.slice(o + sideSize, o + perMatch) });
  }
  return matches;
}

function swap(arr, i, j) {
  [arr[i], arr[j]] = [arr[j], arr[i]];
}

// Shared by generation and post-hoc rule checks so both judge rules identically.
function buildContext(state, rounds, compiled) {
  if (compiled.errors.length) return null;
  const activeIds = activeUnits(state).map(p => p.id);
  const history = deriveHistory(state, rounds, compiled.rules);
  const ctx = { ...history, activeIds, getAttr: attrGetter(state), nameOf: nameGetter(state) };
  const evaluate = matches => evaluateRules(compiled.rules, matches, ctx);
  return { sideSize: MODES[state.mode].sideSize, activeIds, evaluate };
}

export function generateRound(state, rng = Math.random, compiled = compileRules(state)) {
  const rounds = state.rounds || [];
  const ctx = buildContext(state, rounds, compiled);
  if (!ctx) return null;
  const { sideSize, activeIds, evaluate } = ctx;
  const neighbors = neighborsFor(activeIds.length);
  const perMatch = sideSize * 2;
  const maxK = Math.floor(Math.min(state.courts ?? 2, Math.floor(activeIds.length / perMatch)));
  if (maxK < 1) return null;

  for (let k = maxK; k >= 1; k--) {
    const slots = k * perMatch;
    const score = arr => {
      const res = evaluate(toMatches(arr, k, sideSize));
      return { hard: res.hard, blocks: res.blocks, charged: res.hardCharges };
    };
    let best = null;
    let bestCost = null;
    for (let restart = 0; restart < RESTARTS; restart++) {
      const arr = shuffle(activeIds.slice(), rng);
      let cost = score(arr);
      const keep = () => {
        if (cost.hard === 0 && (!bestCost || compareCosts(cost, bestCost) < 0)) {
          best = arr.slice();
          bestCost = cost;
        }
      };
      keep();
      for (let step = 0; step < STEPS; step++) {
        let bi = -1, bj = -1, bc = cost;
        // Bias swaps toward players charged with hard violations so feasibility is found faster.
        let hot = null;
        if (cost.hard > 0 && cost.charged.size) {
          hot = [...cost.charged.keys()].map(id => arr.indexOf(id)).filter(i => i >= 0);
          if (!hot.length) hot = null;
        }
        for (let n = 0; n < neighbors; n++) {
          // Only swaps touching a playing slot change the round; bench-bench swaps are no-ops.
          const i = hot ? hot[Math.floor(rng() * hot.length)] : Math.floor(rng() * slots);
          const j = Math.floor(rng() * arr.length);
          if (i === j) continue;
          swap(arr, i, j);
          const c = score(arr);
          swap(arr, i, j);
          if (compareCosts(c, bc) < 0) { bi = i; bj = j; bc = c; }
        }
        if (bi >= 0) {
          swap(arr, bi, bj);
          cost = bc;
        } else {
          // Kick: accept a random swap to leave a local minimum.
          const i = Math.floor(rng() * slots), j = Math.floor(rng() * arr.length);
          if (i === j) continue;
          swap(arr, i, j);
          cost = score(arr);
        }
        keep();
      }
    }
    if (!best) continue;
    const used = new Set(best.slice(0, k * perMatch));
    return { matches: toMatches(best, k, sideSize), bench: activeIds.filter(id => !used.has(id)) };
  }
  return null;
}
