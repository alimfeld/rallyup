import { test } from 'node:test';
import assert from 'node:assert';
import {
  parseRules, validateRules, needsScores,
} from '../src/rules.js';
import { defaultRules } from '../src/modes.js';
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
  swapSlotEnabled, scoreFromInput, clampCourts, playSummary, sortPlayers,
  emptyState, addPlayers, editPlayer, playerEditError, removePlayer, togglePaused, setMode, setScore, deleteRound,
} from '../src/model.js';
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
  assert.equal(parseState(JSON.stringify({ mode: 'fixed', courts: 0, players: [] })).courts, 1);
  assert.equal(parseState(JSON.stringify({ mode: 'fixed', courts: 2.5, players: [] })).courts, 3);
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

test('state transitions: players, pause, mode, score, delete', () => {
  const s = emptyState();
  assert.equal(addPlayers(s, [{ name: 'Alice', keys: {} }, { name: 'alice', keys: {} }]), 'A player with that name already exists');
  assert.equal(s.players.length, 0);
  assert.equal(addPlayers(s, [{ name: 'Alice', keys: {} }, { name: 'Bob', keys: {} }]), '');
  const bob = s.players.find(p => p.name === 'Bob');
  assert.equal(editPlayer(s, bob.id, { name: 'Alice', keys: {} }), 'A player with that name already exists');
  assert.equal(editPlayer(s, bob.id, { name: 'Bobby', keys: { club: '1' } }), '');
  assert.deepEqual(s.players[1], { id: bob.id, name: 'Bobby', keys: { club: '1' }, paused: false });
  togglePaused(s, bob.id);
  assert.equal(s.players[1].paused, true);
  removePlayer(s, bob.id);
  assert.deepEqual(s.players.map(p => p.name), ['Alice']);

  const st = emptyState();
  addPlayers(st, [0, 1, 2, 3].map(i => ({ name: 'P' + i, keys: {} })));
  setMode(st, 'fixed');
  assert.equal(st.mode, 'fixed');
  assert.ok(!st.rulesText.includes('variety: partner'), 'mode switch swaps default rules before start');
  st.rounds.push({ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] });
  assert.equal(setScore(st, 0, 0, 'a', '11'), null);
  assert.equal(st.rounds[0].matches[0].sa, 11);
  assert.equal(setScore(st, 0, 0, 'b', '-3'), '0');
  assert.equal(st.rounds[0].matches[0].sb, 0);
  assert.equal(setScore(st, 0, 0, 'b', ''), null);
  assert.ok(!('sb' in st.rounds[0].matches[0]));
  assert.equal(deleteRound(st, 0), true);
  assert.equal(deleteRound(st, 0), false);
});

test('played players can be renamed but not re-tagged', () => {
  const s = emptyState();
  addPlayers(s, [{ name: 'Alice', keys: { club: '1' } }, { name: 'Bob', keys: { club: '2' } }]);
  s.rounds.push({ matches: [{ a: ['p1'], b: ['p2'] }], bench: [] });
  assert.equal(playerEditError(s, 'p1', { name: 'Alice B', keys: { club: '1' } }), '');
  assert.equal(editPlayer(s, 'p1', { name: 'Alice B', keys: { club: '1' } }), '');
  assert.equal(s.players[0].name, 'Alice B');
  assert.match(editPlayer(s, 'p1', { name: 'Alice B', keys: { club: '2' } }), /Attributes are fixed/);
  assert.deepEqual(s.players[0].keys, { club: '1' });
});
