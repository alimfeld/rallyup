import { expect, test } from 'vitest';
import type { ParsedEntry, Round, State } from '../src/types.ts';
import { validateRules } from '../src/rules.ts';

import { generateRound } from '../src/schedule.ts';

import { roundSummary } from '../src/derive.ts';
import { parseState } from '../src/storage.ts';
import { footerState, parseEntryLine, parseEntryLines, playersText, slotActionLabel, clampCourts, playSummary, sortPlayers, emptyState, addPlayers, updatePlayer, playerEditError, removePlayer, clearPlayers, togglePaused, pauseAll, setMode, setScore, deleteRound, rulesInput, defaultsRules, maxUnits, entriesError } from '../src/model.ts';
import { fmtPct, fmtDiff } from '../src/standings.ts';
import { entry, players, seeded, withRules } from './helpers.ts';

test('entry lines: trailing key=value, opaque labels, validation', () => {
  expect(parseEntryLine('  Alice   gender=f club=1 ')).toEqual({ name: 'Alice', keys: { gender: 'f', club: '1' } });
  expect(parseEntryLine('Alice & Bob club=MIXED_1')).toEqual({ name: 'Alice & Bob', keys: { club: 'mixed_1' } });
  expect(parseEntryLine('Smith / Jones')).toEqual({ name: 'Smith / Jones', keys: {} });
  expect(parseEntryLine('Bob #1')).toEqual({ name: 'Bob #1', keys: {} });
  expect(parseEntryLine('Alice gender=f gender=m').error).toBeTruthy();
  expect(parseEntryLine('Alice gender=f GENDER=F').error).toBeTruthy();
  expect(parseEntryLine('').error).toBeTruthy();
  expect(parseEntryLine('gender=f').error).toBeTruthy();
  expect(parseEntryLine('Alice bad=!').error).toBeTruthy();
  expect(parseEntryLine('Alice =f').error).toBeTruthy();
  expect(parseEntryLine('Alice gender=').error).toBeTruthy();
  expect(parseEntryLine('Alice gender=f Bob').error).toBeTruthy();
});

test('multi-line entry paste', () => {
  const { entries, errors } = parseEntryLines('Alice gender=f\n\nBob gender=m\r\nCarol gender=!');
  expect(entries).toEqual([
    { name: 'Alice', keys: { gender: 'f' } },
    { name: 'Bob', keys: { gender: 'm' } },
  ]);
  expect(errors).toEqual(['Line 4: Invalid attribute gender=!']);
  expect(parseEntryLines('Alice\r\nBob')).toEqual({
    entries: [{ name: 'Alice', keys: {} }, { name: 'Bob', keys: {} }],
    errors: [],
  });
  const list: ParsedEntry[] = [{ name: 'Alice', keys: { gender: 'f' } }, { name: 'Smith / Jones', keys: {} }];
  expect(parseEntryLines(playersText(list)).entries).toEqual(list);
});

test('courts are always integers', () => {
  expect(clampCourts(2.5)).toBe(3);
  expect(clampCourts('2.4')).toBe(2);
  expect(clampCourts('abc')).toBe(2);
  expect(clampCourts('', 1)).toBe(1);
  expect(clampCourts(0)).toBe(1);
  expect(clampCourts('0')).toBe(1);
  expect(clampCourts(99)).toBe(10);
  expect(parseState(JSON.stringify({ mode: 'fixed' as const, courts: 0, players: [] })).state.courts).toBe(1);
  expect(parseState(JSON.stringify({ mode: 'fixed' as const, courts: 2.5, players: [] })).state.courts).toBe(3);
  const state = { mode: 'fixed' as const, courts: 2.5, players: players(16), rulesText: '', rounds: [] as Round[] };
  const r = generateRound(state, seeded(1))!;
  expect(r.matches.length).toBe(2);
});

