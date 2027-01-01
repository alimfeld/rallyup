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
  roundCharges, roundViolations, roundViolationMarks, roundViolationMarksAll, roundSummary,
} from '../src/derive.js';
import {
  parseState, serializeState, importState,
} from '../src/storage.js';
import {
  footerState, modeLabel, parseEntryLine, parseEntryLines, playersText,
  swapSlotEnabled, swapRound, slotActionLabel, scoreFromInput, clampCourts, playSummary, sortPlayers,
  emptyState, addPlayers, updatePlayer, playerEditError, removePlayer, clearPlayers, togglePaused, pauseAll, setMode, setScore,
  deleteRound, rulesInput, defaultsRules, maxUnits, entriesError,
} from '../src/model.js';
import { fmtPct, fmtDiff } from '../src/standings.js';
import {
  ids, players, gamesPlayed, allIds, seeded, pairKey, withRules,
} from './helpers.js';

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

test('courts are always integers', () => {
  assert.equal(clampCourts(2.5), 3);
  assert.equal(clampCourts('2.4'), 2);
  assert.equal(clampCourts('abc'), 2);
  assert.equal(clampCourts('', 1), 1);
  assert.equal(clampCourts(0), 1);
  assert.equal(clampCourts('0'), 1);
  assert.equal(clampCourts(99), 10);
  assert.equal(parseState(JSON.stringify({ mode: 'fixed', courts: 0, players: [] })).state.courts, 1);
  assert.equal(parseState(JSON.stringify({ mode: 'fixed', courts: 2.5, players: [] })).state.courts, 3);
  const state = { mode: 'fixed', courts: 2.5, players: players(16), rulesText: '', rounds: [] };
  const r = generateRound(state, seeded(1));
  assert.equal(r.matches.length, 2);
});

test('footerState: rule errors, score gating only with objectives, player minimums', () => {
  const ps = players(4);
  const base = { mode: 'doubles', courts: 1, players: ps, rulesText: '', rounds: [] };
  assert.deepEqual(footerState(base), { label: 'Start tournament', disabled: false, hint: null });
  assert.deepEqual(footerState(withRules(base, 'balance!: teams')), { label: 'Start tournament', disabled: true, hint: 'Fix rules or players to continue.' });
  assert.deepEqual(footerState(withRules(base, 'wat')), { label: 'Start tournament', disabled: true, hint: 'Fix rules or players to continue.' });
  assert.deepEqual(footerState({ ...base, players: ps.slice(0, 2) }), { label: 'Start tournament', disabled: true, hint: 'Need at least 4 players (not paused).' });

  const round = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [], charges: {}, violations: [] };
  const noObj = { ...base, rulesText: 'team!: gender.m with gender.f', rounds: [round] };
  assert.equal(validateRules({ ...base, players: [], rulesText: 'team!: gender.m with gender.f' }).errors.length, 0);
  assert.deepEqual(footerState(noObj), { label: 'Generate next round', disabled: false, hint: null });
  const withObj = { ...base, rulesText: 'team!: gender.m with gender.f\nbalance: matches', rounds: [round] };
  assert.deepEqual(footerState(withObj), { label: 'Generate next round', disabled: true, hint: 'Enter all scores (0/1) to continue.' });
  const done = { matches: [{ ...round.matches[0], sa: 11, sb: 5 }], bench: [], charges: {}, violations: [] };
  assert.deepEqual(footerState({ ...withObj, rounds: [done] }), { label: 'Generate next round', disabled: false, hint: null });
  assert.deepEqual(footerState({ ...base, rounds: [round] }), { label: 'Generate next round', disabled: false, hint: null });
  assert.equal(footerState({ mode: 'fixed', courts: 1, players: ps.slice(0, 1), rulesText: '', rounds: [] }).hint, 'Need at least 2 sides (not paused).');
  assert.equal(footerState({ ...base, players: ps.slice(0, 2), rounds: [round] }).hint, 'Need at least 4 players (not paused).');
});

test('screen sublines', () => {
  const base = { mode: 'doubles', courts: 2, players: players(4), rulesText: '', rounds: [] };
  assert.equal(playSummary(base), 'Doubles · 2 courts · 4 players');
  const fixedTwo = players(2).map(p => ({ ...p, paused: p.id === 'p1' }));
  assert.equal(playSummary({ ...base, mode: 'fixed', courts: 1, players: fixedTwo }), 'Fixed sides · 1 court · 2 sides · 1 paused');
});

test('player pills sort case-insensitively with numeric names', () => {
  const names = ['bob', 'Alice', 'p10', 'P2'];
  assert.deepEqual(sortPlayers(names.map((name, i) => ({ id: 'p' + i, name }))).map(p => p.name), ['Alice', 'bob', 'P2', 'p10']);
});

