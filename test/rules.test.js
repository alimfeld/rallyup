import { test } from 'node:test';
import assert from 'node:assert';
import {
  parseRules, validateRules, needsScores, ruleHelp, ruleHelpPage, ruleText,
  RULE_KINDS, evaluateRules,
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
  pairHistory, attrGetter, deriveHistory,
} from '../src/derive.js';
import {
  parseState, serializeState, importState,
} from '../src/storage.js';
import {
  footerState, modeLabel, parseEntryLine, parseEntryLines, playersText,
  swapSlotEnabled, swapRound, scoreFromInput, clampCourts, playSummary, sortPlayers,
  emptyState, addPlayers, updatePlayer, removePlayer, togglePaused, setMode, setScore,
} from '../src/model.js';
import {
  ids, players, gamesPlayed, allIds, seeded, pairKey, withRules,
} from './helpers.js';

test('rules render as human-readable text', () => {
  const { rules } = parseRules([
    'team!: gender.m with gender.f',
    'match: club.1 not against club.2',
    'team: same role',
    'match: different club',
    'fair: time',
  ].join('\n'));
  assert.deepEqual(rules.map(ruleText), [
    'Must pair gender.m with gender.f.',
    'Avoid matching club.1 against club.2.',
    'Partners should share role.',
    'Opposing pairs should differ in club.',
    'Minimize share of rounds missed; longest wait breaks ties.',
  ]);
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
    'variety: partner',
    'variety: opponent',
    'balance: matches',
    'balance: partners',
  ].join('\n'));
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rules.map(r => [r.kind, r.hard]), [
    ['with', true], ['against', false], ['with', false], ['same', false], ['different', false],
    ['time', false], ['teams', false],
    ['partner', false], ['opponent', false], ['matches', false],
    ['partners', false],
  ]);
  assert.equal(parsed.rules[2].neg, true);
  assert.deepEqual(parsed.rules[0].a, { key: 'gender', value: 'm' });
  assert.equal(parsed.rules[0].label, 'team!: gender.m with gender.f');
  assert.equal(parsed.rules[3].label, 'team: same gender');
  assert.equal(parsed.rules[4].category, 'match');
  assert.equal(defaultRules('doubles'), 'fair: time\nvariety: partner\nvariety: opponent');
  assert.equal(defaultRules('fixed'), 'fair: time\nvariety: opponent');
  assert.deepEqual(parseRules(defaultRules()).errors, []);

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

  const fixed = {
    mode: 'fixed', players: [{ id: 'p1', name: 'A', keys: { gender: 'm' } }],
    rulesText: 'team!: gender.m with gender.f\nbalance: teams\nvariety: partner\nbalance: partners\nvariety: opponent\nmatch: club.1 against club.2',
  };
  const check = validateRules(fixed);
  assert.deepEqual(check.errors.map(e => e.message), [
    'Rule requires Doubles',
    'Rule requires Doubles',
    'Rule requires Doubles',
    'Rule requires Doubles',
  ]);
  assert.deepEqual(validateRules({ mode: 'fixed', players: fixed.players, rulesText: defaultRules('fixed') }).errors, []);
  assert.deepEqual(check.warnings.map(w => w.message), ['No active side has gender.f', 'No active side has club.1', 'No active side has club.2']);
  const pausedFixed = fixed.players.map(p => ({ ...p, paused: true }));
  assert.equal(validateRules({ mode: 'doubles', players: pausedFixed, rulesText: 'team: gender.m with gender.f' }).warnings.length, 2);
  const relCheck = validateRules({
    mode: 'doubles', rulesText: 'team: different gender',
    players: [
      { id: 'p1', name: 'Alice', keys: { gender: 'f' } },
      { id: 'p2', name: 'Bob', keys: {} },
    ],
  });
  assert.deepEqual(relCheck.errors, [{ line: 1, message: '1 active player has no gender: Bob' }]);
  assert.deepEqual(relCheck.warnings, []);
});

test('rule help is generated from the rule type table', () => {
  const doubles = ruleHelp('doubles');
  assert.deepEqual(doubles.map(s => s.category), ['team', 'match', 'balance', 'fair', 'variety']);
  const fixed = ruleHelp('fixed');
  assert.deepEqual(fixed.map(s => s.category), ['match', 'balance', 'fair', 'variety']);
  assert.ok(doubles.some(s => s.category === 'team'));
  for (const section of [...doubles, ...fixed]) {
    assert.ok(section.title, 'each section has a title');
    for (const item of section.items) {
      assert.ok(item.syntax.length && item.help.length, 'each help row has syntax and text');
    }
  }
  const fixedPage = ruleHelpPage('fixed');
  assert.match(fixedPage.attributes, /^Sides/);
  assert.match(fixedPage.requirement, /every active side/);
  assert.deepEqual(fixedPage.examples.map(e => e[2]), ['match!: different club']);
});