test('footerState: rule errors, score gating only with objectives, player minimums', () => {
  const ps = players(4);
  const base = { mode: 'doubles' as const, courts: 1, players: ps, rulesText: '', rounds: [] as Round[] };
  expect(footerState(base)).toEqual({ label: 'Start tournament', disabled: false, hint: null });
  expect(footerState(withRules(base, 'balance!: teams'))).toEqual({ label: 'Start tournament', disabled: true, hint: 'Fix rules or players to continue.' });
  expect(footerState(withRules(base, 'wat'))).toEqual({ label: 'Start tournament', disabled: true, hint: 'Fix rules or players to continue.' });
  expect(footerState({ ...base, players: ps.slice(0, 2) })).toEqual({ label: 'Start tournament', disabled: true, hint: 'Need at least 4 players (not paused).' });

  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [], charges: {}, violations: [] };
  const noObj = { ...base, rulesText: 'team!: gender.m with gender.f', rounds: [round] };
  expect(validateRules({ ...base, players: [], rulesText: 'team!: gender.m with gender.f' }).errors.length).toBe(0);
  expect(footerState(noObj)).toEqual({ label: 'Generate next round', disabled: false, hint: null });
  const withObj = { ...base, rulesText: 'team!: gender.m with gender.f\nbalance: matches', rounds: [round] };
  expect(footerState(withObj)).toEqual({ label: 'Generate next round', disabled: true, hint: 'Enter all scores (0/1) to continue.' });
  const done = { matches: [{ ...round.matches[0], sa: 11, sb: 5 }], bench: [], charges: {}, violations: [] };
  expect(footerState({ ...withObj, rounds: [done] })).toEqual({ label: 'Generate next round', disabled: false, hint: null });
  expect(footerState({ ...base, rounds: [round] })).toEqual({ label: 'Generate next round', disabled: false, hint: null });
  expect(footerState({ mode: 'fixed' as const, courts: 1, players: ps.slice(0, 1), rulesText: '', rounds: [] as Round[] }).hint).toBe('Need at least 2 sides (not paused).');
  expect(footerState({ ...base, players: ps.slice(0, 2), rounds: [round] }).hint).toBe('Need at least 4 players (not paused).');
});

test('screen sublines', () => {
  const base = { mode: 'doubles' as const, courts: 2, players: players(4), rulesText: '', rounds: [] as Round[] };
  expect(playSummary(base)).toBe('Doubles · 2 courts · 4 players');
  const fixedTwo = players(2).map(p => ({ ...p, paused: p.id === 'p1' }));
  expect(playSummary({ ...base, mode: 'fixed' as const, courts: 1, players: fixedTwo })).toBe('Fixed sides · 1 court · 1/2 sides');
});

test('player pills sort case-insensitively with numeric names', () => {
  const names = ['bob', 'Alice', 'p10', 'P2'];
  expect(sortPlayers(names.map((name, i) => ({ id: 'p' + i, name }))).map(p => p.name)).toEqual(['Alice', 'bob', 'P2', 'p10']);
});

test('state transitions are pure and reject invalid changes', () => {
  const s = emptyState();
  expect(addPlayers(s, [{ name: 'Alice', keys: {} }, { name: 'alice', keys: {} }])!).toBe(null);
  expect(addPlayers(s, [])!).toBe(null);
  expect(s.players.length).toBe(0);
  const two = addPlayers(s, [{ name: 'Alice', keys: {} }, { name: 'Bob', keys: {} }])!;
  expect(two.players.map(p => p.name)).toEqual(['Alice', 'Bob']);
  expect(s.players.length, 'previous state is untouched').toBe(0);
  const bob = two.players.find(p => p.name === 'Bob')!;
  expect(updatePlayer(two, bob.id, { name: 'Alice', keys: {} })!).toBe(null);
  const renamed = updatePlayer(two, bob.id, { name: 'Bobby', keys: { club: '1' } })!;
  expect(renamed.players[1]).toEqual({ id: bob.id, name: 'Bobby', keys: { club: '1' }, paused: false });
  expect(two.players[1].name).toBe('Bob');
  const paused = togglePaused(renamed, bob.id)!;
  expect(paused.players[1].paused).toBe(true);
  expect(pauseAll(renamed)!.players.every(p => p.paused), 'any active → pause all').toBe(true);
  expect(pauseAll(paused)!.players.every(p => p.paused), 'mixed → pause all').toBe(true);
  expect(pauseAll(pauseAll(paused)!)!.players.some(p => p.paused), 'all paused → resume all').toBe(false);
  expect(pauseAll(emptyState())!).toBe(null);
  const one = removePlayer(paused, bob.id)!;
  expect(one.players.map(p => p.name)).toEqual(['Alice']);

  let st = addPlayers(emptyState(), [0, 1, 2, 3].map(i => ({ name: 'P' + i, keys: {} })))!;
  st = setMode(st, 'fixed')!;
  expect(st.mode).toBe('fixed');
  expect(!st.rulesText.includes('variety: partner'), 'mode switch swaps default rules before start').toBeTruthy();
  expect(setMode(st, 'fixed')!).toBe(null);
  st = { ...st, rounds: [{ matches: [{ a: ['p1'], b: ['p2'] }], bench: [] }] };
  const scoredA = setScore(st, 0, 0, 'a', '11')!;
  expect(scoredA.rounds[0].matches[0].sa).toBe(11);
  expect(st.rounds[0].matches[0].sa, 'previous state is untouched').toBe(undefined);
  expect(setScore(scoredA, 0, 0, 'a', '11')!, 'unchanged score is a no-op').toBe(null);
  const scoredB = setScore(scoredA, 0, 0, 'b', '-3')!;
  expect(scoredB.rounds[0].matches[0].sb).toBe(0);
  const cleared = setScore(scoredB, 0, 0, 'b', '')!;
  expect(!('sb' in cleared.rounds[0].matches[0])).toBeTruthy();
  expect(deleteRound(st, 0)!.rounds.length).toBe(0);
  expect(deleteRound(emptyState(), 0)!).toBe(null);
  // earlier rounds are frozen once a later round exists
  expect(deleteRound({ ...st, rounds: [...st.rounds, ...st.rounds] }, 0)!).toBe(null);
  // frozen after start
  expect(setMode(st, 'doubles')!).toBe(null);
  expect(rulesInput(st, 'fair: time')!).toBe(null);
  expect(defaultsRules(st)!).toBe(null);
  expect(clearPlayers(st)!).toBe(null);
  expect(defaultsRules(emptyState())!, 'defaults are already in place').toBe(null);
});

