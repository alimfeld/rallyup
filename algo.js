export function isMatchDone(m) {
  const has = v => v !== null && v !== undefined && v !== '';
  return has(m.sa) && has(m.sb);
}

// Ranked by win %, then point difference (draws count as half a win).
// order: optional list of ids used to break ties before falling back to name.
export function computeStandings(players, rounds, order) {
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
  const pos = order ? new Map(order.map((id, i) => [id, i])) : null;
  const tie = (x, y) => (pos ? (pos.get(x.id) ?? 1e9) - (pos.get(y.id) ?? 1e9) : 0);
  const sorted = [...rows.values()].sort((x, y) =>
    (y.played ? 1 : 0) - (x.played ? 1 : 0) ||
    y.pct - x.pct || y.diff - x.diff || tie(x, y) || x.name.localeCompare(y.name));
  let prev = null, prevRank = 0;
  sorted.forEach((row, i) => {
    if (!prev || !same(row, prev)) { prevRank = i + 1; prev = row; }
    row.rank = prevRank;
  });
  return sorted;
}

// teams: rotating (new partner each round) | mixed (rotating, one from each class) |
//        fixed (pre-entered pairs, one entrant per side) | singles (one player per side).
// groups: open (no split) | pools (each group schedules independently) | versus (two groups play each other).
export function resolveMode(state) {
  const teams = state.teams || 'rotating';
  const groups = state.groups || 'open';
  const mixed = teams === 'mixed';
  const versus = groups === 'versus';
  const sideSize = teams === 'rotating' || mixed ? 2 : 1;
  return {
    teams, groups, mixed, versus,
    pools: groups === 'pools',
    mixedVersus: mixed && versus,
    sideSize,
    perMatch: sideSize * 2,
  };
}

function groupIds(state) {
  const n = Array.isArray(state.groupNames) && state.groupNames.length ? state.groupNames.length : 2;
  return Array.from({ length: state.groups === 'versus' ? 2 : n }, (_, i) => i + 1);
}

function eligiblePlayers(state) {
  const { players, paused = [] } = state;
  return players.filter(p => !paused.includes(p.id));
}

// One list per scheduling group (or a single list when open).
function groupLists(state) {
  const eligible = eligiblePlayers(state);
  if (!state.groups || state.groups === 'open') return [eligible];
  return groupIds(state).map(g => eligible.filter(p => p.group === g));
}

// Mixed splits a group into its two player classes; other teams modes don't use classes.
function splitClasses(list, mixed) {
  if (!mixed) return [list];
  return [list.filter(p => p.cls === 1), list.filter(p => p.cls === 2)];
}

// How many matches a single group can field at once.
function groupCapacity(players, m) {
  if (m.mixed) {
    const [c1, c2] = splitClasses(players, m.mixed);
    return Math.min(Math.floor(c1.length / 2), Math.floor(c2.length / 2));
  }
  return Math.floor(players.length / m.perMatch);
}

