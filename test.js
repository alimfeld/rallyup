import { test } from 'node:test';
import assert from 'node:assert';
import { generateRound, computeStandings, canGenerate, isMatchDone, resolveMode, arrangementCount, arrangements } from './algo.js';
import { parseState, footerState, modeLabel, parsePlayerCSV } from './app.js';

const gamesPlayed = (rounds, id) => rounds.reduce((n, r) => n + r.matches.filter(m => m.a.includes(id) || m.b.includes(id)).length, 0);
const ids = n => Array.from({ length: n }, (_, i) => 'p' + (i + 1));
const players = n => ids(n).map(id => ({ id, name: id }));
const grouped = (n1, n2) => [
  ...ids(n1).map((id, i) => ({ id, name: id, group: 1 })),
  ...Array.from({ length: n2 }, (_, i) => ({ id: 'p' + (n1 + i + 1), name: 'p' + (n1 + i + 1), group: 2 })),
];
const classed = (n1, n2) => [
  ...ids(n1).map((id, i) => ({ id, name: id, cls: 1 })),
  ...Array.from({ length: n2 }, (_, i) => ({ id: 'p' + (n1 + i + 1), name: 'p' + (n1 + i + 1), cls: 2 })),
];
const classedIn = (group, n1, n2) => [
  ...Array.from({ length: n1 }, (_, i) => ({ id: `g${group}c1p${i + 1}`, name: `g${group}c1p${i + 1}`, group, cls: 1 })),
  ...Array.from({ length: n2 }, (_, i) => ({ id: `g${group}c2p${i + 1}`, name: `g${group}c2p${i + 1}`, group, cls: 2 })),
];
const allIds = ms => ms.flatMap(m => [...m.a, ...m.b]);
const seeded = (seed = 1) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

test("1. Doubles Americano: structure, bench rotation, no repeated partners", () => {
  const state = { format: 'americano', teams: 'rotating', groups: 'open', courts: 2, players: players(10), paused: [], rounds: [] };
  const round = generateRound(state, () => 0.42);
  assert.equal(round.matches.length, 2);
  assert.equal(round.bench.length, 2);
  assert.equal(new Set(allIds(round.matches)).size, 8);
  for (let i = 0; i < 6; i++) state.rounds.push(generateRound(state));
  const counts = ids(10).map(id => gamesPlayed(state.rounds, id));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'bench rotates: ' + counts);

  const s2 = { format: 'americano', teams: 'rotating', groups: 'open', courts: 2, players: players(8), paused: [], rounds: [] };
  for (let i = 0; i < 2; i++) {
    const r = generateRound(s2);
    r.matches.forEach(m => { m.sa = 5; m.sb = 3; });
    s2.rounds.push(r);
  }
  const pairs = s2.rounds.flatMap(r => r.matches.flatMap(m => [...m.a].sort().join('|') + ',' + [...m.b].sort().join('|')));
  const partnerKeys = s2.rounds.flatMap(r => r.matches.flatMap(m => [m.a.sort().join('|'), m.b.sort().join('|')]));
  assert.equal(new Set(partnerKeys).size, partnerKeys.length, 'partners should not repeat: ' + partnerKeys);
  assert.ok(pairs.length === 4);
});

test("2. Singles: 1v1, bench fairness, avoids repeat opponents", () => {
  const state = { format: 'americano', teams: 'singles', groups: 'open', courts: 2, players: players(6), paused: [], rounds: [] };
  const r = generateRound(state, () => 0.3);
  assert.equal(r.matches.length, 2);
  assert.equal(r.bench.length, 2);
  for (const m of r.matches) assert.equal(m.a.length, 1), assert.equal(m.b.length, 1);
  for (let i = 0; i < 3; i++) state.rounds.push(generateRound(state));
  const counts = ids(6).map(id => gamesPlayed(state.rounds, id));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'singles bench rotates: ' + counts);
  const opps = state.rounds.flatMap(r => r.matches.map(m => [m.a[0], m.b[0]].sort().join('|')));
  assert.equal(new Set(opps).size, opps.length, 'opponents should not repeat: ' + opps);
});

test("3. Fixed teams: each entrant is one team (single id), ranked and matched as units", () => {
  const teams = ids(4).map(id => ({ id, name: id + ' & ' + id + 'b' }));
  const state = { format: 'mexicano', teams: 'fixed', groups: 'open', courts: 2, players: teams, paused: [], rounds: [] };
  state.rounds.push({ matches: [{ a: ['p1'], b: ['p2'], sa: 11, sb: 5 }, { a: ['p3'], b: ['p4'], sa: 11, sb: 2 }], bench: [] });
  const r = generateRound(state);
  // p3 (11-2, +9) edges p1 (11-5, +6) on average point diff
  assert.deepEqual(r.matches, [{ a: ['p3'], b: ['p1'] }, { a: ['p2'], b: ['p4'] }]);
  const st = computeStandings(teams, state.rounds);
  assert.equal(st[0].id, 'p3');
  assert.equal(st[0].points, 11);
});

test("4. Mixed Americano: every team has one player from each class", () => {
  const state = { format: 'americano', teams: 'mixed', groups: 'open', courts: 2, players: classed(4, 4), paused: [], rounds: [] };
  const grp = id => state.players.find(p => p.id === id).cls;
  const rng = seeded(7);
  for (let i = 0; i < 4; i++) {
    const r = generateRound(state, rng);
    assert.equal(r.matches.length, 2);
    assert.equal(r.bench.length, 0);
    assert.equal(new Set(allIds(r.matches)).size, 8);
    for (const m of r.matches) {
      assert.notEqual(grp(m.a[0]), grp(m.a[1]), 'team A mixed');
      assert.notEqual(grp(m.b[0]), grp(m.b[1]), 'team B mixed');
    }
    r.matches.forEach(m => { m.sa = 11; m.sb = 7; });
    state.rounds.push(r);
  }
  const partnerKeys = state.rounds.flatMap(r => r.matches.flatMap(m => [m.a, m.b].map(t => t.slice().sort().join('|'))));
  assert.equal(new Set(partnerKeys).size, partnerKeys.length, 'mixed partners should not repeat: ' + partnerKeys);
});

