import { expect, test } from 'vitest';

import { roundCharges, roundViolations } from '../src/derive.ts';

import { swapSlotEnabled, swapRound, slotKey, setScore } from '../src/model.ts';
import type { Player, Round, Slot, State } from '../src/types.ts';

test('slot addresses and swap targets', () => {
  expect(slotKey({ mi: 0, side: 'a', idx: 1 })).toBe('0-a-1');
  expect(slotKey({ bench: 2 })).toBe('b-2');
  const slot = (mi: number, side: 'a' | 'b', idx: number): Slot => ({ mi, side, idx });
  const bench = (idx: number): Slot => ({ bench: idx });
  const round = {
    matches: [
      { a: ['p1', 'p2'], b: ['p3', 'p4'] },
      { a: ['p5', 'p6'], b: ['p7', 'p8'], sa: 11, sb: 5 },
    ],
    bench: ['p9', 'p10'],
  };
  expect(swapSlotEnabled(round, null, slot(1, 'a', 0))).toBe(false);
  expect(swapSlotEnabled(round, null, slot(0, 'a', 0))).toBe(true);
  expect(swapSlotEnabled(round, null, bench(1))).toBe(true);
  expect(swapSlotEnabled(round, slot(0, 'a', 0), slot(0, 'a', 0))).toBe(true);
  expect(swapSlotEnabled(round, slot(0, 'a', 0), slot(0, 'a', 1))).toBe(false);
  expect(swapSlotEnabled(round, slot(0, 'a', 0), slot(0, 'b', 0))).toBe(true);
  expect(swapSlotEnabled(round, slot(0, 'a', 0), bench(0))).toBe(true);
  expect(swapSlotEnabled(round, bench(0), bench(1))).toBe(false);
  expect(swapSlotEnabled(round, bench(0), slot(0, 'a', 0))).toBe(true);
  const solo = { matches: [{ a: ['p1'], b: ['p2'], sa: 3, sb: 1 }, { a: ['p3'], b: ['p4'], sb: 5 }], bench: [] };
  expect(swapSlotEnabled(solo, null, slot(1, 'a', 0))).toBe(false);
  const soloBench = { ...solo, bench: ['p5'] };
  expect(swapSlotEnabled(soloBench, null, slot(1, 'a', 0))).toBe(true);
  expect(swapSlotEnabled(soloBench, null, bench(0))).toBe(true);
  expect(swapSlotEnabled(soloBench, slot(1, 'a', 0), bench(0))).toBe(true);
});

