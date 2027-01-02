import { expect, test } from 'vitest';
import { emptyState, addPlayers } from '../src/model.ts';

import { generateRound } from '../src/schedule.ts';
import { roundViolations } from '../src/derive.ts';
import { parseState, serializeState, importState, STORE_VERSION } from '../src/storage.ts';
import { players, seeded } from './helpers.ts';
import { hasScore } from '../src/standings.ts';

test('parseState validates the schema and flags damaged data', () => {
  const raw = JSON.stringify({
    mode: 'doubles' as const, courts: 3,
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
  expect(s.mode).toBe('doubles');
  expect(s.courts).toBe(3);
  expect(s.rulesText).toBe('team!: gender.m with gender.f');
  expect(s.players.map(p => p.id)).toEqual(['p1', 'p2', 'p4', 'p6', 'p7']);
  expect(s.players[0]).toEqual({ id: 'p1', name: 'Alice', keys: { gender: 'm', club: '1' }, paused: false });
  expect(s.players[1].paused).toBe(true);
  expect(s.players[4].paused).toBe(false);
  expect(damaged).toBe(true);
  expect(s.rounds.length).toBe(2);
  expect(s.rounds[0]).toEqual({ matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'], sa: 0, sb: 5 }], bench: ['p7'] });
  expect(s.rounds[1]).toEqual({ matches: [{ a: ['p1', 'p2'], b: ['p4', 'p6'] }], bench: [] });
  const bad = parseState('{bad');
  expect(bad.state.mode).toBe('doubles');
  expect(bad.damaged).toBe(true);
  const empty = parseState(null);
  expect(empty.damaged).toBe(false);
  expect(parseState(JSON.stringify({ mode: 'doubles' as const, players: [{ id: 'p1', name: 'A', keys: {} }] })).damaged).toBe(false);
  const bogus = parseState(JSON.stringify({ mode: 'bogus', courts: 99, rounds: [{ matches: [], bench: [] }] }));
  expect(bogus.state.mode).toBe('doubles');
  expect(bogus.state.rounds.length).toBe(0);
  expect(bogus.state.courts).toBe(10);
  expect(parseState(JSON.stringify({ mode: 'fixed' as const, players: [], rounds: [{ matches: [{ a: ['x', 'y'], b: ['z', 'w'] }], bench: [] }] })).state.rounds.length).toBe(0);
});

test('parseState reports dropped rounds and wrong-typed fields as damaged', () => {
  const base = {
    mode: 'doubles' as const, players: players(4), rulesText: '',
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }],
  };
  expect(parseState(JSON.stringify(base)).damaged).toBe(false);
  const noMode = parseState(JSON.stringify({ players: base.players, rounds: base.rounds }));
  expect(noMode.damaged).toBe(true);
  expect(noMode.state.rounds).toEqual([]);
  for (const bad of [
    { players: {} },
    { rulesText: 5 },
    { rounds: {} },
    { players: [{ id: 'p1', name: 'A', keys: 'f' }] },
    { players: [{ id: 'p1', name: 'A', keys: { gender: 'bad!' } }] },
    { players: [{ id: 'p1', name: 'A', keys: {}, paused: 'x' }] },
  ]) {
    expect(parseState(JSON.stringify({ ...base, ...bad })).damaged, JSON.stringify(bad)).toBe(true);
  }
  const badScore = parseState(JSON.stringify({
    mode: 'doubles' as const, rulesText: '', players: players(4),
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: '  ', sb: 5 }], bench: [] }],
  }));
  expect(badScore.state.rounds.length).toBe(0);
});

test('a generated round round-trips cleanly with no rules', () => {
  const state = { ...emptyState(), courts: 1, players: players(4), rulesText: '' };
  state.rounds.push(generateRound(state, seeded(1))!);
  const { state: s, damaged } = parseState(JSON.stringify(state));
  expect(damaged).toBe(false);
  expect(s.rounds).toEqual(state.rounds);
});