test('needsScores is true only for balance objectives', () => {
  const base = { mode: 'doubles', players: [] };
  assert.equal(needsScores({ ...base, rulesText: 'team!: gender.m with gender.f' }), false);
  assert.equal(needsScores({ ...base, rulesText: 'balance: matches' }), true);
  assert.equal(needsScores({ ...base, rulesText: 'balance: teams' }), true);
  assert.equal(needsScores({ ...base, rulesText: 'balance: partners' }), true);
});

test('default rules report violations uniformly when unavoidable', () => {
  const state = { mode: 'doubles', courts: 1, players: players(4), rulesText: defaultRules('doubles'), rounds: [] };
  for (let i = 0; i < 4; i++) state.rounds.push(generateRound(state, seeded(i + 1)));
  assert.ok(roundViolations(state.rounds[3], state, state.rounds.slice(0, 3)).some(v => v.rule === 'variety: partner'));
  const fine = { mode: 'doubles', courts: 2, players: players(10), rulesText: defaultRules('doubles'), rounds: [] };
  for (let i = 0; i < 3; i++) fine.rounds.push(generateRound(fine, seeded(i + 1)));
  for (let i = 0; i < 3; i++) assert.deepEqual(roundViolations(fine.rounds[i], fine, fine.rounds.slice(0, i)), []);
});

test('roundViolationMarks puts against breaks on the match and with breaks on the side', () => {
  const state = {
    mode: 'doubles',
    rulesText: 'match: club.1 against club.2\nteam: gender.m with gender.f\nmatch!: role.a not against role.b',
    players: [
      { id: 'c1', name: 'c1', keys: { club: '1' } }, { id: 'c2', name: 'c2', keys: { club: '2' } },
      { id: 'n1', name: 'n1', keys: {} }, { id: 'n2', name: 'n2', keys: {} },
      { id: 'n3', name: 'n3', keys: {} }, { id: 'n4', name: 'n4', keys: {} },
      { id: 'm', name: 'm', keys: { gender: 'm' } }, { id: 'f', name: 'f', keys: { gender: 'f' } },
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'b1', name: 'b1', keys: { role: 'b' } },
    ],
  };
  const round = {
    matches: [
      { a: ['c1', 'n1'], b: ['n2', 'm'] },
      { a: ['f', 'm'], b: ['c1', 'c2'] },
      { a: ['a1', 'n3'], b: ['b1', 'n4'] },
    ],
    bench: [],
  };
  const marks = roundViolationMarks(round, state);
  assert.deepEqual(marks[0].match.map(e => e.rule.label), ['match: club.1 against club.2']);
  assert.deepEqual(marks[0].a, []);
  assert.deepEqual(marks[0].b.map(e => e.rule.label), ['team: gender.m with gender.f']);
  assert.deepEqual(marks[1].match.map(e => [e.rule.label, !!e.rule.hard]), [['match: club.1 against club.2', false]]);
  assert.deepEqual(marks[1].a, []);
  assert.deepEqual(marks[1].b, []);
  assert.deepEqual(marks[2].match.map(e => [e.rule.label, e.rule.hard]), [['match!: role.a not against role.b', true]]);
});

test('roundViolationMarks marks repeat rules with counts', () => {
  const state = {
    mode: 'doubles', rulesText: defaultRules('doubles'),
    players: players(4),
  };
  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] };
  const prior = [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }];
  const marks = roundViolationMarks(round, state, prior);
  assert.equal(marks[0].a[0].rule.kind, 'partner');
  assert.equal(marks[0].a[0].count, 1);
  assert.equal(marks[0].b[0].rule.kind, 'partner');
  assert.deepEqual(marks[0].match.map(e => e.rule.kind), ['opponent', 'opponent', 'opponent', 'opponent']);
  assert.deepEqual(marks[0].match.map(e => e.count), [1, 1, 1, 1]);
  assert.deepEqual(marks[0].match.map(e => e.text), ['p1 and p3 have met before', 'p1 and p4 have met before', 'p2 and p3 have met before', 'p2 and p4 have met before']);
  assert.equal(marks[0].a[0].text, 'p1 & p2 have partnered before');
  const all = roundViolationMarksAll([prior[0], round], state);
  assert.deepEqual(all[1], marks);
  assert.deepEqual(all[0], [{ match: [], a: [], b: [] }]);
});

