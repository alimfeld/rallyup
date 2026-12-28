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

// shortcut: randomized greedy search, 200 trials. Good for small groups; upgrade to exact solver if groups > 16 participants.
const TRIALS = 200;

function greedyPairs(units, costFn, rng) {
  const pool = shuffle(units.slice(), rng);
  const pairs = [];
  let cost = 0;
  while (pool.length) {
    const a = pool.shift();
    let bi = 0, bc = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const c = costFn(a, pool[i]);
      if (c < bc) { bc = c; bi = i; }
    }
    cost += bc;
    pairs.push([a, pool.splice(bi, 1)[0]]);
  }
  return { pairs, cost };
}

function greedyCross(g1, g2, costFn, rng) {
  const a = shuffle(g1.slice(), rng);
  const remaining = shuffle(g2.slice(), rng);
  const pairs = [];
  let cost = 0;
  for (const x of a) {
    let bi = 0, bc = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const c = costFn(x, remaining[i]);
      if (c < bc) { bc = c; bi = i; }
    }
    cost += bc;
    pairs.push([x, remaining.splice(bi, 1)[0]]);
  }
  return { pairs, cost };
}

function optimalPairing(units, costFn, rng) {
  let best = null, bestCost = Infinity;
  for (let iter = 0; iter < TRIALS; iter++) {
    const { pairs, cost } = greedyPairs(units, costFn, rng);
    if (cost < bestCost) { bestCost = cost; best = pairs; }
  }
  return best;
}

function teamOppCost(h, t1, t2) {
  let c = 0;
  for (const x of t1) for (const y of t2) c += h.opp(x, y);
  return c;
}

// Rotating-partner doubles: pair players, then pair teams into courts.
function americanDoubles(playing, rounds, rng) {
  const h = pairHistory(rounds);
  const teams = optimalPairing(playing, (a, b) => h.partner(a, b) * 2, rng);
  return optimalPairing(teams, (t1, t2) => teamOppCost(h, t1, t2), rng)
    .map(([a, b]) => ({ a, b }));
}

// Mixed doubles: teams are one player from each group, opponents cross the net.
function americanMixed(g1, g2, rounds, rng) {
  const h = pairHistory(rounds);
  const partnerCost = (x, y) => h.partner(x, y) * 2;
  const oppCost = (t1, t2) => teamOppCost(h, t1, t2);
  let best = null, bestCost = Infinity;
  for (let iter = 0; iter < TRIALS; iter++) {
    const { pairs: teams, cost: c1 } = greedyCross(g1, g2, partnerCost, rng);
    const { pairs, cost: c2 } = greedyPairs(teams, oppCost, rng);
    if (c1 + c2 < bestCost) { bestCost = c1 + c2; best = pairs.map(([a, b]) => ({ a, b })); }
  }
  return best;
}

