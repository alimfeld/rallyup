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
  parseState, serializeState, importState, parseUndoEntry,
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

test('parseUndoEntry accepts a valid snapshot and rejects damaged ones', () => {
  const s = emptyState();
  s.players = [{ id: 'p1', name: 'Alice', keys: {} }];
  const entry = { state: serializeState(s), label: 'add Alice' };
  assert.deepEqual(parseUndoEntry(JSON.stringify(entry)), entry);
  assert.equal(parseUndoEntry('not json'), null);
  assert.equal(parseUndoEntry(JSON.stringify({ ...entry, state: 'null' })), null);
  assert.equal(parseUndoEntry(JSON.stringify({ state: entry.state })), null);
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
  assert.equal(s.rulesText, 'team!: gender.m with gender.f');
  assert.deepEqual(s.rules.map(r => r.label), ['team!: gender.m with gender.f']);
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
  const state = { ...emptyState(), courts: 1, players: players(4) };
  setRulesText(state, '');
  state.rounds.push(generateRound(state, seeded(1)));
  const s = parseState(JSON.stringify(state));
  assert.equal(s.damaged, undefined);
  assert.equal(s.rounds.length, 1);
  assert.deepEqual(s.rounds[0].rules, []);
  assert.deepEqual(s.rounds[0].keys, Object.fromEntries(state.players.map(p => [p.id, {}])));
});

test('parseState drops stale key-snapshot ids from removed players without flagging damage', () => {
  const state = { ...emptyState(), courts: 1, players: players(4) };
  setRulesText(state, '');
  state.rounds.push(generateRound(state, seeded(1)));
  state.players.push({ id: 'p9', name: 'Gone', keys: { gender: 'f' } });
  state.rounds[0].keys.p9 = { gender: 'f' };
  state.players.pop();
  const s = parseState(JSON.stringify(state));
  assert.equal(s.damaged, undefined);
  assert.deepEqual(s.rounds[0].keys, Object.fromEntries(state.players.map(p => [p.id, {}])));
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
  assert.deepEqual(s.rounds[0].rules.map(r => r.label), ['team!: gender.m with gender.f']);
  assert.deepEqual(roundViolations(s.rounds[0], s, []), [{ rule: 'team!: gender.m with gender.f', count: 2, hard: true }]);
});

test('state is versioned: round-trip, legacy migration, future versions, import errors', () => {
  const state = emptyState();
  addPlayers(state, ['Alice', 'Bob', 'Cara', 'Dan'].map(name => ({ name, keys: {} })));
  state.rounds.push({ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [], rules: R('') });
  const parsed = parseState(serializeState(state));
  assert.equal(parsed.version, 2);
  assert.equal(parsed.damaged, undefined);
  assert.equal(JSON.parse(serializeState(state)).version, 2);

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
  assert.ok(importState('{"version":2,"mode":"bogus"}').error || !importState('{"version":2,"mode":"bogus"}').state);
});
