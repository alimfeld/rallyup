import { test } from 'node:test';
import assert from 'node:assert';
import {
  generateRound, computeStandings, rankStandings, standingsGroups, canGenerate, isMatchDone, hasScore,
  parseRules, validateRules, needsScores, swapRound, roundCharges, roundViolations,
  roundViolationMarks, roundViolationMarksAll, defaultRules,
} from './algo.js';
import {
  parseState, serializeState, importState, footerState, modeLabel, parseEntryLine, parseEntryLines, playersText,
  swapSlotEnabled, scoreFromInput, clampCourts, parseSlot, playSummary, sortPlayers, parseRoute,
  emptyState, addPlayers, editPlayer, removePlayer, togglePaused, setMode, setScore, deleteRound,
} from './core.js';

const ids = n => Array.from({ length: n }, (_, i) => 'p' + (i + 1));
const players = (n, keys = []) => ids(n).map((id, i) => ({ id, name: id, keys: keys[i] || {} }));
const gamesPlayed = (rounds, id) => rounds.reduce((n, r) => n + r.matches.filter(m => m.a.includes(id) || m.b.includes(id)).length, 0);
const allIds = ms => ms.flatMap(m => [...m.a, ...m.b]);
const seeded = (seed = 1) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pairKey = (a, b) => [a, b].sort().join('|');

test('entry lines: trailing key=value, opaque labels, validation', () => {
  assert.deepEqual(parseEntryLine('  Alice   gender=f club=1 '), { name: 'Alice', keys: { gender: 'f', club: '1' } });
  assert.deepEqual(parseEntryLine('Alice & Bob club=MIXED_1'), { name: 'Alice & Bob', keys: { club: 'mixed_1' } });
  assert.deepEqual(parseEntryLine('Smith / Jones'), { name: 'Smith / Jones', keys: {} });
  assert.deepEqual(parseEntryLine('Bob #1'), { name: 'Bob #1', keys: {} });
  assert.ok(parseEntryLine('Alice gender=f gender=m').error);
  assert.ok(parseEntryLine('Alice gender=f GENDER=F').error);
  assert.ok(parseEntryLine('').error);
  assert.ok(parseEntryLine('gender=f').error);
  assert.ok(parseEntryLine('Alice bad=!').error);
  assert.ok(parseEntryLine('Alice =f').error);
  assert.ok(parseEntryLine('Alice gender=').error);
  assert.ok(parseEntryLine('Alice gender=f Bob').error);
});

test('multi-line entry paste', () => {
  const { entries, errors } = parseEntryLines('Alice gender=f\n\nBob gender=m\r\nCarol gender=!');
  assert.deepEqual(entries, [
    { name: 'Alice', keys: { gender: 'f' } },
    { name: 'Bob', keys: { gender: 'm' } },
  ]);
  assert.deepEqual(errors, ['Line 4: Invalid attribute gender=!']);
  assert.deepEqual(parseEntryLines('Alice\r\nBob'), {
    entries: [{ name: 'Alice', keys: {} }, { name: 'Bob', keys: {} }],
    errors: [],
  });
  const list = [{ name: 'Alice', keys: { gender: 'f' } }, { name: 'Smith / Jones', keys: {} }];
  assert.deepEqual(parseEntryLines(playersText(list)).entries, list);
});

test('rule parser and validation', () => {
  const parsed = parseRules([
    'team!: gender.m with gender.f',
    'match: club.1 against club.2',
    'team: role.a not with role.b',
    'team: same gender',
    'match: different club',
    'fair: time',
    'balance: teams',
    'fair: bench',
    'variety: partner',
    'variety: opponent',
    'fair: burden',
    'balance: matches',
    'balance: partners',
  ].join('\n'));
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rules.map(r => [r.type, r.hard]), [
    ['with', true], ['against', false], ['with', false], ['same', false], ['different', false],
    ['equal-games', false], ['balance-teams', false], ['bench-fairly', false],
    ['repeat-partner', false], ['repeat-opponent', false], ['spread-breaks', false], ['balance-matches', false],
    ['balance-partners', false],
  ]);
  assert.equal(parsed.rules[2].neg, true);
  assert.deepEqual(parsed.rules[0].a, { key: 'gender', value: 'm' });
  assert.equal(parsed.rules[0].label, 'team!: gender.m with gender.f');
  assert.equal(parsed.rules[3].label, 'team: same gender');
  assert.equal(parsed.rules[4].scope, 'match');
  assert.equal(defaultRules('rotating'), 'fair: time\nfair: bench\nvariety: partner\nvariety: opponent\nfair: burden');
  assert.equal(defaultRules('fixed'), 'fair: time\nfair: bench\nvariety: opponent\nfair: burden');
  assert.deepEqual(parseRules(defaultRules()).errors, []);

  const legacy = parseRules('team: balance\nmatch: balance\nteam: not repeat partner\nmatch: not repeat opponent');
  assert.deepEqual(legacy.errors, []);
  assert.deepEqual(legacy.rules.map(r => r.label), ['balance: teams', 'balance: matches', 'variety: partner', 'variety: opponent']);

  const bad = parseRules('fair!: bench\nbalance!: teams\ntypeam!: a.b with c.d\nmatch: club.1\npower: a.b with c.d\nteam: same bad!\nteam: club.1 against club.2\nfair: same gender\nteam: gender.m with');
  assert.equal(bad.rules.length, 0);
  assert.deepEqual(bad.errors.map(e => e.message), [
    'Only team and match rules can be hard',
    'Only team and match rules can be hard',
    'Rule must start with team:, match:, balance:, fair: or variety:',
    'Unknown rule',
    'Rule must start with team:, match:, balance:, fair: or variety:',
    'Keys use letters, digits, _ or -',
    'team rules use with',
    'Unknown rule',
    'Unknown rule',
  ]);

  const fixed = { mode: 'fixed', paused: [], players: [{ id: 'p1', name: 'A', keys: { gender: 'm' } }] };
  const check = validateRules(fixed, parseRules('team!: gender.m with gender.f\nbalance: teams\nvariety: partner\nbalance: partners\nvariety: opponent\nmatch: club.1 against club.2'));
  assert.deepEqual(check.errors.map(e => e.message), [
    'Rule requires Doubles',
    'Rule requires Doubles',
    'Rule requires Doubles',
    'Rule requires Doubles',
  ]);
  assert.deepEqual(validateRules({ mode: 'fixed', paused: [], players: fixed.players }, parseRules(defaultRules('fixed'))).errors, []);
  assert.deepEqual(check.warnings.map(w => w.message), ['No active side has gender.f', 'No active side has club.1', 'No active side has club.2']);
  assert.equal(validateRules({ mode: 'rotating', paused: ['p1'], players: fixed.players }, parseRules('team: gender.m with gender.f')).warnings.length, 2);
  const relCheck = validateRules({ mode: 'rotating', paused: [], players: [
    { id: 'p1', name: 'Alice', keys: { gender: 'f' } },
    { id: 'p2', name: 'Bob', keys: {} },
  ] }, parseRules('team: different gender'));
  assert.deepEqual(relCheck.errors, [{ line: 1, message: '1 active player has no gender: Bob' }]);
  assert.deepEqual(relCheck.warnings, []);
});

test('needsScores is true only for balance objectives', () => {
  const base = { rules: '', mode: 'rotating', players: [], paused: [] };
  assert.equal(needsScores(base, parseRules('team!: gender.m with gender.f')), false);
  assert.equal(needsScores(base, parseRules('balance: matches')), true);
  assert.equal(needsScores(base, parseRules('balance: teams')), true);
  assert.equal(needsScores(base, parseRules('balance: partners')), true);
});