test('soft violations are reported and charged; hard rules never break', () => {
  const ps = players(4, [{ gender: 'm' }, { gender: 'm' }, { gender: 'm' }, { gender: 'f' }]);
  const state = { mode: 'doubles', courts: 1, players: ps, rulesText: 'team: gender.m with gender.f', rounds: [] };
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
  const state = { mode: 'fixed', courts: 2, players: sides, rulesText: 'match!: club.1 against club.2', rounds: [] };
  const r = generateRound(state, seeded(2));
  assert.equal(r.matches.length, 1);
  assert.equal(r.bench.length, 2);
  const p = id => sides.find(x => x.id === id);
  assert.notEqual(p(r.matches[0].a[0]).keys.club, p(r.matches[0].b[0]).keys.club);

  const twoEach = [
    { id: 'a1', name: 'a1', keys: { club: '1' } }, { id: 'a2', name: 'a2', keys: { club: '1' } },
    { id: 'b1', name: 'b1', keys: { club: '2' } }, { id: 'b2', name: 'b2', keys: { club: '2' } },
  ];
  const notCross = { mode: 'fixed', courts: 2, players: twoEach, rulesText: 'match!: club.1 not against club.2', rounds: [] };
  const cross = { ...notCross, rulesText: 'match!: club.1 against club.2' };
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
  const sameState = { mode: 'doubles', courts: 1, players: same, rulesText: 'team!: gender.m not with gender.m', rounds: [] };
  const r3 = generateRound(sameState, seeded(5));
  for (const m of r3.matches) for (const t of [m.a, m.b]) {
    assert.ok(!t.every(id => same.find(p => p.id === id).keys.gender === 'm'));
  }
});

test('relative team rules: same/different and missing key', () => {
  const ps = players(4, [{ gender: 'f' }, { gender: 'f' }, { gender: 'm' }, { gender: 'm' }]);
  const diff = { mode: 'doubles', courts: 2, players: ps, rulesText: 'team!: different gender', rounds: [] };
  const r = generateRound(diff, seeded(1));
  assert.equal(r.matches.length, 1);
  for (const m of r.matches) for (const t of [m.a, m.b]) {
    assert.notEqual(ps.find(p => p.id === t[0]).keys.gender, ps.find(p => p.id === t[1]).keys.gender);
  }
  const rs = generateRound({ ...diff, rulesText: 'team: same gender' }, seeded(1));
  for (const m of rs.matches) for (const t of [m.a, m.b]) {
    assert.equal(ps.find(p => p.id === t[0]).keys.gender, ps.find(p => p.id === t[1]).keys.gender);
  }

  const state = {
    mode: 'doubles', rulesText: 'team: different gender',
    players: [
      { id: 'p1', name: 'p1', keys: { gender: 'f' } }, { id: 'p2', name: 'p2', keys: {} },
      { id: 'p3', name: 'p3', keys: { gender: 'm' } }, { id: 'p4', name: 'p4', keys: { gender: 'f' } },
    ],
  };
  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] };
  const marks = roundViolationMarks(round, state);
  assert.equal(marks[0].a.length, 1);
  assert.equal(marks[0].a[0].text, 'p1 & p2: p2 has no gender');
  assert.deepEqual(marks[0].b, []);
});

test('missing required key blocks round generation until fixed in players or rules', () => {
  const ps = players(4, [{ gender: 'f' }, { gender: 'm' }, { gender: 'f' }, { gender: 'm' }]);
  const st = { mode: 'doubles', courts: 1, players: ps, rulesText: 'team: different gender\nfair: time', rounds: [] };
  for (let i = 0; i < 6; i++) st.rounds.push(generateRound(st, seeded(i + 1)));
  st.players.push({ id: 'p5', name: 'E', keys: {} });
  assert.equal(generateRound(st, seeded(20)), null);
  assert.deepEqual(validateRules(st).errors, [{ line: 1, message: '1 active player has no gender: E' }]);
  st.players[4].keys = { gender: 'f' };
  assert.ok(generateRound(st, seeded(20)), 'labelling the player unblocks generation');
  st.players[4].keys = {};
  st.players[4].paused = true;
  assert.ok(generateRound(st, seeded(20)), 'pausing the player unblocks generation');
  st.players[4].paused = false;
  st.rulesText = 'fair: time';
  assert.ok(generateRound(st, seeded(20)), 'removing the rule unblocks generation');
});

