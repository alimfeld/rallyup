import { test } from 'node:test';
import assert from 'node:assert';
import {
  parseRules, validateRules, needsScores, defaultRules,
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
  parseState, serializeState, importState,
} from '../src/storage.js';
import {
  footerState, modeLabel, parseEntryLine, parseEntryLines, playersText,
  swapSlotEnabled, scoreFromInput, clampCourts, slotKey, playSummary, sortPlayers,
  emptyState, addPlayers, editPlayer, removePlayer, togglePaused, setMode, setScore, deleteRound,
} from '../src/model.js';
import {
  ids, players, gamesPlayed, allIds, seeded, pairKey, withRules,
} from './helpers.js';

test('slot addresses and swap targets', () => {
  assert.equal(slotKey({ mi: 0, side: 'a', idx: 1 }), '0-a-1');
  assert.equal(slotKey({ bench: 2 }), 'b-2');
  const slot = (mi, side, idx) => ({ mi, side, idx });
  const bench = idx => ({ bench: idx });
  const round = {
    matches: [
      { a: ['p1', 'p2'], b: ['p3', 'p4'] },
      { a: ['p5', 'p6'], b: ['p7', 'p8'], sa: 11, sb: 5 },
    ],
    bench: ['p9', 'p10'],
  };
  assert.equal(swapSlotEnabled(round, null, slot(1, 'a', 0)), false);
  assert.equal(swapSlotEnabled(round, null, slot(0, 'a', 0)), true);
  assert.equal(swapSlotEnabled(round, null, bench(1)), true);
  assert.equal(swapSlotEnabled(round, slot(0, 'a', 0), slot(0, 'a', 0)), true);
  assert.equal(swapSlotEnabled(round, slot(0, 'a', 0), slot(0, 'a', 1)), false);
  assert.equal(swapSlotEnabled(round, slot(0, 'a', 0), slot(0, 'b', 0)), true);
  assert.equal(swapSlotEnabled(round, slot(0, 'a', 0), bench(0)), true);
  assert.equal(swapSlotEnabled(round, bench(0), bench(1)), false);
  assert.equal(swapSlotEnabled(round, bench(0), slot(0, 'a', 0)), true);
  const solo = { matches: [{ a: ['p1'], b: ['p2'], sa: 3, sb: 1 }, { a: ['p3'], b: ['p4'], sb: 5 }], bench: [] };
  assert.equal(swapSlotEnabled(solo, null, slot(1, 'a', 0)), false);
  const soloBench = { ...solo, bench: ['p5'] };
  assert.equal(swapSlotEnabled(soloBench, null, slot(1, 'a', 0)), true);
  assert.equal(swapSlotEnabled(soloBench, null, bench(0)), true);
  assert.equal(swapSlotEnabled(soloBench, slot(1, 'a', 0), bench(0)), true);
});

test('manual swap: unscored slots only, same-team ignored, violations are derived', () => {
  const state = {
    mode: 'rotating', courts: 1, rulesText: 'team: role.a not with role.a',
    players: [
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'a2', name: 'a2', keys: { role: 'a' } },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
      { id: 'b3', name: 'b3', keys: {} }, { id: 'b4', name: 'b4', keys: {} },
    ],
    rounds: [{
      matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }],
      bench: ['b3', 'b4'],
      rulesText: 'team: role.a not with role.a',
    }],
  };
  const round = state.rounds[0];
  const viols = () => roundViolations(round, state, []);
  const charges = () => roundCharges(round, state, []);
  // same team and bench-bench are no-ops
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'a', idx: 1 }), false);
  assert.equal(swapRound(state, 0, { bench: 0 }, { bench: 1 }), false);
  assert.deepEqual(viols(), []);

  // match <-> match: puts a1 with a2, breaks the soft rule and charges both
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 1 }, { mi: 0, side: 'b', idx: 0 }), true);
  assert.deepEqual(round.matches[0], { a: ['a1', 'a2'], b: ['b1', 'b2'] });
  assert.deepEqual(viols(), [{ rule: 'team: role.a not with role.a', count: 1 }]);
  assert.deepEqual(charges(), { a1: 1, a2: 1 });

  // bench <-> match: fixes it again and clears the charge
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 1 }, { bench: 0 }), true);
  assert.deepEqual(round.matches[0], { a: ['a1', 'b3'], b: ['b1', 'b2'] });
  assert.deepEqual(round.bench, ['a2', 'b4']);
  assert.deepEqual(viols(), []);
  assert.deepEqual(charges(), {});

  // an entered score locks only that side; the other side and bench stay swappable
  round.matches[0].sa = 11;
  const before = JSON.stringify(round);
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { bench: 0 }), false);
  assert.equal(JSON.stringify(round), before);
  assert.equal(swapRound(state, 0, { mi: 0, side: 'b', idx: 0 }, { bench: 0 }), true);
  round.matches[0].sa = null;
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { bench: 0 }), true);
});

