import { test } from 'node:test';
import assert from 'node:assert';
import {
  parseRules, validateRules, needsScores,
} from '../src/rules.js';
import { defaultRules } from '../src/modes.js';
import {
  generateRound, canGenerate, rngFromSeed,
} from '../src/schedule.js';
import {
  computeStandings, rankStandings, standingsGroups, isMatchDone, hasScore,
} from '../src/standings.js';
import {
  roundCharges, roundViolations, roundViolationMarks, roundViolationMarksAll,
} from '../src/derive.js';
import {
  parseState, serializeState, importState,
} from '../src/storage.js';
import {
  footerState, modeLabel, parseEntryLine, parseEntryLines, playersText,
  swapSlotEnabled, swapRound, scoreFromInput, clampCourts, playSummary, sortPlayers,
  emptyState, addPlayers, updatePlayer, removePlayer, togglePaused, setMode, setScore, deleteRound,
} from '../src/model.js';
import {
  ids, players, gamesPlayed, allIds, seeded, pairKey, withRules,
} from './helpers.js';

test('default rules doubles: fair play share, no repeated partners', () => {
  const state = { mode: 'doubles', courts: 2, players: players(10), rulesText: defaultRules('doubles'), rounds: [] };
  for (let i = 0; i < 4; i++) state.rounds.push(generateRound(state, seeded(i + 1)));
  for (const r of state.rounds) {
    assert.equal(r.matches.length, 2);
    assert.equal(r.bench.length, 2);
    assert.equal(new Set(allIds(r.matches)).size, 8);
  }
  const counts = ids(10).map(id => gamesPlayed(state.rounds, id));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'bench fairness: ' + counts);
  const partners = state.rounds.flatMap(r => r.matches.flatMap(m => [pairKey(...m.a), pairKey(...m.b)]));
  assert.equal(new Set(partners).size, partners.length, 'no repeated partners: ' + partners);
});

test('generated rounds are deterministic per seed, ties vary by seed', () => {
  const rot = { mode: 'doubles', courts: 2, players: players(10), rulesText: defaultRules('doubles'), rounds: [] };
  assert.deepEqual(generateRound(rot, rngFromSeed(1)), generateRound(rot, rngFromSeed(1)));
  assert.deepEqual(generateRound(rot, rngFromSeed(2)), generateRound(rot, rngFromSeed(2)));
  assert.notDeepEqual(generateRound(rot, rngFromSeed(1)), generateRound(rot, rngFromSeed(2)));
  const fix = { mode: 'fixed', courts: 4, players: players(12), rulesText: defaultRules('fixed'), rounds: [] };
  assert.deepEqual(generateRound(fix, rngFromSeed(1)), generateRound(fix, rngFromSeed(1)));
  assert.notDeepEqual(generateRound(fix, rngFromSeed(1)), generateRound(fix, rngFromSeed(2)));
});

test('fairness counts only eligible rounds: late joiners and returning players are on equal footing', () => {
  const s = { mode: 'doubles', courts: 1, players: players(4), rulesText: 'fair: time', rounds: [] };
  s.rounds.push(generateRound(s, seeded(1)));
  s.rounds.push(generateRound(s, seeded(2)));
  s.players.push({ id: 'p5', name: 'p5', keys: {} });
  const r3 = generateRound(s, seeded(3));
  s.rounds.push(r3);
  assert.ok(!r3.bench.includes('p5'), 'newcomer plays first');
  const r4 = generateRound(s, seeded(4));
  assert.ok(!r4.bench.some(id => r3.bench.includes(id)), 'no back-to-back bench');
  s.rounds.push(r4);
  for (let i = 0; i < 10; i++) s.rounds.push(generateRound(s, seeded(5 + i)));
  const since = s.rounds.slice(2); // rounds where the newcomer was eligible
  const counts = s.players.map(p => gamesPlayed(since, p.id));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'newcomer is then on equal footing with everyone: ' + counts);

  const t = { mode: 'doubles', courts: 1, players: players(5), rulesText: 'fair: time', rounds: [] };
  for (let i = 0; i < 2; i++) t.rounds.push(generateRound(t, seeded(10 + i)));
  t.players.find(p => p.id === 'p5').paused = true;
  for (let i = 0; i < 2; i++) t.rounds.push(generateRound(t, seeded(20 + i)));
  t.players.find(p => p.id === 'p5').paused = false;
  const back = generateRound(t, seeded(30));
  assert.ok(!back.bench.includes('p5'), 'returning player plays first round back');
});