test("5. Mixed Mexicano: strongest from each group split across teams", () => {
  const state = { format: 'mexicano', teams: 'mixed', groups: 'open', courts: 1, players: classed(2, 2), paused: [], rounds: [] };
  state.rounds.push({ matches: [{ a: ['p1', 'p4'], b: ['p2', 'p3'], sa: 11, sb: 5 }], bench: [] });
  // class 1 ranks: p1 > p2, class 2 ranks: p4 > p3 -> p1+p3 vs p2+p4
  const r = generateRound(state);
  assert.deepEqual(r.matches, [{ a: ['p1', 'p3'], b: ['p2', 'p4'] }]);
});

test("6. Versus Americano: same-group teams, cross-group opponents, even groups rotate bench", () => {
  const state = { format: 'americano', teams: 'rotating', groups: 'versus', courts: 2, players: grouped(5, 5), paused: [], rounds: [] };
  const grp = id => state.players.find(p => p.id === id).group;
  const rng = seeded(7);
  for (let i = 0; i < 4; i++) {
    const r = generateRound(state, rng);
    assert.equal(r.matches.length, 2);
    assert.equal(r.bench.length, 2);
    assert.equal(r.bench.filter(id => grp(id) === 1).length, 1, 'one benched per group');
    for (const m of r.matches) {
      assert.equal(grp(m.a[0]), grp(m.a[1]), 'team A same group');
      assert.equal(grp(m.b[0]), grp(m.b[1]), 'team B same group');
      assert.notEqual(grp(m.a[0]), grp(m.b[0]), 'opponents cross group');
    }
    state.rounds.push(r);
  }
  const counts = ids(10).map(id => gamesPlayed(state.rounds, id));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'versus bench rotates: ' + counts);
});

test("7. Versus Mexicano: top two of each group meet", () => {
  const state = { format: 'mexicano', teams: 'rotating', groups: 'versus', courts: 1, players: grouped(2, 2), paused: [], rounds: [] };
  state.rounds.push({ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 4 }], bench: [] });
  const r = generateRound(state);
  assert.deepEqual(r.matches.map(m => [m.a.slice().sort(), m.b.slice().sort()]), [[['p1', 'p2'], ['p3', 'p4']]]);
});

test("8. Mixed with uneven groups: extra players benched, not dropped", () => {
  const state = { format: 'americano', teams: 'mixed', groups: 'open', courts: 2, players: classed(5, 4), paused: [], rounds: [] };
  const r = generateRound(state);
  assert.equal(r.matches.length, 2);
  assert.equal(r.bench.length, 1);
  assert.equal(state.players.find(p => p.id === r.bench[0]).cls, 1);
});

test("9. Paused players sit out; too few eligible -> null", () => {
  const state = { format: 'americano', teams: 'rotating', groups: 'open', courts: 1, players: players(6), paused: ['p1', 'p2', 'p3'], rounds: [] };
  assert.equal(generateRound(state), null);
  state.paused = ['p1'];
  const r = generateRound(state);
  assert.ok(!allIds(r.matches).includes('p1') && !r.bench.includes('p1'));
  assert.equal(allIds(r.matches).length + r.bench.length, 5);
});

test("10. Mexicano doubles stats + standings", () => {
  const state = { format: 'mexicano', teams: 'rotating', groups: 'open', courts: 1, players: players(4), paused: [], rounds: [] };
  state.rounds.push({ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 3 }], bench: [] });
  const r = generateRound(state);
  for (const team of [r.matches[0].a, r.matches[0].b]) {
    assert.ok(team.some(id => id === 'p1' || id === 'p2'));
    assert.ok(team.some(id => id === 'p3' || id === 'p4'));
  }
  const s = computeStandings(state.players, state.rounds);
  assert.equal(s[0].points, 11);
  assert.equal(s[0].wins, 1);
  assert.equal(s[3].points, 3);
  assert.ok(isMatchDone(state.rounds[0].matches[0]));
});

test("11. Fresh matches have no scores and are not done", () => {
  const fresh = generateRound({ format: 'americano', teams: 'rotating', groups: 'open', courts: 1, players: players(4), paused: [], rounds: [] });
  assert.equal(isMatchDone(fresh.matches[0]), false);
  fresh.matches[0].sa = 0; fresh.matches[0].sb = null;
  assert.equal(isMatchDone(fresh.matches[0]), false);
  fresh.matches[0].sb = 0;
  assert.equal(isMatchDone(fresh.matches[0]), true);
});

test("12. Equal points share the same rank (1, 1, 3, 3)", () => {
  const st = computeStandings(players(4), [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 5 }], bench: [] }]);
  assert.deepEqual(st.map(r => r.rank), [1, 1, 3, 3]);
});

test("13. Win % primary, point diff tiebreak, draws count as half a win", () => {
  const st = computeStandings(players(5), [
    { matches: [{ a: ['p1'], b: ['p3'], sa: 11, sb: 9 }, { a: ['p2'], b: ['p4'], sa: 11, sb: 2 }], bench: [] },
    { matches: [{ a: ['p1'], b: ['p4'], sa: 11, sb: 9 }, { a: ['p3'], b: ['p2'], sa: 11, sb: 9 }], bench: [] },
  ]);
  // p1 2-0 (100%, +4) > p2 1-1 (50%, +7) > p3 1-1 (50%, 0) > p4 0-2 > p5 never played
  assert.deepEqual(st.map(r => r.id), ['p1', 'p2', 'p3', 'p4', 'p5']);
  assert.equal(st[0].pct, 1);
  assert.equal(st[0].diff, 4);
  assert.equal(st[4].pct, 0); // never played: no NaN
  // draw counts as half a win; 1-0 (100%) outranks 1-1 (50%) regardless of games played
  const d = computeStandings(players(3), [
    { matches: [{ a: ['p1'], b: ['p2'], sa: 5, sb: 5 }, { a: ['p1'], b: ['p3'], sa: 11, sb: 1 }], bench: [] },
  ]);
  assert.equal(d.find(r => r.id === 'p1').wins, 1.5);
  assert.equal(d.find(r => r.id === 'p2').pct, 0.5);
  assert.equal(d[0].id, 'p1');
});

