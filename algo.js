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

function pairHistory(rounds) {
  const partner = new Map(), opp = new Map();
  const key = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  const inc = (map, a, b) => { const k = key(a, b); map.set(k, (map.get(k) || 0) + 1); };
  for (const r of rounds) for (const m of r.matches) {
    if (m.a.length > 1) inc(partner, m.a[0], m.a[1]);
    if (m.b.length > 1) inc(partner, m.b[0], m.b[1]);
    for (const x of m.a) for (const y of m.b) inc(opp, x, y);
  }
  return { partner, opp, get: (map, a, b) => map.get(key(a, b)) || 0 };
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// shortcut: randomized greedy search, 200 trials. Good for small groups; upgrade to exact solver if groups > 16 participants.
function optimalPairing(units, costFn, rng) {
  let best = null, bestCost = Infinity;
  for (let iter = 0; iter < 200; iter++) {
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
    if (cost < bestCost) { bestCost = cost; best = pairs; }
  }
  return best;
}

function teamOppCost(h, t1, t2) {
  let c = 0;
  for (const x of t1) for (const y of t2) c += h.get(h.opp, x, y);
  return c;
}

// Pair 2-player teams into matches avoiding repeated opponents.
function matchTeams(teams, h, rng) {
  let best = null, bestCost = Infinity;
  for (let iter = 0; iter < 200; iter++) {
    const pool = shuffle(teams.map(t => t.slice()), rng);
    const matches = [];
    let cost = 0;
    while (pool.length) {
      const t1 = pool.shift();
      let bi = 0, bc = Infinity;
      for (let i = 0; i < pool.length; i++) {
        const c = teamOppCost(h, t1, pool[i]);
        if (c < bc) { bc = c; bi = i; }
      }
      cost += bc;
      matches.push({ a: t1, b: pool.splice(bi, 1)[0] });
    }
    if (cost < bestCost) { bestCost = cost; best = matches; }
  }
  return best;
}

// Rotating-partner doubles: pair players, then pair teams into courts.
function americanDoubles(playing, rounds, rng) {
  const h = pairHistory(rounds);
  const teams = optimalPairing(playing, (a, b) => h.get(h.partner, a, b) * 2, rng);
  return matchTeams(teams, h, rng);
}

// Mixed doubles: teams are one player from each group, opponents cross the net.
function americanMixed(g1, g2, rounds, rng) {
  const h = pairHistory(rounds);
  let best = null, bestCost = Infinity;
  for (let iter = 0; iter < 200; iter++) {
    const a = shuffle(g1.slice(), rng);
    const remaining = shuffle(g2.slice(), rng);
    const teams = [];
    let cost = 0;
    for (const x of a) {
      let bi = 0, bc = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const c = h.get(h.partner, x, remaining[i]) * 2;
        if (c < bc) { bc = c; bi = i; }
      }
      cost += bc;
      teams.push([x, remaining.splice(bi, 1)[0]]);
    }
    shuffle(teams, rng);
    const pool = teams.slice();
    const matches = [];
    while (pool.length) {
      const t1 = pool.shift();
      let bi = 0, bc = Infinity;
      for (let i = 0; i < pool.length; i++) {
        const c = teamOppCost(h, t1, pool[i]);
        if (c < bc) { bc = c; bi = i; }
      }
      cost += bc;
      matches.push({ a: t1, b: pool.splice(bi, 1)[0] });
    }
    if (cost < bestCost) { bestCost = cost; best = matches; }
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
    const partnerCost = (a, b) => h.get(h.partner, a, b) * 2;
    teams1 = optimalPairing(g1, partnerCost, rng);
    teams2 = optimalPairing(g2, partnerCost, rng);
  }
  let best = null, bestCost = Infinity;
  for (let iter = 0; iter < 200; iter++) {
    const a = shuffle(teams1.map(t => t.slice()), rng);
    const remaining = teams2.map(t => t.slice());
    const matches = [];
    let cost = 0;
    for (const t1 of a) {
      let bi = 0, bc = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const c = teamOppCost(h, t1, remaining[i]);
        if (c < bc) { bc = c; bi = i; }
      }
      cost += bc;
      matches.push({ a: t1, b: remaining.splice(bi, 1)[0] });
    }
    if (cost < bestCost) { bestCost = cost; best = matches; }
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
  for (let i = 0; i * sideSize + sideSize - 1 < r1.length; i++) {
    matches.push({
      a: r1.slice(i * sideSize, (i + 1) * sideSize),
      b: r2.slice(i * sideSize, (i + 1) * sideSize),
    });
  }
  return matches;
}

export function generateRound(state, rng = Math.random) {
  const { players, paused = [], rounds = [], courts, format = 'americano', type = 'doubles', composition = 'open' } = state;
  const eligible = players.filter(p => !paused.includes(p.id));
  const byPlayed = list => shuffle(list.slice(), rng).sort((x, y) => gamesPlayed(rounds, x.id) - gamesPlayed(rounds, y.id));
  const versus = composition === 'versus';
  const mixed = composition === 'mixed' && type === 'doubles';
  const mode = versus || mixed ? composition : type === 'doubles' ? 'doubles' : 'fixed';

  if (mixed || versus) {
    const sideSize = versus && type === 'fixed' ? 1 : 2;
    const g1 = byPlayed(eligible.filter(p => p.group === 1));
    const g2 = byPlayed(eligible.filter(p => p.group === 2));
    const nCourts = Math.min(courts, Math.floor(g1.length / sideSize), Math.floor(g2.length / sideSize));
    if (nCourts < 1) return null;
    const take = nCourts * sideSize;
    const p1 = g1.slice(0, take).map(p => p.id);
    const p2 = g2.slice(0, take).map(p => p.id);
    const bench = [...g1.slice(take), ...g2.slice(take)].map(p => p.id);
    let matches;
    if (mixed) {
      matches = format === 'mexicano' ? mexicanoMixed(p1, p2, players, rounds) : americanMixed(p1, p2, rounds, rng);
    } else {
      matches = format === 'mexicano'
        ? mexicanoVersus(p1, p2, players, rounds, sideSize)
        : americanVersus(p1, p2, rounds, rng, sideSize);
    }
    return { matches, bench };
  }

  const perMatch = mode === 'fixed' ? 2 : 4;
  const nCourts = Math.min(courts, Math.floor(eligible.length / perMatch));
  if (nCourts < 1) return null;
  const sorted = byPlayed(eligible);
  const playing = sorted.slice(0, nCourts * perMatch).map(p => p.id);
  const bench = sorted.slice(nCourts * perMatch).map(p => p.id);
  let matches;
  if (mode === 'fixed') {
    if (format === 'mexicano') {
      const order = rankedIds(playing, players, rounds);
      matches = [];
      for (let i = 0; i + 1 < order.length; i += 2) matches.push({ a: [order[i]], b: [order[i + 1]] });
    } else {
      const h = pairHistory(rounds);
      matches = optimalPairing(playing, (a, b) => h.get(h.opp, a, b), rng).map(([a, b]) => ({ a: [a], b: [b] }));
    }
  } else {
    matches = format === 'mexicano' ? mexicanoDoubles(playing, players, rounds) : americanDoubles(playing, rounds, rng);
  }
  return { matches, bench };
}