test('default rules rotating doubles: fair bench, no repeated partners', () => {
  const state = { mode: 'rotating', courts: 2, players: players(10), paused: [], rules: defaultRules('rotating'), rounds: [] };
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

test('exact-budget fields are searched exactly (rng-independent)', () => {
  const rot = { mode: 'rotating', courts: 2, players: players(10), paused: [], rules: defaultRules('rotating'), rounds: [] };
  assert.deepEqual(generateRound(rot, seeded(1)), generateRound(rot, seeded(2)));
  const fix = { mode: 'fixed', courts: 4, players: players(12), paused: [], rules: defaultRules('fixed'), rounds: [] };
  assert.deepEqual(generateRound(fix, seeded(1)), generateRound(fix, seeded(2)));
});

test('default rules report violations uniformly when unavoidable', () => {
  const state = { mode: 'rotating', courts: 1, players: players(4), paused: [], rules: defaultRules('rotating'), rounds: [] };
  for (let i = 0; i < 4; i++) state.rounds.push(generateRound(state, seeded(i + 1)));
  assert.ok(roundViolations(state.rounds[3], state, state.rounds.slice(0, 3)).some(v => v.rule === 'variety: partner'));
  const fine = { mode: 'rotating', courts: 2, players: players(10), paused: [], rules: defaultRules('rotating'), rounds: [] };
  for (let i = 0; i < 3; i++) fine.rounds.push(generateRound(fine, seeded(i + 1)));
  for (let i = 0; i < 3; i++) assert.deepEqual(roundViolations(fine.rounds[i], fine, fine.rounds.slice(0, i)), []);
});

test('fairness counts only eligible rounds: late joiners and returning players are on equal footing', () => {
  const s = { mode: 'rotating', courts: 1, players: players(4), paused: [], rules: 'fair: time\nfair: bench', rounds: [] };
  s.rounds.push(generateRound(s, seeded(1)));
  s.rounds.push(generateRound(s, seeded(2)));
  s.players.push({ id: 'p5', name: 'p5', keys: {} });
  const r3 = generateRound(s, seeded(3));
  s.rounds.push(r3);
  assert.ok(!r3.bench.includes('p5'), 'newcomer plays first');
  const r4 = generateRound(s, seeded(4));
  assert.ok(r4.bench.includes('p5'), 'newcomer is then on equal footing with everyone');

  const t = { mode: 'rotating', courts: 1, players: players(5), paused: [], rules: 'fair: time\nfair: bench', rounds: [] };
  for (let i = 0; i < 2; i++) t.rounds.push(generateRound(t, seeded(10 + i)));
  t.paused = ['p5'];
  for (let i = 0; i < 2; i++) t.rounds.push(generateRound(t, seeded(20 + i)));
  t.paused = [];
  const back = generateRound(t, seeded(30));
  assert.ok(!back.bench.includes('p5'), 'returning player plays first round back');
});

test('newcomers start level and rotate in after many rounds', () => {
  const st = { mode: 'rotating', courts: 1, players: players(6), paused: [], rules: defaultRules('rotating'), rounds: [] };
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
  const rot = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: defaultRules('rotating'), rounds: [] };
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

  const fix = { mode: 'fixed', courts: 2, players: ps, paused: [], rules: defaultRules('fixed'), rounds: [] };
  for (let i = 0; i < 6; i++) fix.rounds.push(generateRound(fix, seeded(i + 1)));
  const opps = new Map();
  for (const r of fix.rounds) for (const m of r.matches) {
    const k = pairKey(m.a[0], m.b[0]);
    opps.set(k, (opps.get(k) || 0) + 1);
  }
  assert.equal(opps.size, 6);
  for (const n of opps.values()) assert.equal(n, 2);
});

test('default rules fixed sides: one side per line, bench fairness, avoids repeat opponents', () => {
  const state = { mode: 'fixed', courts: 2, players: players(6), paused: [], rules: defaultRules('fixed'), rounds: [] };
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
  const state = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: 'team!: gender.m with gender.f', rounds: [] };
  const r = generateRound(state, seeded(4));
  assert.equal(r.matches.length, 2);
  for (const m of r.matches) for (const team of [m.a, m.b]) {
    const total = team.map(id => ps.find(p => p.id === id).keys.gender).sort().join('');
    assert.equal(total, 'fm');
  }
  assert.deepEqual(roundViolations(r, state, []), []);

  const impossible = { ...state, courts: 1, players: ps.slice(0, 3).concat(ps[4]), rules: 'team!: gender.m with gender.f' };
  assert.equal(generateRound(impossible, seeded(4)), null);
});

test('roundViolationMarks puts against breaks on the match and with breaks on the side', () => {
  const round = {
    rules: 'match: club.1 against club.2\nteam: gender.m with gender.f\nmatch!: role.a not against role.b',
    keys: {
      c1: { club: '1' }, c2: { club: '2' }, n1: {}, n2: {}, n3: {}, n4: {},
      m: { gender: 'm' }, f: { gender: 'f' }, a1: { role: 'a' }, b1: { role: 'b' },
    },
    matches: [
      { a: ['c1', 'n1'], b: ['n2', 'm'] },
      { a: ['f', 'm'], b: ['c1', 'c2'] },
      { a: ['a1', 'n3'], b: ['b1', 'n4'] },
    ],
  };
  const marks = roundViolationMarks(round, { players: [], mode: 'rotating' });
  assert.deepEqual(marks[0].match.map(e => e.rule.label), ['match: club.1 against club.2']);
  assert.deepEqual(marks[0].a, []);
  assert.deepEqual(marks[0].b.map(e => e.rule.label), ['team: gender.m with gender.f']);
  assert.deepEqual(marks[1].match.map(e => [e.rule.label, !!e.rule.hard]), [['match: club.1 against club.2', false]]);
  assert.deepEqual(marks[1].a, []);
  assert.deepEqual(marks[1].b, []);
  assert.deepEqual(marks[2].match.map(e => [e.rule.label, e.rule.hard]), [['match!: role.a not against role.b', true]]);
});

test('roundViolationMarks marks repeat rules with counts', () => {
  const round = {
    rules: defaultRules('rotating'),
    keys: { p1: {}, p2: {}, p3: {}, p4: {} },
    matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }],
  };
  const prior = [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }];
  const marks = roundViolationMarks(round, { players: [], mode: 'rotating' }, prior);
  assert.equal(marks[0].a[0].rule.type, 'repeat-partner');
  assert.equal(marks[0].a[0].count, 1);
  assert.equal(marks[0].b[0].rule.type, 'repeat-partner');
  assert.equal(marks[0].match[0].rule.type, 'repeat-opponent');
  assert.equal(marks[0].match[0].count, 4);
  assert.deepEqual(marks[0].match[0].met, [['p1', 'p3', 1], ['p1', 'p4', 1], ['p2', 'p3', 1], ['p2', 'p4', 1]]);
  const all = roundViolationMarksAll([prior[0], round], { players: [], mode: 'rotating' });
  assert.deepEqual(all[1], marks);
  assert.deepEqual(all[0], [{ match: [], a: [], b: [] }]);
});