test("14. Versus with fixed sides: groups play each other, one entrant per side", () => {
  const state = { format: 'americano', teams: 'fixed', groups: 'versus', courts: 2, players: grouped(3, 3), paused: [], rounds: [] };
  const r = generateRound(state, () => 0.4);
  assert.equal(r.matches.length, 2);
  assert.equal(r.bench.length, 2);
  for (const m of r.matches) {
    assert.equal(m.a.length, 1); assert.equal(m.b.length, 1);
    assert.equal(state.players.find(p => p.id === m.a[0]).group, 1);
    assert.equal(state.players.find(p => p.id === m.b[0]).group, 2);
  }
  const counts = ids(6).map(id => gamesPlayed([r], id));
  assert.deepEqual(counts.filter(c => c === 1).length, 4);
});

test("15. Versus + fixed + Mexicano: rank 1 of each group meet", () => {
  const state = { format: 'mexicano', teams: 'fixed', groups: 'versus', courts: 2, players: grouped(2, 2), paused: [], rounds: [] };
  state.rounds.push({ matches: [{ a: ['p1'], b: ['p3'], sa: 11, sb: 2 }, { a: ['p2'], b: ['p4'], sa: 11, sb: 8 }], bench: [] });
  // g1: p1(11) > p2(11, tie by name) ; g2: p4(8) > p3(2)
  const r = generateRound(state);
  assert.deepEqual(r.matches, [{ a: ['p1'], b: ['p4'] }, { a: ['p2'], b: ['p3'] }]);
});
test("16. Swiss doubles: fair partners, teams matched for the smallest combined-rank gap", () => {
  const state = { format: 'swiss', teams: 'rotating', groups: 'open', courts: 2, players: players(8), paused: [], rounds: [] };
  state.rounds.push({ matches: [
    { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 2 },
    { a: ['p5', 'p6'], b: ['p7', 'p8'], sa: 11, sb: 8 },
  ], bench: [] });
  const before = computeStandings(state.players, state.rounds);
  const rank = new Map(before.map((x, i) => [x.id, i + 1]));
  const rng = seeded(3);
  for (let n = 0; n < 10; n++) {
    const r = generateRound(state, rng);
    assert.equal(r.matches.length, 2);
    assert.equal(new Set(allIds(r.matches)).size, 8);
    const teams = r.matches.flatMap(m => [m.a, m.b]);
    const sum = t => t.reduce((s, id) => s + rank.get(id), 0);
    const gaps = [
      Math.abs(sum(teams[0]) - sum(teams[1])) + Math.abs(sum(teams[2]) - sum(teams[3])),
      Math.abs(sum(teams[0]) - sum(teams[2])) + Math.abs(sum(teams[1]) - sum(teams[3])),
      Math.abs(sum(teams[0]) - sum(teams[3])) + Math.abs(sum(teams[1]) - sum(teams[2])),
    ];
    assert.ok(gaps[0] <= Math.min(...gaps), 'swiss matches same-level teams: ' + gaps);
  }
});

test("17. Swiss mixed and versus respect group rules", () => {
  const mixed = { format: 'swiss', teams: 'mixed', groups: 'open', courts: 2, players: classed(4, 4), paused: [], rounds: [] };
  const grp = id => mixed.players.find(p => p.id === id).cls;
  const r = generateRound(mixed, seeded(5));
  assert.equal(r.matches.length, 2);
  for (const m of r.matches) {
    assert.notEqual(grp(m.a[0]), grp(m.a[1]));
    assert.notEqual(grp(m.b[0]), grp(m.b[1]));
  }
  const versus = { format: 'swiss', teams: 'rotating', groups: 'versus', courts: 2, players: grouped(4, 4), paused: [], rounds: [] };
  const r2 = generateRound(versus, seeded(5));
  assert.equal(r2.matches.length, 2);
  for (const m of r2.matches) {
    assert.equal(versus.players.find(p => p.id === m.a[0]).group, 1);
    assert.equal(versus.players.find(p => p.id === m.b[0]).group, 2);
  }
});

test("18. Americano optimizes partners and opponents jointly; bench choice participates too", () => {
  const history = [{ matches: [{ a: ['p3', 'p8'], b: ['p7', 'p1'] }, { a: ['p5', 'p6'], b: ['p4', 'p2'] }], bench: [] }];
  const state = { format: 'americano', teams: 'rotating', groups: 'open', courts: 2, players: players(8), paused: [], rounds: history };
  const key = (a, b) => [a, b].sort().join('|');
  const oldPartners = new Set(), oldOpps = new Set();
  for (const m of history[0].matches) {
    oldPartners.add(key(m.a[0], m.a[1]));
    oldPartners.add(key(m.b[0], m.b[1]));
    for (const x of m.a) for (const y of m.b) oldOpps.add(key(x, y));
  }
  const r = generateRound(state, () => 0.42);
  let partners = 0, opps = 0;
  for (const m of r.matches) {
    if (oldPartners.has(key(m.a[0], m.a[1]))) partners++;
    if (oldPartners.has(key(m.b[0], m.b[1]))) partners++;
    for (const x of m.a) for (const y of m.b) if (oldOpps.has(key(x, y))) opps++;
  }
  assert.equal(partners, 0, 'no repeated partners');
  assert.equal(opps, 0, 'joint search should find zero repeated opponents');
});