test('relative match rules compare every opposing pair', () => {
  const side = (id, club) => ({ id, name: id, keys: { club } });
  const fixed = { mode: 'fixed', courts: 1, players: [side('a', '1'), side('b', '2')], rulesText: 'match: different club', rounds: [] };
  const r = generateRound(fixed, seeded(1));
  assert.deepEqual(roundViolations(r, fixed, []), []);
  const sameClub = { ...fixed, rulesText: 'match: same club' };
  assert.equal(roundViolations(generateRound(sameClub, seeded(1)), sameClub, []).length, 1);

  const ps = [
    { id: 'p1', name: 'p1', keys: { club: '1' } }, { id: 'p2', name: 'p2', keys: { club: '1' } },
    { id: 'p3', name: 'p3', keys: { club: '1' } }, { id: 'p4', name: 'p4', keys: { club: '2' } },
  ];
  const rot = { mode: 'doubles', courts: 1, players: ps, rulesText: 'match: same club', rounds: [] };
  assert.equal(roundViolations(generateRound(rot, seeded(1)), rot, []).length, 1);
  const allSame = { ...rot, players: ps.map(p => ({ ...p, keys: { club: '1' } })) };
  assert.equal(roundViolations(generateRound(allSame, seeded(1)), allSame, []).length, 0);
  const diff = {
    mode: 'doubles', courts: 1, rulesText: 'match!: different club', rounds: [],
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
    mode: 'doubles', rulesText: 'match: different club',
    players: [
      { id: 'p1', name: 'p1', keys: { club: '1' } }, { id: 'p2', name: 'p2', keys: {} },
      { id: 'p3', name: 'p3', keys: { club: '2' } }, { id: 'p4', name: 'p4', keys: { club: '1' } },
    ],
  };
  const marks = roundViolationMarks({ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }, missing);
  assert.equal(marks[0].match.length, 1);
  assert.equal(marks[0].match[0].text, 'p1 & p2 vs p3 & p4: p2 has no club');
});

test('balance teams checks Doubles only; pairs strong with weak', () => {
  const ps = players(4);
  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 5 }], bench: [] };
  const state = { mode: 'doubles', courts: 1, players: ps, rulesText: 'balance: teams', rounds: [round] };
  const r = generateRound(state, seeded(1));
  assert.equal(r.matches.length, 1);
  for (const team of [r.matches[0].a, r.matches[0].b]) {
    const winners = team.filter(id => id === 'p1' || id === 'p2').length;
    assert.equal(winners, 1, 'balanced teams pair one winner with one loser');
  }
  const fixed = { mode: 'fixed', players: ps, rulesText: 'balance: teams' };
  assert.ok(validateRules(fixed).errors.length === 1);
});

test('balance partners pairs similar-strength players', () => {
  const ps = players(4);
  const rounds = [
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 0 }], bench: [], charges: {}, violations: [] },
    { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p4'], sa: 11, sb: 5 }], bench: [], charges: {}, violations: [] },
  ];
  const state = { mode: 'doubles', courts: 1, players: ps, rulesText: 'balance: partners', rounds };
  const r = generateRound(state, seeded(1));
  const teams = [r.matches[0].a.slice().sort(), r.matches[0].b.slice().sort()].map(t => t.join(',')).sort();
  assert.deepEqual(teams, ['p1,p2', 'p3,p4']);
  assert.equal(validateRules({ mode: 'fixed', players: ps, rulesText: 'balance: partners' }).errors.length, 1);
});