test('soft violations are reported and charged; hard rules never break', () => {
  const ps = players(4, [{ gender: 'm' }, { gender: 'm' }, { gender: 'm' }, { gender: 'f' }]);
  const state = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: 'team: gender.m with gender.f', rounds: [] };
  const r = generateRound(state, seeded(1));
  assert.deepEqual(roundViolations(r, state, []), [{ rule: 'team: gender.m with gender.f', count: 1 }]);
  const charged = Object.keys(roundCharges(r, state, [])).sort();
  assert.equal(charged.length, 2);
  for (const id of charged) assert.equal(ps.find(p => p.id === id).keys.gender, 'm');
});

test('symmetric against + not against; hard constraints can reduce match count', () => {
  const sides = [
    ...Array.from({ length: 3 }, (_, i) => ({ id: 'a' + i, name: 'a' + i, keys: { club: '1' } })),
    { id: 'b0', name: 'b0', keys: { club: '2' } },
  ];
  const state = { mode: 'fixed', courts: 2, players: sides, paused: [], rules: 'match!: club.1 against club.2', rounds: [] };
  const r = generateRound(state, seeded(2));
  assert.equal(r.matches.length, 1);
  assert.equal(r.bench.length, 2);
  const p = id => sides.find(x => x.id === id);
  assert.notEqual(p(r.matches[0].a[0]).keys.club, p(r.matches[0].b[0]).keys.club);

  const twoEach = [
    { id: 'a1', name: 'a1', keys: { club: '1' } }, { id: 'a2', name: 'a2', keys: { club: '1' } },
    { id: 'b1', name: 'b1', keys: { club: '2' } }, { id: 'b2', name: 'b2', keys: { club: '2' } },
  ];
  const notCross = { mode: 'fixed', courts: 2, players: twoEach, paused: [], rules: 'match!: club.1 not against club.2', rounds: [] };
  const cross = { ...notCross, rules: 'match!: club.1 against club.2' };
  const r1 = generateRound(notCross, seeded(3));
  for (const m of r1.matches) {
    assert.equal(twoEach.find(p => p.id === m.a[0]).keys.club, twoEach.find(p => p.id === m.b[0]).keys.club);
  }
  const r2 = generateRound(cross, seeded(3));
  assert.equal(r2.matches.length, 2);
  for (const m of r2.matches) {
    assert.notEqual(twoEach.find(p => p.id === m.a[0]).keys.club, twoEach.find(p => p.id === m.b[0]).keys.club);
  }

  // Same-value negative with: no two gender=m partners.
  const same = players(4, [{ gender: 'm' }, { gender: 'm' }, { gender: 'x' }, { gender: 'y' }]);
  const sameState = { mode: 'rotating', courts: 1, players: same, paused: [], rules: 'team!: gender.m not with gender.m', rounds: [] };
  const r3 = generateRound(sameState, seeded(5));
  for (const m of r3.matches) for (const t of [m.a, m.b]) {
    assert.ok(!t.every(id => same.find(p => p.id === id).keys.gender === 'm'));
  }
});

test('relative team rules: same/different and missing key', () => {
  const ps = players(4, [{ gender: 'f' }, { gender: 'f' }, { gender: 'm' }, { gender: 'm' }]);
  const diff = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: 'team!: different gender', rounds: [] };
  const r = generateRound(diff, seeded(1));
  assert.equal(r.matches.length, 1);
  for (const m of r.matches) for (const t of [m.a, m.b]) {
    assert.notEqual(ps.find(p => p.id === t[0]).keys.gender, ps.find(p => p.id === t[1]).keys.gender);
  }
  const rs = generateRound({ ...diff, rules: 'team: same gender' }, seeded(1));
  for (const m of rs.matches) for (const t of [m.a, m.b]) {
    assert.equal(ps.find(p => p.id === t[0]).keys.gender, ps.find(p => p.id === t[1]).keys.gender);
  }

  const round = {
    rules: 'team: different gender',
    keys: { p1: { gender: 'f' }, p2: {}, p3: { gender: 'm' }, p4: { gender: 'f' } },
    matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }],
  };
  const marks = roundViolationMarks(round, { players: [], mode: 'rotating' });
  assert.equal(marks[0].a.length, 1);
  assert.equal(marks[0].a[0].kind, 'missing');
  assert.deepEqual(marks[0].a[0].missing, ['p2']);
  assert.deepEqual(marks[0].b, []);
});

test('missing required key blocks round generation until fixed in players or rules', () => {
  const ps = players(4, [{ gender: 'f' }, { gender: 'm' }, { gender: 'f' }, { gender: 'm' }]);
  const st = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: 'team: different gender\nfair: time\nfair: bench', rounds: [] };
  for (let i = 0; i < 6; i++) st.rounds.push(generateRound(st, seeded(i + 1)));
  st.players.push({ id: 'p5', name: 'E', keys: {} });
  assert.equal(generateRound(st, seeded(20)), null);
  assert.deepEqual(validateRules(st, parseRules(st.rules)).errors, [{ line: 1, message: '1 active player has no gender: E' }]);
  st.players[4].keys = { gender: 'f' };
  assert.ok(generateRound(st, seeded(20)), 'labelling the player unblocks generation');
  st.players[4].keys = {};
  st.paused = ['p5'];
  assert.ok(generateRound(st, seeded(20)), 'pausing the player unblocks generation');
  st.paused = [];
  st.rules = 'fair: time\nfair: bench';
  assert.ok(generateRound(st, seeded(20)), 'removing the rule unblocks generation');
});

test('relative match rules compare every opposing pair', () => {
  const side = (id, club) => ({ id, name: id, keys: { club } });
  const fixed = { mode: 'fixed', courts: 1, players: [side('a', '1'), side('b', '2')], paused: [], rules: 'match: different club', rounds: [] };
  const r = generateRound(fixed, seeded(1));
  assert.deepEqual(roundViolations(r, fixed, []), []);
  const sameClub = { ...fixed, rules: 'match: same club' };
  assert.equal(roundViolations(generateRound(sameClub, seeded(1)), sameClub, []).length, 1);

  const ps = [
    { id: 'p1', name: 'p1', keys: { club: '1' } }, { id: 'p2', name: 'p2', keys: { club: '1' } },
    { id: 'p3', name: 'p3', keys: { club: '1' } }, { id: 'p4', name: 'p4', keys: { club: '2' } },
  ];
  const rot = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: 'match: same club', rounds: [] };
  assert.equal(roundViolations(generateRound(rot, seeded(1)), rot, []).length, 1);
  const allSame = { ...rot, players: ps.map(p => ({ ...p, keys: { club: '1' } })) };
  assert.equal(roundViolations(generateRound(allSame, seeded(1)), allSame, []).length, 0);
  const diff = {
    mode: 'rotating', courts: 1, paused: [], rules: 'match!: different club', rounds: [],
    players: [
      { id: 'p1', name: 'p1', keys: { club: '1' } }, { id: 'p2', name: 'p2', keys: { club: '1' } },
      { id: 'p3', name: 'p3', keys: { club: '2' } }, { id: 'p4', name: 'p4', keys: { club: '2' } },
    ],
  };
  const rd = generateRound(diff, seeded(1));
  assert.deepEqual(roundViolations(rd, diff, []), []);
  for (const m of rd.matches) {
    assert.notEqual(diff.players.find(p => p.id === m.a[0]).keys.club, diff.players.find(p => p.id === m.b[0]).keys.club);
  }

  const missing = {
    rules: 'match: different club',
    keys: { p1: { club: '1' }, p2: {}, p3: { club: '2' }, p4: { club: '1' } },
    matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }],
  };
  const marks = roundViolationMarks(missing, { players: [], mode: 'rotating' });
  assert.equal(marks[0].match.length, 1);
  assert.equal(marks[0].match[0].kind, 'missing');
  assert.deepEqual(marks[0].match[0].missing, ['p2']);
});

