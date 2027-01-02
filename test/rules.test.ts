import { expect, test } from 'vitest';
import type { Player, Round, RuleKind } from '../src/types.ts';
import { parseRules, validateRules, needsScores, ruleHelp, ruleHelpPage, ruleText, RULE_KINDS, evaluateRules } from '../src/rules.ts';
import { defaultRules } from '../src/modes.ts';
import { generateRound } from '../src/schedule.ts';

import { roundCharges, roundViolations, roundViolationMarks, roundViolationMarksAll, pairHistory, attrGetter, deriveHistory } from '../src/derive.ts';

import { players, seeded, pairKey } from './helpers.ts';

test('rules render as human-readable text', () => {
  const { rules } = parseRules([
    'team!: gender.m with gender.f',
    'match: club.1 not against club.2',
    'team: same role',
    'match: different club',
    'fair: time',
  ].join('\n'));
  expect(rules.map(ruleText)).toEqual([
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
  expect(parsed.errors).toEqual([]);
  expect(parsed.rules.map(r => [r.kind, r.hard])).toEqual([
    ['with', true], ['against', false], ['with', false], ['same', false], ['different', false],
    ['time', false], ['teams', false],
    ['partner', false], ['opponent', false], ['matches', false],
    ['partners', false],
  ]);
  expect(parsed.rules[2].neg).toBe(true);
  expect(parsed.rules[0].a).toEqual({ key: 'gender', value: 'm' });
  expect(parsed.rules[0].label).toBe('team!: gender.m with gender.f');
  expect(parsed.rules[3].label).toBe('team: same gender');
  expect(parsed.rules[4].category).toBe('match');
  expect(defaultRules('doubles')).toBe('fair: time\nvariety: partner\nvariety: opponent');
  expect(defaultRules('fixed')).toBe('fair: time\nvariety: opponent');
  expect(parseRules(defaultRules()).errors).toEqual([]);

  const bad = parseRules('fair!: bench\nbalance!: teams\ntypeam!: a.b with c.d\nmatch: club.1\npower: a.b with c.d\nteam: same bad!\nteam: club.1 against club.2\nfair: same gender\nteam: gender.m with');
  expect(bad.rules.length).toBe(0);
  expect(bad.errors.map(e => e.message)).toEqual([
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
    mode: 'fixed' as const, players: [{ id: 'p1', name: 'A', keys: { gender: 'm' } }],
    rulesText: 'team!: gender.m with gender.f\nbalance: teams\nvariety: partner\nbalance: partners\nvariety: opponent\nmatch: club.1 against club.2',
  };
  const check = validateRules(fixed);
  expect(check.errors.map(e => e.message)).toEqual([
    'Rule requires Doubles',
    'Rule requires Doubles',
    'Rule requires Doubles',
    'Rule requires Doubles',
  ]);
  expect(validateRules({ mode: 'fixed' as const, players: fixed.players, rulesText: defaultRules('fixed') }).errors).toEqual([]);
  expect(check.warnings.map(w => w.message)).toEqual(['No active side has gender.f', 'No active side has club.1', 'No active side has club.2']);
  const pausedFixed = fixed.players.map(p => ({ ...p, paused: true }));
  expect(validateRules({ mode: 'doubles' as const, players: pausedFixed, rulesText: 'team: gender.m with gender.f' }).warnings.length).toBe(2);
  const relCheck = validateRules({
    mode: 'doubles' as const, rulesText: 'team: different gender',
    players: [
      { id: 'p1', name: 'Alice', keys: { gender: 'f' } },
      { id: 'p2', name: 'Bob', keys: {} },
    ] as Player[],
  });
  expect(relCheck.errors).toEqual([{ line: 1, message: '1 active player has no gender: Bob' }]);
  expect(relCheck.warnings).toEqual([]);
});

test('rule help is generated from the rule type table', () => {
  const doubles = ruleHelp('doubles');
  expect(doubles.map(s => s.category)).toEqual(['team', 'match', 'balance', 'fair', 'variety']);
  const fixed = ruleHelp('fixed');
  expect(fixed.map(s => s.category)).toEqual(['match', 'balance', 'fair', 'variety']);
  expect(doubles.some(s => s.category === 'team')).toBeTruthy();
  for (const section of [...doubles, ...fixed]) {
    expect(section.title, 'each section has a title').toBeTruthy();
    for (const item of section.items) {
      expect(item.syntax.length && item.help.length, 'each help row has syntax and text').toBeTruthy();
    }
  }
  const fixedPage = ruleHelpPage('fixed');
  expect(fixedPage.attributes).toMatch(/^Sides/);
  expect(fixedPage.requirement).toMatch(/every active side/);
  expect(fixedPage.examples.map(e => e[2])).toEqual(['match!: different club']);
});

test('needsScores is true only for balance objectives', () => {
  const base = { mode: 'doubles' as const, players: [] };
  expect(needsScores({ ...base, rulesText: 'team!: gender.m with gender.f' })).toBe(false);
  expect(needsScores({ ...base, rulesText: 'balance: matches' })).toBe(true);
  expect(needsScores({ ...base, rulesText: 'balance: teams' })).toBe(true);
  expect(needsScores({ ...base, rulesText: 'balance: partners' })).toBe(true);
});

test('default rules report violations uniformly when unavoidable', () => {
  const state = { mode: 'doubles' as const, courts: 1, players: players(4), rulesText: defaultRules('doubles'), rounds: [] as Round[] };
  for (let i = 0; i < 4; i++) state.rounds.push(generateRound(state, seeded(i + 1))!);
  expect(roundViolations(state.rounds[3], state, state.rounds.slice(0, 3)).some(v => v.rule === 'variety: partner')).toBeTruthy();
  const fine = { mode: 'doubles' as const, courts: 2, players: players(10), rulesText: defaultRules('doubles'), rounds: [] as Round[] };
  for (let i = 0; i < 3; i++) fine.rounds.push(generateRound(fine, seeded(i + 1))!);
  for (let i = 0; i < 3; i++) expect(roundViolations(fine.rounds[i], fine, fine.rounds.slice(0, i))).toEqual([]);
});

test('roundViolationMarks puts against breaks on the match and with breaks on the side', () => {
  const state = {
    mode: 'doubles' as const,
    rulesText: 'match: club.1 against club.2\nteam: gender.m with gender.f\nmatch!: role.a not against role.b',
    players: [
      { id: 'c1', name: 'c1', keys: { club: '1' } }, { id: 'c2', name: 'c2', keys: { club: '2' } },
      { id: 'n1', name: 'n1', keys: {} }, { id: 'n2', name: 'n2', keys: {} },
      { id: 'n3', name: 'n3', keys: {} }, { id: 'n4', name: 'n4', keys: {} },
      { id: 'm', name: 'm', keys: { gender: 'm' } }, { id: 'f', name: 'f', keys: { gender: 'f' } },
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'b1', name: 'b1', keys: { role: 'b' } },
    ] as Player[],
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
  expect(marks[0].match.map(e => e.rule.label)).toEqual(['match: club.1 against club.2']);
  expect(marks[0].a).toEqual([]);
  expect(marks[0].b.map(e => e.rule.label)).toEqual(['team: gender.m with gender.f']);
  expect(marks[1].match.map(e => [e.rule.label, !!e.rule.hard])).toEqual([['match: club.1 against club.2', false]]);
  expect(marks[1].a).toEqual([]);
  expect(marks[1].b).toEqual([]);
  expect(marks[2].match.map(e => [e.rule.label, e.rule.hard])).toEqual([['match!: role.a not against role.b', true]]);
});

test('roundViolationMarks marks repeat rules with counts', () => {
  const state = {
    mode: 'doubles' as const, rulesText: defaultRules('doubles'),
    players: players(4),
  };
  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] };
  const prior = [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }];
  const marks = roundViolationMarks(round, state, prior);
  expect(marks[0].a[0].rule.kind).toBe('partner');
  expect(marks[0].a[0].count).toBe(1);
  expect(marks[0].b[0].rule.kind).toBe('partner');
  expect(marks[0].match.map(e => e.rule.kind)).toEqual(['opponent', 'opponent', 'opponent', 'opponent']);
  expect(marks[0].match.map(e => e.count)).toEqual([1, 1, 1, 1]);
  expect(marks[0].match.map(e => e.text)).toEqual(['p1 and p3 have met before', 'p1 and p4 have met before', 'p2 and p3 have met before', 'p2 and p4 have met before']);
  expect(marks[0].a[0].text).toBe('p1 & p2 have partnered before');
  const all = roundViolationMarksAll([prior[0], round], state);
  expect(all[1]).toEqual(marks);
  expect(all[0]).toEqual([{ match: [], a: [], b: [] }]);
});