test('balance matches picks closest opponents after fairness', () => {
  const ps = players(4);
  const rounds = [
    { matches: [{ a: ['p1'], b: ['p3'], sa: 5, sb: 1 }], bench: ['p2', 'p4'] },
    { matches: [{ a: ['p2'], b: ['p3'], sa: 5, sb: 4 }], bench: ['p1', 'p4'] },
    { matches: [{ a: ['p1'], b: ['p2'], sa: 5, sb: 3 }], bench: ['p3', 'p4'] },
  ];
  const state = { mode: 'fixed', courts: 1, players: ps, rulesText: defaultRules('fixed') + '\nbalance: matches', rounds };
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
    const state = { mode: 'doubles', courts: 2, players: ps, rulesText: defaultRules('doubles') + '\nbalance: teams', rounds: [prev] };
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
  const state = { mode: 'doubles', courts: 1, players: ps, rulesText: 'team: role.a not with role.a\nbalance: matches', rounds };
  for (let seed = 1; seed <= 10; seed++) {
    const r = generateRound(state, seeded(seed));
    assert.deepEqual(roundViolations(r, state, state.rounds), []);
    for (const m of r.matches) for (const team of [m.a, m.b]) {
      assert.ok(!(team.includes('p1') && team.includes('p4')), 'pairing balance must not override the tag rule');
    }
  }
});

test('fair time scores missed share, then longest wait since playing', () => {
  const rules = parseRules('fair: time').rules;
  const base = { activeIds: ['a', 'b'], missed: new Map([['a', 1], ['b', 1]]) };
  // b has more eligible rounds (10%) than a (50%), so benching b keeps the worst share lower.
  const shares = { ...base, eligible: new Map([['a', 1], ['b', 9]]) };
  const benchA = evaluateRules(rules, [{ a: ['b'], b: [] }], shares).blocks[0];
  const benchB = evaluateRules(rules, [{ a: ['a'], b: [] }], shares).blocks[0];
  assert.ok(benchB[0] < benchA[0], 'lower worst missed share wins');
  // Equal shares: play whoever has gone longest without a game.
  const tied = {
    activeIds: ['a', 'b'], missed: new Map([['a', 0], ['b', 0]]),
    eligible: new Map([['a', 5], ['b', 5]]), sincePlayed: new Map([['a', 5], ['b', 0]]),
  };
  const restA = evaluateRules(rules, [{ a: ['b'], b: [] }], tied).blocks[0];
  const restB = evaluateRules(rules, [{ a: ['a'], b: [] }], tied).blocks[0];
  assert.ok(restB < restA, 'equal shares break ties toward the longest unplayed');
});

test('each rule spreads its own violations across rounds from derived charges', () => {
  const attrs = { a: 'm', b: 'm', c: 'm', d: 'm', e: 'm', f: 'f', g: 'f', h: 'f' };
  const ps = Object.entries(attrs).map(([id, t]) => ({ id, name: id, keys: { gender: t } }));
  const rulesText = 'team: gender.m with gender.f';
  const prev = {
    matches: [{ a: ['a', 'f'], b: ['b', 'g'] }, { a: ['c', 'h'], b: ['d', 'e'] }],
    bench: [], rulesText: rulesText,
  };
  const state = { mode: 'doubles', courts: 2, players: ps, rulesText: rulesText, rounds: [prev] };
  assert.deepEqual(Object.keys(roundCharges(prev, state, [])).sort(), ['d', 'e']);
  const r = generateRound(state, seeded(7));
  assert.equal(r.matches.length, 2);
  const charged = Object.keys(roundCharges(r, state, [prev])).sort();
  assert.equal(charged.length, 2);
  assert.ok(charged.every(id => attrs[id] === 'm'));
  assert.ok(!charged.includes('d') && !charged.includes('e'), 'next violation goes to low-burden gender=m: ' + charged);
});

test('charges from one rule do not feed another rule\'s spread', () => {
  const state = {
    mode: 'doubles', rulesText: 'team: gender.m with gender.f\nvariety: partner',
    players: [
      { id: 'm1', name: 'm1', keys: { gender: 'm' } }, { id: 'm2', name: 'm2', keys: { gender: 'm' } },
      { id: 'f1', name: 'f1', keys: { gender: 'f' } }, { id: 'f2', name: 'f2', keys: { gender: 'f' } },
    ],
    rounds: [],
  };
  // Same pairing twice: gender is always valid, variety breaks on the second round.
  const round = { matches: [{ a: ['m1', 'f1'], b: ['m2', 'f2'] }], bench: [] };
  const { rules } = parseRules(state.rulesText);
  const derived = deriveHistory({ ...state, rounds: [round, round] }, [round, round], rules);
  assert.deepEqual(Object.fromEntries(derived.histCharges[0]), {}, 'gender rule never broke');
  assert.deepEqual(Object.fromEntries(derived.histCharges[1]), { m1: 1, m2: 1, f1: 1, f2: 1 });
  const res = evaluateRules(rules, round.matches, {
    activeIds: ['m1', 'm2', 'f1', 'f2'], getAttr: attrGetter(state),
    history: derived.history, histCharges: derived.histCharges,
  });
  assert.deepEqual(res.blocks[0], [0, 0, 0, 0, 0], 'gender rule sees none of the repeat charges');
  assert.deepEqual(res.blocks[1], [4, 3, 3, 3, 3], 'repeat rule spreads its own charges over time');
});

