import { parseRulesCached, evaluateRules } from './rules.js';
import { computeStandings, hasScore, isMatchDone } from './standings.js';

// Pairing history is accumulated incrementally so deriving every round stays linear.
export function pairHistory(rounds) {
  const partner = new Map(), opp = new Map();
  const key = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  const inc = (map, a, b) => { const k = key(a, b); map.set(k, (map.get(k) || 0) + 1); };
  const addRound = r => { for (const m of r.matches) {
    if (m.a.length > 1) inc(partner, m.a[0], m.a[1]);
    if (m.b.length > 1) inc(partner, m.b[0], m.b[1]);
    for (const x of m.a) for (const y of m.b) inc(opp, x, y);
  } };
  for (const r of rounds) addRound(r);
  return {
    partner: (a, b) => partner.get(key(a, b)) || 0,
    opp: (a, b) => opp.get(key(a, b)) || 0,
    addRound,
  };
}

// Rules and player attributes belong to the tournament as a whole; rounds only store matches and bench.
const rulesOf = state => parseRulesCached(state?.rulesText ?? '').rules;

export function attrGetter(state) {
  const map = new Map((state?.players || []).map(p => [p.id, p.keys || {}]));
  return (id, key) => map.get(id)?.[key];
}

function chargesOf(rules, round, state, history) {
  if (!Array.isArray(round?.matches)) return {};
  const { charges } = evaluateRules(rules, round.matches, { getAttr: attrGetter(state), history });
  return Object.fromEntries(charges);
}

export function roundCharges(round, state, priorRounds = []) {
  return chargesOf(rulesOf(state), round, state, pairHistory(priorRounds));
}

function marksFor(rules, round, state, history) {
  const matches = round?.matches || [];
  return evaluateRules(rules, matches, { getAttr: attrGetter(state), history }, { marks: true }).marks || [];
}

// Attribute each rule break to a match (against / repeat-opponent rules) or a side
// (with / repeat-partner rules), using the tournament rules and current player attributes.
export function roundViolationMarks(round, state, priorRounds = []) {
  return marksFor(rulesOf(state), round, state, pairHistory(priorRounds));
}

// Marks for every round in one incremental pass so rendering stays linear.
export function roundViolationMarksAll(rounds, state) {
  const rules = rulesOf(state);
  const history = pairHistory([]);
  return rounds.map(round => {
    const marks = marksFor(rules, round, state, history);
    history.addRound(round);
    return marks;
  });
}

// Requested round rule violations, aggregated per rule and derived from the same marks the UI shows.
export function roundViolations(round, state, priorRounds = []) {
  const marks = roundViolationMarks(round, state, priorRounds);
  const out = new Map();
  const add = (mi, where) => {
    for (const e of marks[mi]?.[where] || []) {
      const key = `${e.rule.hard ? 1 : 0}|${e.rule.label}`;
      let o = out.get(key);
      if (!o) out.set(key, o = { rule: e.rule.label, count: 0, hard: !!e.rule.hard, line: e.rule.line });
      o.count += e.count;
    }
  };
  marks.forEach((_, mi) => { add(mi, 'match'); add(mi, 'a'); add(mi, 'b'); });
  return [...out.values()]
    .sort((x, y) => (y.hard ? 1 : 0) - (x.hard ? 1 : 0) || x.line - y.line)
    .map(({ rule, count, hard }) => (hard ? { rule, count, hard: true } : { rule, count }));
}

/**
 * All per-player / per-pair history derived from prior rounds in one linear pass.
 * Used by the scheduler, the violation view and standings so they agree on the past.
 * @param {import('./types').TournamentState} state
 * @param {import('./types').Round[]} rounds
 */
export function deriveHistory(state, rounds) {
  const rules = rulesOf(state);
  const active = (state.players || []).filter(p => !p.paused);
  const activeIds = active.map(p => p.id);
  const counts = new Map();
  const lastBench = new Map();
  const histBurden = new Map();
  // Rounds missed while eligible, seeded across late joiners and returning players
  // so they start level with the current roster instead of entering with a 0 backlog.
  /** @type {Map<string, number>} */
  const missed = new Map(activeIds.map(id => [id, 0]));
  const wasPresent = new Map(activeIds.map(id => [id, false]));
  const levelMissed = (peers, targets) => {
    const top = peers.reduce((m, id) => Math.max(m, missed.get(id) ?? 0), 0);
    for (const id of targets) missed.set(id, top);
  };
  const history = pairHistory([]);
  rounds.forEach((r, i) => {
    const present = new Set(r.bench || []);
    const played = new Set();
    for (const m of r.matches) {
      for (const id of m.a) { counts.set(id, (counts.get(id) || 0) + 1); present.add(id); played.add(id); }
      for (const id of m.b) { counts.set(id, (counts.get(id) || 0) + 1); present.add(id); played.add(id); }
    }
    for (const id of r.bench || []) lastBench.set(id, i + 1);
    const here = activeIds.filter(id => present.has(id));
    levelMissed(here.filter(id => wasPresent.get(id)), here.filter(id => !wasPresent.get(id)));
    for (const id of here) {
      if (!played.has(id)) missed.set(id, (missed.get(id) ?? 0) + 1);
      wasPresent.set(id, true);
    }
    for (const id of activeIds) if (!present.has(id)) wasPresent.set(id, false);
    const charges = chargesOf(rules, r, state, history);
    for (const [id, n] of Object.entries(charges)) histBurden.set(id, (histBurden.get(id) || 0) + n);
    history.addRound(r);
  });
  const lastRound = rounds[rounds.length - 1];
  const presentLast = lastRound
    ? new Set([...(lastRound.bench || []), ...lastRound.matches.flatMap(m => [...m.a, ...m.b])])
    : null;
  if (presentLast) {
    // Anyone absent from the latest round (new or back from a pause) counts as just rested.
    for (const id of activeIds) if (!presentLast.has(id)) lastBench.set(id, rounds.length);
    levelMissed(
      activeIds.filter(id => presentLast.has(id)),
      activeIds.filter(id => !presentLast.has(id)),
    );
  }
  const preferPlay = new Set(rounds.length ? (rounds[rounds.length - 1].bench || []) : []);
  const ranks = new Map(computeStandings(active, rounds).map(row => [row.id, row.rank]));
  return { counts, missed, lastBench, histBurden, preferPlay, history, ranks };
}

export function roundSummary(state, ri) {
  const r = state.rounds[ri];
  const done = r.matches.filter(isMatchDone).length;
  return `${done}/${r.matches.length} scored`;
}

export { hasScore };
