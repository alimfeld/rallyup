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
  computeStandings, rankStandings, standingsGroups, standingsView, isMatchDone, hasScore,
} from '../src/standings.js';
import {
  roundCharges, roundViolations, roundViolationMarks, roundViolationMarksAll,
} from '../src/derive.js';
import {
  parseState, serializeState, importState,
} from '../src/storage.js';
import {
  footerState, modeLabel, parseEntryLine, parseEntryLines, playersText,
  swapSlotEnabled, swapRound, scoreFromInput, clampCourts, playSummary, sortPlayers,
  emptyState, addPlayers, updatePlayer, removePlayer, togglePaused, setMode, setScore, deleteRound,
} from '../src/model.js';
import {
  ids, players, gamesPlayed, allIds, seeded, pairKey, withRules,
} from './helpers.js';

test('standings, match done, canGenerate, modeLabel', () => {
  const ps = players(12);
  assert.equal(canGenerate({ mode: 'doubles', courts: 1, players: ps.slice(0, 4), rounds: [] }), true);
  assert.equal(canGenerate({ mode: 'doubles', courts: 1, players: ps.slice(0, 3), rounds: [] }), false);
  assert.equal(canGenerate({ mode: 'fixed', courts: 1, players: ps.slice(0, 2), rounds: [] }), true);
  assert.equal(canGenerate({ mode: 'doubles', courts: 1, players: ps.slice(0, 4).map((p, i) => ({ ...p, paused: i < 2 })), rounds: [] }), false);
  const fresh = generateRound({ mode: 'doubles', courts: 1, players: ps.slice(0, 4), rulesText: '', rounds: [] }, seeded(1));
  assert.equal(isMatchDone(fresh.matches[0]), false);
  fresh.matches[0].sa = 0; fresh.matches[0].sb = 0;
  assert.equal(isMatchDone(fresh.matches[0]), true);
  const st = computeStandings(players(5), [{
    matches: [
      { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 5 },
      { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 5, sb: 5 },
      { a: ['p1', 'p2'], b: ['p3', 'p4'] },
    ], bench: [],
  }]);
  assert.deepEqual(st.map(r => r.rank), [1, 1, 3, 3, 5]);
  assert.deepEqual(st.slice(0, 4).map(r => [r.played, r.wins, r.losses, r.draws, r.diff, r.pct]), [
    [3, 1, 0, 1, 6, 0.75],
    [3, 1, 0, 1, 6, 0.75],
    [3, 0, 1, 1, -6, 0.25],
    [3, 0, 1, 1, -6, 0.25],
  ]);
  assert.equal(hasScore('  '), false);
  assert.equal(hasScore(0), true);
  assert.equal(hasScore(11), true);
  assert.equal(hasScore('11'), false, 'scores are numbers, not strings');
  assert.equal(hasScore('x'), false);
  assert.equal(hasScore(true), false);
  assert.equal(hasScore([]), false);
  assert.equal(hasScore(null), false);
  assert.equal(scoreFromInput(''), null);
  assert.equal(scoreFromInput('-1'), 0);
  assert.equal(scoreFromInput('1.5'), 2);
  assert.equal(scoreFromInput('12'), 12);
  assert.equal(scoreFromInput('1e999'), null);
  assert.equal(scoreFromInput('abc'), null);
  assert.equal(modeLabel({ mode: 'fixed' }), 'Fixed sides');
  assert.equal(modeLabel({ mode: 'doubles' }), 'Doubles');
});