test('manual swap: unscored slots only, same-team ignored, violations are derived', () => {
  let state: State = {
    mode: 'doubles' as const, courts: 1, rulesText: 'team: role.a not with role.a',
    players: [
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'a2', name: 'a2', keys: { role: 'a' } },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
      { id: 'b3', name: 'b3', keys: {} }, { id: 'b4', name: 'b4', keys: {} },
    ] as Player[],
    rounds: [{
      matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }],
      bench: ['b3', 'b4'],
    }],
  };
  const initial = state;
  const round = () => state.rounds[0];
  const viols = () => roundViolations(round(), state, []);
  const charges = () => roundCharges(round(), state, []);
  // same team and bench-bench are no-ops
  expect(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'a', idx: 1 })!).toBe(null);
  expect(swapRound(state, 0, { bench: 0 }, { bench: 1 })!).toBe(null);
  expect(viols()).toEqual([]);

  // match <-> match: puts a1 with a2, breaks the soft rule and charges both
  state = swapRound(state, 0, { mi: 0, side: 'a', idx: 1 }, { mi: 0, side: 'b', idx: 0 })!;
  expect(round().matches[0]).toEqual({ a: ['a1', 'a2'], b: ['b1', 'b2'] });
  expect(initial.rounds[0].matches[0], 'previous state is untouched').toEqual({ a: ['a1', 'b1'], b: ['a2', 'b2'] });
  expect(viols()).toEqual([{ rule: 'team: role.a not with role.a', count: 1 }]);
  expect(charges()).toEqual({ a1: 1, a2: 1 });

  // bench <-> match: fixes it again and clears the charge
  state = swapRound(state, 0, { mi: 0, side: 'a', idx: 1 }, { bench: 0 })!;
  expect(round().matches[0]).toEqual({ a: ['a1', 'b3'], b: ['b1', 'b2'] });
  expect(round().bench).toEqual(['a2', 'b4']);
  expect(viols()).toEqual([]);
  expect(charges()).toEqual({});

  // an entered score locks only that side; the other side and bench stay swappable
  state = setScore(state, 0, 0, 'a', '11')!;
  expect(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { bench: 0 })!).toBe(null);
  const swapped = swapRound(state, 0, { mi: 0, side: 'b', idx: 0 }, { bench: 0 })!;
  expect(swapped.rounds[0].matches[0].b).toEqual(['a2', 'b2']);
  expect(swapped.rounds[0].bench).toEqual(['b1', 'b4']);
  const unlocked = setScore(swapped, 0, 0, 'a', '')!;
  expect(!('sa' in unlocked.rounds[0].matches[0])).toBeTruthy();
  expect(swapRound(unlocked, 0, { mi: 0, side: 'a', idx: 0 }, { bench: 0 })!).not.toBe(null);

  // only the last round can be swapped: once a later round exists, this one is history
  const twoRounds = { ...unlocked, rounds: [unlocked.rounds[0], unlocked.rounds[0]] };
  expect(swapRound(twoRounds, 0, { mi: 0, side: 'a', idx: 0 }, { bench: 0 })!).toBe(null);
  expect(swapRound(twoRounds, 1, { mi: 0, side: 'a', idx: 0 }, { bench: 0 })!).not.toBe(null);
});

test('manual swap: hard violations are flagged and swapping back clears them', () => {
  let state: State = {
    mode: 'doubles' as const, courts: 1, rulesText: 'team!: role.a with role.b',
    players: [
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'a2', name: 'a2', keys: { role: 'a' } },
      { id: 'b1', name: 'b1', keys: { role: 'b' } }, { id: 'b2', name: 'b2', keys: { role: 'b' } },
    ] as Player[],
    rounds: [{
      matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }],
      bench: [],
    }],
  };
  state = swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'b', idx: 1 })!;
  expect(state.rounds[0].matches[0]).toEqual({ a: ['b2', 'b1'], b: ['a2', 'a1'] });
  expect(roundViolations(state.rounds[0], state, [])).toEqual([{ rule: 'team!: role.a with role.b', count: 2, hard: true }]);
  expect(roundCharges(state.rounds[0], state, [])).toEqual({});
  // swapping back clears violations
  state = swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'b', idx: 1 })!;
  expect(roundViolations(state.rounds[0], state, [])).toEqual([]);
});

test('manual swap works only in the last round, and derived violations follow edits', () => {
  const rulesText = 'team: role.a not with role.a';
  let state: State = {
    mode: 'doubles' as const, courts: 1, rulesText,
    players: [
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'a2', name: 'a2', keys: { role: 'a' } },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
    ] as Player[],
    rounds: [
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'], sa: 11, sb: 5 }], bench: [] },
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }], bench: [] },
    ],
  };
  // round 0 is scored, so its sides are locked
  expect(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'b', idx: 0 })!).toBe(null);
  // unscored round 1 becomes history once round 2 exists
  state = { ...state, rounds: [...state.rounds, { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }], bench: [] }] };
  expect(swapRound(state, 1, { mi: 0, side: 'a', idx: 1 }, { mi: 0, side: 'b', idx: 0 })!).toBe(null);
  state = swapRound(state, 2, { mi: 0, side: 'a', idx: 1 }, { mi: 0, side: 'b', idx: 0 })!;
  expect(state.rounds[2].matches[0]).toEqual({ a: ['a1', 'a2'], b: ['b1', 'b2'] });
  expect(roundViolations(state.rounds[2], state, state.rounds.slice(0, 2)).map(v => v.rule)).toEqual([rulesText]);
  expect((state.rounds[0] as Round & { violations?: unknown }).violations).toBe(undefined);
});