test('parseState judges rounds with the tournament rules and player attributes', () => {
  const { state: s, damaged } = parseState(JSON.stringify({
    mode: 'doubles' as const,
    rulesText: 'team!: gender.m with gender.f',
    players: [
      { id: 'p1', name: 'p1', keys: { gender: 'm' } }, { id: 'p2', name: 'p2', keys: { gender: 'm' } },
      { id: 'p3', name: 'p3', keys: { gender: 'f' } }, { id: 'p4', name: 'p4', keys: { gender: 'f' } },
    ],
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }],
  }));
  expect(damaged).toBe(false);
  expect(roundViolations(s.rounds[0], s, [])).toEqual([{ rule: 'team!: gender.m with gender.f', count: 2, hard: true }]);
});

test('serialize ignores unknown fields, and import validates data', () => {
  const state = addPlayers(emptyState(), ['Alice', 'Bob', 'Cara', 'Dan'].map(name => ({ name, keys: {} })))!;
  const withRound = { ...state, rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'] }], bench: [] }] };
  const json = serializeState(withRound);
  const parsed = parseState(json);
  expect(parsed.damaged).toBe(false);
  expect(parsed.state.players.length).toBe(4);
  expect(importState(json).state!.players.length).toBe(4);
  expect(importState('not json').error).toBeTruthy();
  expect(importState('').error).toBeTruthy();
  expect(importState('{"mode":"doubles","players":[]}').state).toBeTruthy();
  expect(importState('{"mode":"rotating","players":[]}').error, 'old mode name is rejected, not migrated').toBeTruthy();
  // versioned saves round-trip; unversioned saves predate versioning and are accepted
  expect(JSON.parse(json).version).toBe(STORE_VERSION);
  const unversioned = JSON.parse(json);
  delete unversioned.version;
  expect(parseState(JSON.stringify(unversioned)).damaged).toBe(false);
  for (const version of [STORE_VERSION + 1, '1', 0]) {
    const otherVersion = { ...unversioned, version };
    const res = parseState(JSON.stringify(otherVersion));
    expect(res.damaged, `version ${JSON.stringify(version)} is rejected`).toBe(true);
    expect(res.state.rounds.length).toBe(0);
    expect(importState(JSON.stringify(otherVersion)).error).toBeTruthy();
  }
  // extra fields from older saves are ignored
  const legacy = JSON.parse(json);
  legacy.rounds[0].rulesText = 'fair: time';
  legacy.rounds[0].keys = { p1: {} };
  legacy.rounds[0].seed = 5;
  const cleaned = parseState(JSON.stringify(legacy));
  expect(cleaned.damaged).toBe(false);
  expect(Object.keys(cleaned.state.rounds[0]).sort()).toEqual(['bench', 'matches']);
});

test('scores are stored as numbers only and serialize/parse round-trips stably', () => {
  const base = { mode: 'doubles' as const, courts: 1, rulesText: '', players: players(4) };
  for (const score of ['11', 1.5, -1, NaN, true, {}]) {
    const raw = JSON.stringify({ ...base, rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: score, sb: 5 }], bench: [] }] });
    expect(parseState(raw).state.rounds.length, `score ${JSON.stringify(score)} is rejected`).toBe(0);
  }
  const state = { ...emptyState(), courts: 1, rulesText: '', players: players(4) };
  state.rounds.push(
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 5 }], bench: [] },
    { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p4'], sa: 7 }], bench: [] },
  );
  const once = serializeState(parseState(serializeState(state)).state);
  expect(once).toBe(serializeState(state));
  const rounds = parseState(once).state.rounds;
  expect(rounds[0].matches[0].sa).toBe(11);
  expect(hasScore(rounds[0].matches[0].sb)).toBeTruthy();
  expect(Object.keys(rounds[1].matches[0]).sort()).toEqual(['a', 'b', 'sa']);
});