test('standings round counts, attribute groups, subset re-rank', () => {
  const ps = [
    { id: 'a', name: 'A', keys: { gender: 'f', club: '1' } },
    { id: 'b', name: 'B', keys: { gender: 'f', club: '1' } },
    { id: 'c', name: 'C', keys: { gender: 'm', club: '2' } },
    { id: 'd', name: 'D', keys: { gender: 'f', club: '2' } },
    { id: 'e', name: 'E', keys: { gender: 'm', club: '2' } },
  ];
  const rounds = [
    { matches: [{ a: ['a', 'b'], b: ['c', 'd'], sa: 11, sb: 5 }], bench: ['e'] },
    { matches: [{ a: ['a', 'c'], b: ['b', 'd'], sa: 11, sb: 8 }], bench: [] },
  ];
  const rows = computeStandings(ps, rounds);
  const row = id => rows.find(r => r.id === id);
  // roundsActive counts bench, roundsPlayed and played only count matches
  assert.deepEqual([row('a').roundsPlayed, row('a').roundsActive, row('a').played], [2, 2, 2]);
  assert.deepEqual([row('e').roundsPlayed, row('e').roundsActive, row('e').played], [0, 1, 0]);
  // unscored rounds still count as active
  const unp = computeStandings(ps, [{ matches: [{ a: ['a', 'b'], b: ['c', 'd'] }], bench: ['e'] }]);
  assert.deepEqual([unp.find(r => r.id === 'a').roundsActive, unp.find(r => r.id === 'a').roundsPlayed], [1, 1]);
  // groups: game-weighted win %, summed diff, sorted win% then diff then value
  const groups = standingsGroups(ps, rounds);
  assert.deepEqual(groups.map(g => g.key), ['club', 'gender']);
  const club = groups[0].values;
  assert.deepEqual(club.map(v => [v.value, v.wins, v.losses, v.scored, v.diff, v.pct]), [
    ['1', 3, 1, 4, 12, 0.75],
    ['2', 1, 3, 4, -12, 0.25],
  ]);
  // same-value opponents count both ways: gender f 3W-3L, diff +3; m 1W-1L, diff -3
  const gender = groups[1].values;
  assert.deepEqual(gender.map(v => [v.value, v.wins, v.losses, v.scored, v.diff, v.pct]), [
    ['f', 3, 3, 6, 3, 0.5],
    ['m', 1, 1, 2, -3, 0.5],
  ]);
  // qualification: missing on an active player hides the key; missing only on a paused player keeps it
  const withNoClub = [...ps, { id: 'f', name: 'F', keys: { gender: 'm' } }];
  assert.deepEqual(standingsGroups(withNoClub, rounds).map(g => g.key), ['gender']);
  const pausedF = withNoClub.map(p => (p.id === 'f' ? { ...p, paused: true } : p));
  assert.deepEqual(standingsGroups(pausedF, rounds).map(g => g.key), ['club', 'gender']);
  // single-value attribute is hidden
  const oneGender = ps.map(p => ({ ...p, keys: { ...p.keys, gender: 'f' } }));
  assert.deepEqual(standingsGroups(oneGender, rounds).map(g => g.key), ['club']);
  // paused players' games still count toward their value
  const club2Paused = standingsGroups(ps.map(p => (['c', 'd', 'e'].includes(p.id) ? { ...p, paused: true } : p)), rounds).find(g => g.key === 'club');
  assert.deepEqual(club2Paused.values.map(v => [v.value, v.scored, v.diff]), [['1', 4, 12], ['2', 4, -12]]);
  // no scored games: scored 0, pct 0
  const unscored = standingsGroups(ps, [{ matches: [{ a: ['a', 'b'], b: ['c', 'd'] }], bench: ['e'] }])[0];
  assert.ok(unscored.values.every(v => v.scored === 0 && v.pct === 0 && v.diff === 0));
  // filtered subset re-ranks 1..n independently of global rank
  const subset = rankStandings(rows.filter(r => ['c', 'd', 'e'].includes(r.id)));
  assert.deepEqual(subset.map(r => [r.id, r.rank]), [['c', 1], ['d', 2], ['e', 3]]);
  const tied = rankStandings([
    { id: 'x', name: 'X', wins: 1, losses: 1, draws: 0, pct: 0.5, diff: 2 },
    { id: 'y', name: 'Y', wins: 1, losses: 1, draws: 0, pct: 0.5, diff: 2 },
    { id: 'z', name: 'Z', wins: 2, losses: 0, draws: 0, pct: 1, diff: 5 },
  ]);
  assert.deepEqual(tied.map(r => [r.id, r.rank]), [['z', 1], ['x', 2], ['y', 2]]);
});

test('standingsView: summary, groups and filtered rows in one pass', () => {
  const ps = [
    { id: 'a', name: 'A', keys: { club: '1' } },
    { id: 'b', name: 'B', keys: { club: '1' } },
    { id: 'c', name: 'C', keys: { club: '2' } },
    { id: 'd', name: 'D', keys: { club: '2' } },
  ];
  const unscored = standingsView(ps, [{ matches: [{ a: ['a'], b: ['b'] }], bench: ['c', 'd'] }]);
  assert.equal(unscored.summary, 'No scores yet');
  const rounds = [
    { matches: [{ a: ['a', 'b'], b: ['c', 'd'], sa: 11, sb: 5 }], bench: [] },
    { matches: [{ a: ['a', 'b'], b: ['c', 'd'], sa: 11, sb: 5 }], bench: [] },
  ];
  const all = standingsView(ps, rounds);
  assert.equal(all.summary, '2/2 matches scored · 2 rounds');
  assert.deepEqual(all.groups.map(g => g.key), ['club']);
  assert.equal(all.filter, null);
  // a valid filter re-ranks only the matching rows; a stale filter is dropped
  assert.equal(all.rows.find(r => r.id === 'c').rank, 3);
  const filtered = standingsView(ps, rounds, { key: 'club', value: '2' });
  assert.deepEqual(filtered.rows.map(r => [r.id, r.rank]), [['c', 1], ['d', 1]]);
  assert.deepEqual(filtered.filter, { key: 'club', value: '2' });
  assert.equal(standingsView(ps, rounds, { key: 'club', value: '9' }).filter, null);
});
