import { expect, test } from 'vitest';
import type { Round } from '../src/types.ts';

import { generateRound, canGenerate } from '../src/schedule.ts';
import { computeStandings, rankStandings, standingsGroups, standingsView, isMatchDone, hasScore } from '../src/standings.ts';

import { modeLabel, scoreFromInput } from '../src/model.ts';
import { players, seeded } from './helpers.ts';

test('standings, match done, canGenerate, modeLabel', () => {
  const ps = players(12);
  expect(canGenerate({ mode: 'doubles' as const, courts: 1, players: ps.slice(0, 4), rounds: [] as Round[] })).toBe(true);
  expect(canGenerate({ mode: 'doubles' as const, courts: 1, players: ps.slice(0, 3), rounds: [] as Round[] })).toBe(false);
  expect(canGenerate({ mode: 'fixed' as const, courts: 1, players: ps.slice(0, 2), rounds: [] as Round[] })).toBe(true);
  expect(canGenerate({ mode: 'doubles' as const, courts: 1, players: ps.slice(0, 4).map((p, i) => ({ ...p, paused: i < 2 })), rounds: [] as Round[] })).toBe(false);
  const fresh = generateRound({ mode: 'doubles' as const, courts: 1, players: ps.slice(0, 4), rulesText: '', rounds: [] as Round[] }, seeded(1))!;
  expect(isMatchDone(fresh.matches[0])).toBe(false);
  fresh.matches[0].sa = 0; fresh.matches[0].sb = 0;
  expect(isMatchDone(fresh.matches[0])).toBe(true);
  const st = computeStandings(players(5), [{
    matches: [
      { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 5 },
      { a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 5, sb: 5 },
      { a: ['p1', 'p2'], b: ['p3', 'p4'] },
    ], bench: [],
  }]);
  expect(st.map(r => r.rank)).toEqual([1, 1, 3, 3, 5]);
  expect(st.slice(0, 4).map(r => [r.played, r.wins, r.losses, r.draws, r.diff, r.pct])).toEqual([
    [3, 1, 0, 1, 6, 0.75],
    [3, 1, 0, 1, 6, 0.75],
    [3, 0, 1, 1, -6, 0.25],
    [3, 0, 1, 1, -6, 0.25],
  ]);
  expect(hasScore('  ')).toBe(false);
  expect(hasScore(0)).toBe(true);
  expect(hasScore(11)).toBe(true);
  expect(hasScore('11'), 'scores are numbers, not strings').toBe(false);
  expect(hasScore('x')).toBe(false);
  expect(hasScore(true)).toBe(false);
  expect(hasScore([])).toBe(false);
  expect(hasScore(null)).toBe(false);
  expect(scoreFromInput('')!).toBe(null);
  expect(scoreFromInput('-1')!).toBe(0);
  expect(scoreFromInput('1.5')!).toBe(2);
  expect(scoreFromInput('12')!).toBe(12);
  expect(scoreFromInput('1e999')!).toBe(null);
  expect(scoreFromInput('abc')!).toBe(null);
  expect(modeLabel({ mode: 'fixed' as const })).toBe('Fixed sides');
  expect(modeLabel({ mode: 'doubles' as const })).toBe('Doubles');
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
  const row = (id: string) => rows.find(r => r.id === id)!;
  // roundsActive counts bench, roundsPlayed and played only count matches
  expect([row('a').roundsPlayed, row('a').roundsActive, row('a').played]).toEqual([2, 2, 2]);
  expect([row('e').roundsPlayed, row('e').roundsActive, row('e').played]).toEqual([0, 1, 0]);
  // unscored rounds still count as active
  const unp = computeStandings(ps, [{ matches: [{ a: ['a', 'b'], b: ['c', 'd'] }], bench: ['e'] }]);
  expect([unp.find(r => r.id === 'a')!.roundsActive, unp.find(r => r.id === 'a')!.roundsPlayed]).toEqual([1, 1]);
  // groups: game-weighted win %, summed diff, sorted win% then diff then value
  const groups = standingsGroups(ps, rounds);
  expect(groups.map(g => g.key)).toEqual(['club', 'gender']);
  const club = groups[0].values;
  expect(club.map(v => [v.value, v.wins, v.losses, v.scored, v.diff, v.pct])).toEqual([
    ['1', 3, 1, 4, 12, 0.75],
    ['2', 1, 3, 4, -12, 0.25],
  ]);
  // same-value opponents count both ways: gender f 3W-3L, diff +3; m 1W-1L, diff -3
  const gender = groups[1].values;
  expect(gender.map(v => [v.value, v.wins, v.losses, v.scored, v.diff, v.pct])).toEqual([
    ['f', 3, 3, 6, 3, 0.5],
    ['m', 1, 1, 2, -3, 0.5],
  ]);
  // qualification: missing on an active player hides the key; missing only on a paused player keeps it
  const withNoClub = [...ps, { id: 'f', name: 'F', keys: { gender: 'm' } }];
  expect(standingsGroups(withNoClub, rounds).map(g => g.key)).toEqual(['gender']);
  const pausedF = withNoClub.map(p => (p.id === 'f' ? { ...p, paused: true } : p));
  expect(standingsGroups(pausedF, rounds).map(g => g.key)).toEqual(['club', 'gender']);
  // single-value attribute is hidden
  const oneGender = ps.map(p => ({ ...p, keys: { ...p.keys, gender: 'f' } }));
  expect(standingsGroups(oneGender, rounds).map(g => g.key)).toEqual(['club']);
  // paused players' games still count toward their value
  const club2Paused = standingsGroups(ps.map(p => (['c', 'd', 'e'].includes(p.id) ? { ...p, paused: true } : p)), rounds).find(g => g.key === 'club')!;
  expect(club2Paused.values.map(v => [v.value, v.scored, v.diff])).toEqual([['1', 4, 12], ['2', 4, -12]]);
  // no scored games: scored 0, pct 0
  const unscored = standingsGroups(ps, [{ matches: [{ a: ['a', 'b'], b: ['c', 'd'] }], bench: ['e'] }])[0];
  expect(unscored.values.every(v => v.scored === 0 && v.pct === 0 && v.diff === 0)).toBeTruthy();
  // filtered subset re-ranks 1..n independently of global rank
  const subset = rankStandings(rows.filter(r => ['c', 'd', 'e'].includes(r.id)));
  expect(subset.map(r => [r.id, r.rank])).toEqual([['c', 1], ['d', 2], ['e', 3]]);
  const tied = rankStandings([
    { id: 'x', name: 'X', wins: 1, losses: 1, draws: 0, pct: 0.5, diff: 2 },
    { id: 'y', name: 'Y', wins: 1, losses: 1, draws: 0, pct: 0.5, diff: 2 },
    { id: 'z', name: 'Z', wins: 2, losses: 0, draws: 0, pct: 1, diff: 5 },
  ]);
  expect(tied.map(r => [r.id, r.rank])).toEqual([['z', 1], ['x', 2], ['y', 2]]);
});