// Versus: two groups play against each other. sideSize 1 = fixed sides, 2 = rotating doubles within each group.
function americanVersus(g1, g2, rounds, rng, sideSize) {
  const h = pairHistory(rounds);
  let teams1, teams2;
  if (sideSize === 1) {
    teams1 = g1.map(x => [x]);
    teams2 = g2.map(x => [x]);
  } else {
    const partnerCost = (a, b) => h.partner(a, b) * 2;
    teams1 = optimalPairing(g1, partnerCost, rng);
    teams2 = optimalPairing(g2, partnerCost, rng);
  }
  const oppCost = (t1, t2) => teamOppCost(h, t1, t2);
  let best = null, bestCost = Infinity;
  for (let iter = 0; iter < TRIALS; iter++) {
    const { pairs, cost } = greedyCross(teams1, teams2, oppCost, rng);
    if (cost < bestCost) { bestCost = cost; best = pairs.map(([a, b]) => ({ a, b })); }
  }
  return best;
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

function rankMap(ids, players, rounds) {
  return new Map(rankedIds(ids, players, rounds).map((id, i) => [id, i + 1]));
}

// Cost for matching two teams: combined-rank gap dominates, repeat opponents only break ties.
function swissCost(ranks, h, teams) {
  const strength = t => t.reduce((s, id) => s + (ranks.get(id) || 0), 0);
  const w = teams + 1;
  return (t1, t2) => Math.abs(strength(t1) - strength(t2)) * w + (teamOppCost(h, t1, t2) > 0 ? 1 : 0);
}

// Swiss doubles: partners formed like Americano, teams matched by combined standing rank.
function swissDoubles(playing, players, rounds, rng) {
  const h = pairHistory(rounds);
  const teams = optimalPairing(playing, (a, b) => h.partner(a, b) * 2, rng);
  const cost = swissCost(rankMap(playing, players, rounds), h, teams.length);
  return optimalPairing(teams, cost, rng).map(([a, b]) => ({ a, b }));
}

function swissMixed(g1, g2, players, rounds, rng) {
  const h = pairHistory(rounds);
  const ranks = rankMap([...g1, ...g2], players, rounds);
  const partnerCost = (x, y) => h.partner(x, y) * 2;
  let best = null, bestCost = Infinity;
  for (let iter = 0; iter < TRIALS; iter++) {
    const { pairs: teams } = greedyCross(g1, g2, partnerCost, rng);
    const { pairs, cost } = greedyPairs(teams, swissCost(ranks, h, teams.length), rng);
    if (cost < bestCost) { bestCost = cost; best = pairs.map(([a, b]) => ({ a, b })); }
  }
  return best;
}

function swissVersus(g1, g2, players, rounds, sideSize, rng) {
  const h = pairHistory(rounds);
  const ranks = rankMap([...g1, ...g2], players, rounds);
  const partnerCost = (a, b) => h.partner(a, b) * 2;
  const teams1 = sideSize === 1 ? g1.map(x => [x]) : optimalPairing(g1, partnerCost, rng);
  const teams2 = sideSize === 1 ? g2.map(x => [x]) : optimalPairing(g2, partnerCost, rng);
  const cost = swissCost(ranks, h, teams1.length + teams2.length);
  let best = null, bestCost = Infinity;
  for (let iter = 0; iter < TRIALS; iter++) {
    const { pairs, cost: c } = greedyCross(teams1, teams2, cost, rng);
    if (c < bestCost) { bestCost = c; best = pairs; }
  }
  return best.map(([a, b]) => ({ a, b }));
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
  const byPlayed = list => shuffle(list.slice(), rng).sort((x, y) => (counts.get(x.id) || 0) - (counts.get(y.id) || 0));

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
      ? format === 'mexicano' ? mexicanoMixed(p1, p2, players, rounds)
        : format === 'swiss' ? swissMixed(p1, p2, players, rounds, rng)
        : americanMixed(p1, p2, rounds, rng)
      : format === 'mexicano' ? mexicanoVersus(p1, p2, players, rounds, m.sideSize)
        : format === 'swiss' ? swissVersus(p1, p2, players, rounds, m.sideSize, rng)
        : americanVersus(p1, p2, rounds, rng, m.sideSize);
    return { matches, bench };
  }

  const nCourts = Math.min(courts, Math.floor(eligible.length / m.perMatch));
  if (nCourts < 1) return null;
  const sorted = byPlayed(eligible);
  const playing = sorted.slice(0, nCourts * m.perMatch).map(p => p.id);
  const bench = sorted.slice(nCourts * m.perMatch).map(p => p.id);
  let matches;
  if (m.shape === 'fixed') {
    if (format === 'mexicano' || format === 'swiss') {
      matches = mexicanoSingles(playing, players, rounds);
    } else {
      const h = pairHistory(rounds);
      matches = optimalPairing(playing, (a, b) => h.opp(a, b), rng).map(([a, b]) => ({ a: [a], b: [b] }));
    }
  } else {
    matches = format === 'mexicano' ? mexicanoDoubles(playing, players, rounds)
      : format === 'swiss' ? swissDoubles(playing, players, rounds, rng)
      : americanDoubles(playing, rounds, rng);
  }
  return { matches, bench };
}