test('derived charges and violations use the tournament rules and player attributes', () => {
  const state = {
    mode: 'doubles', courts: 1, rulesText: 'team: role.a not with role.a',
    players: [
      { id: 'p1', name: 'p1', keys: { role: 'a' } }, { id: 'p2', name: 'p2', keys: { role: 'a' } },
      { id: 'p3', name: 'p3', keys: {} }, { id: 'p4', name: 'p4', keys: {} },
    ],
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }],
  };
  const round = state.rounds[0];
  assert.deepEqual(roundViolations(round, state, []), [{ rule: 'team: role.a not with role.a', count: 1 }]);
  assert.deepEqual(roundCharges(round, state, []), { p1: 1, p2: 1 });
});

test('derived violations and charges follow deletion of an earlier round', () => {
  const rulesText = 'variety: partner';
  const state = {
    mode: 'doubles', courts: 1, rulesText,
    players: [
      { id: 'a1', name: 'a1', keys: {} }, { id: 'a2', name: 'a2', keys: {} },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
    ],
    rounds: [
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'], sa: 5, sb: 3 }], bench: [] },
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }], bench: [] },
    ],
  };
  assert.equal(roundViolations(state.rounds[1], state, state.rounds.slice(0, 1)).length, 1);
  assert.deepEqual(roundCharges(state.rounds[1], state, state.rounds.slice(0, 1)), { a1: 1, a2: 1, b1: 1, b2: 1 });
  const after = { ...state, rounds: state.rounds.slice(1) };
  assert.deepEqual(roundViolations(after.rounds[0], after, []), []);
  assert.deepEqual(roundCharges(after.rounds[0], after, []), {});
});

test('every rule kind parses, validates, evaluates and describes through the shared table', () => {
  const samples = {
    same: 'team: same gender',
    different: 'team: different gender',
    with: 'team: gender.m with gender.f',
    against: 'match: gender.m against gender.f',
    teams: 'balance: teams',
    matches: 'balance: matches',
    partners: 'balance: partners',
    time: 'fair: time',
    partner: 'variety: partner',
    opponent: 'variety: opponent',
  };
  assert.deepEqual(Object.keys(samples).sort(), Object.keys(RULE_KINDS).sort(), 'add a sample for every rule kind');
  const state = {
    mode: 'doubles', rulesText: '', courts: 1, rounds: [],
    players: players(4, [{ gender: 'm' }, { gender: 'f' }, { gender: 'm' }, { gender: 'f' }]),
  };
  // A round that breaks same/different/with/against and repeats the prior pairing.
  const match = { a: ['p1', 'p3'], b: ['p2', 'p4'] };
  const history = pairHistory([{ matches: [match], bench: [] }]);
  for (const [kind, line] of Object.entries(samples)) {
    const def = RULE_KINDS[kind];
    assert.ok(def.validate === undefined || typeof def.validate === 'function', `${kind}.validate`);
    assert.equal(typeof def.evaluate, 'function', `${kind}.evaluate`);
    assert.equal(!!def.objective, ['teams', 'matches', 'partners', 'time'].includes(kind), `${kind}.objective`);
    const { rules, errors } = parseRules(line);
    assert.deepEqual(errors, [], line);
    assert.equal(rules[0].kind, kind, line);
    assert.doesNotThrow(() => validateRules({ ...state, rulesText: line }, rules));
    const res = evaluateRules(rules, [match], { getAttr: attrGetter(state), history, activeIds: ['p1', 'p2', 'p3', 'p4'] }, { marks: true });
    assert.ok(Array.isArray(res.blocks), `${kind} cost block`);
    // Every kind that reports a violation on this round must word it in plain English.
    const marks = res.marks[0];
    for (const where of ['match', 'a', 'b']) {
      for (const entry of marks[where]) {
        assert.ok(typeof entry.text === 'string' && entry.text.length > 0, `${kind} violation wording: ${entry.text}`);
        assert.ok(entry.rule && entry.count > 0, `${kind} violation record`);
      }
    }
  }
});
