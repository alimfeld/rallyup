import { expect, test } from 'vitest';
import type { Player, Round } from '../src/types.ts';

import { defaultRules } from '../src/modes.ts';
import { generateRound, rngFromSeed } from '../src/schedule.ts';

import { roundViolations } from '../src/derive.ts';

import { ids, players, gamesPlayed, allIds, seeded, pairKey } from './helpers.ts';

test('default rules doubles: fair play share, no repeated partners', () => {
  const state = { mode: 'doubles' as const, courts: 2, players: players(10), rulesText: defaultRules('doubles'), rounds: [] as Round[] };
  for (let i = 0; i < 4; i++) state.rounds.push(generateRound(state, seeded(i + 1))!);
  for (const r of state.rounds) {
    expect(r.matches.length).toBe(2);
    expect(r.bench.length).toBe(2);
    expect(new Set(allIds(r.matches)).size).toBe(8);
  }
  const counts = ids(10).map(id => gamesPlayed(state.rounds, id));
  expect(Math.max(...counts) - Math.min(...counts) <= 1, 'bench fairness: ' + counts).toBeTruthy();
  const partners = state.rounds.flatMap(r => r.matches.flatMap(m => [pairKey(...m.a), pairKey(...m.b)]));
  expect(new Set(partners).size, 'no repeated partners: ' + partners).toBe(partners.length);
});

test('generated rounds are deterministic per seed, ties vary by seed', () => {
  const rot = { mode: 'doubles' as const, courts: 2, players: players(10), rulesText: defaultRules('doubles'), rounds: [] as Round[] };
  expect(generateRound(rot, rngFromSeed(1))!).toEqual(generateRound(rot, rngFromSeed(1))!);
  expect(generateRound(rot, rngFromSeed(2))!).toEqual(generateRound(rot, rngFromSeed(2))!);
  expect(generateRound(rot, rngFromSeed(1))!).not.toEqual(generateRound(rot, rngFromSeed(2))!);
  const fix = { mode: 'fixed' as const, courts: 4, players: players(12), rulesText: defaultRules('fixed'), rounds: [] as Round[] };
  expect(generateRound(fix, rngFromSeed(1))!).toEqual(generateRound(fix, rngFromSeed(1))!);
  expect(generateRound(fix, rngFromSeed(1))!).not.toEqual(generateRound(fix, rngFromSeed(2))!);
});

test('fairness counts only eligible rounds: late joiners and returning players are on equal footing', () => {
  const s = { mode: 'doubles' as const, courts: 1, players: players(4), rulesText: 'fair: time', rounds: [] as Round[] };
  s.rounds.push(generateRound(s, seeded(1))!);
  s.rounds.push(generateRound(s, seeded(2))!);
  s.players.push({ id: 'p5', name: 'p5', keys: {} });
  const r3 = generateRound(s, seeded(3))!;
  s.rounds.push(r3);
  expect(!r3.bench.includes('p5'), 'newcomer plays first').toBeTruthy();
  const r4 = generateRound(s, seeded(4))!;
  expect(!r4.bench.some(id => r3.bench.includes(id)), 'no back-to-back bench').toBeTruthy();
  s.rounds.push(r4);
  for (let i = 0; i < 10; i++) s.rounds.push(generateRound(s, seeded(5 + i))!);
  const since = s.rounds.slice(2); // rounds where the newcomer was eligible
  const counts = s.players.map(p => gamesPlayed(since, p.id));
  expect(Math.max(...counts) - Math.min(...counts) <= 1, 'newcomer is then on equal footing with everyone: ' + counts).toBeTruthy();

  const t = { mode: 'doubles' as const, courts: 1, players: players(5), rulesText: 'fair: time', rounds: [] as Round[] };
  for (let i = 0; i < 2; i++) t.rounds.push(generateRound(t, seeded(10 + i))!);
  t.players.find(p => p.id === 'p5')!.paused = true;
  for (let i = 0; i < 2; i++) t.rounds.push(generateRound(t, seeded(20 + i))!);
  t.players.find(p => p.id === 'p5')!.paused = false;
  const back = generateRound(t, seeded(30))!;
  expect(!back.bench.includes('p5'), 'returning player plays first round back').toBeTruthy();
});

test('newcomers start level and rotate in after many rounds', () => {
  const st = { mode: 'doubles' as const, courts: 1, players: players(6), rulesText: defaultRules('doubles'), rounds: [] as Round[] };
  for (let i = 0; i < 40; i++) st.rounds.push(generateRound(st, seeded(i + 1))!);
  st.players.push({ id: 'p7', name: 'p7', keys: {} });
  const first = generateRound(st, seeded(100))!;
  expect(allIds(first.matches).includes('p7'), 'newcomer plays the first round').toBeTruthy();
  st.rounds.push(first);
  let plays = 1;
  for (let i = 0; i < 29; i++) {
    const r = generateRound(st, seeded(101 + i))!;
    st.rounds.push(r);
    if (allIds(r.matches).includes('p7')) plays++;
  }
  expect(plays >= 12, 'newcomer keeps a normal share of games: ' + plays).toBeTruthy();
});