test('soft violations are reported and charged; hard rules never break', () => {
  const ps = players(4, [{ gender: 'm' }, { gender: 'm' }, { gender: 'm' }, { gender: 'f' }]);
  const state = { mode: 'doubles' as const, courts: 1, players: ps, rulesText: 'team: gender.m with gender.f', rounds: [] as Round[] };
  const r = generateRound(state, seeded(1))!;
  expect(roundViolations(r, state, [])).toEqual([{ rule: 'team: gender.m with gender.f', count: 1 }]);
  const charged = Object.keys(roundCharges(r, state, [])).sort();
  expect(charged.length).toBe(2);
  for (const id of charged) expect(ps.find(p => p.id === id)!.keys.gender).toBe('m');
});

test('symmetric against + not against; hard constraints can reduce match count', () => {
  const sides = [
    ...Array.from({ length: 3 }, (_, i) => ({ id: 'a' + i, name: 'a' + i, keys: { club: '1' } })),
    { id: 'b0', name: 'b0', keys: { club: '2' } },
  ];
  const state = { mode: 'fixed' as const, courts: 2, players: sides, rulesText: 'match!: club.1 against club.2', rounds: [] as Round[] };
  const r = generateRound(state, seeded(2))!;
  expect(r.matches.length).toBe(1);
  expect(r.bench.length).toBe(2);
  const p = (id: string) => sides.find(x => x.id === id)!;
  expect(p(r.matches[0].a[0]).keys.club).not.toBe(p(r.matches[0].b[0]).keys.club);

  const twoEach = [
    { id: 'a1', name: 'a1', keys: { club: '1' } }, { id: 'a2', name: 'a2', keys: { club: '1' } },
    { id: 'b1', name: 'b1', keys: { club: '2' } }, { id: 'b2', name: 'b2', keys: { club: '2' } },
  ];
  const notCross = { mode: 'fixed' as const, courts: 2, players: twoEach, rulesText: 'match!: club.1 not against club.2', rounds: [] as Round[] };
  const cross = { ...notCross, rulesText: 'match!: club.1 against club.2' };
  const r1 = generateRound(notCross, seeded(3))!;
  for (const m of r1.matches) {
    expect(twoEach.find(p => p.id === m.a[0])!.keys.club).toBe(twoEach.find(p => p.id === m.b[0])!.keys.club);
  }
  const r2 = generateRound(cross, seeded(3))!;
  expect(r2.matches.length).toBe(2);
  for (const m of r2.matches) {
    expect(twoEach.find(p => p.id === m.a[0])!.keys.club).not.toBe(twoEach.find(p => p.id === m.b[0])!.keys.club);
  }

  // Same-value negative with: no two gender=m partners.
  const same = players(4, [{ gender: 'm' }, { gender: 'm' }, { gender: 'x' }, { gender: 'y' }]);
  const sameState = { mode: 'doubles' as const, courts: 1, players: same, rulesText: 'team!: gender.m not with gender.m', rounds: [] as Round[] };
  const r3 = generateRound(sameState, seeded(5))!;
  for (const m of r3.matches) for (const t of [m.a, m.b]) {
    expect(!t.every(id => same.find(p => p.id === id)!.keys.gender === 'm')).toBeTruthy();
  }
});

