import { test } from 'node:test';
import assert from 'node:assert';
import {
  parseRules, validateRules, needsScores, defaultRules, rulesToText, formatRule, normalizeStoredRule,
} from '../src/rules.js';
import {
  generateRound, canGenerate, swapRound, rngFromSeed,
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
  swapSlotEnabled, scoreFromInput, clampCourts, parseSlot, playSummary, sortPlayers, parseRoute,
  emptyState, addPlayers, editPlayer, removePlayer, togglePaused, setMode, setScore, deleteRound,
  setRulesText,
} from '../src/model.js';
import {
  ids, players, gamesPlayed, allIds, seeded, pairKey, R, withRules,
} from './helpers.js';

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
  const check = validateRules(fixed, R('team!: gender.m with gender.f\nbalance: teams\nvariety: partner\nbalance: partners\nvariety: opponent\nmatch: club.1 against club.2'));
  assert.deepEqual(check.errors.map(e => e.message), [
    'Rule requires Doubles',
    'Rule requires Doubles',
    'Rule requires Doubles',
    'Rule requires Doubles',
  ]);
  assert.deepEqual(validateRules({ mode: 'fixed', paused: [], players: fixed.players }, R(defaultRules('fixed'))).errors, []);
  assert.deepEqual(check.warnings.map(w => w.message), ['No active side has gender.f', 'No active side has club.1', 'No active side has club.2']);
  assert.equal(validateRules({ mode: 'rotating', paused: ['p1'], players: fixed.players }, R('team: gender.m with gender.f')).warnings.length, 2);
  const relCheck = validateRules({ mode: 'rotating', paused: [], players: [
    { id: 'p1', name: 'Alice', keys: { gender: 'f' } },
    { id: 'p2', name: 'Bob', keys: {} },
  ] }, R('team: different gender'));
  assert.deepEqual(relCheck.errors, [{ line: 1, message: '1 active player has no gender: Bob' }]);
  assert.deepEqual(relCheck.warnings, []);
});

test('needsScores is true only for balance objectives', () => {
  const base = { rules: R(''), mode: 'rotating', players: [], paused: [] };
  assert.equal(needsScores(base, R('team!: gender.m with gender.f')), false);
  assert.equal(needsScores(base, R('balance: matches')), true);
  assert.equal(needsScores(base, R('balance: teams')), true);
  assert.equal(needsScores(base, R('balance: partners')), true);
});

test('default rules report violations uniformly when unavoidable', () => {
  const state = { mode: 'rotating', courts: 1, players: players(4), paused: [], rules: R(defaultRules('rotating')), rounds: [] };
  for (let i = 0; i < 4; i++) state.rounds.push(generateRound(state, seeded(i + 1)));
  assert.ok(roundViolations(state.rounds[3], state, state.rounds.slice(0, 3)).some(v => v.rule === 'variety: partner'));
  const fine = { mode: 'rotating', courts: 2, players: players(10), paused: [], rules: R(defaultRules('rotating')), rounds: [] };
  for (let i = 0; i < 3; i++) fine.rounds.push(generateRound(fine, seeded(i + 1)));
  for (let i = 0; i < 3; i++) assert.deepEqual(roundViolations(fine.rounds[i], fine, fine.rounds.slice(0, i)), []);
});

