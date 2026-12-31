import { RULE_TYPES, countRuleViolations } from './rules.js';
import { pairHistory, attrGetter, roundSnapshot } from './history.js';
import { hasScore } from './standings.js';

function roundRules(round) {
  return Array.isArray(round?.rules) ? round.rules : [];
}

// Requested round charges, derived from the round's own rules/attribute snapshot and prior rounds.
/**
 * @param {import('./types').Round} round
 * @param {import('./types').TournamentState} state
 * @param {any} history
 * @returns {Record<string, number>}
 */
export function roundChargesWithHistory(round, state, history) {
  /** @type {Record<string, number>} */
  const charges = {};
  if (!Array.isArray(round?.rules)) return charges;
  const getAttr = attrGetter(roundSnapshot(round), state);
  const inRound = new Set([...(round.bench || []), ...(round.matches || []).flatMap(m => [...m.a, ...m.b])]);
  for (const rule of round.rules) {
    if (rule.hard || !RULE_TYPES[rule.type]?.evaluate) continue;
    const { unitCharges } = countRuleViolations(rule, round.matches || [], getAttr, history);
    for (const [team, n] of unitCharges) {
      for (const id of team) if (inRound.has(id)) charges[id] = (charges[id] || 0) + n;
    }
  }
  return charges;
}

export function roundCharges(round, state, priorRounds = []) {
  return roundChargesWithHistory(round, state, pairHistory(priorRounds));
}

function marksForRound(round, state, history) {
  const matches = round?.matches || [];
  const getAttr = attrGetter(roundSnapshot(round), state);
  const marks = matches.map(() => ({ match: [], a: [], b: [] }));
  for (const r of roundRules(round)) countRuleViolations(r, matches, getAttr, history, marks);
  return marks;
}

// Attribute each rule break to a match (against / repeat-opponent rules) or a side
// (with / repeat-partner rules), using the round's rules/keys snapshot and prior rounds.
export function roundViolationMarks(round, state, priorRounds = []) {
  return marksForRound(round, state, pairHistory(priorRounds));
}

// Marks for every round in one incremental pass so rendering stays linear.
export function roundViolationMarksAll(rounds, state) {
  const history = pairHistory([]);
  return rounds.map(round => {
    const marks = marksForRound(round, state, history);
    history.addRound(round);
    return marks;
  });
}

// Requested round rule violations, aggregated per rule and derived from the same marks the UI shows.
export function roundViolations(round, state, priorRounds = []) {
  const marks = roundViolationMarks(round, state, priorRounds);
  const out = new Map();
  const add = (mi, where) => {
    for (const e of marks[mi][where] || []) {
      const key = `${e.rule.hard ? 1 : 0}|${e.rule.label}`;
      let o = out.get(key);
      if (!o) out.set(key, o = { rule: e.rule.label, count: 0, hard: !!e.rule.hard, line: e.rule.line });
      o.count += e.count;
    }
  };
  marks.forEach((_, mi) => { for (const where of ['match', 'a', 'b']) add(mi, where); });
  return [...out.values()]
    .sort((x, y) => (y.hard ? 1 : 0) - (x.hard ? 1 : 0) || x.line - y.line)
    .map(({ rule, count, hard }) => (hard ? { rule, count, hard: true } : { rule, count }));
}

export { hasScore };