test('relative team rules: same/different and missing key', () => {
  const ps = players(4, [{ gender: 'f' }, { gender: 'f' }, { gender: 'm' }, { gender: 'm' }]);
  const diff = { mode: 'doubles' as const, courts: 2, players: ps, rulesText: 'team!: different gender', rounds: [] as Round[] };
  const r = generateRound(diff, seeded(1))!;
  expect(r.matches.length).toBe(1);
  for (const m of r.matches) for (const t of [m.a, m.b]) {
    expect(ps.find(p => p.id === t[0])!.keys.gender).not.toBe(ps.find(p => p.id === t[1])!.keys.gender);
  }
  const rs = generateRound({ ...diff, rulesText: 'team: same gender' }, seeded(1))!;
  for (const m of rs.matches) for (const t of [m.a, m.b]) {
    expect(ps.find(p => p.id === t[0])!.keys.gender).toBe(ps.find(p => p.id === t[1])!.keys.gender);
  }

  const state = {
    mode: 'doubles' as const, rulesText: 'team: different gender',
    players: [
      { id: 'p1', name: 'p1', keys: { gender: 'f' } }, { id: 'p2', name: 'p2', keys: {} },
      { id: 'p3', name: 'p3', keys: { gender: 'm' } }, { id: 'p4', name: 'p4', keys: { gender: 'f' } },
    ] as Player[],
  };
  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] };
  const marks = roundViolationMarks(round, state);
  expect(marks[0].a.length).toBe(1);
  expect(marks[0].a[0].text).toBe('p1 & p2: p2 has no gender');
  expect(marks[0].b).toEqual([]);
});