test('balance teams checks Doubles only; pairs strong with weak', () => {
  const ps = players(4);
  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 5 }], bench: [] };
  const state = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: 'balance: teams', rounds: [round] };
  const r = generateRound(state, seeded(1));
  assert.equal(r.matches.length, 1);
  for (const team of [r.matches[0].a, r.matches[0].b]) {
    const winners = team.filter(id => id === 'p1' || id === 'p2').length;
    assert.equal(winners, 1, 'balanced teams pair one winner with one loser');
  }
  const fixed = { mode: 'fixed', players: ps, paused: [], rules: 'balance: teams' };
  assert.ok(validateRules(fixed, parseRules(fixed.rules)).errors.length === 1);
});

test('balance partners pairs similar-strength players', () => {
  const ps = players(4);
  const rounds = [
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 0 }], bench: [], charges: {}, violations: [] },
    { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p4'], sa: 11, sb: 5 }], bench: [], charges: {}, violations: [] },
  ];
  const state = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: 'balance: partners', rounds };
  const r = generateRound(state, seeded(1));
  const teams = [r.matches[0].a.slice().sort(), r.matches[0].b.slice().sort()].map(t => t.join(',')).sort();
  assert.deepEqual(teams, ['p1,p2', 'p3,p4']);
  assert.equal(validateRules({ mode: 'fixed', players: ps, paused: [], rules: 'balance: partners' }, parseRules('balance: partners')).errors.length, 1);
});

test('balance matches picks closest opponents after fairness', () => {
  const ps = players(4);
  const rounds = [
    { matches: [{ a: ['p1'], b: ['p3'], sa: 5, sb: 1 }], bench: ['p2', 'p4'] },
    { matches: [{ a: ['p2'], b: ['p3'], sa: 5, sb: 4 }], bench: ['p1', 'p4'] },
    { matches: [{ a: ['p1'], b: ['p2'], sa: 5, sb: 3 }], bench: ['p3', 'p4'] },
  ];
  const state = { mode: 'fixed', courts: 1, players: ps, paused: [], rules: defaultRules('fixed') + '\nbalance: matches', rounds };
  const r = generateRound(state, seeded(2));
  assert.deepEqual([...r.matches[0].a, ...r.matches[0].b].sort(), ['p3', 'p4']);
});

test('tied standings players count as equal strength for balance objectives', () => {
  const ps = players(8);
  const prev = {
    matches: [
      { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 11 },
      { a: ['p5', 'p6'], b: ['p7', 'p8'], sa: 11, sb: 11 },
    ],
    bench: [], charges: {}, violations: [],
  };
  const used = new Set(prev.matches.flatMap(m => [pairKey(...m.a), pairKey(...m.b)]));
  for (let seed = 1; seed <= 20; seed++) {
    const state = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: defaultRules('rotating') + '\nbalance: teams', rounds: [prev] };
    const r = generateRound(state, seeded(seed));
    assert.equal(r.matches.length, 2);
    for (const m of r.matches) for (const team of [m.a, m.b]) {
      assert.ok(!used.has(pairKey(...team)), 'avoidable repeat partner: ' + pairKey(...team));
    }
  }
});

test('rule order is priority; criteria are never mixed units', () => {
  const ps = [
    { id: 'p1', name: 'p1', keys: { role: 'a' } },
    { id: 'p2', name: 'p2', keys: {} },
    { id: 'p3', name: 'p3', keys: {} },
    { id: 'p4', name: 'p4', keys: { role: 'a' } },
  ];
  const rounds = [
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 1 }], bench: [], charges: {}, violations: [] },
    { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p4'], sa: 11, sb: 5 }], bench: [], charges: {}, violations: [] },
  ];
  const state = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: 'team: role.a not with role.a\nbalance: matches', rounds };
  for (let seed = 1; seed <= 10; seed++) {
    const r = generateRound(state, seeded(seed));
    assert.deepEqual(roundViolations(r, state, state.rounds), []);
    for (const m of r.matches) for (const team of [m.a, m.b]) {
      assert.ok(!(team.includes('p1') && team.includes('p4')), 'pairing balance must not override the tag rule');
    }
  }
});

test('violation burden is spread across rounds from derived charges', () => {
  const attrs = { a: 'm', b: 'm', c: 'm', d: 'm', e: 'm', f: 'f', g: 'f', h: 'f' };
  const ps = Object.entries(attrs).map(([id, t]) => ({ id, name: id, keys: { gender: t } }));
  const rules = 'team: gender.m with gender.f\nfair: burden';
  const prev = {
    matches: [{ a: ['a', 'f'], b: ['b', 'g'] }, { a: ['c', 'h'], b: ['d', 'e'] }],
    bench: [], rules,
  };
  const state = { mode: 'rotating', courts: 2, players: ps, paused: [], rules, rounds: [prev] };
  assert.deepEqual(Object.keys(roundCharges(prev, state, [])).sort(), ['d', 'e']);
  const r = generateRound(state, seeded(7));
  assert.equal(r.matches.length, 2);
  const charged = Object.keys(roundCharges(r, state, [prev])).sort();
  assert.equal(charged.length, 2);
  assert.ok(charged.every(id => attrs[id] === 'm'));
  assert.ok(!charged.includes('d') && !charged.includes('e'), 'next violation goes to low-burden gender=m: ' + charged);
});

test('standings, match done, canGenerate, modeLabel', () => {
  const ps = players(12);
  assert.equal(canGenerate({ mode: 'rotating', courts: 1, players: ps.slice(0, 4), paused: [], rounds: [] }), true);
  assert.equal(canGenerate({ mode: 'rotating', courts: 1, players: ps.slice(0, 3), paused: [], rounds: [] }), false);
  assert.equal(canGenerate({ mode: 'fixed', courts: 1, players: ps.slice(0, 2), paused: [], rounds: [] }), true);
  assert.equal(canGenerate({ mode: 'rotating', courts: 1, players: ps.slice(0, 4), paused: ps.slice(0, 2).map(p => p.id), rounds: [] }), false);
  const fresh = generateRound({ mode: 'rotating', courts: 1, players: ps.slice(0, 4), paused: [], rules: '', rounds: [] }, seeded(1));
  assert.equal(isMatchDone(fresh.matches[0]), false);
  fresh.matches[0].sa = 0; fresh.matches[0].sb = 0;
  assert.equal(isMatchDone(fresh.matches[0]), true);
  const st = computeStandings(players(5), [{
    matches: [
      { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 5 },
      { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 5, sb: 5 },
      { a: ['p1', 'p2'], b: ['p3', 'p4'] },
    ], bench: [],
  }]);
  assert.deepEqual(st.map(r => r.rank), [1, 1, 3, 3, 5]);
  assert.deepEqual(st.slice(0, 4).map(r => [r.played, r.wins, r.losses, r.draws, r.diff, r.pct]), [
    [3, 1, 0, 1, 6, 0.75],
    [3, 1, 0, 1, 6, 0.75],
    [3, 0, 1, 1, -6, 0.25],
    [3, 0, 1, 1, -6, 0.25],
  ]);
  assert.equal(hasScore('  '), false);
  assert.equal(hasScore(0), true);
  assert.equal(hasScore('11'), true);
  assert.equal(hasScore('x'), false);
  assert.equal(hasScore(true), false);
  assert.equal(hasScore([]), false);
  assert.equal(hasScore(null), false);
  assert.equal(scoreFromInput(''), null);
  assert.equal(scoreFromInput('-1'), 0);
  assert.equal(scoreFromInput('1.5'), 2);
  assert.equal(scoreFromInput('12'), 12);
  assert.equal(scoreFromInput('1e999'), null);
  assert.equal(scoreFromInput('abc'), null);
  assert.equal(modeLabel({ mode: 'fixed' }), 'Fixed sides');
  assert.equal(modeLabel({ mode: 'rotating' }), 'Doubles');
});