export function canGenerate(state) {
  const m = resolveMode(state);
  const groups = groupLists(state);
  if (m.pools) return groups.some(g => groupCapacity(g, m) >= 1);
  if (m.versus) {
    if (m.mixed) {
      const [g1, g2] = groups;
      return [...splitClasses(g1, true), ...splitClasses(g2, true)].every(list => list.length >= 1);
    }
    return groups.every(g => g.length >= m.sideSize);
  }
  return groupCapacity(groups[0], m) >= 1;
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

function* selectionSets(pools, takes, fair, i = 0, acc = []) {
  if (i === pools.length) { yield acc; return; }
  for (const sel of fairSelections(pools[i], takes[i], fair)) {
    yield* selectionSets(pools, takes, fair, i + 1, [...acc, sel]);
  }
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
  if (m.mixedVersus) return factorial(courts) ** 3;
  if (m.mixed) return factorial(2 * courts) * pairingCount(2 * courts);
  if (m.versus) return (m.sideSize === 2 ? pairingCount(2 * courts) ** 2 : 1) * factorial(courts);
  if (m.sideSize === 1) return pairingCount(2 * courts);
  return pairingCount(4 * courts) * pairingCount(2 * courts);
}

// Split a selected pool into sides: single entrants stay as [id]; doubles are paired into teams.
function* teamPartitions(ids, sideSize) {
  if (sideSize === 1) { yield ids.map(id => [id]); return; }
  yield* pairings(ids);
}

function* arrangements(pools, m) {
  if (m.mixedVersus) {
    const [a1, a2, b1, b2] = pools;
    for (const permA of permutations(a2)) {
      const teamsA = a1.map((id, i) => [id, permA[i]]);
      for (const permB of permutations(b2)) {
        const teamsB = b1.map((id, i) => [id, permB[i]]);
        for (const permM of permutations(teamsB)) yield teamsA.map((team, i) => [team, permM[i]]);
      }
    }
    return;
  }
  if (m.mixed) {
    const [p1, p2] = pools;
    for (const perm of permutations(p2)) {
      const teams = p1.map((id, i) => [id, perm[i]]);
      yield* pairings(teams);
    }
    return;
  }
  if (m.versus) {
    const [p1, p2] = pools;
    for (const t1 of teamPartitions(p1, m.sideSize)) {
      for (const t2 of teamPartitions(p2, m.sideSize)) {
        for (const perm of permutations(t2)) {
          yield t1.map((team, i) => [team, perm[i]]);
        }
      }
    }
    return;
  }
  for (const teams of teamPartitions(pools[0], m.sideSize)) yield* pairings(teams);
}

function randomPairs(items, rng) {
  const a = shuffle(items.slice(), rng);
  const pairs = [];
  for (let i = 0; i < a.length; i += 2) pairs.push([a[i], a[i + 1]]);
  return pairs;
}

function randomTeams(ids, sideSize, rng) {
  if (sideSize === 1) return shuffle(ids.slice(), rng).map(id => [id]);
  return randomPairs(ids, rng);
}

function randomArrangement(pools, m, rng) {
  if (m.mixedVersus) {
    const [a1, a2, b1, b2] = pools;
    const pa = shuffle(a2.slice(), rng);
    const teamsA = a1.map((id, i) => [id, pa[i]]);
    const pb = shuffle(b2.slice(), rng);
    const teamsB = shuffle(b1.map((id, i) => [id, pb[i]]), rng);
    return teamsA.map((team, i) => [team, teamsB[i]]);
  }
  if (m.mixed) {
    const s2 = shuffle(pools[1].slice(), rng);
    const teams = pools[0].map((id, i) => [id, s2[i]]);
    return randomPairs(teams, rng);
  }
  if (m.versus) {
    const t1 = randomTeams(pools[0], m.sideSize, rng);
    const t2 = shuffle(randomTeams(pools[1], m.sideSize, rng), rng);
    return t1.map((team, i) => [team, t2[i]]);
  }
  return randomPairs(randomTeams(pools[0], m.sideSize, rng), rng);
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

function optimize({ pools, takes, nCourts, m, fair, h, order, format, rng }) {
  const swiss = format === 'swiss';
  let best = null, bestCost = null, bestBench = null;
  const choose = (matches, bench, ranks) => {
    const cost = arrangeCost(matches, h, ranks, swiss);
    cost.push(benchScore(bench, fair.lastBench));
    if (!bestCost || tupleLess(cost, bestCost)) {
      bestCost = cost; best = matches; bestBench = bench;
    }
  };
  const candidate = selectedPools => {
    const idsPools = selectedPools.map(sel => sel.map(p => p.id));
    const selected = new Set(idsPools.flat());
    const bench = pools.flat().filter(p => !selected.has(p.id)).map(p => p.id);
    const ranks = swiss ? ranksFor(idsPools.flat(), order) : null;
    return { idsPools, bench, ranks };
  };

  const exactCount = pools.reduce((n, pool, i) => n * fairCount(pool, takes[i], fair), 1)
    * arrangementCount(m, nCourts);
  if (exactCount <= EXACT_LIMIT) {
    for (const selectedPools of selectionSets(pools, takes, fair)) {
      const { idsPools, bench, ranks } = candidate(selectedPools);
      for (const matches of arrangements(idsPools, m)) choose(matches, bench, ranks);
    }
  } else {
    for (let i = 0; i < SAMPLE_TRIALS; i++) {
      const selectedPools = pools.map((pool, j) => fairRandom(pool, takes[j], fair, rng));
      const { idsPools, bench, ranks } = candidate(selectedPools);
      choose(randomArrangement(idsPools, m, rng), bench, ranks);
    }
  }
  if (!best) return null;
  return { matches: best.map(([a, b]) => ({ a, b })), bench: bestBench };
}

const rankedIds = (ids, players, rounds, order) =>
  computeStandings(players.filter(p => ids.includes(p.id)), rounds, order).map(r => r.id);

function mexicanoMatches(rankedPools, m) {
  const matches = [];
  if (m.mixedVersus) {
    const [a1, a2, b1, b2] = rankedPools;
    const k = Math.min(a1.length, a2.length, b1.length, b2.length);
    for (let j = 0; j < k; j++) {
      matches.push({ a: [a1[j], a2[k - 1 - j]], b: [b1[j], b2[k - 1 - j]] });
    }
    return matches;
  }
  if (m.mixed) {
    const [r1, r2] = rankedPools;
    for (let i = 0; i * 2 + 1 < r1.length; i++) {
      matches.push({ a: [r1[2 * i], r2[2 * i + 1]], b: [r1[2 * i + 1], r2[2 * i]] });
    }
    return matches;
  }
  if (m.versus) {
    const [r1, r2] = rankedPools;
    for (let i = 0; i < Math.floor(r1.length / m.sideSize); i++) {
      matches.push({
        a: r1.slice(i * m.sideSize, (i + 1) * m.sideSize),
        b: r2.slice(i * m.sideSize, (i + 1) * m.sideSize),
      });
    }
    return matches;
  }
  const order = rankedPools[0];
  if (m.sideSize === 1) {
    for (let i = 0; i + 1 < order.length; i += 2) matches.push({ a: [order[i]], b: [order[i + 1]] });
  } else {
    for (let i = 0; i + 3 < order.length; i += 4) {
      matches.push({ a: [order[i], order[i + 3]], b: [order[i + 1], order[i + 2]] });
    }
  }
  return matches;
}

function roundFromPools({ players, rounds, pools, nCourts, m, fair, format, rng }) {
  const { counts, preferPlay, lastBench } = fair;
  const takePerPool = m.mixedVersus
    ? nCourts
    : pools.length > 1 ? nCourts * m.sideSize : nCourts * m.perMatch;

  if (format === 'mexicano') {
    const byPlayed = list => shuffle(list.slice(), rng).sort((x, y) =>
      (counts.get(x.id) || 0) - (counts.get(y.id) || 0) ||
      (preferPlay.has(y.id) ? 1 : 0) - (preferPlay.has(x.id) ? 1 : 0) ||
      (lastBench.get(y.id) || 0) - (lastBench.get(x.id) || 0));
    const sorted = pools.map(byPlayed);
    const bench = sorted.flatMap(pool => pool.slice(takePerPool).map(p => p.id));
    // Break ranking ties by the fair selection order, not by player name.
    const rankedPools = sorted.map(pool => {
      const ids = pool.slice(0, takePerPool).map(p => p.id);
      return rankedIds(ids, players, rounds, ids);
    });
    return { matches: mexicanoMatches(rankedPools, m), bench };
  }

  const shuffled = pools.map(pool => shuffle(pool.slice(), rng));
  const h = pairHistory(rounds);
  const order = format === 'swiss'
    ? rankedIds(shuffled.flat().map(p => p.id), players, rounds)
    : null;
  return optimize({ pools: shuffled, takes: pools.map(() => takePerPool), nCourts, m, fair, h, order, format, rng });
}

// Split the court budget across playable pools proportional to group size, capped by
// each pool's match capacity; tied shares rotate by round so small groups still play.
function poolQuotas(pools, m, courts, roundIndex) {
  const active = pools
    .map(pool => ({ pool, cap: groupCapacity(pool, m), weight: pool.length }))
    .filter(x => x.cap >= 1);
  if (!active.length) return [];
  const total = active.reduce((s, x) => s + x.weight, 0);
  const quotas = active.map(() => 0);
  const offset = roundIndex % active.length;
  for (let k = 0; k < courts; k++) {
    let pick = -1, best = -Infinity;
    for (let j = 0; j < active.length; j++) {
      const i = (j + offset) % active.length;
      if (quotas[i] >= active[i].cap) continue;
      const deficit = courts * active[i].weight / total - quotas[i];
      if (pick < 0 || deficit > best + 1e-9) { pick = i; best = deficit; }
    }
    if (pick < 0) break;
    quotas[pick]++;
  }
  return active.map((x, i) => ({ pool: x.pool, courts: quotas[i] }));
}

export function generateRound(state, rng = Math.random) {
  const { players, rounds = [], courts, format = 'americano' } = state;
  const m = resolveMode(state);
  const groups = groupLists(state);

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

  if (m.pools) {
    // Each group plays only within itself; split the court budget across playable groups by size.
    const quotas = poolQuotas(groups, m, courts, rounds.length);
    if (!quotas.length) return null;
    const matches = [];
    for (const { pool, courts: quota } of quotas) {
      if (quota < 1) continue;
      const r = roundFromPools({ players, rounds, pools: splitClasses(pool, m.mixed), nCourts: quota, m, fair, format, rng });
      if (r) matches.push(...r.matches);
    }
    if (!matches.length) return null;
    const played = new Set(matches.flatMap(mt => [...mt.a, ...mt.b]));
    const bench = groups.flat().filter(p => !played.has(p.id)).map(p => p.id);
    return { matches, bench };
  }

  const withBench = r => {
    if (!r) return null;
    const played = new Set(r.matches.flatMap(mt => [...mt.a, ...mt.b]));
    return { matches: r.matches, bench: eligiblePlayers(state).filter(p => !played.has(p.id)).map(p => p.id) };
  };
  if (m.versus) {
    if (m.mixed) {
      const [g1, g2] = groups;
      const pools = [...splitClasses(g1, true), ...splitClasses(g2, true)];
      const nCourts = Math.min(courts, ...pools.map(p => p.length));
      if (nCourts < 1) return null;
      return withBench(roundFromPools({ players, rounds, pools, nCourts, m, fair, format, rng }));
    }
    const nCourts = Math.min(courts, ...groups.map(g => Math.floor(g.length / m.sideSize)));
    if (nCourts < 1) return null;
    return withBench(roundFromPools({ players, rounds, pools: groups, nCourts, m, fair, format, rng }));
  }

  const group = groups[0];
  if (m.mixed) {
    const pools = splitClasses(group, true);
    const nCourts = Math.min(courts, ...pools.map(p => Math.floor(p.length / 2)));
    if (nCourts < 1) return null;
    return withBench(roundFromPools({ players, rounds, pools, nCourts, m, fair, format, rng }));
  }
  const nCourts = Math.min(courts, Math.floor(group.length / m.perMatch));
  if (nCourts < 1) return null;
  return withBench(roundFromPools({ players, rounds, pools: [group], nCourts, m, fair, format, rng }));
}