test('standingsView: summary, groups and filtered rows in one pass', () => {
  const ps = [
    { id: 'a', name: 'A', keys: { club: '1' } },
    { id: 'b', name: 'B', keys: { club: '1' } },
    { id: 'c', name: 'C', keys: { club: '2' } },
    { id: 'd', name: 'D', keys: { club: '2' } },
  ];
  const unscored = standingsView(ps, [{ matches: [{ a: ['a'], b: ['b'] }], bench: ['c', 'd'] }]);
  expect(unscored.summary).toBe('No scores yet');
  const rounds = [
    { matches: [{ a: ['a', 'b'], b: ['c', 'd'], sa: 11, sb: 5 }], bench: [] },
    { matches: [{ a: ['a', 'b'], b: ['c', 'd'], sa: 11, sb: 5 }], bench: [] },
  ];
  const all = standingsView(ps, rounds);
  expect(all.summary).toBe('2/2 matches scored · 2 rounds');
  expect(all.groups.map(g => g.key)).toEqual(['club']);
  expect(all.filter).toBe(null);
  // a valid filter re-ranks only the matching rows; a stale filter is dropped
  expect(all.rows.find(r => r.id === 'c')!.rank).toBe(3);
  const filtered = standingsView(ps, rounds, { key: 'club', value: '2' });
  expect(filtered.rows.map(r => [r.id, r.rank])).toEqual([['c', 1], ['d', 1]]);
  expect(filtered.filter).toEqual({ key: 'club', value: '2' });
  expect(standingsView(ps, rounds, { key: 'club', value: '9' }).filter).toBe(null);
});
