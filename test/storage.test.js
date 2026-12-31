import { test } from 'node:test';
import assert from 'node:assert';
import { emptyState, addPlayers } from '../src/model.js';
import { defaultRules } from '../src/rules.js';
import { generateRound } from '../src/schedule.js';
import { roundViolations } from '../src/derive.js';
import { parseState, serializeState, importState } from '../src/storage.js';
import { players, seeded } from './helpers.js';

test('parseState validates the schema and flags damaged data', () => {
  const raw = JSON.stringify({
    mode: 'rotating', courts: 3,
    rulesText: 'team!: gender.m with gender.f',
    players: [
      { id: 'p1', name: ' Alice ', keys: { GENDER: 'M', club: '1', bad: 'bad!' }, paused: false },
      { id: 'p2', name: 'Bea', keys: { gender: 'f' }, paused: true },
      { id: 'p3', name: 'Bob = x', keys: {} },
      { id: 'bad" onclick="x', name: 'Eve', keys: {} },
      { id: 'p4', name: 'Cara', keys: {} },
      { id: 'p6', name: 'Dan', keys: {} },
      { id: 'p5', name: 'alice', keys: { gender: 'f' } },
      { id: 'p7', name: 'Eve2', keys: {}, paused: 'yes' },
    ],
    rounds: [
      { matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'], sa: 0, sb: 5 }], bench: ['p7'], rulesText: 'team!: gender.m with gender.f' },
      { matches: [{ a: ['p1'], b: ['p2'], sa: 1, sb: 2 }], bench: [], rulesText: '' },
      { matches: [{ a: ['p1', 'p2'], b: ['p3', 'ghost'], sa: 'x', sb: 2 }], bench: [], rulesText: '' },
      { matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'] }], bench: ['p4'], rulesText: '' },
      { matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'] }], bench: [] },
    ],
  });
  const s = parseState(raw);
  assert.equal(s.mode, 'rotating');
  assert.equal(s.courts, 3);
  assert.equal(s.rulesText, 'team!: gender.m with gender.f');
  assert.deepEqual(s.players.map(p => p.id), ['p1', 'p2', 'p4', 'p6', 'p7']);
  assert.deepEqual(s.players[0], { id: 'p1', name: 'Alice', keys: { gender: 'm', club: '1' }, paused: false });
  assert.equal(s.players[1].paused, true);
  assert.equal(s.players[4].paused, false);
  assert.equal(s.damaged, true);
  assert.equal(s.rounds.length, 1);
  assert.equal(s.rounds[0].matches[0].sa, 0);
  assert.equal(s.rounds[0].rulesText, 'team!: gender.m with gender.f');
  assert.equal(parseState('{bad').mode, 'rotating');
  assert.equal(parseState('{bad').damaged, true);
  assert.equal(parseState(null).damaged, undefined);
  assert.equal(parseState(JSON.stringify({ mode: 'rotating', players: [{ id: 'p1', name: 'A', keys: {} }] })).damaged, undefined);
  const bogus = parseState(JSON.stringify({ mode: 'bogus', courts: 99, rounds: [{ matches: [], bench: [], rulesText: '' }] }));
  assert.equal(bogus.mode, 'rotating');
  assert.equal(bogus.rounds.length, 0);
  assert.equal(bogus.courts, 10);
  assert.equal(parseState(JSON.stringify({ mode: 'fixed', players: [], rounds: [{ matches: [{ a: ['x', 'y'], b: ['z', 'w'] }], bench: [], rulesText: '' }] })).rounds.length, 0);
});

test('parseState reports dropped rounds and wrong-typed fields as damaged', () => {
  const base = {
    mode: 'rotating', players: players(4), rulesText: '',
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [], rulesText: '' }],
  };
  assert.equal(parseState(JSON.stringify(base)).damaged, undefined);
  const noMode = parseState(JSON.stringify({ players: base.players, rounds: base.rounds }));
  assert.equal(noMode.damaged, true);
  assert.deepEqual(noMode.rounds, []);
  for (const bad of [
    { players: {} },
    { rulesText: 5 },
    { rounds: {} },
    { players: [{ id: 'p1', name: 'A', keys: 'f' }] },
    { players: [{ id: 'p1', name: 'A', keys: { gender: 'bad!' } }] },
    { players: [{ id: 'p1', name: 'A', keys: {}, paused: 'x' }] },
  ]) {
    assert.equal(parseState(JSON.stringify({ ...base, ...bad })).damaged, true, JSON.stringify(bad));
  }
  const badScore = parseState(JSON.stringify({
    mode: 'rotating', rulesText: '', players: players(4),
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: '  ', sb: 5 }], bench: [], rulesText: '' }],
  }));
  assert.equal(badScore.rounds.length, 0);
});

test('a generated round round-trips cleanly with no rules', () => {
  const state = { ...emptyState(), courts: 1, players: players(4), rulesText: '' };
  state.rounds.push(generateRound(state, seeded(1)));
  const s = parseState(JSON.stringify(state));
  assert.equal(s.damaged, undefined);
  assert.equal(s.rounds.length, 1);
  assert.equal(s.rounds[0].rulesText, '');
  assert.deepEqual(s.rounds[0].keys, Object.fromEntries(state.players.map(p => [p.id, {}])));
});

test('parseState drops stale key-snapshot ids from removed players without flagging damage', () => {
  const state = { ...emptyState(), courts: 1, players: players(4), rulesText: '' };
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
    rulesText: defaultRules(),
    players: [
      { id: 'p1', name: 'p1', keys: { gender: 'm' } }, { id: 'p2', name: 'p2', keys: { gender: 'm' } },
      { id: 'p3', name: 'p3', keys: { gender: 'f' } }, { id: 'p4', name: 'p4', keys: { gender: 'f' } },
    ],
    rounds: [{
      matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [],
      rulesText: 'team!: gender.m with gender.f',
      keys: { p1: { gender: 'm' }, p2: { gender: 'm' }, p3: { gender: 'f' }, p4: { gender: 'f' } },
    }],
  }));
  assert.equal(s.damaged, undefined);
  assert.equal(s.rounds[0].rulesText, 'team!: gender.m with gender.f');
  assert.deepEqual(roundViolations(s.rounds[0], s, []), [{ rule: 'team!: gender.m with gender.f', count: 2, hard: true }]);
});

test('serialize strips transient fields and import validates data', () => {
  const state = emptyState();
  addPlayers(state, ['Alice', 'Bob', 'Cara', 'Dan'].map(name => ({ name, keys: {} })));
  state.rounds.push({ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [], rulesText: '' });
  state.damaged = true;
  const json = serializeState(state);
  assert.equal(JSON.parse(json).damaged, undefined);
  assert.equal(JSON.parse(json).version, 2);
  assert.equal(parseState(JSON.stringify({ version: 99, mode: 'rotating', players: [] })).damaged, true);
  const parsed = parseState(json);
  assert.equal(parsed.damaged, undefined);
  assert.equal(parsed.players.length, 4);
  assert.equal(importState(json).state.players.length, 4);
  assert.ok(importState('not json').error);
  assert.ok(importState('').error);
  assert.ok(importState('{"mode":"rotating","players":[]}').state);
  // old v7 shape (round rules array, no rulesText) is rejected as damaged
  const legacy = JSON.parse(json);
  legacy.rounds[0].rules = [];
  delete legacy.rounds[0].rulesText;
  assert.ok(importState(JSON.stringify(legacy)).error);
});