test('unavoidable repeats spread over pairings instead of sticking to one', () => {
  const ps = ['A', 'B', 'C', 'D'].map((n, i) => ({ id: 'p' + (i + 1), name: n, keys: {} }));
  const rot = { mode: 'doubles' as const, courts: 1, players: ps, rulesText: defaultRules('doubles'), rounds: [] as Round[] };
  for (let i = 0; i < 6; i++) rot.rounds.push(generateRound(rot, seeded(i + 1))!);
  const partners = new Map();
  const matchings = new Set();
  for (const r of rot.rounds) {
    const m = r.matches[0];
    matchings.add([pairKey(...m.a), pairKey(...m.b)].sort().join(' / '));
    for (const team of [m.a, m.b]) partners.set(pairKey(...team), (partners.get(pairKey(...team)) || 0) + 1);
  }
  expect(matchings.size).toBe(3);
  expect(partners.size).toBe(6);
  for (const n of partners.values()) expect(n).toBe(2);

  const fix = { mode: 'fixed' as const, courts: 2, players: ps, rulesText: defaultRules('fixed'), rounds: [] as Round[] };
  for (let i = 0; i < 6; i++) fix.rounds.push(generateRound(fix, seeded(i + 1))!);
  const opps = new Map();
  for (const r of fix.rounds) for (const m of r.matches) {
    const k = pairKey(m.a[0], m.b[0]);
    opps.set(k, (opps.get(k) || 0) + 1);
  }
  expect(opps.size).toBe(6);
  for (const n of opps.values()) expect(n).toBe(2);
});

test('default rules fixed sides: one side per line, fair play share, avoids repeat opponents', () => {
  const state = { mode: 'fixed' as const, courts: 2, players: players(6), rulesText: defaultRules('fixed'), rounds: [] as Round[] };
  for (let i = 0; i < 3; i++) state.rounds.push(generateRound(state, seeded(i + 2))!);
  for (const r of state.rounds) {
    expect(r.matches.length).toBe(2);
    for (const m of r.matches) { expect(m.a.length).toBe(1); expect(m.b.length).toBe(1); }
  }
  const counts = ids(6).map(id => gamesPlayed(state.rounds, id));
  expect(Math.max(...counts) - Math.min(...counts) <= 1, 'fixed bench fairness: ' + counts).toBeTruthy();
  const opps = state.rounds.flatMap(r => r.matches.map(m => pairKey(m.a[0], m.b[0])));
  expect(new Set(opps).size, 'no repeat opponents: ' + opps).toBe(opps.length);
});

test('hard team rule makes mixed teams; impossible hard rule returns null', () => {
  const ps = [
    ...Array.from({ length: 4 }, (_, i) => ({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: 'f' + i, name: 'f' + i, keys: { gender: 'f' } })),
  ];
  const state = { mode: 'doubles' as const, courts: 2, players: ps, rulesText: 'team!: gender.m with gender.f', rounds: [] as Round[] };
  const r = generateRound(state, seeded(4))!;
  expect(r.matches.length).toBe(2);
  for (const m of r.matches) for (const team of [m.a, m.b]) {
    const total = team.map(id => ps.find(p => p.id === id)!.keys.gender).sort().join('');
    expect(total).toBe('fm');
  }
  expect(roundViolations(r, state, [])).toEqual([]);

  const impossible = { ...state, courts: 1, players: ps.slice(0, 3).concat(ps[4]), rulesText: 'team!: gender.m with gender.f' };
  expect(generateRound(impossible, seeded(4))!).toBe(null);
});

test('large fields fall back to bounded randomized search and still satisfy hard rules', () => {
  const ps: Player[] = [];
  for (let i = 0; i < 8; i++) {
    ps.push({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } });
    ps.push({ id: 'f' + i, name: 'f' + i, keys: { gender: 'f' } });
  }
  const state = { mode: 'doubles' as const, courts: 2, players: ps, rulesText: 'team!: gender.m with gender.f', rounds: [] as Round[] };
  const r = generateRound(state, seeded(9))!;
  expect(r).toBeTruthy();
  expect(r.matches.length).toBe(2);
  for (const m of r.matches) for (const team of [m.a, m.b]) {
    const total = team.map(id => ps.find(p => p.id === id)!.keys.gender).sort().join('');
    expect(total).toBe('fm');
  }
});