test('missing required key blocks round generation until fixed in players or rules', () => {
  const ps = players(4, [{ gender: 'f' }, { gender: 'm' }, { gender: 'f' }, { gender: 'm' }]);
  const st = { mode: 'doubles' as const, courts: 1, players: ps, rulesText: 'team: different gender\nfair: time', rounds: [] as Round[] };
  for (let i = 0; i < 6; i++) st.rounds.push(generateRound(st, seeded(i + 1))!);
  st.players.push({ id: 'p5', name: 'E', keys: {} });
  expect(generateRound(st, seeded(20))!).toBe(null);
  expect(validateRules(st).errors).toEqual([{ line: 1, message: '1 active player has no gender: E' }]);
  st.players[4].keys = { gender: 'f' };
  expect(generateRound(st, seeded(20))!, 'labelling the player unblocks generation').toBeTruthy();
  st.players[4].keys = {};
  st.players[4].paused = true;
  expect(generateRound(st, seeded(20))!, 'pausing the player unblocks generation').toBeTruthy();
  st.players[4].paused = false;
  st.rulesText = 'fair: time';
  expect(generateRound(st, seeded(20))!, 'removing the rule unblocks generation').toBeTruthy();
});

test('relative match rules compare every opposing pair', () => {
  const side = (id: string, club: string): Player => ({ id, name: id, keys: { club } });
  const fixed = { mode: 'fixed' as const, courts: 1, players: [side('a', '1'), side('b', '2')], rulesText: 'match: different club', rounds: [] as Round[] };
  const r = generateRound(fixed, seeded(1))!;
  expect(roundViolations(r, fixed, [])).toEqual([]);
  const sameClub = { ...fixed, rulesText: 'match: same club' };
  expect(roundViolations(generateRound(sameClub, seeded(1))!, sameClub, []).length).toBe(1);

  const ps = [
    { id: 'p1', name: 'p1', keys: { club: '1' } }, { id: 'p2', name: 'p2', keys: { club: '1' } },
    { id: 'p3', name: 'p3', keys: { club: '1' } }, { id: 'p4', name: 'p4', keys: { club: '2' } },
  ];
  const rot = { mode: 'doubles' as const, courts: 1, players: ps, rulesText: 'match: same club', rounds: [] as Round[] };
  expect(roundViolations(generateRound(rot, seeded(1))!, rot, []).length).toBe(1);
  const allSame = { ...rot, players: ps.map(p => ({ ...p, keys: { club: '1' } })) };
  expect(roundViolations(generateRound(allSame, seeded(1))!, allSame, []).length).toBe(0);
  const diff = {
    mode: 'doubles' as const, courts: 1, rulesText: 'match!: different club', rounds: [] as Round[],
    players: [
      { id: 'p1', name: 'p1', keys: { club: '1' } }, { id: 'p2', name: 'p2', keys: { club: '1' } },
      { id: 'p3', name: 'p3', keys: { club: '2' } }, { id: 'p4', name: 'p4', keys: { club: '2' } },
    ] as Player[],
  };
  const rd = generateRound(diff, seeded(1))!;
  expect(roundViolations(rd, diff, [])).toEqual([]);
  for (const m of rd.matches) {
    expect(diff.players.find(p => p.id === m.a[0])!.keys.club).not.toBe(diff.players.find(p => p.id === m.b[0])!.keys.club);
  }

  const missing = {
    mode: 'doubles' as const, rulesText: 'match: different club',
    players: [
      { id: 'p1', name: 'p1', keys: { club: '1' } }, { id: 'p2', name: 'p2', keys: {} },
      { id: 'p3', name: 'p3', keys: { club: '2' } }, { id: 'p4', name: 'p4', keys: { club: '1' } },
    ] as Player[],
  };
  const marks = roundViolationMarks({ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }, missing);
  expect(marks[0].match.length).toBe(1);
  expect(marks[0].match[0].text).toBe('p1 & p2 vs p3 & p4: p2 has no club');
});

