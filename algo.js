export function isMatchDone(m) {
  const has = v => v !== null && v !== undefined && v !== '';
  return has(m.sa) && has(m.sb);
}

export function gamesPlayed(rounds, id) {
  let n = 0;
  for (const r of rounds) for (const m of r.matches) {
    if (m.a.includes(id) || m.b.includes(id)) n++;
  }
  return n;
}

// Ranked by win %, then point difference (draws count as half a win).
export function computeStandings(players, rounds) {
  const rows = new Map(players.map(p => [p.id, { id: p.id, name: p.name, points: 0, against: 0, wins: 0, played: 0, diff: 0, pct: 0 }]));
  for (const r of rounds) for (const m of r.matches) {
    if (!isMatchDone(m)) continue;
    const sa = Number(m.sa), sb = Number(m.sb);
    const add = (x, sf, sA) => {
      x.points += sf; x.against += sA; x.played++;
      if (sf > sA) x.wins++; else if (sf === sA) x.wins += 0.5;
    };
    for (const id of m.a) { const x = rows.get(id); if (x) add(x, sa, sb); }
    for (const id of m.b) { const x = rows.get(id); if (x) add(x, sb, sa); }
  }
  for (const x of rows.values()) {
    x.diff = x.points - x.against;
    if (x.played) x.pct = x.wins / x.played;
  }
  const same = (x, y) =>
    !!x.played === !!y.played &&
    Math.abs(x.pct - y.pct) <= 1e-9 && x.diff === y.diff;
  const sorted = [...rows.values()].sort((x, y) =>
    (y.played ? 1 : 0) - (x.played ? 1 : 0) ||
    y.pct - x.pct || y.diff - x.diff || x.name.localeCompare(y.name));
  let prev = null, prevRank = 0;
  sorted.forEach((row, i) => {
    if (!prev || !same(row, prev)) { prevRank = i + 1; prev = row; }
    row.rank = prevRank;
  });
  return sorted;
}

export function resolveMode(state) {
  const { type = 'doubles', composition = 'open' } = state;
  const versus = composition === 'versus';
  const mixed = composition === 'mixed' && type === 'doubles';
  return {
    versus, mixed,
    sideSize: versus && type === 'fixed' ? 1 : 2,
    perMatch: type === 'fixed' ? 2 : 4,
    shape: versus ? 'versus' : mixed ? 'mixed' : type === 'doubles' ? 'doubles' : 'fixed',
  };
}

function eligiblePlayers(state) {
  const { players, paused = [] } = state;
  return players.filter(p => !paused.includes(p.id));
}