test('newcomers start level and rotate in after many rounds', () => {
  const st = { mode: 'doubles', courts: 1, players: players(6), rulesText: defaultRules('doubles'), rounds: [] };
  for (let i = 0; i < 40; i++) st.rounds.push(generateRound(st, seeded(i + 1)));
  st.players.push({ id: 'p7', name: 'p7', keys: {} });
  const first = generateRound(st, seeded(100));
  assert.ok(allIds(first.matches).includes('p7'), 'newcomer plays the first round');
  st.rounds.push(first);
  let plays = 1;
  for (let i = 0; i < 29; i++) {
    const r = generateRound(st, seeded(101 + i));
    st.rounds.push(r);
    if (allIds(r.matches).includes('p7')) plays++;
  }
  assert.ok(plays >= 12, 'newcomer keeps a normal share of games: ' + plays);
});

test('unavoidable repeats spread over pairings instead of sticking to one', () => {
  const ps = ['A', 'B', 'C', 'D'].map((n, i) => ({ id: 'p' + (i + 1), name: n, keys: {} }));
  const rot = { mode: 'doubles', courts: 1, players: ps, rulesText: defaultRules('doubles'), rounds: [] };
  for (let i = 0; i < 6; i++) rot.rounds.push(generateRound(rot, seeded(i + 1)));
  const partners = new Map();
  const matchings = new Set();
  for (const r of rot.rounds) {
    const m = r.matches[0];
    matchings.add([pairKey(...m.a), pairKey(...m.b)].sort().join(' / '));
    for (const team of [m.a, m.b]) partners.set(pairKey(...team), (partners.get(pairKey(...team)) || 0) + 1);
  }
  assert.equal(matchings.size, 3);
  assert.equal(partners.size, 6);
  for (const n of partners.values()) assert.equal(n, 2);

  const fix = { mode: 'fixed', courts: 2, players: ps, rulesText: defaultRules('fixed'), rounds: [] };
  for (let i = 0; i < 6; i++) fix.rounds.push(generateRound(fix, seeded(i + 1)));
  const opps = new Map();
  for (const r of fix.rounds) for (const m of r.matches) {
    const k = pairKey(m.a[0], m.b[0]);
    opps.set(k, (opps.get(k) || 0) + 1);
  }
  assert.equal(opps.size, 6);
  for (const n of opps.values()) assert.equal(n, 2);
});

test('default rules fixed sides: one side per line, fair play share, avoids repeat opponents', () => {
  const state = { mode: 'fixed', courts: 2, players: players(6), rulesText: defaultRules('fixed'), rounds: [] };
  for (let i = 0; i < 3; i++) state.rounds.push(generateRound(state, seeded(i + 2)));
  for (const r of state.rounds) {
    assert.equal(r.matches.length, 2);
    for (const m of r.matches) { assert.equal(m.a.length, 1); assert.equal(m.b.length, 1); }
  }
  const counts = ids(6).map(id => gamesPlayed(state.rounds, id));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'fixed bench fairness: ' + counts);
  const opps = state.rounds.flatMap(r => r.matches.map(m => pairKey(m.a[0], m.b[0])));
  assert.equal(new Set(opps).size, opps.length, 'no repeat opponents: ' + opps);
});

test('hard team rule makes mixed teams; impossible hard rule returns null', () => {
  const ps = [
    ...Array.from({ length: 4 }, (_, i) => ({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: 'f' + i, name: 'f' + i, keys: { gender: 'f' } })),
  ];
  const state = { mode: 'doubles', courts: 2, players: ps, rulesText: 'team!: gender.m with gender.f', rounds: [] };
  const r = generateRound(state, seeded(4));
  assert.equal(r.matches.length, 2);
  for (const m of r.matches) for (const team of [m.a, m.b]) {
    const total = team.map(id => ps.find(p => p.id === id).keys.gender).sort().join('');
    assert.equal(total, 'fm');
  }
  assert.deepEqual(roundViolations(r, state, []), []);

  const impossible = { ...state, courts: 1, players: ps.slice(0, 3).concat(ps[4]), rulesText: 'team!: gender.m with gender.f' };
  assert.equal(generateRound(impossible, seeded(4)), null);
});

test('large fields fall back to bounded randomized search and still satisfy hard rules', () => {
  const ps = [];
  for (let i = 0; i < 8; i++) {
    ps.push({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } });
    ps.push({ id: 'f' + i, name: 'f' + i, keys: { gender: 'f' } });
  }
  const state = { mode: 'doubles', courts: 2, players: ps, rulesText: 'team!: gender.m with gender.f', rounds: [] };
  const r = generateRound(state, seeded(9));
  assert.ok(r);
  assert.equal(r.matches.length, 2);
  for (const m of r.matches) for (const team of [m.a, m.b]) {
    const total = team.map(id => ps.find(p => p.id === id).keys.gender).sort().join('');
    assert.equal(total, 'fm');
  }
});