test("19. Swiss priority: partner repeats, then rank balance, then opponent repeats", () => {
  const sd = {
    format: 'swiss', teams: 'rotating', groups: 'open', courts: 2, players: players(8), paused: [],
    rounds: [{ matches: [
      { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 3 },
      { a: ['p5', 'p6'], b: ['p7', 'p8'], sa: 11, sb: 7 },
    ], bench: [] }],
  };
  const rs = generateRound(sd, () => 0.42);
  const order = computeStandings(sd.players, sd.rounds).map(x => x.id);
  const rank = new Map(order.map((id, i) => [id, i + 1]));
  const strength = t => t.reduce((s, id) => s + rank.get(id), 0);
  const gap = rs.matches.reduce((s, m) => s + Math.abs(strength(m.a) - strength(m.b)), 0);
  assert.equal(gap, 0, 'swiss doubles forms balanced teams globally');

  const mixed = {
    format: 'swiss', teams: 'mixed', groups: 'open', courts: 2, players: classed(4, 4), paused: [],
    rounds: [
      { matches: [{ a: ['p1', 'p6'], b: ['p2', 'p8'], sa: 11, sb: 21 }, { a: ['p3', 'p7'], b: ['p4', 'p5'], sa: 11, sb: 24 }] },
      { matches: [{ a: ['p1', 'p7'], b: ['p2', 'p8'], sa: 11, sb: 21 }, { a: ['p3', 'p5'], b: ['p4', 'p6'], sa: 11, sb: 37 }] },
      { matches: [{ a: ['p1', 'p8'], b: ['p2', 'p5'], sa: 11, sb: 22 }, { a: ['p3', 'p7'], b: ['p4', 'p6'], sa: 11, sb: 39 }] },
    ],
  };
  const key = (a, b) => [a, b].sort().join('|');
  const oldPartners = new Set();
  for (const rd of mixed.rounds) for (const m of rd.matches) {
    oldPartners.add(key(...m.a)); oldPartners.add(key(...m.b));
  }
  const rm = generateRound(mixed, () => 0.42);
  let repeats = 0;
  for (const m of rm.matches) {
    if (oldPartners.has(key(...m.a))) repeats++;
    if (oldPartners.has(key(...m.b))) repeats++;
  }
  assert.equal(repeats, 0, 'swiss mixed must avoid partner repeats before rank balance');
});

test("20. Bench rotation: previous bench gets priority to play; oldest last bench breaks ties", () => {
  const ps = players(10);
  const rounds = [];
  for (let i = 0; i < 5; i++) {
    const bench = ['p' + (2 * i + 1), 'p' + (2 * i + 2)];
    const playing = ids(10).filter(id => !bench.includes(id));
    rounds.push({
      matches: [
        { a: [playing[0], playing[1]], b: [playing[2], playing[3]] },
        { a: [playing[4], playing[5]], b: [playing[6], playing[7]] },
      ],
      bench,
    });
  }
  const state = { format: 'americano', teams: 'rotating', groups: 'open', courts: 2, players: ps, paused: [], rounds };
  const r = generateRound(state, () => 0.42);
  assert.ok(!r.bench.includes('p9') && !r.bench.includes('p10'), 'previous bench plays when slots allow');

  const tieRounds = Array.from({ length: 5 }, (_, i) => ({
    matches: [],
    bench: ['p' + (2 * i + 1), 'p' + (2 * i + 2)],
  }));
  const tieState = { format: 'americano', teams: 'rotating', groups: 'open', courts: 2, players: ps, paused: [], rounds: tieRounds };
  const rt = generateRound(tieState, () => 0.42);
  assert.deepEqual(rt.bench.slice().sort(), ['p1', 'p2'], 'oldest last bench breaks equal-cost ties');
});

test("21. Mexicano breaks ties by random selection order, not player name", () => {
  const ps = [
    { id: 'p1', name: 'D' },
    { id: 'p2', name: 'C' },
    { id: 'p3', name: 'B' },
    { id: 'p4', name: 'A' },
  ];
  const state = { format: 'mexicano', teams: 'rotating', groups: 'open', courts: 1, players: ps, paused: [], rounds: [] };
  const r = generateRound(state, () => 0);
  // shuffle order is p2,p3,p4,p1; name order would be p4,p3,p2,p1
  assert.deepEqual(r.matches, [{ a: ['p2', 'p1'], b: ['p3', 'p4'] }]);
});

test("21b. Mexicano rotates partners on a ranking tie when possible", () => {
  const ps = players(8);
  const round = {
    matches: [
      { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 5, sb: 5 },
      { a: ['p5', 'p6'], b: ['p7', 'p8'], sa: 5, sb: 5 },
    ],
    bench: [],
  };
  const state = { format: 'mexicano', teams: 'rotating', groups: 'open', courts: 2, players: ps, paused: [], rounds: [round] };
  const oldPartners = new Set(['p1|p2', 'p3|p4', 'p5|p6', 'p7|p8']);
  for (const seed of [0, 0.1, 0.5, 0.9]) {
    const r = generateRound(state, () => seed);
    const partnerKey = (m) => m.slice().sort().join('|');
    for (const mt of r.matches) {
      assert.ok(!oldPartners.has(partnerKey(mt.a)), 'no repeat partner in team A');
      assert.ok(!oldPartners.has(partnerKey(mt.b)), 'no repeat partner in team B');
    }
  }
});

