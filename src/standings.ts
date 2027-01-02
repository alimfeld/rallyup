import type {
  Match, Player, RankableRow, Round, StandingGroup, StandingRow, StandingsFilter, StandingsView, StandingValue,
} from './types.ts';

export const hasScore = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const fmtPct = (p: number) => Math.round(p * 1000) / 10 + '%';
export const fmtDiff = (d: number) => (d > 0 ? '+' + d : String(d));

export function isMatchDone(m: Match) {
  return hasScore(m.sa) && hasScore(m.sb);
}

// Ranked by win %, then point difference (draws count as half a win).
function rankRows<T extends RankableRow>(rows: T[]): (T & { rank: number })[] {
  const scored = (x: RankableRow) => x.wins + x.losses + x.draws;
  const same = (x: RankableRow, y: RankableRow) =>
    !!scored(x) === !!scored(y) &&
    Math.abs(x.pct - y.pct) <= 1e-9 && x.diff === y.diff;
  const sorted = rows.sort((x, y) =>
    (scored(y) ? 1 : 0) - (scored(x) ? 1 : 0) ||
    y.pct - x.pct || y.diff - x.diff || x.name.localeCompare(y.name));
  let prev: RankableRow | null = null, prevRank = 0;
  sorted.forEach((row, i) => {
    if (!prev || !same(row, prev)) { prevRank = i + 1; prev = row; }
    row.rank = prevRank;
  });
  return sorted as (T & { rank: number })[];
}

// Re-rank a subset (e.g. a filtered standings view) with the same rules.
export function rankStandings<T extends RankableRow>(rows: T[]) {
  return rankRows(rows);
}

export function computeStandings(players: Player[], rounds: Round[]): StandingRow[] {
  const rows = new Map<string, StandingRow>(players.map(p => [p.id, {
    id: p.id, name: p.name, points: 0, against: 0, wins: 0, losses: 0, draws: 0,
    played: 0, diff: 0, pct: 0, roundsPlayed: 0, roundsActive: 0, rank: 0,
  }]));
  for (const r of rounds) {
    const inMatch = new Set<string>();
    for (const m of r.matches) {
      const done = isMatchDone(m);
      const sa = done ? m.sa! : 0, sb = done ? m.sb! : 0;
      const add = (x: StandingRow, sf: number, sA: number) => {
        x.played++;
        if (!done) return;
        x.points += sf; x.against += sA;
        if (sf > sA) x.wins++; else if (sf < sA) x.losses++; else x.draws++;
      };
      for (const id of m.a) { const x = rows.get(id); if (x) { add(x, sa, sb); inMatch.add(id); } }
      for (const id of m.b) { const x = rows.get(id); if (x) { add(x, sb, sa); inMatch.add(id); } }
    }
    const bench = new Set(r.bench || []);
    for (const [id, x] of rows) {
      if (!inMatch.has(id) && !bench.has(id)) continue;
      x.roundsActive++;
      if (inMatch.has(id)) x.roundsPlayed++;
    }
  }
  for (const x of rows.values()) {
    x.diff = x.points - x.against;
    const n = x.wins + x.losses + x.draws;
    if (n) x.pct = (x.wins + x.draws / 2) / n;
  }
  return rankRows([...rows.values()]);
}

// Attribute values that can be filtered on standings: keys every active player
// has a value for, with at least two distinct values. Each value aggregates the
// game-weighted win % and point diff of all players holding it.
export function standingsGroups(players: Player[], rounds: Round[], rows = computeStandings(players, rounds)): StandingGroup[] {
  const byId = new Map(players.map(p => [p.id, p]));
  const active = players.filter(p => !p.paused);
  const keys = [...new Set(players.flatMap(p => Object.keys(p.keys || {})))].sort((a, b) => a.localeCompare(b));
  const groups: StandingGroup[] = [];
  for (const key of keys) {
    if (!active.every(p => p.keys?.[key])) continue;
    const vals = new Map<string, StandingValue>();
    for (const r of rows) {
      const value = byId.get(r.id)?.keys?.[key];
      if (!value) continue;
      let g = vals.get(value);
      if (!g) {
        g = { value, wins: 0, losses: 0, draws: 0, scored: 0, diff: 0, pct: 0 };
        vals.set(value, g);
      }
      g.wins += r.wins; g.losses += r.losses; g.draws += r.draws; g.diff += r.diff;
    }
    if (vals.size < 2) continue;
    const values = [...vals.values()];
    for (const g of values) {
      g.scored = g.wins + g.losses + g.draws;
      if (g.scored) g.pct = (g.wins + g.draws / 2) / g.scored;
    }
    values.sort((x, y) => y.pct - x.pct || y.diff - x.diff || x.value.localeCompare(y.value));
    groups.push({ key, values });
  }
  return groups;
}

// Narrow an unfiltered standings view to one attribute value and re-rank the matching rows.
// A filter that no longer matches any displayed group is dropped.
export function filteredStandings(
  view: StandingsView,
  players: Player[],
  filter: { key: string; value: string } | null,
): StandingsView {
  const group = filter && view.groups.find(g => g.key === filter.key && g.values.some(v => v.value === filter.value));
  if (!group) return { ...view, filter: null };
  const keys = new Map(players.map(p => [p.id, p.keys?.[filter.key]]));
  return {
    ...view,
    rows: rankStandings(view.rows.filter(r => keys.get(r.id) === filter.value)),
    filter,
  };
}

// Everything the Standings screen renders, in one pass.
export function standingsView(players: Player[], rounds: Round[], filter: StandingsFilter = null): StandingsView {
  const all = computeStandings(players, rounds);
  const total = rounds.reduce((n, r) => n + r.matches.length, 0);
  const done = rounds.reduce((n, r) => n + r.matches.filter(isMatchDone).length, 0);
  const summary = done ? `${done}/${total} matches scored · ${rounds.length} round${rounds.length === 1 ? '' : 's'}` : 'No scores yet';
  const view: StandingsView = { summary, groups: standingsGroups(players, rounds, all), rows: all, filter: null };
  return filter ? filteredStandings(view, players, filter) : view;
}
