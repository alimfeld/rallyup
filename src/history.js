import { parseRules, evaluateRules } from './rules.js';
import { computeStandings } from './standings.js';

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

// Round key snapshots are plain { id: { key: value } } objects; anything else falls back to live players.
export function roundSnapshot(round) {
  return round?.keys && typeof round.keys === 'object' && !Array.isArray(round.keys) ? round.keys : null;
}

export function attrGetter(snapshot, state) {
  const map = snapshot
    ? new Map(Object.entries(snapshot).map(([id, keys]) => [id, keys && typeof keys === 'object' ? keys : {}]))
    : new Map((state?.players || []).map(p => [p.id, p.keys || {}]));
  return (id, key) => map.get(id)?.[key];
}

// Requested round charges, derived from the round's own rules/attribute snapshot and prior rounds.
/**
 * @param {import('./types').Round} round
 * @param {import('./types').TournamentState} state
 * @param {any} history
 * @returns {Record<string, number>}
 */
export function roundChargesWithHistory(round, state, history) {
  if (typeof round?.rulesText !== 'string' || !Array.isArray(round.matches)) return {};
  const rules = parseRules(round.rulesText).rules;
  const { charges } = evaluateRules(rules, round.matches, {
    getAttr: attrGetter(roundSnapshot(round), state), history,
  });
  return Object.fromEntries(charges);
}

/**
 * All per-player / per-pair history derived from prior rounds in one linear pass.
 * Used by the scheduler, the violation view and standings so they agree on the past.
 * @param {import('./types').TournamentState} state
 * @param {import('./types').Round[]} rounds
 */
export function deriveHistory(state, rounds) {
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
    const level = here.reduce((max, id) => (wasPresent.get(id) ? Math.max(max, missed.get(id) ?? 0) : max), 0);
    for (const id of here) {
      if (!wasPresent.get(id)) missed.set(id, level);
      if (!played.has(id)) missed.set(id, (missed.get(id) ?? 0) + 1);
      wasPresent.set(id, true);
    }
    for (const id of activeIds) if (!present.has(id)) wasPresent.set(id, false);
    const charges = roundChargesWithHistory(r, state, history);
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
    const peers = activeIds.filter(id => presentLast.has(id));
    const level = peers.reduce((m, id) => Math.max(m, missed.get(id) ?? 0), 0);
    for (const id of activeIds) if (!presentLast.has(id)) missed.set(id, level);
  }
  const preferPlay = new Set(rounds.length ? (rounds[rounds.length - 1].bench || []) : []);
  const ranks = new Map(computeStandings(active, rounds).map(row => [row.id, row.rank]));
  return { counts, missed, lastBench, histBurden, preferPlay, history, ranks };
}