test('standings round counts, attribute groups, subset re-rank', () => {
  const ps = [
    { id: 'a', name: 'A', keys: { gender: 'f', club: '1' } },
    { id: 'b', name: 'B', keys: { gender: 'f', club: '1' } },
    { id: 'c', name: 'C', keys: { gender: 'm', club: '2' } },
    { id: 'd', name: 'D', keys: { gender: 'f', club: '2' } },
    { id: 'e', name: 'E', keys: { gender: 'm', club: '2' } },
  ];
  const rounds = [
    { matches: [{ a: ['a', 'b'], b: ['c', 'd'], sa: 11, sb: 5 }], bench: ['e'] },
    { matches: [{ a: ['a', 'c'], b: ['b', 'd'], sa: 11, sb: 8 }], bench: [] },
  ];
  const rows = computeStandings(ps, rounds);
  const row = id => rows.find(r => r.id === id);
  // roundsActive counts bench, roundsPlayed and played only count matches
  assert.deepEqual([row('a').roundsPlayed, row('a').roundsActive, row('a').played], [2, 2, 2]);
  assert.deepEqual([row('e').roundsPlayed, row('e').roundsActive, row('e').played], [0, 1, 0]);
  // unscored rounds still count as active
  const unp = computeStandings(ps, [{ matches: [{ a: ['a', 'b'], b: ['c', 'd'] }], bench: ['e'] }]);
  assert.deepEqual([unp.find(r => r.id === 'a').roundsActive, unp.find(r => r.id === 'a').roundsPlayed], [1, 1]);
  // groups: game-weighted win %, summed diff, sorted win% then diff then value
  const groups = standingsGroups(ps, rounds, []);
  assert.deepEqual(groups.map(g => g.key), ['club', 'gender']);
  const club = groups[0].values;
  assert.deepEqual(club.map(v => [v.value, v.wins, v.losses, v.scored, v.diff, v.pct]), [
    ['1', 3, 1, 4, 12, 0.75],
    ['2', 1, 3, 4, -12, 0.25],
  ]);
  // same-value opponents count both ways: gender f 3W-3L, diff +3; m 1W-1L, diff -3
  const gender = groups[1].values;
  assert.deepEqual(gender.map(v => [v.value, v.wins, v.losses, v.scored, v.diff, v.pct]), [
    ['f', 3, 3, 6, 3, 0.5],
    ['m', 1, 1, 2, -3, 0.5],
  ]);
  // qualification: missing on an active player hides the key; missing only on a paused player keeps it
  const withNoClub = [...ps, { id: 'f', name: 'F', keys: { gender: 'm' } }];
  assert.deepEqual(standingsGroups(withNoClub, rounds, []).map(g => g.key), ['gender']);
  assert.deepEqual(standingsGroups(withNoClub, rounds, ['f']).map(g => g.key), ['club', 'gender']);
  // single-value attribute is hidden
  const oneGender = ps.map(p => ({ ...p, keys: { ...p.keys, gender: 'f' } }));
  assert.deepEqual(standingsGroups(oneGender, rounds, []).map(g => g.key), ['club']);
  // paused players' games still count toward their value
  const club2Paused = standingsGroups(ps, rounds, ['c', 'd', 'e']).find(g => g.key === 'club');
  assert.deepEqual(club2Paused.values.map(v => [v.value, v.scored, v.diff]), [['1', 4, 12], ['2', 4, -12]]);
  // no scored games: scored 0, pct 0
  const unscored = standingsGroups(ps, [{ matches: [{ a: ['a', 'b'], b: ['c', 'd'] }], bench: ['e'] }], [])[0];
  assert.ok(unscored.values.every(v => v.scored === 0 && v.pct === 0 && v.diff === 0));
  // filtered subset re-ranks 1..n independently of global rank
  const subset = rankStandings(rows.filter(r => ['c', 'd', 'e'].includes(r.id)));
  assert.deepEqual(subset.map(r => [r.id, r.rank]), [['c', 1], ['d', 2], ['e', 3]]);
  const tied = rankStandings([
    { id: 'x', name: 'X', wins: 1, losses: 1, draws: 0, pct: 0.5, diff: 2 },
    { id: 'y', name: 'Y', wins: 1, losses: 1, draws: 0, pct: 0.5, diff: 2 },
    { id: 'z', name: 'Z', wins: 2, losses: 0, draws: 0, pct: 1, diff: 5 },
  ]);
  assert.deepEqual(tied.map(r => [r.id, r.rank]), [['z', 1], ['x', 2], ['y', 2]]);
});

test('parseState validates the new schema only', () => {
  const raw = JSON.stringify({
    mode: 'rotating', courts: 3,
    rules: 'team!: gender.m with gender.f', paused: ['ghost'],
    players: [
      { id: 'p1', name: ' Alice ', keys: { GENDER: 'M', club: '1', bad: 'bad!' } },
      { id: 'p2', name: 'Bea', keys: { gender: 'f' } },
      { id: 'p3', name: 'Bob = x', keys: {} },
      { id: 'bad" onclick="x', name: 'Eve', keys: {} },
      { id: 'p4', name: 'Cara', keys: {} },
      { id: 'p6', name: 'Dan', keys: {} },
      { id: 'p5', name: 'alice', keys: { gender: 'f' } },
    ],
    rounds: [
      { matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'], sa: 0, sb: 5 }], bench: [], charges: { p1: 2, ghost: 4 }, violations: [{ rule: 'team!: gender.m with gender.f', count: 1 }] },
      { matches: [{ a: ['p1'], b: ['p2'], sa: 1, sb: 2 }], bench: [] },
      { matches: [{ a: ['p1', 'p2'], b: ['p3', 'ghost'], sa: 'x', sb: 2 }], bench: [] },
    ],
  });
  const s = parseState(raw);
  assert.equal(s.mode, 'rotating');
  assert.equal(s.courts, 3);
  assert.equal(s.rules, 'team!: gender.m with gender.f');
  assert.deepEqual(s.players.map(p => p.id), ['p1', 'p2', 'p4', 'p6']);
  assert.deepEqual(s.players[0], { id: 'p1', name: 'Alice', keys: { gender: 'm', club: '1' } });
  assert.deepEqual(s.paused, []);
  assert.deepEqual(parseState(JSON.stringify({ players: [{ id: 'p1', name: 'Alice' }], paused: ['p1'] })).paused, ['p1']);
  assert.equal(s.rounds.length, 1);
  // v0 stored derived charges/violations; migration drops them
  assert.equal(s.rounds[0].charges, undefined);
  assert.equal(s.rounds[0].violations, undefined);
  assert.equal(s.rounds[0].matches[0].sa, 0);
  assert.equal(s.damaged, true);
  assert.equal(parseState('{bad').mode, 'rotating');
  assert.equal(parseState('{bad').damaged, true);
  assert.equal(parseState(null).damaged, undefined);
  assert.equal(parseState(JSON.stringify({ mode: 'rotating', players: [{ id: 'p1', name: 'A', keys: {} }] })).damaged, undefined);
  const bogus = parseState(JSON.stringify({ mode: 'bogus', entered: true, courts: 99, rounds: [{ matches: [], bench: [] }] }));
  assert.equal(bogus.mode, 'rotating');
  assert.equal(bogus.rounds.length, 0);
  assert.equal(bogus.courts, 10);
  assert.equal(parseState(JSON.stringify({ mode: 'fixed', players: [], rounds: [{ matches: [{ a: ['x', 'y'], b: ['z', 'w'] }], bench: [] }] })).rounds.length, 0);
  const overlap = parseState(JSON.stringify({
    mode: 'rotating', rules: '',
    players: players(5),
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: ['p4'], rules: '' }],
  }));
  assert.equal(overlap.rounds.length, 0);
  assert.equal(overlap.damaged, true);
  const badScore = parseState(JSON.stringify({
    mode: 'rotating', rules: '',
    players: players(4),
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: '  ', sb: 5 }], bench: [], rules: '' }],
  }));
  assert.equal(badScore.rounds.length, 0);
});