test('balance teams checks Doubles only; pairs strong with weak', () => {
  const ps = players(4);
  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 5 }], bench: [] };
  const state = { mode: 'doubles' as const, courts: 1, players: ps, rulesText: 'balance: teams', rounds: [round] };
  const r = generateRound(state, seeded(1))!;
  expect(r.matches.length).toBe(1);
  for (const team of [r.matches[0].a, r.matches[0].b]) {
    const winners = team.filter(id => id === 'p1' || id === 'p2').length;
    expect(winners, 'balanced teams pair one winner with one loser').toBe(1);
  }
  const fixed = { mode: 'fixed' as const, players: ps, rulesText: 'balance: teams' };
  expect(validateRules(fixed).errors.length === 1).toBeTruthy();
});

test('balance partners pairs similar-strength players', () => {
  const ps = players(4);
  const rounds = [
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 0 }], bench: [], charges: {}, violations: [] },
    { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p4'], sa: 11, sb: 5 }], bench: [], charges: {}, violations: [] },
  ];
  const state = { mode: 'doubles' as const, courts: 1, players: ps, rulesText: 'balance: partners', rounds };
  const r = generateRound(state, seeded(1))!;
  const teams = [r.matches[0].a.slice().sort(), r.matches[0].b.slice().sort()].map(t => t.join(',')).sort();
  expect(teams).toEqual(['p1,p2', 'p3,p4']);
  expect(validateRules({ mode: 'fixed' as const, players: ps, rulesText: 'balance: partners' }).errors.length).toBe(1);
});

test('balance matches picks closest opponents after fairness', () => {
  const ps = players(4);
  const rounds = [
    { matches: [{ a: ['p1'], b: ['p3'], sa: 5, sb: 1 }], bench: ['p2', 'p4'] },
    { matches: [{ a: ['p2'], b: ['p3'], sa: 5, sb: 4 }], bench: ['p1', 'p4'] },
    { matches: [{ a: ['p1'], b: ['p2'], sa: 5, sb: 3 }], bench: ['p3', 'p4'] },
  ];
  const state = { mode: 'fixed' as const, courts: 1, players: ps, rulesText: defaultRules('fixed') + '\nbalance: matches', rounds };
  const r = generateRound(state, seeded(2))!;
  expect([...r.matches[0].a, ...r.matches[0].b].sort()).toEqual(['p3', 'p4']);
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
    const state = { mode: 'doubles' as const, courts: 2, players: ps, rulesText: defaultRules('doubles') + '\nbalance: teams', rounds: [prev] };
    const r = generateRound(state, seeded(seed))!;
    expect(r.matches.length).toBe(2);
    for (const m of r.matches) for (const team of [m.a, m.b]) {
      expect(!used.has(pairKey(...team)), 'avoidable repeat partner: ' + pairKey(...team)).toBeTruthy();
    }
  }
});