test('roundViolationMarks puts against breaks on the match and with breaks on the side', () => {
  const round = {
    rules: R('match: club.1 against club.2\nteam: gender.m with gender.f\nmatch!: role.a not against role.b'),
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
    rules: R(defaultRules('rotating')),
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
  const state = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: R('team: gender.m with gender.f'), rounds: [] };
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
  const state = { mode: 'fixed', courts: 2, players: sides, paused: [], rules: R('match!: club.1 against club.2'), rounds: [] };
  const r = generateRound(state, seeded(2));
  assert.equal(r.matches.length, 1);
  assert.equal(r.bench.length, 2);
  const p = id => sides.find(x => x.id === id);
  assert.notEqual(p(r.matches[0].a[0]).keys.club, p(r.matches[0].b[0]).keys.club);

  const twoEach = [
    { id: 'a1', name: 'a1', keys: { club: '1' } }, { id: 'a2', name: 'a2', keys: { club: '1' } },
    { id: 'b1', name: 'b1', keys: { club: '2' } }, { id: 'b2', name: 'b2', keys: { club: '2' } },
  ];
  const notCross = { mode: 'fixed', courts: 2, players: twoEach, paused: [], rules: R('match!: club.1 not against club.2'), rounds: [] };
  const cross = { ...notCross, rules: R('match!: club.1 against club.2') };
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
  const sameState = { mode: 'rotating', courts: 1, players: same, paused: [], rules: R('team!: gender.m not with gender.m'), rounds: [] };
  const r3 = generateRound(sameState, seeded(5));
  for (const m of r3.matches) for (const t of [m.a, m.b]) {
    assert.ok(!t.every(id => same.find(p => p.id === id).keys.gender === 'm'));
  }
});

test('relative team rules: same/different and missing key', () => {
  const ps = players(4, [{ gender: 'f' }, { gender: 'f' }, { gender: 'm' }, { gender: 'm' }]);
  const diff = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: R('team!: different gender'), rounds: [] };
  const r = generateRound(diff, seeded(1));
  assert.equal(r.matches.length, 1);
  for (const m of r.matches) for (const t of [m.a, m.b]) {
    assert.notEqual(ps.find(p => p.id === t[0]).keys.gender, ps.find(p => p.id === t[1]).keys.gender);
  }
  const rs = generateRound({ ...diff, rules: R('team: same gender') }, seeded(1));
  for (const m of rs.matches) for (const t of [m.a, m.b]) {
    assert.equal(ps.find(p => p.id === t[0]).keys.gender, ps.find(p => p.id === t[1]).keys.gender);
  }

  const round = {
    rules: R('team: different gender'),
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
  const st = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: R('team: different gender\nfair: time\nfair: bench'), rounds: [] };
  for (let i = 0; i < 6; i++) st.rounds.push(generateRound(st, seeded(i + 1)));
  st.players.push({ id: 'p5', name: 'E', keys: {} });
  assert.equal(generateRound(st, seeded(20)), null);
  assert.deepEqual(validateRules(st).errors, [{ line: 1, message: '1 active player has no gender: E' }]);
  st.players[4].keys = { gender: 'f' };
  assert.ok(generateRound(st, seeded(20)), 'labelling the player unblocks generation');
  st.players[4].keys = {};
  st.paused = ['p5'];
  assert.ok(generateRound(st, seeded(20)), 'pausing the player unblocks generation');
  st.paused = [];
  setRulesText(st, 'fair: time\nfair: bench');
  assert.ok(generateRound(st, seeded(20)), 'removing the rule unblocks generation');
});

test('relative match rules compare every opposing pair', () => {
  const side = (id, club) => ({ id, name: id, keys: { club } });
  const fixed = { mode: 'fixed', courts: 1, players: [side('a', '1'), side('b', '2')], paused: [], rules: R('match: different club'), rounds: [] };
  const r = generateRound(fixed, seeded(1));
  assert.deepEqual(roundViolations(r, fixed, []), []);
  const sameClub = { ...fixed, rules: R('match: same club') };
  assert.equal(roundViolations(generateRound(sameClub, seeded(1)), sameClub, []).length, 1);

  const ps = [
    { id: 'p1', name: 'p1', keys: { club: '1' } }, { id: 'p2', name: 'p2', keys: { club: '1' } },
    { id: 'p3', name: 'p3', keys: { club: '1' } }, { id: 'p4', name: 'p4', keys: { club: '2' } },
  ];
  const rot = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: R('match: same club'), rounds: [] };
  assert.equal(roundViolations(generateRound(rot, seeded(1)), rot, []).length, 1);
  const allSame = { ...rot, players: ps.map(p => ({ ...p, keys: { club: '1' } })) };
  assert.equal(roundViolations(generateRound(allSame, seeded(1)), allSame, []).length, 0);
  const diff = {
    mode: 'rotating', courts: 1, paused: [], rules: R('match!: different club'), rounds: [],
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
    rules: R('match: different club'),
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
  const state = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: R('balance: teams'), rounds: [round] };
  const r = generateRound(state, seeded(1));
  assert.equal(r.matches.length, 1);
  for (const team of [r.matches[0].a, r.matches[0].b]) {
    const winners = team.filter(id => id === 'p1' || id === 'p2').length;
    assert.equal(winners, 1, 'balanced teams pair one winner with one loser');
  }
  const fixed = { mode: 'fixed', players: ps, paused: [], rules: R('balance: teams') };
  assert.ok(validateRules(fixed).errors.length === 1);
});