test("22. canGenerate covers open, fixed and grouped minimums", () => {
  const base = { format: 'americano', teams: 'rotating', groups: 'open', courts: 1, paused: [], rounds: [] };
  assert.equal(canGenerate({ ...base, players: players(4) }), true);
  assert.equal(canGenerate({ ...base, players: players(3) }), false);
  assert.equal(canGenerate({ ...base, teams: 'singles', players: players(2) }), true);
  assert.equal(canGenerate({ ...base, teams: 'singles', players: players(1) }), false);
  assert.equal(canGenerate({ ...base, teams: 'mixed', players: classed(1, 2) }), false);
  assert.equal(canGenerate({ ...base, teams: 'mixed', players: classed(2, 2) }), true);
  assert.equal(canGenerate({ ...base, groups: 'versus', teams: 'singles', players: grouped(1, 1) }), true);
  assert.equal(canGenerate({ ...base, teams: 'mixed', groups: 'pools', players: [...classedIn(1, 2, 2), ...classedIn(2, 1, 2)] }), true, 'mixed pool with one classed pair plays');
  assert.equal(canGenerate({ ...base, teams: 'mixed', groups: 'pools', players: [...classedIn(1, 1, 2), ...classedIn(2, 1, 2)] }), false, 'mixed pool needs 2 per class');
  assert.equal(canGenerate({ ...base, teams: 'mixed', groups: 'versus', players: [...classedIn(1, 1, 1), ...classedIn(2, 1, 1)] }), true, 'mixed versus needs 1 per class per side');
  assert.equal(canGenerate({ ...base, teams: 'mixed', groups: 'versus', players: [...classedIn(1, 1, 1), ...classedIn(2, 1, 0)] }), false);
});

test("23. parseState keeps good data when part of the saved state is malformed", () => {
  const raw = JSON.stringify({
    format: 'americano', teams: 'mixed', groups: 'pools', courts: 2,
    classNames: ['Men', ''],
    groupNames: ['A', 'B'],
    players: [{ id: 'p1', name: 'Ann' }, { id: 'p2', name: 'Bob', group: 2, cls: 2 }, { id: 'bad' }, null, { id: 'p3', name: 42 }],
    paused: ['p1', 'ghost'],
    rounds: [
      { matches: [{ a: ['p1'], b: ['p2'], sa: 5, sb: 3 }], bench: [] },
      { matches: [{ a: ['p1'], b: ['ghost'] }], bench: [] },
      { matches: 'broken', bench: [] },
    ],
    entered: true,
  });
  const st = parseState(raw);
  assert.deepEqual(st.players.map(p => p.id), ['p1', 'p2']);
  assert.equal(st.players[1].group, 2);
  assert.equal(st.players[1].cls, 2);
  assert.deepEqual(st.classNames, ['Men', 'Class B']);
  assert.deepEqual(st.paused, ['p1']);
  assert.equal(st.rounds.length, 1);
  assert.equal(st.entered, true);
  assert.equal(st.players[1].name, 'Bob');
  const repaired = parseState(JSON.stringify({ teams: 'bogus', groups: 'bogus', players: [] }));
  assert.equal(repaired.teams, 'rotating');
  assert.equal(repaired.groups, 'open');
  assert.deepEqual(repaired.groupNames, ['Group A', 'Group B']);
  assert.deepEqual(repaired.classNames, ['Class A', 'Class B']);
  const empty = parseState('{bad');
  assert.deepEqual(empty.players, []);
  assert.equal(empty.format, 'americano');
});

test("24. footerState reflects setup, missing scores and next round", () => {
  const base = { format: 'mexicano', teams: 'rotating', groups: 'open', courts: 1, players: players(4), paused: [], rounds: [] };
  assert.deepEqual(footerState(base), { label: 'Start tournament', disabled: false });
  assert.deepEqual(footerState({ ...base, players: players(2) }), { label: 'Need more players', disabled: true });
  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] };
  assert.deepEqual(footerState({ ...base, rounds: [round] }), { label: 'Enter all scores (0/1) to continue', disabled: true });
  const partial = { matches: [{ ...round.matches[0], sa: 11 }], bench: [] };
  assert.deepEqual(footerState({ ...base, rounds: [partial] }), { label: 'Enter all scores (0/1) to continue', disabled: true });
  const done = { matches: [{ ...round.matches[0], sa: 11, sb: 5 }], bench: [] };
  assert.deepEqual(footerState({ ...base, rounds: [done] }), { label: 'Next round', disabled: false });
  assert.deepEqual(footerState({ ...base, format: 'americano', rounds: [round] }), { label: 'Next round', disabled: false });
});

test("25. modeLabel names fixed versus setups", () => {
  assert.equal(modeLabel({ teams: 'rotating', groups: 'open' }), 'Rotating');
  assert.equal(modeLabel({ teams: 'mixed', groups: 'open' }), 'Mixed');
  assert.equal(modeLabel({ teams: 'rotating', groups: 'versus' }), 'Rotating · Versus');
  assert.equal(modeLabel({ teams: 'fixed', groups: 'open' }), 'Fixed');
  assert.equal(modeLabel({ teams: 'fixed', groups: 'versus' }), 'Fixed · Versus');
  assert.equal(modeLabel({ teams: 'mixed', groups: 'pools' }), 'Mixed · Pools');
});

test("26. Pools: each group plays only within itself, bench rotates per group", () => {
  const players3 = [];
  for (let g = 1; g <= 3; g++) for (let i = 1; i <= 6; i++) players3.push({ id: `g${g}p${i}`, name: `g${g}p${i}`, group: g });
  const state = { format: 'americano', teams: 'rotating', groups: 'pools', courts: 3, groupNames: ['A', 'B', 'C'], players: players3, paused: [], rounds: [] };
  const grp = id => state.players.find(p => p.id === id).group;
  const rng = seeded(11);
  for (let i = 0; i < 4; i++) {
    const r = generateRound(state, rng);
    assert.equal(r.matches.length, 3);
    assert.equal(r.bench.length, 6);
    const groupsPlaying = new Set();
    for (const m of r.matches) {
      const g = grp(m.a[0]);
      assert.equal(grp(m.a[1]), g);
      assert.equal(grp(m.b[0]), g);
      assert.equal(grp(m.b[1]), g);
      groupsPlaying.add(g);
    }
    assert.equal(groupsPlaying.size, 3);
    for (const g of [1, 2, 3]) assert.equal(r.bench.filter(id => grp(id) === g).length, 2, 'two benched per pool');
    state.rounds.push(r);
  }
  const counts = players3.map(p => gamesPlayed(state.rounds, p.id));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'pools bench rotates within each group: ' + counts);
});