test('rule order is priority; criteria are never mixed units', () => {
  const ps: Player[] = [
    { id: 'p1', name: 'p1', keys: { role: 'a' } },
    { id: 'p2', name: 'p2', keys: {} },
    { id: 'p3', name: 'p3', keys: {} },
    { id: 'p4', name: 'p4', keys: { role: 'a' } },
  ];
  const rounds = [
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 1 }], bench: [], charges: {}, violations: [] },
    { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p4'], sa: 11, sb: 5 }], bench: [], charges: {}, violations: [] },
  ];
  const state = { mode: 'doubles' as const, courts: 1, players: ps, rulesText: 'team: role.a not with role.a\nbalance: matches', rounds };
  for (let seed = 1; seed <= 10; seed++) {
    const r = generateRound(state, seeded(seed))!;
    expect(roundViolations(r, state, state.rounds)).toEqual([]);
    for (const m of r.matches) for (const team of [m.a, m.b]) {
      expect(!(team.includes('p1') && team.includes('p4')), 'pairing balance must not override the tag rule').toBeTruthy();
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
  expect(benchB[0] < benchA[0], 'lower worst missed share wins').toBeTruthy();
  // Equal shares: play whoever has gone longest without a game.
  const tied = {
    activeIds: ['a', 'b'], missed: new Map([['a', 0], ['b', 0]]),
    eligible: new Map([['a', 5], ['b', 5]]), sincePlayed: new Map([['a', 5], ['b', 0]]),
  };
  const restA = evaluateRules(rules, [{ a: ['b'], b: [] }], tied).blocks[0];
  const restB = evaluateRules(rules, [{ a: ['a'], b: [] }], tied).blocks[0];
  expect(restB < restA, 'equal shares break ties toward the longest unplayed').toBeTruthy();
});

test('each rule spreads its own violations across rounds from derived charges', () => {
  const attrs: Record<string, string> = { a: 'm', b: 'm', c: 'm', d: 'm', e: 'm', f: 'f', g: 'f', h: 'f' };
  const ps = Object.entries(attrs).map(([id, t]) => ({ id, name: id, keys: { gender: t } }));
  const rulesText = 'team: gender.m with gender.f';
  const prev = {
    matches: [{ a: ['a', 'f'], b: ['b', 'g'] }, { a: ['c', 'h'], b: ['d', 'e'] }],
    bench: [], rulesText: rulesText,
  };
  const state = { mode: 'doubles' as const, courts: 2, players: ps, rulesText: rulesText, rounds: [prev] };
  expect(Object.keys(roundCharges(prev, state, [])).sort()).toEqual(['d', 'e']);
  const r = generateRound(state, seeded(7))!;
  expect(r.matches.length).toBe(2);
  const charged = Object.keys(roundCharges(r, state, [prev])).sort();
  expect(charged.length).toBe(2);
  expect(charged.every(id => attrs[id] === 'm')).toBeTruthy();
  expect(!charged.includes('d') && !charged.includes('e'), 'next violation goes to low-burden gender=m: ' + charged).toBeTruthy();
});

test('charges from one rule do not feed another rule\'s spread', () => {
  const state = {
    mode: 'doubles' as const, rulesText: 'team: gender.m with gender.f\nvariety: partner',
    players: [
      { id: 'm1', name: 'm1', keys: { gender: 'm' } }, { id: 'm2', name: 'm2', keys: { gender: 'm' } },
      { id: 'f1', name: 'f1', keys: { gender: 'f' } }, { id: 'f2', name: 'f2', keys: { gender: 'f' } },
    ] as Player[],
    rounds: [] as Round[],
  };
  // Same pairing twice: gender is always valid, variety breaks on the second round.
  const round = { matches: [{ a: ['m1', 'f1'], b: ['m2', 'f2'] }], bench: [] };
  const { rules } = parseRules(state.rulesText);
  const derived = deriveHistory({ ...state, rounds: [round, round] }, [round, round], rules);
  expect(Object.fromEntries(derived.histCharges[0]), 'gender rule never broke').toEqual({});
  expect(Object.fromEntries(derived.histCharges[1])).toEqual({ m1: 1, m2: 1, f1: 1, f2: 1 });
  const res = evaluateRules(rules, round.matches, {
    activeIds: ['m1', 'm2', 'f1', 'f2'], getAttr: attrGetter(state),
    history: derived.history, histCharges: derived.histCharges,
  });
  expect(res.blocks[0], 'gender rule sees none of the repeat charges').toEqual([0, 0, 0, 0, 0]);
  expect(res.blocks[1], 'repeat rule spreads its own charges over time').toEqual([4, 3, 3, 3, 3]);
});