test('parseState reports dropped rounds and wrong-typed fields as damaged', () => {
  const base = {
    mode: 'rotating', players: players(4), paused: [], rules: '',
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [], rules: '' }],
  };
  assert.equal(parseState(JSON.stringify(base)).damaged, undefined);
  const noMode = parseState(JSON.stringify({ players: base.players, rounds: base.rounds }));
  assert.equal(noMode.damaged, true);
  assert.deepEqual(noMode.rounds, []);
  for (const bad of [
    { paused: 'p1' },
    { players: {} },
    { rules: 5 },
    { rounds: {} },
    { players: [{ id: 'p1', name: 'A', keys: 'f' }] },
    { players: [{ id: 'p1', name: 'A', keys: { gender: 'bad!' } }] },
  ]) {
    assert.equal(parseState(JSON.stringify({ ...base, ...bad })).damaged, true, JSON.stringify(bad));
  }
});

test('a generated round round-trips cleanly with no rules', () => {
  const state = { mode: 'rotating', courts: 1, players: players(4), paused: [], rules: '', rounds: [] };
  state.rounds.push(generateRound(state, seeded(1)));
  const s = parseState(JSON.stringify(state));
  assert.equal(s.damaged, undefined);
  assert.equal(s.rounds.length, 1);
  assert.equal(s.rounds[0].rules, '');
  assert.deepEqual(s.rounds[0].keys, Object.fromEntries(state.players.map(p => [p.id, {}])));
});

test('parseState drops stale key-snapshot ids from removed players without flagging damage', () => {
  const state = {
    mode: 'rotating', courts: 1, players: players(4), paused: [], rules: '', rounds: [],
  };
  state.rounds.push(generateRound(state, seeded(1)));
  state.players.push({ id: 'p9', name: 'Gone', keys: { gender: 'f' } });
  state.rounds[0].keys.p9 = { gender: 'f' };
  state.players.pop();
  const s = parseState(JSON.stringify(state));
  assert.equal(s.damaged, undefined);
  assert.deepEqual(s.rounds[0].keys, Object.fromEntries(state.players.map(p => [p.id, {}])));
});

test('courts are always integers', () => {
  assert.equal(clampCourts(2.5), 3);
  assert.equal(clampCourts('2.4'), 2);
  assert.equal(clampCourts('abc'), 2);
  assert.equal(clampCourts('', 1), 1);
  assert.equal(clampCourts(0), 1);
  assert.equal(clampCourts('0'), 1);
  assert.equal(clampCourts(99), 10);
  assert.equal(parseState(JSON.stringify({ mode: 'fixed', courts: 0, players: [] })).courts, 1);
  assert.equal(parseState(JSON.stringify({ mode: 'fixed', courts: 2.5, players: [] })).courts, 3);
  const state = { mode: 'fixed', courts: 2.5, players: players(16), paused: [], rules: '', rounds: [] };
  const r = generateRound(state, seeded(1));
  assert.equal(r.matches.length, 2);
});

test('footerState: rule errors, score gating only with objectives, player minimums', () => {
  const ps = players(4);
  const base = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: '', rounds: [] };
  assert.deepEqual(footerState(base), { label: 'Start tournament', disabled: false, hint: null });
  assert.deepEqual(footerState({ ...base, rules: 'balance!: teams' }), { label: 'Start tournament', disabled: true, hint: 'Fix rules or players to continue.' });
  assert.deepEqual(footerState({ ...base, rules: 'wat' }), { label: 'Start tournament', disabled: true, hint: 'Fix rules or players to continue.' });
  assert.deepEqual(footerState({ ...base, players: ps.slice(0, 2) }), { label: 'Start tournament', disabled: true, hint: 'Need at least 4 players (not paused).' });

  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [], charges: {}, violations: [] };
  const noObj = { ...base, rules: 'team!: gender.m with gender.f', rounds: [round] };
  assert.equal(validateRules({ ...base, players: [] }, parseRules('team!: gender.m with gender.f')).errors.length, 0);
  assert.deepEqual(footerState(noObj), { label: 'Generate next round', disabled: false, hint: null });
  const withObj = { ...base, rules: 'team!: gender.m with gender.f\nbalance: matches', rounds: [round] };
  assert.deepEqual(footerState(withObj), { label: 'Generate next round', disabled: true, hint: 'Enter all scores (0/1) to continue.' });
  const done = { matches: [{ ...round.matches[0], sa: 11, sb: 5 }], bench: [], charges: {}, violations: [] };
  assert.deepEqual(footerState({ ...withObj, rounds: [done] }), { label: 'Generate next round', disabled: false, hint: null });
  assert.deepEqual(footerState({ ...base, rounds: [round] }), { label: 'Generate next round', disabled: false, hint: null });
  assert.equal(footerState({ mode: 'fixed', courts: 1, players: ps.slice(0, 1), paused: [], rules: '', rounds: [] }).hint, 'Need at least 2 sides (not paused).');
  assert.equal(footerState({ ...base, players: ps.slice(0, 2), rounds: [round] }).hint, 'Need at least 4 players (not paused).');
});

test('screen sublines', () => {
  const base = { mode: 'rotating', courts: 2, players: players(4), paused: [], rules: '', rounds: [] };
  assert.equal(playSummary(base), 'Doubles · 2 courts · 4 players');
  assert.equal(playSummary({ ...base, mode: 'fixed', courts: 1, players: players(2), paused: ['p1'] }), 'Fixed sides · 1 court · 2 sides · 1 paused');
});

test('player pills sort case-insensitively with numeric names', () => {
  const names = ['bob', 'Alice', 'p10', 'P2'];
  assert.deepEqual(sortPlayers(names.map((name, i) => ({ id: 'p' + i, name }))).map(p => p.name), ['Alice', 'bob', 'P2', 'p10']);
});

