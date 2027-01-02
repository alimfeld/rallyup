import { compileRules, evaluateRules } from './rules.ts';
import { MODES } from './modes.ts';
import { attrGetter, deriveHistory, nameGetter } from './derive.ts';
import type { Match, Player, Round, Rule, RuleEvalResult, State } from './types.ts';

// Hard rules are solved exactly (CSP backtracking over attribute types, see feasibleArrangement),
// then soft rules are optimized by deterministic random-restart hill climbing with swap moves.
// shortcut: soft optimization is local-search heuristic; upgrade to exact search if soft optimality matters.
const RESTARTS = 8;
const STEPS = 25;
// Sample budget grows with the field so uniform swaps still see enough pairs at 40-80 players.
const neighborsFor = (n: number) => Math.min(16, Math.max(6, Math.ceil(n / 4)));

type StateInput = Omit<Partial<State>, 'mode'> & { mode: State['mode'] };
type Rng = () => number;
type Cost = { hard: number; blocks: number[][]; charged: Map<string, number> };
type Compiled = ReturnType<typeof compileRules>;

// Deterministic PRNG so a generated round can be reproduced from its seed.
export function rngFromSeed(seed: number): Rng {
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
function compareCosts(a: Cost, b: Cost) {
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

function activeUnits(state: Partial<State>): Player[] {
  return (state.players || []).filter(p => !p.paused);
}

export function minActiveUnits(state: Partial<State>) {
  return (MODES[state.mode ?? 'doubles'] ?? MODES.doubles).sideSize * 2;
}

export function canGenerate(state: Partial<State>) {
  return (state.courts ?? 2) >= 1 && activeUnits(state).length >= minActiveUnits(state);
}

function shuffle<T>(arr: T[], rng: Rng): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// A candidate round is a flat permutation of active player ids: the first k * perMatch
// slots are the match slots in order, the rest is the bench.
function toMatches(arr: string[], k: number, sideSize: number): Match[] {
  const perMatch = sideSize * 2;
  const matches: Match[] = [];
  for (let i = 0; i < k; i++) {
    const o = i * perMatch;
    matches.push({ a: arr.slice(o, o + sideSize), b: arr.slice(o + sideSize, o + perMatch) });
  }
  return matches;
}

function swap(arr: string[], i: number, j: number) {
  [arr[i], arr[j]] = [arr[j], arr[i]];
}

// Shared by generation and post-hoc rule checks so both judge rules identically.
function buildContext(state: StateInput, rounds: Round[], compiled: Compiled) {
  if (compiled.errors.length) return null;
  const activeIds = activeUnits(state).map(p => p.id);
  const history = deriveHistory(state, rounds, compiled.rules);
  const ctx = { ...history, activeIds, getAttr: attrGetter(state), nameOf: nameGetter(state) };
  const evaluate = (matches: Match[]) => evaluateRules(compiled.rules, matches, ctx);
  return {
    sideSize: MODES[state.mode].sideSize, activeIds, evaluate,
    getAttr: ctx.getAttr, nameOf: ctx.nameOf, rules: compiled.rules,
  };
}

function cachedPair(n: number, fn: (a: number, b: number) => boolean) {
  const memo = new Map<number, boolean>();
  return (a: number, b: number): boolean => {
    const key = a < b ? a * n + b : b * n + a;
    let v = memo.get(key);
    if (v === undefined) { v = fn(a, b); memo.set(key, v); }
    return v;
  };
}

// Exact hard-feasibility search (CSP with MRV + forward checking). Players with identical
// values for every key used by a hard rule are interchangeable during search, and all
// constraint predicates come from the shared rule evaluator. Soft rules stay in hill-climbing.
function feasibleArrangement({ activeIds, sideSize, k, hardRules, getAttr, rng }: {
  activeIds: string[];
  sideSize: number;
  k: number;
  hardRules: Rule[];
  getAttr: (id: string, key: string) => string | undefined;
  rng: Rng;
}): string[] | null {
  const perMatch = sideSize * 2;
  const nSlots = k * perMatch;
  if (activeIds.length < nSlots) return null;

  const keys = new Set<string>();
  for (const r of hardRules) {
    if (r.key) keys.add(r.key);
    if (r.a?.key) keys.add(r.a.key);
    if (r.b?.key) keys.add(r.b.key);
  }
  const keyList = [...keys];
  const typeMap = new Map<string, number>();
  const types: { rep: string; ids: string[] }[] = [];
  for (const id of activeIds) {
    const sig = JSON.stringify(keyList.map(key => getAttr(id, key) ?? null));
    let ti = typeMap.get(sig);
    if (ti === undefined) {
      ti = types.length;
      typeMap.set(sig, ti);
      types.push({ rep: id, ids: [] });
    }
    types[ti].ids.push(id);
  }
  const tCount = types.length;
  const remaining = types.map(x => x.ids.length);
  const typeId = (tid: number) => 't' + tid;
  const typeCtx = {
    getAttr: (id: string, key: string) => getAttr(types[Number(id.slice(1))].rep, key),
    nameOf: (id: string) => id,
  };

  const teamRules = hardRules.filter(r => r.category === 'team');
  const pairRules = hardRules.filter(r => r.category === 'match' && (r.kind === 'same' || r.kind === 'different'));
  const teamOk = sideSize === 2 && teamRules.length
    ? cachedPair(tCount, (a, b) => evaluateRules(teamRules, [{ a: [typeId(a), typeId(b)], b: [] }], typeCtx).hard === 0)
    : null;
  const pairOk = pairRules.length
    ? cachedPair(tCount, (a, b) => evaluateRules(pairRules, [{ a: [typeId(a)], b: [typeId(b)] }], typeCtx).hard === 0)
    : null;

  // Related slots per slot: its teammate (team rules) and the opposing team's slots (match rules).
  const related: { slot: number; team: boolean }[][] = [];
  for (let s = 0; s < nSlots; s++) {
    const base = Math.floor(s / perMatch) * perMatch;
    const teamStart = base + Math.floor((s % perMatch) / sideSize) * sideSize;
    const oppStart = teamStart === base ? base + sideSize : base;
    const list: { slot: number; team: boolean }[] = [];
    if (sideSize === 2) list.push({ slot: s === teamStart ? teamStart + 1 : teamStart, team: true });
    for (let o = 0; o < sideSize; o++) list.push({ slot: oppStart + o, team: false });
    related.push(list);
  }

  const slotType = new Int16Array(nSlots).fill(-1);
  const order = shuffle([...Array(tCount).keys()], rng);
  const fullMemo = new Map<string, boolean>();
  const fullMatchOk = (base: number) => {
    const a: string[] = [], b: string[] = [];
    for (let i = 0; i < sideSize; i++) a.push(typeId(slotType[base + i]));
    for (let i = 0; i < sideSize; i++) b.push(typeId(slotType[base + sideSize + i]));
    const key = a.join(',') + '|' + b.join(',');
    let ok = fullMemo.get(key);
    if (ok === undefined) {
      ok = evaluateRules(hardRules, [{ a, b }], typeCtx).hard === 0;
      fullMemo.set(key, ok);
    }
    return ok;
  };

  const domainFor = (s: number) => {
    const dom: number[] = [];
    const rel = related[s];
    for (const t of order) {
      if (remaining[t] <= 0) continue;
      let ok = true;
      for (const { slot: q, team } of rel) {
        const qt = slotType[q];
        if (qt < 0) continue;
        if (team ? (teamOk && !teamOk(t, qt)) : (pairOk && !pairOk(t, qt))) { ok = false; break; }
      }
      if (ok) dom.push(t);
    }
    return dom;
  };

  const solve = (assigned: number): boolean => {
    if (assigned === nSlots) return true;
    let pick = -1, pickDom: number[] | null = null;
    for (let s = 0; s < nSlots; s++) {
      if (slotType[s] >= 0) continue;
      const dom = domainFor(s);
      if (!dom.length) return false;
      if (!pickDom || dom.length < pickDom.length) { pick = s; pickDom = dom; if (dom.length === 1) break; }
    }
    if (!pickDom) return false;
    const base = Math.floor(pick / perMatch) * perMatch;
    for (const t of pickDom) {
      slotType[pick] = t;
      remaining[t]--;
      let complete = true;
      for (let i = 0; i < perMatch; i++) if (slotType[base + i] < 0) { complete = false; break; }
      if ((!complete || fullMatchOk(base)) && solve(assigned + 1)) return true;
      remaining[t]++;
      slotType[pick] = -1;
    }
    return false;
  };
  if (!solve(0)) return null;

  const cursor: number[] = new Array(tCount).fill(0);
  const playing: string[] = [];
  for (let s = 0; s < nSlots; s++) playing.push(types[slotType[s]].ids[cursor[slotType[s]]++]);
  const used = new Set(playing);
  return [...playing, ...activeIds.filter(id => !used.has(id))];
}

export function generateRound(
  state: StateInput,
  rng: Rng = Math.random,
  compiled: Compiled = compileRules(state),
): Round | null {
  const rounds = state.rounds || [];
  const ctx = buildContext(state, rounds, compiled);
  if (!ctx) return null;
  const { sideSize, activeIds, evaluate, getAttr, rules } = ctx;
  const hardRules = rules.filter(r => r.hard);
  const neighbors = neighborsFor(activeIds.length);
  const perMatch = sideSize * 2;
  const maxK = Math.floor(Math.min(state.courts ?? 2, Math.floor(activeIds.length / perMatch)));
  if (maxK < 1) return null;

  for (let k = maxK; k >= 1; k--) {
    const slots = k * perMatch;
    const seedArr = hardRules.length
      ? feasibleArrangement({ activeIds, sideSize, k, hardRules, getAttr, rng })
      : null;
    if (hardRules.length && !seedArr) continue;
    const score = (arr: string[]): Cost => {
      const res: RuleEvalResult = evaluate(toMatches(arr, k, sideSize));
      return { hard: res.hard, blocks: res.blocks, charged: res.hardCharges };
    };
    let best: string[] | null = seedArr ? seedArr.slice() : null;
    let bestCost: Cost | null = best ? score(best) : null;
    for (let restart = 0; restart < RESTARTS; restart++) {
      const arr = restart === 0 && seedArr ? seedArr.slice() : shuffle(activeIds.slice(), rng);
      let cost = score(arr);
      const keep = () => {
        if (cost.hard === 0 && (!bestCost || compareCosts(cost, bestCost) < 0)) {
          best = arr.slice();
          bestCost = cost;
        }
      };
      keep();
      for (let step = 0; step < STEPS; step++) {
        let bestMove: [number, number][] | null = null, bc = cost;
        // Bias moves toward players charged with hard violations so a kicked state recovers feasibility faster.
        let hot: number[] | null = null;
        if (cost.hard > 0 && cost.charged.size) {
          const hotList = [...cost.charged.keys()].map(id => arr.indexOf(id)).filter(i => i >= 0);
          if (hotList.length) hot = hotList;
        }
        const teams = k * 2;
        const hotTeams = hot ? [...new Set(hot.map(p => Math.floor(p / 2)))] : null;
        const apply = (move: [number, number][]) => { for (const [x, y] of move) swap(arr, x, y); };
        for (let n = 0; n < neighbors; n++) {
          let move: [number, number][];
          // Whole-team swaps cross barriers single swaps cannot (e.g. club-vs-club match fix).
          if (sideSize === 2 && rng() < 0.35) {
            const ta = hotTeams ? hotTeams[Math.floor(rng() * hotTeams.length)] : Math.floor(rng() * teams);
            const bench = arr.length - slots;
            if (bench >= 2 && rng() < 0.5) {
              const b1 = slots + Math.floor(rng() * bench);
              const b2 = slots + Math.floor(rng() * bench);
              if (b1 === b2) continue;
              move = [[ta * 2, b1], [ta * 2 + 1, b2]];
            } else if (teams > 1) {
              const other = Math.floor(rng() * (teams - 1));
              const tb = other >= ta ? other + 1 : other;
              move = [[ta * 2, tb * 2], [ta * 2 + 1, tb * 2 + 1]];
            } else continue;
          } else {
            // Only swaps touching a playing slot change the round; bench-bench swaps are no-ops.
            const i = hot ? hot[Math.floor(rng() * hot.length)] : Math.floor(rng() * slots);
            const j = Math.floor(rng() * arr.length);
            if (i === j) continue;
            move = [[i, j]];
          }
          apply(move);
          const c = score(arr);
          apply(move);
          if (compareCosts(c, bc) < 0) { bestMove = move; bc = c; }
        }
        if (bestMove) {
          apply(bestMove);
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
    const chosen = best;
    const used = new Set(chosen.slice(0, k * perMatch));
    return { matches: toMatches(chosen, k, sideSize), bench: activeIds.filter(id => !used.has(id)) };
  }
  return null;
}