test('large constrained fields still fill every court when feasible', () => {
  const ps: Player[] = [], rules: string[] = [];
  for (let i = 0; i < 7; i++) {
    ps.push({ id: 'a' + i, name: 'a' + i, keys: { pair: 'a' + i } });
    ps.push({ id: 'b' + i, name: 'b' + i, keys: { pair: 'b' + i } });
    rules.push(`team!: pair.a${i} with pair.b${i}`);
  }
  const state = { mode: 'doubles' as const, courts: 2, players: ps, rulesText: rules.join('\n'), rounds: [] as Round[] };
  for (let seed = 1; seed <= 10; seed++) {
    const r = generateRound(state, seeded(seed))!;
    expect(r).toBeTruthy();
    expect(r.matches.length).toBe(2);
    for (const m of r.matches) for (const team of [m.a, m.b]) {
      expect(team.map(id => ps.find(p => p.id === id)!.keys.pair).sort().join(',')).toBe(`a${team[0].slice(1)},b${team[0].slice(1)}`);
    }
  }
});

test('infeasible max court count falls back to a smaller court count', () => {
  const ps = [
    { id: 'f0', name: 'f0', keys: { gender: 'f' } }, { id: 'f1', name: 'f1', keys: { gender: 'f' } },
    ...Array.from({ length: 22 }, (_, i) => ({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } })),
  ];
  const state = { mode: 'doubles' as const, courts: 2, players: ps, rulesText: 'team!: gender.m with gender.f', rounds: [] as Round[] };
  const round = generateRound(state, seeded(5))!;
  expect(round).toBeTruthy();
  expect(round.matches.length).toBe(1);
  for (const m of round.matches) for (const team of [m.a, m.b]) {
    expect(team.map(id => ps.find(p => p.id === id)!.keys.gender).sort().join('')).toBe('fm');
  }
});

test('interlocking hard rules are feasible across seeds (conflict-directed search)', () => {
  const ps = Array.from({ length: 16 }, (_, i) => ({
    id: 'p' + i, name: 'P' + i,
    keys: { gender: i % 2 ? 'm' : 'f', club: 'c' + ((i >> 1) % 2) },
  }));
  const state = {
    mode: 'doubles' as const, courts: 4, players: ps, rounds: [] as Round[],
    rulesText: 'team!: gender.m with gender.f\nmatch!: different club',
  };
  for (let seed = 1; seed <= 10; seed++) {
    const r = generateRound(state, seeded(seed))!;
    expect(r, 'seed ' + seed).toBeTruthy();
    expect(r.matches.length).toBe(4);
    for (const m of r.matches) {
      for (const team of [m.a, m.b]) {
        expect(team.map(id => ps.find(p => p.id === id)!.keys.gender).sort().join('')).toBe('fm');
      }
      const aClub = m.a.map(id => ps.find(p => p.id === id)!.keys.club);
      const bClub = m.b.map(id => ps.find(p => p.id === id)!.keys.club);
      expect(aClub[0]).not.toBe(bClub[0]);
    }
  }
});

test('tight hard rules still fill a smaller court count', () => {
  const ps = [
    ...Array.from({ length: 22 }, (_, i) => ({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } })),
    { id: 'f0', name: 'f0', keys: { gender: 'f' } }, { id: 'f1', name: 'f1', keys: { gender: 'f' } },
  ];
  const state = { mode: 'doubles' as const, courts: 2, players: ps, rulesText: 'team!: gender.m with gender.f', rounds: [] as Round[] };
  const round = generateRound(state, seeded(9))!;
  expect(round).toBeTruthy();
  expect(round.matches.length).toBe(1);
  for (const m of round.matches) for (const team of [m.a, m.b]) {
    expect(team.map(id => ps.find(p => p.id === id)!.keys.gender).sort().join('')).toBe('fm');
  }
  expect(generateRound(state, seeded(9))!).toEqual(round);
});

test('tight club hard rules keep the full court count every round', () => {
  const ps: Player[] = [];
  for (const [club, n] of [['a', 8], ['b', 4]] as [string, number][]) {
    for (let i = 0; i < n; i++) ps.push({ id: `${club}${i}`, name: `${club}${i}`, keys: { club }, paused: false });
  }
  const base = {
    mode: 'doubles' as const, courts: 2, players: ps, rounds: [] as Round[],
    rulesText: 'team!: same club\nmatch!: different club\nfair: time\nvariety: partner\nvariety: opponent',
  };
  for (let seed = 1; seed <= 5; seed++) {
    const state = { ...base, rounds: [] as Round[] };
    const rng = rngFromSeed(seed * 100003 + 7);
    for (let round = 0; round < 12; round++) {
      const r = generateRound(state, rng)!;
      expect(r, `seed ${seed} round ${round + 1} generated`).toBeTruthy();
      expect(r.matches.length, `seed ${seed} round ${round + 1} fills both courts`).toBe(2);
      expect(roundViolations(r, state, state.rounds).filter(v => v.hard), `seed ${seed} round ${round + 1} hard rules`).toEqual([]);
      state.rounds.push(r);
    }
  }
});