test('manual swap: hard violations are flagged, snapshot rules are used', () => {
  const state = {
    mode: 'rotating', courts: 1, rulesText: 'team!: role.a with role.b',
    players: [
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'a2', name: 'a2', keys: { role: 'a' } },
      { id: 'b1', name: 'b1', keys: { role: 'b' } }, { id: 'b2', name: 'b2', keys: { role: 'b' } },
    ],
    rounds: [{
      matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }],
      bench: [],
      rulesText: 'team!: role.a with role.b',
    }],
  };
  // rules edited after generation must not change what this round is judged against
  state.rulesText = 'team!: role.a not with role.b';
  const round = state.rounds[0];
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'b', idx: 1 }), true);
  assert.deepEqual(round.matches[0], { a: ['b2', 'b1'], b: ['a2', 'a1'] });
  assert.deepEqual(roundViolations(round, state, []), [{ rule: 'team!: role.a with role.b', count: 2, hard: true }]);
  assert.deepEqual(roundCharges(round, state, []), {});
  // swapping back clears violations
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'b', idx: 1 }), true);
  assert.deepEqual(roundViolations(round, state, []), []);
});

test('manual swap: refused when the round has no rules snapshot', () => {
  const state = {
    mode: 'rotating', courts: 1, rulesText: '',
    players: [
      { id: 'a1', name: 'a1', keys: {} }, { id: 'a2', name: 'a2', keys: {} },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
    ],
    rounds: [{
      matches: [{ a: ['a1', 'a2'], b: ['b1', 'b2'] }],
      bench: [],
    }],
  };
  const round = state.rounds[0];
  const before = JSON.stringify(round);
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 1 }, { mi: 0, side: 'b', idx: 0 }), false);
  assert.equal(JSON.stringify(round), before);
});

test('manual swap works in any round, and derived violations follow edits', () => {
  const rulesText = 'team: role.a not with role.a';
  const state = {
    mode: 'rotating', courts: 1, rulesText,
    players: [
      { id: 'a1', name: 'a1', keys: { role: 'a' } }, { id: 'a2', name: 'a2', keys: { role: 'a' } },
      { id: 'b1', name: 'b1', keys: {} }, { id: 'b2', name: 'b2', keys: {} },
    ],
    rounds: [
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'], sa: 11, sb: 5 }], bench: [], rulesText },
      { matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }], bench: [], rulesText },
    ],
  };
  // round 0 is scored, so its sides are locked
  assert.equal(swapRound(state, 0, { mi: 0, side: 'a', idx: 0 }, { mi: 0, side: 'b', idx: 0 }), false);
  // round 1 is unscored and editable even though it is not the last round after appending
  state.rounds.push({ matches: [{ a: ['a1', 'b1'], b: ['a2', 'b2'] }], bench: [], rulesText });
  assert.equal(swapRound(state, 1, { mi: 0, side: 'a', idx: 1 }, { mi: 0, side: 'b', idx: 0 }), true);
  assert.deepEqual(state.rounds[1].matches[0], { a: ['a1', 'a2'], b: ['b1', 'b2'] });
  assert.deepEqual(roundViolations(state.rounds[1], state, state.rounds.slice(0, 1)).map(v => v.rule), [rulesText]);
  assert.equal(state.rounds[0].violations, undefined);
});