test("27. Pools: court budget splits across groups and rotates when there are fewer courts than groups", () => {
  const players3 = [];
  for (let g = 1; g <= 3; g++) for (let i = 1; i <= 4; i++) players3.push({ id: `g${g}p${i}`, name: `g${g}p${i}`, group: g });
  const state = { format: 'americano', teams: 'rotating', groups: 'pools', courts: 2, groupNames: ['A', 'B', 'C'], players: players3, paused: [], rounds: [] };
  const grp = id => state.players.find(p => p.id === id).group;
  const seen = [];
  for (let i = 0; i < 3; i++) {
    const r = generateRound(state, seeded(4 + i));
    assert.equal(r.matches.length, 2);
    const playing = new Set(r.matches.map(m => grp(m.a[0])));
    assert.equal(playing.size, 2);
    seen.push([...playing].sort().join(','));
    assert.equal(r.bench.length, 4);
    for (const id of r.bench) assert.ok(!playing.has(grp(id)));
    state.rounds.push(r);
  }
  assert.deepEqual(seen, ['1,2', '2,3', '1,3'], 'idle pool rotates');
});

test("28. Pools: fixed singles and canGenerate", () => {
  const ps = [];
  for (let g = 1; g <= 2; g++) for (let i = 1; i <= 3; i++) ps.push({ id: `g${g}p${i}`, name: `g${g}p${i}`, group: g });
  const state = { format: 'americano', teams: 'singles', groups: 'pools', courts: 2, players: ps, paused: [], rounds: [] };
  const r = generateRound(state, seeded(9));
  assert.equal(r.matches.length, 2);
  for (const m of r.matches) {
    assert.equal(m.a.length, 1);
    assert.equal(state.players.find(p => p.id === m.a[0]).group, state.players.find(p => p.id === m.b[0]).group);
  }
  assert.equal(r.bench.length, 2);
  const base = { format: 'americano', teams: 'rotating', groups: 'pools', courts: 1, paused: [], rounds: [] };
  assert.equal(canGenerate({ ...base, players: [{ id: 'a', name: 'a', group: 1 }, { id: 'b', name: 'b', group: 2 }] }), false);
  assert.equal(canGenerate({ ...base, players: grouped(4, 1) }), true, 'one playable pool is enough');
});

test("29. Pools: Mexicano ranks within each pool; saved pools state keeps 3 groups", () => {
  const ps = [
    { id: 'a1', name: 'a1', group: 1 }, { id: 'a2', name: 'a2', group: 1 },
    { id: 'b1', name: 'b1', group: 2 }, { id: 'b2', name: 'b2', group: 2 },
    { id: 'c1', name: 'c1', group: 3 }, { id: 'c2', name: 'c2', group: 3 },
  ];
  const state = { format: 'mexicano', teams: 'singles', groups: 'pools', courts: 3, groupNames: ['A', 'B', 'C'], players: ps, paused: [], rounds: [] };
  const r = generateRound(state, seeded(2));
  assert.equal(r.matches.length, 3);
  for (const m of r.matches) {
    assert.equal(state.players.find(p => p.id === m.a[0]).group, state.players.find(p => p.id === m.b[0]).group);
  }
  assert.equal(r.bench.length, 0);
  const saved = parseState(JSON.stringify(state));
  assert.equal(saved.teams, 'singles');
  assert.equal(saved.groups, 'pools');
  assert.deepEqual(saved.groupNames, ['A', 'B', 'C']);
  assert.equal(modeLabel({ teams: 'rotating', groups: 'pools' }), 'Rotating · Pools');
});

test("31. Mixed + Pools: every pool has its own classes; matches are mixed within the pool", () => {
  const ps = [...classedIn(1, 4, 4), ...classedIn(2, 4, 4)];
  const state = { format: 'americano', teams: 'mixed', groups: 'pools', courts: 3, groupNames: ['Pool A', 'Pool B'], players: ps, paused: [], rounds: [] };
  const rng = seeded(17);
  for (let i = 0; i < 4; i++) {
    const r = generateRound(state, rng);
    assert.equal(r.matches.length, 3);
    assert.equal(r.bench.length, 4);
    for (const m of r.matches) {
      const g = state.players.find(p => p.id === m.a[0]).group;
      const cls = id => state.players.find(p => p.id === id).cls;
      for (const side of [m.a, m.b]) {
        assert.equal(state.players.find(p => p.id === side[0]).group, g, 'match stays in one pool');
        assert.equal(state.players.find(p => p.id === side[1]).group, g, 'match stays in one pool');
        assert.equal(cls(side[0]) + cls(side[1]), 3, 'each mixed team has one from each class');
      }
    }
    r.matches.forEach(m => { m.sa = 11; m.sb = 5; });
    state.rounds.push(r);
  }
  const counts = ps.map(p => gamesPlayed(state.rounds, p.id));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'mixed pools bench rotates: ' + counts);
});