test('state transitions are pure and reject invalid changes', () => {
  const s = emptyState();
  assert.equal(addPlayers(s, [{ name: 'Alice', keys: {} }, { name: 'alice', keys: {} }]), null);
  assert.equal(addPlayers(s, []), null);
  assert.equal(s.players.length, 0);
  const two = addPlayers(s, [{ name: 'Alice', keys: {} }, { name: 'Bob', keys: {} }]);
  assert.deepEqual(two.players.map(p => p.name), ['Alice', 'Bob']);
  assert.equal(s.players.length, 0, 'previous state is untouched');
  const bob = two.players.find(p => p.name === 'Bob');
  assert.equal(updatePlayer(two, bob.id, { name: 'Alice', keys: {} }), null);
  const renamed = updatePlayer(two, bob.id, { name: 'Bobby', keys: { club: '1' } });
  assert.deepEqual(renamed.players[1], { id: bob.id, name: 'Bobby', keys: { club: '1' }, paused: false });
  assert.equal(two.players[1].name, 'Bob');
  const paused = togglePaused(renamed, bob.id);
  assert.equal(paused.players[1].paused, true);
  assert.equal(pauseAll(renamed).players.every(p => p.paused), true, 'any active → pause all');
  assert.equal(pauseAll(paused).players.every(p => p.paused), true, 'mixed → pause all');
  assert.equal(pauseAll(pauseAll(paused)).players.some(p => p.paused), false, 'all paused → resume all');
  assert.equal(pauseAll(emptyState()), null);
  const one = removePlayer(paused, bob.id);
  assert.deepEqual(one.players.map(p => p.name), ['Alice']);

  let st = addPlayers(emptyState(), [0, 1, 2, 3].map(i => ({ name: 'P' + i, keys: {} })));
  st = setMode(st, 'fixed');
  assert.equal(st.mode, 'fixed');
  assert.ok(!st.rulesText.includes('variety: partner'), 'mode switch swaps default rules before start');
  assert.equal(setMode(st, 'fixed'), null);
  st = { ...st, rounds: [{ matches: [{ a: ['p1'], b: ['p2'] }], bench: [] }] };
  const scoredA = setScore(st, 0, 0, 'a', '11');
  assert.equal(scoredA.rounds[0].matches[0].sa, 11);
  assert.equal(st.rounds[0].matches[0].sa, undefined, 'previous state is untouched');
  assert.equal(setScore(scoredA, 0, 0, 'a', '11'), null, 'unchanged score is a no-op');
  const scoredB = setScore(scoredA, 0, 0, 'b', '-3');
  assert.equal(scoredB.rounds[0].matches[0].sb, 0);
  const cleared = setScore(scoredB, 0, 0, 'b', '');
  assert.ok(!('sb' in cleared.rounds[0].matches[0]));
  assert.equal(deleteRound(st, 0).rounds.length, 0);
  assert.equal(deleteRound(emptyState(), 0), null);
  // earlier rounds are frozen once a later round exists
  assert.equal(deleteRound({ ...st, rounds: [...st.rounds, ...st.rounds] }, 0), null);
  // frozen after start
  assert.equal(setMode(st, 'doubles'), null);
  assert.equal(rulesInput(st, 'fair: time'), null);
  assert.equal(defaultsRules(st), null);
  assert.equal(clearPlayers(st), null);
  assert.equal(defaultsRules(emptyState()), null, 'defaults are already in place');
});

test('roster is capped at twice max-court capacity: 80 Doubles players / 40 Fixed sides', () => {
  assert.equal(maxUnits(emptyState()), 80);
  const fixed = { ...emptyState(), mode: 'fixed' };
  assert.equal(maxUnits(fixed), 40);
  for (const [base, cap, noun] of [[emptyState(), 80, 'players'], [{ ...emptyState(), mode: 'fixed' }, 40, 'sides']]) {
    const full = { ...base, players: players(cap) };
    assert.equal(entriesError(full, [parseEntryLine('Extra')]), `At most ${cap} ${noun} allowed`);
    assert.equal(addPlayers(full, [parseEntryLine('Extra')]), null);
    const last = full.players[cap - 1];
    assert.equal(entriesError(full, [parseEntryLine('Renamed')], last.id), '');
    assert.ok(updatePlayer(full, last.id, parseEntryLine('Renamed')));
    const almost = { ...base, players: players(cap - 1) };
    assert.match(entriesError(almost, [parseEntryLine('A'), parseEntryLine('B')]), /At most/);
    assert.ok(addPlayers(almost, [parseEntryLine('Last')]));
  }
});

test('played players can be renamed but not re-tagged', () => {
  let s = addPlayers(emptyState(), [{ name: 'Alice', keys: { club: '1' } }, { name: 'Bob', keys: { club: '2' } }]);
  s = { ...s, rounds: [{ matches: [{ a: ['p1'], b: ['p2'] }], bench: [] }] };
  assert.equal(playerEditError(s, 'p1', { name: 'Alice B', keys: { club: '1' } }), '');
  const renamed = updatePlayer(s, 'p1', { name: 'Alice B', keys: { club: '1' } });
  assert.equal(renamed.players[0].name, 'Alice B');
  assert.equal(s.players[0].name, 'Alice', 'previous state is untouched');
  assert.match(playerEditError(s, 'p1', { name: 'Alice B', keys: { club: '2' } }), /Attributes are fixed/);
  assert.equal(updatePlayer(s, 'p1', { name: 'Alice B', keys: { club: '2' } }), null);
});

test('display helpers: slot labels, pct/diff, round summary', () => {
  assert.equal(slotActionLabel(true, false, 'Alice'), 'Select Alice');
  assert.equal(slotActionLabel(true, true, 'Alice'), 'Deselect Alice');
  assert.equal(slotActionLabel(false, false, 'Alice'), 'Alice');
  const st = {
    ...emptyState(),
    players: [{ id: 'p1', name: 'Alice', keys: {}, paused: false }],
    rounds: [{ matches: [{ a: ['p1'], b: ['p2'], sa: 3, sb: 1 }, { a: ['p3'], b: ['p4'] }], bench: [] }],
  };
  assert.equal(fmtPct(0.625), '62.5%');
  assert.equal(fmtDiff(4), '+4');
  assert.equal(fmtDiff(0), '0');
  assert.equal(roundSummary(st, 0), '1/2 scored');
});