test('balance partners pairs similar-strength players', () => {
  const ps = players(4);
  const rounds = [
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 0 }], bench: [], charges: {}, violations: [] },
    { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p4'], sa: 11, sb: 5 }], bench: [], charges: {}, violations: [] },
  ];
  const state = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: R('balance: partners'), rounds };
  const r = generateRound(state, seeded(1));
  const teams = [r.matches[0].a.slice().sort(), r.matches[0].b.slice().sort()].map(t => t.join(',')).sort();
  assert.deepEqual(teams, ['p1,p2', 'p3,p4']);
  assert.equal(validateRules({ mode: 'fixed', players: ps, paused: [], rules: R('balance: partners') }, R('balance: partners')).errors.length, 1);
});

test('balance matches picks closest opponents after fairness', () => {
  const ps = players(4);
  const rounds = [
    { matches: [{ a: ['p1'], b: ['p3'], sa: 5, sb: 1 }], bench: ['p2', 'p4'] },
    { matches: [{ a: ['p2'], b: ['p3'], sa: 5, sb: 4 }], bench: ['p1', 'p4'] },
    { matches: [{ a: ['p1'], b: ['p2'], sa: 5, sb: 3 }], bench: ['p3', 'p4'] },
  ];
  const state = { mode: 'fixed', courts: 1, players: ps, paused: [], rules: R(defaultRules('fixed') + '\nbalance: matches'), rounds };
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
    const state = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: R(defaultRules('rotating') + '\nbalance: teams'), rounds: [prev] };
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
  const state = { mode: 'rotating', courts: 1, players: ps, paused: [], rules: R('team: role.a not with role.a\nbalance: matches'), rounds };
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
  const rulesText = 'team: gender.m with gender.f\nfair: burden';
  const prev = {
    matches: [{ a: ['a', 'f'], b: ['b', 'g'] }, { a: ['c', 'h'], b: ['d', 'e'] }],
    bench: [], rules: R(rulesText),
  };
  const state = { mode: 'rotating', courts: 2, players: ps, paused: [], rules: R(rulesText), rounds: [prev] };
  assert.deepEqual(Object.keys(roundCharges(prev, state, [])).sort(), ['d', 'e']);
  const r = generateRound(state, seeded(7));
  assert.equal(r.matches.length, 2);
  const charged = Object.keys(roundCharges(r, state, [prev])).sort();
  assert.equal(charged.length, 2);
  assert.ok(charged.every(id => attrs[id] === 'm'));
  assert.ok(!charged.includes('d') && !charged.includes('e'), 'next violation goes to low-burden gender=m: ' + charged);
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
      bench: [], rules: R('team: role.a not with role.a'),
      keys: { p1: { role: 'a' }, p2: { role: 'a' }, p3: {}, p4: {} },
    }],
  };
  state.players[1].keys = {};
  const round = state.rounds[0];
  assert.deepEqual(roundViolations(round, state, []), [{ rule: 'team: role.a not with role.a', count: 1 }]);
  assert.deepEqual(roundCharges(round, state, []), { p1: 1, p2: 1 });
});

test('derived violations and charges follow deletion of an earlier round', () => {
  const rules = R('variety: partner');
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