test("32. Mixed + Versus: mixed teams formed inside each side, matches across sides", () => {
  const ps = [...classedIn(1, 4, 4), ...classedIn(2, 4, 4)];
  const state = { format: 'americano', teams: 'mixed', groups: 'versus', courts: 2, groupNames: ['Side A', 'Side B'], players: ps, paused: [], rounds: [] };
  const rng = seeded(19);
  for (let i = 0; i < 4; i++) {
    const r = generateRound(state, rng);
    assert.equal(r.matches.length, 2);
    assert.equal(r.bench.length, 8);
    for (const m of r.matches) {
      for (const side of [m.a, m.b]) {
        const p0 = state.players.find(p => p.id === side[0]);
        const p1 = state.players.find(p => p.id === side[1]);
        assert.equal(p0.group, p1.group, 'team from one side');
        assert.notEqual(p0.cls, p1.cls, 'team mixed');
      }
      const ga = state.players.find(p => p.id === m.a[0]).group;
      const gb = state.players.find(p => p.id === m.b[0]).group;
      assert.notEqual(ga, gb, 'opponents across sides');
    }
    r.matches.forEach(m => { m.sa = 11; m.sb = 5; });
    state.rounds.push(r);
  }
  const counts = ps.map(p => gamesPlayed(state.rounds, p.id));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'mixed versus bench rotates: ' + counts);
});

test("33. Mixed + Versus Mexicano: ranks each class per side, mirrors ranks into teams, matches team j of each side", () => {
  const ps = [
    { id: 'a1', name: 'a1', group: 1, cls: 1 }, { id: 'a2', name: 'a2', group: 1, cls: 1 },
    { id: 'a3', name: 'a3', group: 1, cls: 2 }, { id: 'a4', name: 'a4', group: 1, cls: 2 },
    { id: 'b1', name: 'b1', group: 2, cls: 1 }, { id: 'b2', name: 'b2', group: 2, cls: 1 },
    { id: 'b3', name: 'b3', group: 2, cls: 2 }, { id: 'b4', name: 'b4', group: 2, cls: 2 },
  ];
  const state = { format: 'mexicano', teams: 'mixed', groups: 'versus', courts: 2, groupNames: ['A', 'B'], players: ps, paused: [], rounds: [] };
  state.rounds.push({ matches: [
    { a: ['a1'], b: ['a2'], sa: 11, sb: 1 },
    { a: ['a4'], b: ['a3'], sa: 11, sb: 1 },
    { a: ['b1'], b: ['b2'], sa: 11, sb: 1 },
    { a: ['b4'], b: ['b3'], sa: 11, sb: 1 },
  ], bench: [] });
  const r = generateRound(state, seeded(1));
  assert.deepEqual(r.matches, [
    { a: ['a1', 'a3'], b: ['b1', 'b3'] },
    { a: ['a2', 'a4'], b: ['b2', 'b4'] },
  ]);
});

test("30. Pools: court budget follows group size and redistributes capped courts", () => {
  const ps = [];
  for (let g = 1; g <= 2; g++) for (let i = 1; i <= (g === 1 ? 8 : 4); i++) ps.push({ id: `g${g}p${i}`, name: `g${g}p${i}`, group: g });
  const state = { format: 'americano', teams: 'rotating', groups: 'pools', courts: 3, players: ps, paused: [], rounds: [] };
  const grp = id => state.players.find(p => p.id === id).group;
  const r = generateRound(state, seeded(13));
  assert.equal(r.matches.length, 3, 'all 3 courts used');
  assert.equal(r.matches.filter(m => grp(m.a[0]) === 1).length, 2, 'bigger group gets two courts');
  assert.equal(r.matches.filter(m => grp(m.a[0]) === 2).length, 1, 'smaller group gets one court');
  // 2 courts with groups of 12 and 4: proportional 1.5/0.5 alternates who gets 2
  const big = [];
  for (let g = 1; g <= 2; g++) for (let i = 1; i <= (g === 1 ? 12 : 4); i++) big.push({ id: `g${g}p${i}`, name: `g${g}p${i}`, group: g });
  const s2 = { format: 'americano', teams: 'rotating', groups: 'pools', courts: 2, players: big, paused: [], rounds: [] };
  const grp2 = id => s2.players.find(p => p.id === id).group;
  const r0 = generateRound(s2, seeded(1));
  assert.deepEqual(r0.matches.map(m => grp2(m.a[0])).sort(), [1, 1], 'round 0 favours big group on tie');
  s2.rounds.push(r0);
  const r1 = generateRound(s2, seeded(2));
  assert.deepEqual(r1.matches.map(m => grp2(m.a[0])).sort(), [1, 2], 'round 1 gives small group a court');
});

test('Legacy saved fixed state keeps each pair on its own side', () => {
  // Pre-split save format: type/composition with one entrant per fixed pair.
  const legacy = JSON.stringify({
    format: 'americano', type: 'fixed', composition: 'open', courts: 2,
    players: [{ id: 'p1', name: 'A & B' }, { id: 'p2', name: 'C & D' }, { id: 'p3', name: 'E & F' }, { id: 'p4', name: 'G & H' }],
    paused: [], rounds: [],
  });
  const s = parseState(legacy);
  assert.equal(s.teams, 'fixed');
  assert.equal(s.groups, 'open');
  for (let i = 0; i < 3; i++) {
    const r = generateRound(s, seeded(i + 1));
    assert.equal(r.matches.length, 2);
    for (const m of r.matches) {
      assert.equal(m.a.length, 1, 'one pair per side');
      assert.equal(m.b.length, 1, 'one pair per side');
    }
    s.rounds.push(r);
  }
});

test('Fixed pairs never get paired into a team in any format or grouping', () => {
  const ps = Array.from({ length: 8 }, (_, i) => ({ id: 'p' + (i + 1), name: `T${i + 1} & U${i + 1}`, group: i < 4 ? 1 : 2 }));
  for (const format of ['americano', 'mexicano', 'swiss']) {
    for (const groups of ['open', 'pools', 'versus']) {
      for (const courts of [1, 2]) {
        const state = { format, teams: 'fixed', groups, courts, groupNames: ['A', 'B'], players: ps, paused: [], rounds: [] };
        const r = generateRound(state, seeded(5));
        assert.ok(r, `${format}/${groups}/${courts} generates`);
        for (const m of r.matches) {
          assert.equal(m.a.length, 1, `${format}/${groups}: one pair per side`);
          assert.equal(m.b.length, 1, `${format}/${groups}: one pair per side`);
        }
      }
    }
  }
});