test('derived charges and violations use the tournament rules and player attributes', () => {
  const state = {
    mode: 'doubles' as const, courts: 1, rulesText: 'team: role.a not with role.a',
    players: [
      { id: 'p1', name: 'p1', keys: { role: 'a' } }, { id: 'p2', name: 'p2', keys: { role: 'a' } },
      { id: 'p3', name: 'p3', keys: {} }, { id: 'p4', name: 'p4', keys: {} },
    ] as Player[],
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }],
  };
  const round = state.rounds[0];
  expect(roundViolations(round, state, [])).toEqual([{ rule: 'team: role.a not with role.a', count: 1 }]);
  expect(roundCharges(round, state, [])).toEqual({ p1: 1, p2: 1 });
});

test('derived violations and charges follow deletion of an earlier round', () => {
  const rulesText = 'variety: partner';
  const state = {
    mode: 'doubles' as const, courts: 1, rulesText,
    players: [
      { id: 'a1', name: 'a1', keys: {} }, { id: 'a2', name: 'a2', keys: {} },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
    ] as Player[],
    rounds: [
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'], sa: 5, sb: 3 }], bench: [] },
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }], bench: [] },
    ],
  };
  expect(roundViolations(state.rounds[1], state, state.rounds.slice(0, 1)).length).toBe(1);
  expect(roundCharges(state.rounds[1], state, state.rounds.slice(0, 1))).toEqual({ a1: 1, a2: 1, b1: 1, b2: 1 });
  const after = { ...state, rounds: state.rounds.slice(1) };
  expect(roundViolations(after.rounds[0], after, [])).toEqual([]);
  expect(roundCharges(after.rounds[0], after, [])).toEqual({});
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
  expect(Object.keys(samples).sort(), 'add a sample for every rule kind').toEqual(Object.keys(RULE_KINDS).sort());
  const state = {
    mode: 'doubles' as const, rulesText: '', courts: 1, rounds: [] as Round[],
    players: players(4, [{ gender: 'm' }, { gender: 'f' }, { gender: 'm' }, { gender: 'f' }]),
  };
  // A round that breaks same/different/with/against and repeats the prior pairing.
  const match = { a: ['p1', 'p3'], b: ['p2', 'p4'] };
  const history = pairHistory([{ matches: [match], bench: [] }]);
  for (const [kind, line] of Object.entries(samples)) {
    const def = RULE_KINDS[kind as RuleKind];
    expect(def.validate === undefined || typeof def.validate === 'function', `${kind}.validate`).toBeTruthy();
    expect(typeof def.evaluate, `${kind}.evaluate`).toBe('function');
    expect(!!def.objective, `${kind}.objective`).toBe(['teams', 'matches', 'partners', 'time'].includes(kind));
    const { rules, errors } = parseRules(line);
    expect(errors, line).toEqual([]);
    expect(rules[0].kind, line).toBe(kind);
    expect(() => validateRules({ ...state, rulesText: line }, rules)).not.toThrow();
    const res = evaluateRules(rules, [match], { getAttr: attrGetter(state), history, activeIds: ['p1', 'p2', 'p3', 'p4'] }, { marks: true });
    expect(Array.isArray(res.blocks), `${kind} cost block`).toBeTruthy();
    // Every kind that reports a violation on this round must word it in plain English.
    const marks = res.marks![0];
    for (const where of ['match', 'a', 'b'] as const) {
      for (const entry of marks[where]) {
        expect(typeof entry.text === 'string' && entry.text.length > 0, `${kind} violation wording: ${entry.text}`).toBeTruthy();
        expect(entry.rule && entry.count > 0, `${kind} violation record`).toBeTruthy();
      }
    }
  }
});
