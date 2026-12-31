import { test } from 'node:test';
import assert from 'node:assert';
import { emptyState, addPlayers } from '../src/model.js';
import { defaultRules } from '../src/modes.js';
import { generateRound } from '../src/schedule.js';
import { roundViolations } from '../src/derive.js';
import { parseState, serializeState, importState, STORE_VERSION } from '../src/storage.js';
import { players, seeded } from './helpers.js';
import { hasScore } from '../src/standings.js';

test('parseState validates the schema and flags damaged data', () => {
  const raw = JSON.stringify({
    mode: 'doubles', courts: 3,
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
      { matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'], sa: 0, sb: 5 }], bench: ['p7'] },
      { matches: [{ a: ['p1'], b: ['p2'], sa: 1, sb: 2 }], bench: [] },
      { matches: [{ a: ['p1', 'p2'], b: ['p3', 'ghost'], sa: 'x', sb: 2 }], bench: [] },
      { matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'] }], bench: ['p4'] },
      { matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'] }], bench: [] },
    ],
  });
  const { state: s, damaged } = parseState(raw);
  assert.equal(s.mode, 'doubles');
  assert.equal(s.courts, 3);
  assert.equal(s.rulesText, 'team!: gender.m with gender.f');
  assert.deepEqual(s.players.map(p => p.id), ['p1', 'p2', 'p4', 'p6', 'p7']);
  assert.deepEqual(s.players[0], { id: 'p1', name: 'Alice', keys: { gender: 'm', club: '1' }, paused: false });
  assert.equal(s.players[1].paused, true);
  assert.equal(s.players[4].paused, false);
  assert.equal(damaged, true);
  assert.equal(s.rounds.length, 2);
  assert.deepEqual(s.rounds[0], { matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'], sa: 0, sb: 5 }], bench: ['p7'] });
  assert.deepEqual(s.rounds[1], { matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'] }], bench: [] });
  const bad = parseState('{bad');
  assert.equal(bad.state.mode, 'doubles');
  assert.equal(bad.damaged, true);
  const empty = parseState(null);
  assert.equal(empty.damaged, false);
  assert.equal(parseState(JSON.stringify({ mode: 'doubles', players: [{ id: 'p1', name: 'A', keys: {} }] })).damaged, false);
  const bogus = parseState(JSON.stringify({ mode: 'bogus', courts: 99, rounds: [{ matches: [], bench: [] }] }));
  assert.equal(bogus.state.mode, 'doubles');
  assert.equal(bogus.state.rounds.length, 0);
  assert.equal(bogus.state.courts, 10);
  assert.equal(parseState(JSON.stringify({ mode: 'fixed', players: [], rounds: [{ matches: [{ a: ['x', 'y'], b: ['z', 'w'] }], bench: [] }] })).state.rounds.length, 0);
});

test('parseState reports dropped rounds and wrong-typed fields as damaged', () => {
  const base = {
    mode: 'doubles', players: players(4), rulesText: '',
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }],
  };
  assert.equal(parseState(JSON.stringify(base)).damaged, false);
  const noMode = parseState(JSON.stringify({ players: base.players, rounds: base.rounds }));
  assert.equal(noMode.damaged, true);
  assert.deepEqual(noMode.state.rounds, []);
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
    mode: 'doubles', rulesText: '', players: players(4),
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: '  ', sb: 5 }], bench: [] }],
  }));
  assert.equal(badScore.state.rounds.length, 0);
});

test('a generated round round-trips cleanly with no rules', () => {
  const state = { ...emptyState(), courts: 1, players: players(4), rulesText: '' };
  state.rounds.push(generateRound(state, seeded(1)));
  const { state: s, damaged } = parseState(JSON.stringify(state));
  assert.equal(damaged, false);
  assert.deepEqual(s.rounds, state.rounds);
});

test('parseState judges rounds with the tournament rules and player attributes', () => {
  const { state: s, damaged } = parseState(JSON.stringify({
    mode: 'doubles',
    rulesText: 'team!: gender.m with gender.f',
    players: [
      { id: 'p1', name: 'p1', keys: { gender: 'm' } }, { id: 'p2', name: 'p2', keys: { gender: 'm' } },
      { id: 'p3', name: 'p3', keys: { gender: 'f' } }, { id: 'p4', name: 'p4', keys: { gender: 'f' } },
    ],
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }],
  }));
  assert.equal(damaged, false);
  assert.deepEqual(roundViolations(s.rounds[0], s, []), [{ rule: 'team!: gender.m with gender.f', count: 2, hard: true }]);
});

test('serialize ignores unknown fields, and import validates data', () => {
  const state = addPlayers(emptyState(), ['Alice', 'Bob', 'Cara', 'Dan'].map(name => ({ name, keys: {} })));
  const withRound = { ...state, rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }] };
  const json = serializeState(withRound);
  const parsed = parseState(json);
  assert.equal(parsed.damaged, false);
  assert.equal(parsed.state.players.length, 4);
  assert.equal(importState(json).state.players.length, 4);
  assert.ok(importState('not json').error);
  assert.ok(importState('').error);
  assert.ok(importState('{"mode":"doubles","players":[]}').state);
  assert.ok(importState('{"mode":"rotating","players":[]}').error, 'old mode name is rejected, not migrated');
  // versioned saves round-trip; unversioned saves predate versioning and are accepted
  assert.equal(JSON.parse(json).version, STORE_VERSION);
  const unversioned = JSON.parse(json);
  delete unversioned.version;
  assert.equal(parseState(JSON.stringify(unversioned)).damaged, false);
  for (const version of [STORE_VERSION + 1, '1', 0]) {
    const otherVersion = { ...unversioned, version };
    const res = parseState(JSON.stringify(otherVersion));
    assert.equal(res.damaged, true, `version ${JSON.stringify(version)} is rejected`);
    assert.equal(res.state.rounds.length, 0);
    assert.ok(importState(JSON.stringify(otherVersion)).error);
  }
  // extra fields from older saves are ignored
  const legacy = JSON.parse(json);
  legacy.rounds[0].rulesText = 'fair: time';
  legacy.rounds[0].keys = { p1: {} };
  legacy.rounds[0].seed = 5;
  const cleaned = parseState(JSON.stringify(legacy));
  assert.equal(cleaned.damaged, false);
  assert.deepEqual(Object.keys(cleaned.state.rounds[0]).sort(), ['bench', 'matches']);
});

test('scores are stored as numbers only and serialize/parse round-trips stably', () => {
  const base = { mode: 'doubles', courts: 1, rulesText: '', players: players(4) };
  for (const score of ['11', 1.5, -1, NaN, true, {}]) {
    const raw = JSON.stringify({ ...base, rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: score, sb: 5 }], bench: [] }] });
    assert.equal(parseState(raw).state.rounds.length, 0, `score ${JSON.stringify(score)} is rejected`);
  }
  const state = { ...emptyState(), courts: 1, rulesText: '', players: players(4) };
  state.rounds.push(
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 5 }], bench: [] },
    { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p4'], sa: 7 }], bench: [] },
  );
  const once = serializeState(parseState(serializeState(state)).state);
  assert.equal(once, serializeState(state));
  const rounds = parseState(once).state.rounds;
  assert.equal(rounds[0].matches[0].sa, 11);
  assert.ok(hasScore(rounds[0].matches[0].sb));
  assert.deepEqual(Object.keys(rounds[1].matches[0]).sort(), ['a', 'b', 'sa']);
});