export function canGenerate(state) {
  const { courts } = state;
  const m = resolveMode(state);
  const eligible = eligiblePlayers(state);
  if (m.versus || m.mixed) {
    const g1 = eligible.filter(p => p.group === 1).length;
    const g2 = eligible.filter(p => p.group === 2).length;
    return Math.min(courts, Math.floor(g1 / m.sideSize), Math.floor(g2 / m.sideSize)) >= 1;
  }
  return Math.min(courts, Math.floor(eligible.length / m.perMatch)) >= 1;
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

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// shortcut: exact enumeration capped at 300k full-round candidates; larger groups use 1000 random full-round samples.
const EXACT_LIMIT = 300000;
const SAMPLE_TRIALS = 1000;

function* pairings(list) {
  if (!list.length) { yield []; return; }
  const [first, ...rest] = list;
  for (let i = 0; i < rest.length; i++) {
    const next = rest[i];
    const rem = rest.slice(0, i).concat(rest.slice(i + 1));
    for (const p of pairings(rem)) yield [[first, next], ...p];
  }
}

function* permutations(list) {
  if (!list.length) { yield []; return; }
  for (let i = 0; i < list.length; i++) {
    const rest = list.slice(0, i).concat(list.slice(i + 1));
    for (const p of permutations(rest)) yield [list[i], ...p];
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

function choose(n, k) {
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 1; i <= k; i++) r = r * (n - k + i) / i;
  return Math.round(r);
}

// fair = { counts, preferPlay, lastBench }; preferPlay gets priority to play on a games-count tie.
function fairInfo(pool, k, fair) {
  if (k <= 0) return { mandatory: [], tied: [], need: 0 };
  if (k >= pool.length) return { mandatory: pool.slice(), tied: [], need: 0 };
  const { counts, preferPlay } = fair;
  const cutoff = pool.map(p => counts.get(p.id) || 0).sort((a, b) => a - b)[k - 1];
  const mandatory = pool.filter(p => (counts.get(p.id) || 0) < cutoff);
  let tied = pool.filter(p => (counts.get(p.id) || 0) === cutoff);
  let need = k - mandatory.length;
  if (need === tied.length) return { mandatory: mandatory.concat(tied), tied: [], need: 0 };
  if (preferPlay && preferPlay.size) {
    const preferred = tied.filter(p => preferPlay.has(p.id));
    if (preferred.length >= need) {
      tied = preferred;
    } else if (preferred.length) {
      mandatory.push(...preferred);
      tied = tied.filter(p => !preferPlay.has(p.id));
      need -= preferred.length;
    }
  }
  if (need === tied.length) return { mandatory: mandatory.concat(tied), tied: [], need: 0 };
  return { mandatory, tied, need };
}

function fairCount(pool, k, fair) {
  const { tied, need } = fairInfo(pool, k, fair);
  return choose(tied.length, need);
}

function* fairSelections(pool, k, fair) {
  const { mandatory, tied, need } = fairInfo(pool, k, fair);
  for (const pick of combinations(tied, need)) yield mandatory.concat(pick);
}

function fairRandom(pool, k, fair, rng) {
  const { mandatory, tied, need } = fairInfo(pool, k, fair);
  return mandatory.concat(shuffle(tied.slice(), rng).slice(0, need));
}

function factorial(n) {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

function pairingCount(n) {
  let r = 1;
  for (let x = n - 1; x > 1; x -= 2) r *= x;
  return r;
}

function arrangementCount(m, courts) {
  if (m.mixed) return factorial(2 * courts) * pairingCount(2 * courts);
  if (m.versus) {
    if (m.sideSize === 1) return factorial(courts);
    return pairingCount(2 * courts) ** 2 * factorial(courts);
  }
  if (m.shape === 'fixed') return pairingCount(2 * courts);
  return pairingCount(4 * courts) * pairingCount(2 * courts);
}

function* openArrangements(ids, m) {
  if (m.shape === 'fixed') {
    yield* pairings(ids.map(id => [id]));
  } else {
    for (const teams of pairings(ids)) yield* pairings(teams);
  }
}

function* groupedArrangements(s1, s2, m) {
  if (m.mixed) {
    for (const perm of permutations(s2)) {
      const teams = s1.map((id, i) => [id, perm[i]]);
      yield* pairings(teams);
    }
  } else if (m.sideSize === 1) {
    for (const perm of permutations(s2)) {
      yield s1.map((id, i) => [[id], [perm[i]]]);
    }
  } else {
    for (const t1 of pairings(s1)) {
      for (const t2 of pairings(s2)) {
        for (const perm of permutations(t2)) {
          yield t1.map((team, i) => [team, perm[i]]);
        }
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

function randomArrangement(sel1, sel2, m, rng) {
  if (m.mixed) {
    const s2 = shuffle(sel2.slice(), rng);
    const teams = sel1.map((id, i) => [id, s2[i]]);
    return randomPairs(teams, rng);
  }
  if (m.versus) {
    if (m.sideSize === 1) {
      const s2 = shuffle(sel2.slice(), rng);
      return sel1.map((id, i) => [[id], [s2[i]]]);
    }
    const t1 = randomPairs(sel1, rng);
    const t2 = shuffle(randomPairs(sel2, rng), rng);
    return t1.map((team, i) => [team, t2[i]]);
  }
  if (m.shape === 'fixed') return randomPairs(sel1.map(id => [id]), rng);
  return randomPairs(randomPairs(sel1, rng), rng);
}

function tupleLess(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

// Lower is better: prefer benching players whose last bench was furthest in the past.
function benchScore(bench, lastBench) {
  let score = 0;
  for (const id of bench) score += lastBench.get(id) || 0;
  return score;
}

function arrangeCost(matches, h, ranks, swiss) {
  let partner = 0, opp = 0, gap = 0;
  for (const [a, b] of matches) {
    if (a.length > 1) partner += h.partner(a[0], a[1]);
    if (b.length > 1) partner += h.partner(b[0], b[1]);
    for (const x of a) for (const y of b) opp += h.opp(x, y);
    if (swiss) {
      let sa = 0, sb = 0;
      for (const x of a) sa += ranks.get(x) || 0;
      for (const y of b) sb += ranks.get(y) || 0;
      gap += Math.abs(sa - sb);
    }
  }
  return swiss ? [partner, gap, opp] : [partner, opp];
}

function ranksFor(ids, order) {
  const set = new Set(ids);
  const ranks = new Map();
  let rank = 0;
  for (const id of order) if (set.has(id)) ranks.set(id, ++rank);
  return ranks;
}

function optimizeOpen({ pool, nCourts, m, fair, h, order, format, rng }) {
  const take = nCourts * m.perMatch;
  const swiss = format === 'swiss';
  let best = null, bestCost = null, bestBench = null;
  const choose = (matches, bench, ranks) => {
    const cost = arrangeCost(matches, h, ranks, swiss);
    cost.push(benchScore(bench, fair.lastBench));
    if (!bestCost || tupleLess(cost, bestCost)) {
      bestCost = cost; best = matches; bestBench = bench;
    }
  };
  const exactCount = fairCount(pool, take, fair) * arrangementCount(m, nCourts);
  if (exactCount <= EXACT_LIMIT) {
    for (const selected of fairSelections(pool, take, fair)) {
      const ids = selected.map(p => p.id);
      const set = new Set(ids);
      const bench = pool.filter(p => !set.has(p.id)).map(p => p.id);
      const ranks = swiss ? ranksFor(ids, order) : null;
      for (const matches of openArrangements(ids, m)) choose(matches, bench, ranks);
    }
  } else {
    for (let i = 0; i < SAMPLE_TRIALS; i++) {
      const selected = fairRandom(pool, take, fair, rng);
      const ids = selected.map(p => p.id);
      const set = new Set(ids);
      const bench = pool.filter(p => !set.has(p.id)).map(p => p.id);
      const ranks = swiss ? ranksFor(ids, order) : null;
      choose(randomArrangement(ids, null, m, rng), bench, ranks);
    }
  }
  if (!best) return null;
  return { matches: best.map(([a, b]) => ({ a, b })), bench: bestBench };
}

function optimizeGrouped({ g1, g2, nCourts, m, fair, h, order, format, rng }) {
  const take = nCourts * m.sideSize;
  const swiss = format === 'swiss';
  let best = null, bestCost = null, bestBench = null;
  const choose = (matches, bench, ranks) => {
    const cost = arrangeCost(matches, h, ranks, swiss);
    cost.push(benchScore(bench, fair.lastBench));
    if (!bestCost || tupleLess(cost, bestCost)) {
      bestCost = cost; best = matches; bestBench = bench;
    }
  };
  const exactCount = fairCount(g1, take, fair) * fairCount(g2, take, fair) * arrangementCount(m, nCourts);
  if (exactCount <= EXACT_LIMIT) {
    for (const sel1 of fairSelections(g1, take, fair)) {
      const ids1 = sel1.map(p => p.id);
      const set1 = new Set(ids1);
      const bench1 = g1.filter(p => !set1.has(p.id)).map(p => p.id);
      for (const sel2 of fairSelections(g2, take, fair)) {
        const ids2 = sel2.map(p => p.id);
        const set2 = new Set(ids2);
        const bench = [...bench1, ...g2.filter(p => !set2.has(p.id)).map(p => p.id)];
        const ranks = swiss ? ranksFor([...ids1, ...ids2], order) : null;
        for (const matches of groupedArrangements(ids1, ids2, m)) choose(matches, bench, ranks);
      }
    }
  } else {
    for (let i = 0; i < SAMPLE_TRIALS; i++) {
      const sel1 = fairRandom(g1, take, fair, rng);
      const sel2 = fairRandom(g2, take, fair, rng);
      const ids1 = sel1.map(p => p.id);
      const ids2 = sel2.map(p => p.id);
      const set1 = new Set(ids1), set2 = new Set(ids2);
      const bench = [
        ...g1.filter(p => !set1.has(p.id)).map(p => p.id),
        ...g2.filter(p => !set2.has(p.id)).map(p => p.id),
      ];
      const ranks = swiss ? ranksFor([...ids1, ...ids2], order) : null;
      choose(randomArrangement(ids1, ids2, m, rng), bench, ranks);
    }
  }
  if (!best) return null;
  return { matches: best.map(([a, b]) => ({ a, b })), bench: bestBench };
}

const rankedIds = (ids, players, rounds) =>
  computeStandings(players.filter(p => ids.includes(p.id)), rounds).map(r => r.id);

function mexicanoDoubles(playing, players, rounds) {
  const order = rankedIds(playing, players, rounds);
  const matches = [];
  for (let i = 0; i + 3 < order.length; i += 4) {
    matches.push({ a: [order[i], order[i + 3]], b: [order[i + 1], order[i + 2]] });
  }
  return matches;
}

function mexicanoSingles(playing, players, rounds) {
  const order = rankedIds(playing, players, rounds);
  const matches = [];
  for (let i = 0; i + 1 < order.length; i += 2) matches.push({ a: [order[i]], b: [order[i + 1]] });
  return matches;
}

function mexicanoMixed(g1, g2, players, rounds) {
  const r1 = rankedIds(g1, players, rounds);
  const r2 = rankedIds(g2, players, rounds);
  const matches = [];
  for (let i = 0; i * 2 + 1 < r1.length; i++) {
    matches.push({ a: [r1[2 * i], r2[2 * i + 1]], b: [r1[2 * i + 1], r2[2 * i]] });
  }
  return matches;
}

function mexicanoVersus(g1, g2, players, rounds, sideSize) {
  const r1 = rankedIds(g1, players, rounds);
  const r2 = rankedIds(g2, players, rounds);
  const matches = [];
  for (let i = 0; i < Math.floor(r1.length / sideSize); i++) {
    matches.push({
      a: r1.slice(i * sideSize, (i + 1) * sideSize),
      b: r2.slice(i * sideSize, (i + 1) * sideSize),
    });
  }
  return matches;
}

export function generateRound(state, rng = Math.random) {
  const { players, rounds = [], courts, format = 'americano' } = state;
  const m = resolveMode(state);
  const eligible = eligiblePlayers(state);
  const counts = new Map();
  for (const r of rounds) for (const mt of r.matches) {
    for (const id of mt.a) counts.set(id, (counts.get(id) || 0) + 1);
    for (const id of mt.b) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const lastBench = new Map();
  rounds.forEach((r, i) => {
    for (const id of r.bench || []) lastBench.set(id, i + 1);
  });
  const preferPlay = new Set(rounds.length ? (rounds[rounds.length - 1].bench || []) : []);
  const fair = { counts, preferPlay, lastBench };
  const byPlayed = list => shuffle(list.slice(), rng).sort((x, y) =>
    (counts.get(x.id) || 0) - (counts.get(y.id) || 0) ||
    (preferPlay.has(y.id) ? 1 : 0) - (preferPlay.has(x.id) ? 1 : 0) ||
    (lastBench.get(y.id) || 0) - (lastBench.get(x.id) || 0));

  if (format === 'mexicano') {
    if (m.mixed || m.versus) {
      const g1 = byPlayed(eligible.filter(p => p.group === 1));
      const g2 = byPlayed(eligible.filter(p => p.group === 2));
      const nCourts = Math.min(courts, Math.floor(g1.length / m.sideSize), Math.floor(g2.length / m.sideSize));
      if (nCourts < 1) return null;
      const take = nCourts * m.sideSize;
      const p1 = g1.slice(0, take).map(p => p.id);
      const p2 = g2.slice(0, take).map(p => p.id);
      const bench = [...g1.slice(take), ...g2.slice(take)].map(p => p.id);
      const matches = m.mixed
        ? mexicanoMixed(p1, p2, players, rounds)
        : mexicanoVersus(p1, p2, players, rounds, m.sideSize);
      return { matches, bench };
    }
    const nCourts = Math.min(courts, Math.floor(eligible.length / m.perMatch));
    if (nCourts < 1) return null;
    const sorted = byPlayed(eligible);
    const playing = sorted.slice(0, nCourts * m.perMatch).map(p => p.id);
    const bench = sorted.slice(nCourts * m.perMatch).map(p => p.id);
    const matches = m.shape === 'fixed'
      ? mexicanoSingles(playing, players, rounds)
      : mexicanoDoubles(playing, players, rounds);
    return { matches, bench };
  }

  const pool = shuffle(eligible.slice(), rng);
  const h = pairHistory(rounds);
  const order = format === 'swiss' ? rankedIds(pool.map(p => p.id), players, rounds) : null;
  if (m.mixed || m.versus) {
    const g1 = pool.filter(p => p.group === 1);
    const g2 = pool.filter(p => p.group === 2);
    const nCourts = Math.min(courts, Math.floor(g1.length / m.sideSize), Math.floor(g2.length / m.sideSize));
    if (nCourts < 1) return null;
    return optimizeGrouped({ g1, g2, nCourts, m, fair, h, order, format, rng });
  }
  const nCourts = Math.min(courts, Math.floor(pool.length / m.perMatch));
  if (nCourts < 1) return null;
  return optimizeOpen({ pool, nCourts, m, fair, h, order, format, rng });
}