test('large fields fall back to bounded randomized search and still satisfy hard rules', () => {
  const ps = [];
  for (let i = 0; i < 8; i++) {
    ps.push({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } });
    ps.push({ id: 'f' + i, name: 'f' + i, keys: { gender: 'f' } });
  }
  const state = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: 'team!: gender.m with gender.f', rounds: [] };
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
  const state = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: rules.join('\n'), rounds: [] };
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
  const state = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: 'team!: gender.m with gender.f', rounds: [] };
  const round = generateRound(state, () => 0.5);
  assert.ok(round);
  assert.equal(round.matches.length, 1);
  for (const m of round.matches) for (const team of [m.a, m.b]) {
    assert.equal(team.map(id => ps.find(p => p.id === id).keys.gender).sort().join(''), 'fm');
  }
});

test('hard-rule finder runs when sampling misses at a smaller court count', () => {
  const ps = [
    ...Array.from({ length: 22 }, (_, i) => ({ id: 'm' + i, name: 'm' + i, keys: { gender: 'm' } })),
    { id: 'f0', name: 'f0', keys: { gender: 'f' } }, { id: 'f1', name: 'f1', keys: { gender: 'f' } },
  ];
  const state = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: 'team!: gender.m with gender.f', rounds: [] };
  // 0.99 makes sampling always pick the first ids (all gender=m), so only the finder can succeed.
  const round = generateRound(state, () => 0.99);
  assert.ok(round);
  assert.equal(round.matches.length, 1);
  for (const m of round.matches) for (const team of [m.a, m.b]) {
    assert.equal(team.map(id => ps.find(p => p.id === id).keys.gender).sort().join(''), 'fm');
  }
  assert.deepEqual(generateRound(state, () => 0.99), round);
});

test('slot keys parse consistently', () => {
  assert.deepEqual(parseSlot('0-a-1'), { mi: 0, side: 'a', idx: 1 });
  assert.deepEqual(parseSlot('b-2'), { bench: 2 });
});

test('swap targets: only other unscored teams or the bench', () => {
  const round = {
    matches: [
      { a: ['p1', 'p2'], b: ['p3', 'p4'] },
      { a: ['p5', 'p6'], b: ['p7', 'p8'], sa: 11, sb: 5 },
    ],
    bench: ['p9', 'p10'],
  };
  assert.equal(swapSlotEnabled(round, null, '1-a-0'), false);
  assert.equal(swapSlotEnabled(round, null, '0-a-0'), true);
  assert.equal(swapSlotEnabled(round, null, 'b-1'), true);
  assert.equal(swapSlotEnabled(round, '0-a-0', '0-a-0'), true);
  assert.equal(swapSlotEnabled(round, '0-a-0', '0-a-1'), false);
  assert.equal(swapSlotEnabled(round, '0-a-0', '0-b-0'), true);
  assert.equal(swapSlotEnabled(round, '0-a-0', 'b-0'), true);
  assert.equal(swapSlotEnabled(round, 'b-0', 'b-1'), false);
  assert.equal(swapSlotEnabled(round, 'b-0', '0-a-0'), true);
  const solo = { matches: [{ a: ['p1'], b: ['p2'], sa: 3, sb: 1 }, { a: ['p3'], b: ['p4'], sb: 5 }], bench: [] };
  assert.equal(swapSlotEnabled(solo, null, '1-a-0'), false);
  const soloBench = { ...solo, bench: ['p5'] };
  assert.equal(swapSlotEnabled(soloBench, null, '1-a-0'), true);
  assert.equal(swapSlotEnabled(soloBench, null, 'b-0'), true);
  assert.equal(swapSlotEnabled(soloBench, '1-a-0', 'b-0'), true);
});

test('manual swap: unscored slots only, same-team ignored, violations are derived', () => {
  const state = {
    mode: 'rotating', courts: 1, paused: [], rules: 'team: role.a not with role.a',
    players: [
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'a2', name: 'a2', keys: { role: 'a' } },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
      { id: 'b3', name: 'b3', keys: {} }, { id: 'b4', name: 'b4', keys: {} },
    ],
    rounds: [{
      matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }],
      bench: ['b3', 'b4'],
      rules: 'team: role.a not with role.a',
    }],
  };
  const round = state.rounds[0];
  const viols = () => roundViolations(round, state, []);
  const charges = () => roundCharges(round, state, []);
  // same team and bench-bench are no-ops
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'a', idx: 1 }), false);
  assert.equal(swapRound(state, 0, { bench: 0 }, { bench: 1 }), false);
  assert.deepEqual(viols(), []);

  // match <-> match: puts a1 with a2, breaks the soft rule and charges both
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 1 }, { mi: 0, side: 'b', idx: 0 }), true);
  assert.deepEqual(round.matches[0], { a: ['a1', 'a2'], b: ['b1', 'b2'] });
  assert.deepEqual(viols(), [{ rule: 'team: role.a not with role.a', count: 1 }]);
  assert.deepEqual(charges(), { a1: 1, a2: 1 });

  // bench <-> match: fixes it again and clears the charge
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 1 }, { bench: 0 }), true);
  assert.deepEqual(round.matches[0], { a: ['a1', 'b3'], b: ['b1', 'b2'] });
  assert.deepEqual(round.bench, ['a2', 'b4']);
  assert.deepEqual(viols(), []);
  assert.deepEqual(charges(), {});

  // an entered score locks only that side; the other side and bench stay swappable
  round.matches[0].sa = 11;
  const before = JSON.stringify(round);
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { bench: 0 }), false);
  assert.equal(JSON.stringify(round), before);
  assert.equal(swapRound(state, 0, { mi: 0, side: 'b', idx: 0 }, { bench: 0 }), true);
  round.matches[0].sa = null;
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { bench: 0 }), true);
});

test('manual swap: hard violations are flagged, snapshot rules are used', () => {
  const state = {
    mode: 'rotating', courts: 1, paused: [], rules: 'team!: role.a with role.b',
    players: [
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'a2', name: 'a2', keys: { role: 'a' } },
      { id: 'b1', name: 'b1', keys: { role: 'b' } }, { id: 'b2', name: 'b2', keys: { role: 'b' } },
    ],
    rounds: [{
      matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }],
      bench: [],
      rules: 'team!: role.a with role.b',
    }],
  };
  // rules edited after generation must not change what this round is judged against
  state.rules = 'team!: role.a not with role.b';
  const round = state.rounds[0];
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'b', idx: 1 }), true);
  assert.deepEqual(round.matches[0], { a: ['b2', 'b1'], b: ['a2', 'a1'] });
  assert.deepEqual(roundViolations(round, state, []), [{ rule: 'team!: role.a with role.b', count: 2, hard: true }]);
  assert.deepEqual(roundCharges(round, state, []), {});
  // swapping back clears violations
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'b', idx: 1 }), true);
  assert.deepEqual(roundViolations(round, state, []), []);
});

test('manual swap: refused when the round has no rules snapshot', () => {
  const state = {
    mode: 'rotating', courts: 1, paused: [], rules: '',
    players: [
      { id: 'a1', name: 'a1', keys: {} }, { id: 'a2', name: 'a2', keys: {} },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
    ],
    rounds: [{
      matches: [{ a: ['a1', 'a2'], b: ['b1', 'b2'] }],
      bench: [],
    }],
  };
  const round = state.rounds[0];
  const before = JSON.stringify(round);
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 1 }, { mi: 0, side: 'b', idx: 0 }), false);
  assert.equal(JSON.stringify(round), before);
});