test('roster is capped at twice max-court capacity: 80 Doubles players / 40 Fixed sides', () => {
  expect(maxUnits(emptyState())).toBe(80);
  const fixed = { ...emptyState(), mode: 'fixed' as const };
  expect(maxUnits(fixed)).toBe(40);
  const cases: [State, number, string][] = [[emptyState(), 80, 'players'], [{ ...emptyState(), mode: 'fixed' }, 40, 'sides']];
  for (const [base, cap, noun] of cases) {
    const full = { ...base, players: players(cap) };
    expect(entriesError(full, [entry('Extra')])).toBe(`At most ${cap} ${noun} allowed`);
    expect(addPlayers(full, [entry('Extra')])!).toBe(null);
    const last = full.players[cap - 1];
    expect(entriesError(full, [entry('Renamed')], last.id)).toBe('');
    expect(updatePlayer(full, last.id, entry('Renamed'))!).toBeTruthy();
    const almost = { ...base, players: players(cap - 1) };
    expect(entriesError(almost, [entry('A'), entry('B')])).toMatch(/At most/);
    expect(addPlayers(almost, [entry('Last')])!).toBeTruthy();
  }
});

test('played players can be renamed but not re-tagged', () => {
  let s = addPlayers(emptyState(), [{ name: 'Alice', keys: { club: '1' } }, { name: 'Bob', keys: { club: '2' } }])!;
  s = { ...s, rounds: [{ matches: [{ a: ['p1'], b: ['p2'] }], bench: [] }] };
  expect(playerEditError(s, 'p1', { name: 'Alice B', keys: { club: '1' } })).toBe('');
  const renamed = updatePlayer(s, 'p1', { name: 'Alice B', keys: { club: '1' } })!;
  expect(renamed.players[0].name).toBe('Alice B');
  expect(s.players[0].name, 'previous state is untouched').toBe('Alice');
  expect(playerEditError(s, 'p1', { name: 'Alice B', keys: { club: '2' } })).toMatch(/Attributes are fixed/);
  expect(updatePlayer(s, 'p1', { name: 'Alice B', keys: { club: '2' } })!).toBe(null);
});

test('display helpers: slot labels, pct/diff, round summary', () => {
  expect(slotActionLabel(true, false, 'Alice')).toBe('Select Alice');
  expect(slotActionLabel(true, true, 'Alice')).toBe('Deselect Alice');
  expect(slotActionLabel(false, false, 'Alice')).toBe('Alice');
  expect(fmtPct(0.625)).toBe('62.5%');
  expect(fmtDiff(4)).toBe('+4');
  expect(fmtDiff(0)).toBe('0');
  const st = {
    ...emptyState(),
    players: [{ id: 'p1', name: 'Alice', keys: {}, paused: false }],
    rounds: [{ matches: [{ a: ['p1'], b: ['p2'], sa: 3, sb: 1 }, { a: ['p3'], b: ['p4'] }], bench: [] }],
  };
  expect(roundSummary(st, 0)).toBe('1/2 scored');
});
