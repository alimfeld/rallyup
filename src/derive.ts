import { parseRules, evaluateRules } from './rules.ts';
import { computeStandings, hasScore, isMatchDone } from './standings.ts';
import type { History, Round, Rule, RuleMarks, State } from './types.ts';

// Pairing history is accumulated incrementally so deriving every round stays linear.
export function pairHistory(rounds: Round[]): History {
  const partner = new Map<string, number>(), opp = new Map<string, number>();
  const key = (a: string, b: string) => (a < b ? a + '|' + b : b + '|' + a);
  const inc = (map: Map<string, number>, a: string, b: string) => {
    const k = key(a, b);
    map.set(k, (map.get(k) || 0) + 1);
  };
  const addRound = (r: Round) => {
    for (const m of r.matches) {
      if (m.a.length > 1) inc(partner, m.a[0], m.a[1]);
      if (m.b.length > 1) inc(partner, m.b[0], m.b[1]);
      for (const x of m.a) for (const y of m.b) inc(opp, x, y);
    }
  };
  for (const r of rounds) addRound(r);
  return {
    partner: (a, b) => partner.get(key(a, b)) || 0,
    opp: (a, b) => opp.get(key(a, b)) || 0,
    addRound,
  };
}

// Rules and player attributes belong to the tournament as a whole; rounds only store matches and bench.
const rulesOf = (state?: Partial<State>) => parseRules(state?.rulesText ?? '').rules;

export function attrGetter(state?: Partial<State>) {
  const map = new Map((state?.players || []).map(p => [p.id, p.keys || {}] as const));
  return (id: string, key: string): string | undefined => map.get(id)?.[key];
}

export function nameGetter(state?: Partial<State>) {
  const map = new Map((state?.players || []).map(p => [p.id, p.name] as const));
  return (id: string): string => map.get(id) ?? id;
}

function chargesOf(
  rules: Rule[],
  round: Round | undefined,
  getAttr: (id: string, key: string) => string | undefined,
  history: History,
): Record<string, number> {
  if (!Array.isArray(round?.matches)) return {};
  const { charges } = evaluateRules(rules, round.matches, { getAttr, history });
  return Object.fromEntries(charges) as Record<string, number>;
}

export function roundCharges(round: Round, state: Partial<State>, priorRounds: Round[] = []) {
  return chargesOf(rulesOf(state), round, attrGetter(state), pairHistory(priorRounds));
}

function marksFor(
  rules: Rule[],
  round: Round | undefined,
  getAttr: (id: string, key: string) => string | undefined,
  nameOf: (id: string) => string,
  history: History,
): RuleMarks[] {
  const matches = round?.matches || [];
  return evaluateRules(rules, matches, { getAttr, nameOf, history }, { marks: true }).marks || [];
}

// Marks carry the tournament rules, violation count and plain-English text for each match.
export function roundViolationMarks(round: Round, state: Partial<State>, priorRounds: Round[] = []) {
  return marksFor(rulesOf(state), round, attrGetter(state), nameGetter(state), pairHistory(priorRounds));
}

// Marks for every round in one incremental pass so rendering stays linear.
export function roundViolationMarksAll(rounds: Round[], state: Partial<State>, rules = rulesOf(state)) {
  const getAttr = attrGetter(state);
  const nameOf = nameGetter(state);
  const history = pairHistory([]);
  return rounds.map(round => {
    const marks = marksFor(rules, round, getAttr, nameOf, history);
    history.addRound(round);
    return marks;
  });
}

export type RoundViolation = { rule: string; count: number; hard?: boolean };

// Requested round rule violations, aggregated per rule and derived from the same marks the UI shows.
export function roundViolations(round: Round, state: Partial<State>, priorRounds: Round[] = []): RoundViolation[] {
  const marks = roundViolationMarks(round, state, priorRounds);
  const out = new Map<string, { rule: string; count: number; hard: boolean; line: number }>();
  for (const m of marks) for (const where of ['match', 'a', 'b'] as const) for (const e of m[where]) {
    const key = `${e.rule.hard ? 1 : 0}|${e.rule.label}`;
    let o = out.get(key);
    if (!o) {
      o = { rule: e.rule.label, count: 0, hard: !!e.rule.hard, line: e.rule.line };
      out.set(key, o);
    }
    o.count += e.count;
  }
  return [...out.values()]
    .sort((x, y) => (y.hard ? 1 : 0) - (x.hard ? 1 : 0) || x.line - y.line)
    .map(({ rule, count, hard }): RoundViolation => (hard ? { rule, count, hard: true } : { rule, count }));
}

// All per-player / per-pair history derived from prior rounds in one linear pass.
// Used by the scheduler, the violation view and standings so they agree on the past.
export function deriveHistory(state: Partial<State>, rounds: Round[], rules = rulesOf(state)) {
  const activeIds = (state.players || []).filter(p => !p.paused).map(p => p.id);
  const getAttr = attrGetter(state);
  const counts = new Map<string, number>();
  // shortcut: per-rule history keyed by rule index; rules are locked once a round exists
  const histCharges: Map<string, number>[] = rules.map(() => new Map());
  // Eligible rounds, rounds missed while eligible, and calendar rounds since each active
  // player last played. Eligibility counts only rounds a player was actually present for.
  const missed = new Map<string, number>(activeIds.map(id => [id, 0]));
  const eligible = new Map<string, number>(activeIds.map(id => [id, 0]));
  const lastPlayed = new Map<string, number>(activeIds.map(id => [id, 0]));
  const history = pairHistory([]);
  rounds.forEach((r, i) => {
    const present = new Set(r.bench || []);
    const played = new Set<string>();
    for (const m of r.matches) {
      for (const id of m.a) { counts.set(id, (counts.get(id) || 0) + 1); present.add(id); played.add(id); }
      for (const id of m.b) { counts.set(id, (counts.get(id) || 0) + 1); present.add(id); played.add(id); }
    }
    for (const id of activeIds) {
      if (!present.has(id)) continue;
      eligible.set(id, (eligible.get(id) || 0) + 1);
      if (played.has(id)) lastPlayed.set(id, i + 1);
      else missed.set(id, (missed.get(id) || 0) + 1);
    }
    const { ruleCharges } = evaluateRules(rules, r.matches || [], { getAttr, history });
    ruleCharges.forEach((rc, i) => {
      for (const [id, n] of rc) histCharges[i].set(id, (histCharges[i].get(id) || 0) + n);
    });
    history.addRound(r);
  });
  const sincePlayed = new Map<string, number>(activeIds.map(id => [id, rounds.length - (lastPlayed.get(id) || 0)]));
  const active = (state.players || []).filter(p => !p.paused);
  const ranks = new Map(computeStandings(active, rounds).map(row => [row.id, row.rank] as const));
  return { counts, missed, eligible, sincePlayed, histCharges, history, ranks };
}

export function roundSummary(state: State, ri: number) {
  const r = state.rounds[ri];
  const done = r.matches.filter(isMatchDone).length;
  return `${done}/${r.matches.length} scored`;
}

export { hasScore };