test('manual swap works in any round, and derived violations follow edits', () => {
  const rules = 'team: role.a not with role.a';
  const state = {
    mode: 'rotating', courts: 1, paused: [], rules,
    players: [
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'a2', name: 'a2', keys: { role: 'a' } },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
    ],
    rounds: [
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'], sa: 11, sb: 5 }], bench: [], rules },
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }], bench: [], rules },
    ],
  };
  // round 0 is scored, so its sides are locked
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'b', idx: 0 }), false);
  // round 1 is unscored and editable even though it is not the last round after appending
  state.rounds.push({ matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }], bench: [], rules });
  assert.equal(swapRound(state, 1, { mi: 0, side: 'a', idx: 1 }, { mi: 0, side: 'b', idx: 0 }), true);
  assert.deepEqual(state.rounds[1].matches[0], { a: ['a1', 'a2'], b: ['b1', 'b2'] });
  assert.deepEqual(roundViolations(state.rounds[1], state, state.rounds.slice(0, 1)).map(v => v.rule), [rules]);
  assert.equal(state.rounds[0].violations, undefined);
});

test('derived charges and violations use the round key snapshot, not later key edits', () => {
  const state = {
    mode: 'rotating', courts: 1, paused: [], rules: '',
    players: [
      { id: 'p1', name: 'p1', keys: { role: 'a' } }, { id: 'p2', name: 'p2', keys: { role: 'a' } },
      { id: 'p3', name: 'p3', keys: {} }, { id: 'p4', name: 'p4', keys: {} },
    ],
    rounds: [{
      matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }],
      bench: [], rules: 'team: role.a not with role.a',
      keys: { p1: { role: 'a' }, p2: { role: 'a' }, p3: {}, p4: {} },
    }],
  };
  state.players[1].keys = {};
  const round = state.rounds[0];
  assert.deepEqual(roundViolations(round, state, []), [{ rule: 'team: role.a not with role.a', count: 1 }]);
  assert.deepEqual(roundCharges(round, state, []), { p1: 1, p2: 1 });
});

test('derived violations and charges follow deletion of an earlier round', () => {
  const rules = 'variety: partner';
  const state = {
    mode: 'rotating', courts: 1, paused: [], rules,
    players: [
      { id: 'a1', name: 'a1', keys: {} }, { id: 'a2', name: 'a2', keys: {} },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
    ],
    rounds: [
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'], sa: 5, sb: 3 }], bench: [], rules, keys: {} },
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }], bench: [], rules, keys: {} },
    ],
  };
  assert.equal(roundViolations(state.rounds[1], state, state.rounds.slice(0, 1)).length, 1);
  assert.deepEqual(roundCharges(state.rounds[1], state, state.rounds.slice(0, 1)), { a1: 1, a2: 1, b1: 1, b2: 1 });
  deleteRound(state, 0);
  assert.deepEqual(roundViolations(state.rounds[0], state, []), []);
  assert.deepEqual(roundCharges(state.rounds[0], state, []), {});
});

test('routes parse from hash and fall back to setup when not playable', () => {
  assert.equal(parseRoute('#standings'), 'standings');
  assert.equal(parseRoute('#setup'), 'setup');
  assert.equal(parseRoute('#standings', false), 'setup');
  assert.equal(parseRoute('', true), 'play');
  assert.equal(parseRoute('#bogus', true), 'play');
});

test('parseState keeps rules/key snapshots and hard violations are derived', () => {
  const s = parseState(JSON.stringify({
    mode: 'rotating',
    players: [
      { id: 'p1', name: 'p1', keys: { gender: 'm' } }, { id: 'p2', name: 'p2', keys: { gender: 'm' } },
      { id: 'p3', name: 'p3', keys: { gender: 'f' } }, { id: 'p4', name: 'p4', keys: { gender: 'f' } },
    ],
    rounds: [{
      matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [],
      rules: 'team!: gender.m with gender.f',
      keys: { p1: { gender: 'm' }, p2: { gender: 'm' }, p3: { gender: 'f' }, p4: { gender: 'f' } },
    }],
  }));
  assert.equal(s.damaged, undefined);
  assert.equal(s.rounds[0].rules, 'team!: gender.m with gender.f');
  assert.deepEqual(roundViolations(s.rounds[0], s, []), [{ rule: 'team!: gender.m with gender.f', count: 2, hard: true }]);
});

test('state is versioned: round-trip, legacy migration, future versions, import errors', () => {
  const state = emptyState();
  addPlayers(state, ['Alice', 'Bob', 'Cara', 'Dan'].map(name => ({ name, keys: {} })));
  state.rounds.push({ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [], rules: '' });
  const parsed = parseState(serializeState(state));
  assert.equal(parsed.version, 1);
  assert.equal(parsed.damaged, undefined);
  assert.equal(JSON.parse(serializeState(state)).version, 1);

  // unversioned (v0) data migrates and drops stale derived fields
  const legacy = JSON.parse(serializeState(state));
  delete legacy.version;
  legacy.rounds[0].charges = { p1: 1 };
  legacy.rounds[0].violations = [{ rule: 'r', count: 1 }];
  const migrated = parseState(JSON.stringify(legacy));
  assert.equal(migrated.damaged, undefined);
  assert.equal(migrated.rounds[0].charges, undefined);
  assert.equal(migrated.rounds[0].violations, undefined);

  const future = parseState(JSON.stringify({ ...JSON.parse(serializeState(state)), version: 99 }));
  assert.equal(future.damaged, true);
  assert.deepEqual(future.players, []);

  assert.equal(importState(serializeState(state)).state.players.length, 4);
  assert.ok(importState('not json').error);
  assert.ok(importState('').error);
  assert.ok(importState('{"version":1,"mode":"bogus"}').error || !importState('{"version":1,"mode":"bogus"}').state);
});

test('state transitions: players, pause, mode, score, delete', () => {
  const s = emptyState();
  assert.equal(addPlayers(s, [{ name: 'Alice', keys: {} }, { name: 'alice', keys: {} }]), 'A player with that name already exists');
  assert.equal(s.players.length, 0);
  assert.equal(addPlayers(s, [{ name: 'Alice', keys: {} }, { name: 'Bob', keys: {} }]), '');
  const bob = s.players.find(p => p.name === 'Bob');
  assert.equal(editPlayer(s, bob.id, { name: 'Alice', keys: {} }), 'A player with that name already exists');
  assert.equal(editPlayer(s, bob.id, { name: 'Bobby', keys: { club: '1' } }), '');
  assert.deepEqual(s.players[1], { id: bob.id, name: 'Bobby', keys: { club: '1' } });
  togglePaused(s, bob.id);
  assert.deepEqual(s.paused, [bob.id]);
  removePlayer(s, bob.id);
  assert.deepEqual(s.players.map(p => p.name), ['Alice']);
  assert.deepEqual(s.paused, []);

  const st = emptyState();
  addPlayers(st, [0, 1, 2, 3].map(i => ({ name: 'P' + i, keys: {} })));
  setMode(st, 'fixed');
  assert.equal(st.mode, 'fixed');
  assert.ok(!st.rules.includes('variety: partner'), 'mode switch swaps default rules before start');
  st.rounds.push({ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [], rules: '' });
  assert.equal(setScore(st, 0, 0, 'a', '11'), null);
  assert.equal(st.rounds[0].matches[0].sa, 11);
  assert.equal(setScore(st, 0, 0, 'b', '-3'), '0');
  assert.equal(st.rounds[0].matches[0].sb, 0);
  assert.equal(setScore(st, 0, 0, 'b', ''), null);
  assert.equal(st.rounds[0].matches[0].sb, null);
  assert.equal(deleteRound(st, 0), true);
  assert.equal(deleteRound(st, 0), false);
});