test('Saved verses state keeps extra groups and their players intact', () => {
  const raw = JSON.stringify({
    format: 'americano', teams: 'rotating', groups: 'versus', courts: 2,
    groupNames: ['North', 'South', 'Third'],
    players: [
      { id: 'a1', name: 'a1', group: 1 }, { id: 'a2', name: 'a2', group: 1 },
      { id: 'b1', name: 'b1', group: 2 }, { id: 'b2', name: 'b2', group: 2 },
      { id: 'c1', name: 'c1', group: 3 }, { id: 'c2', name: 'c2', group: 3 },
    ],
    paused: [], rounds: [],
  });
  const s = parseState(raw);
  assert.deepEqual(s.groupNames, ['North', 'South', 'Third']);
  assert.equal(s.players.find(p => p.id === 'c1').group, 3);
  const r = generateRound(s, seeded(1));
  assert.equal(r.matches.length, 1, 'only the first two groups play');
  assert.ok(r.bench.includes('c1') && r.bench.includes('c2'), 'third-group players are benched, not dropped');
  s.groups = 'pools';
  s.groupNames = ['North', 'South', 'Third'];
  s.players.forEach(p => { if (p.id.startsWith('c')) p.group = 3; });
  // pools state keeps 3 groups and schedules them
  const p = parseState(JSON.stringify({ ...s, groups: 'pools', rounds: [] }));
  assert.equal(p.groupNames.length, 3);
  assert.equal(p.players.filter(x => x.group === 3).length, 2);
});

test('parseState rejects corrupt scores and unsafe ids', () => {
  const raw = JSON.stringify({
    format: 'americano', teams: 'rotating', groups: 'open', courts: 2,
    players: [
      { id: 'p1', name: 'Ann' }, { id: 'p2', name: 'Bob' },
      { id: 'bad" onclick="x', name: 'Eve' },
    ],
    paused: [], rounds: [
      { matches: [{ a: ['p1', 'p2'], b: ['p1', 'p2'], sa: 'abc', sb: 3 }], bench: [] },
      { matches: [{ a: ['p1', 'p2'], b: ['p1', 'p2'], sa: 5, sb: 3 }], bench: [] },
    ],
  });
  const s = parseState(raw);
  assert.deepEqual(s.players.map(p => p.id), ['p1', 'p2']);
  assert.equal(s.rounds.length, 1, 'only the round with numeric scores is kept');
  assert.equal(s.rounds[0].matches[0].sa, 5);
});

test('arrangementCount matches what the generators actually yield', () => {
  const n = len => Array.from({ length: len }, (_, i) => 'id' + i);
  const modes = [
    { teams: 'rotating', groups: 'open' },
    { teams: 'singles', groups: 'open' },
    { teams: 'fixed', groups: 'open' },
    { teams: 'mixed', groups: 'open' },
    { teams: 'rotating', groups: 'versus' },
    { teams: 'fixed', groups: 'versus' },
    { teams: 'mixed', groups: 'versus' },
  ];
  for (const mode of modes) {
    const m = resolveMode(mode);
    for (const courts of [1, 2]) {
      const pools = m.mixedVersus ? [n(courts), n(courts), n(courts), n(courts)]
        : m.mixed ? [n(2 * courts), n(2 * courts)]
        : m.versus ? [n(m.sideSize === 1 ? courts : 2 * courts), n(m.sideSize === 1 ? courts : 2 * courts)]
        : [n(m.perMatch * courts)];
      const actual = [...arrangements(pools, m)].length;
      assert.equal(arrangementCount(m, courts), actual, `${mode.teams}/${mode.groups} courts=${courts}`);
    }
  }
});

test('parsePlayerCSV reads headers, quotes and plain name lists', () => {
  const csv = 'name,group,class,partner\nAlice,1,1,\nBob,2,2,\n"Smith, Ann",2,1,\n"Al ""Big""",,,"Bo"\n\n';
  assert.deepEqual(parsePlayerCSV(csv), [
    { name: 'Alice', group: 1, cls: 1, partner: '' },
    { name: 'Bob', group: 2, cls: 2, partner: '' },
    { name: 'Smith, Ann', group: 2, cls: 1, partner: '' },
    { name: 'Al "Big"', group: 0, cls: 0, partner: 'Bo' },
  ]);
  assert.deepEqual(parsePlayerCSV('partner,name,group\nBo,Alice,2\n'), [
    { name: 'Alice', group: 2, cls: 0, partner: 'Bo' },
  ]);
  assert.deepEqual(parsePlayerCSV('Alice\n Bob \n\nCarol'), [
    { name: 'Alice', group: 0, cls: 0, partner: '' },
    { name: 'Bob', group: 0, cls: 0, partner: '' },
    { name: 'Carol', group: 0, cls: 0, partner: '' },
  ]);
  assert.deepEqual(parsePlayerCSV(''), []);
});

test('parseState migrates fixed pairs to structured members and drops duplicates', () => {
  const raw = JSON.stringify({
    teams: 'fixed', groups: 'open',
    players: [
      { id: 'p1', name: 'A & B' },
      { id: 'p2', name: 'a &  B ' },
      { id: 'p3', members: ['C', 'D'] },
      { id: 'p4', members: ['d', 'c'] },
      { id: 'p5', name: 'E' },
    ],
  });
  const s = parseState(raw);
  assert.deepEqual(s.players.map(p => p.id), ['p1', 'p3', 'p5']);
  assert.deepEqual(s.players[0].members, ['A', 'B']);
  assert.equal(s.players[0].name, 'A & B');
  assert.deepEqual(s.players[1].members, ['C', 'D']);
  assert.equal(s.players[1].name, 'C & D');
});