test('large constrained fields still fill every court when feasible', () => {
  const ps = [], rules = [];
  for (let i = 0; i < 7; i++) {
    ps.push({ id: 'a' + i, name: 'a' + i, keys: { pair: 'a' + i } });
    ps.push({ id: 'b' + i, name: 'b' + i, keys: { pair: 'b' + i } });
    rules.push(`team!: pair.a${i} with pair.b${i}`);
  }
  const state = { mode: 'doubles', courts: 2, players: ps, rulesText: rules.join('\n'), rounds: [] };
  for (let seed = 1; seed <= 10; seed++) {
    const r = generateRound(state, seeded(seed));
    assert.ok(r);
    assert.equal(r.matches.length, 2);
    for (const m of r.matches) for (const team of [m.a, m.b]) {
      assert.equal(team.map(id => ps.find(p => p.id === id).keys.pair).sort().join(','), `a${team[0].slice(1)},b${team[0].slice(1)}`);
    }
  }
});

test('infeasible max court count falls back to a smaller court count', () => {
  const ps = [
    { id: 'f0', name: 'f0', keys: { gender: 'f' } }, { id: 'f1', name: 'f1', keys: { gender: 'f' } },
    ...Array.from({ length: 22 }, (_, i) => ({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } })),
  ];
  const state = { mode: 'doubles', courts: 2, players: ps, rulesText: 'team!: gender.m with gender.f', rounds: [] };
  const round = generateRound(state, seeded(5));
  assert.ok(round);
  assert.equal(round.matches.length, 1);
  for (const m of round.matches) for (const team of [m.a, m.b]) {
    assert.equal(team.map(id => ps.find(p => p.id === id).keys.gender).sort().join(''), 'fm');
  }
});

test('interlocking hard rules are feasible across seeds (conflict-directed search)', () => {
  const ps = Array.from({ length: 16 }, (_, i) => ({
    id: 'p' + i, name: 'P' + i,
    keys: { gender: i % 2 ? 'm' : 'f', club: 'c' + ((i >> 1) % 2) },
  }));
  const state = {
    mode: 'doubles', courts: 4, players: ps, rounds: [],
    rulesText: 'team!: gender.m with gender.f\nmatch!: different club',
  };
  for (let seed = 1; seed <= 10; seed++) {
    const r = generateRound(state, seeded(seed));
    assert.ok(r, 'seed ' + seed);
    assert.equal(r.matches.length, 4);
    for (const m of r.matches) {
      for (const team of [m.a, m.b]) {
        assert.equal(team.map(id => ps.find(p => p.id === id).keys.gender).sort().join(''), 'fm');
      }
      const aClub = m.a.map(id => ps.find(p => p.id === id).keys.club);
      const bClub = m.b.map(id => ps.find(p => p.id === id).keys.club);
      assert.notEqual(aClub[0], bClub[0]);
    }
  }
});

test('tight hard rules still fill a smaller court count', () => {
  const ps = [
    ...Array.from({ length: 22 }, (_, i) => ({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } })),
    { id: 'f0', name: 'f0', keys: { gender: 'f' } }, { id: 'f1', name: 'f1', keys: { gender: 'f' } },
  ];
  const state = { mode: 'doubles', courts: 2, players: ps, rulesText: 'team!: gender.m with gender.f', rounds: [] };
  const round = generateRound(state, seeded(9));
  assert.ok(round);
  assert.equal(round.matches.length, 1);
  for (const m of round.matches) for (const team of [m.a, m.b]) {
    assert.equal(team.map(id => ps.find(p => p.id === id).keys.gender).sort().join(''), 'fm');
  }
  assert.deepEqual(generateRound(state, seeded(9)), round);
});

test('tight club hard rules keep the full court count every round', () => {
  const ps = [];
  for (const [club, n] of [['a', 8], ['b', 4]]) {
    for (let i = 0; i < n; i++) ps.push({ id: `${club}${i}`, name: `${club}${i}`, keys: { club }, paused: false });
  }
  const base = {
    mode: 'doubles', courts: 2, players: ps, rounds: [],
    rulesText: 'team!: same club\nmatch!: different club\nfair: time\nvariety: partner\nvariety: opponent',
  };
  for (let seed = 1; seed <= 5; seed++) {
    const state = { ...base, rounds: [] };
    const rng = rngFromSeed(seed * 100003 + 7);
    for (let round = 0; round < 12; round++) {
      const r = generateRound(state, rng);
      assert.ok(r, `seed ${seed} round ${round + 1} generated`);
      assert.equal(r.matches.length, 2, `seed ${seed} round ${round + 1} fills both courts`);
      assert.deepEqual(roundViolations(r, state, state.rounds).filter(v => v.hard), [], `seed ${seed} round ${round + 1} hard rules`);
      state.rounds.push(r);
    }
  }
});
