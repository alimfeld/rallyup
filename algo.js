export const hasScore = v => v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v));
export function isMatchDone(m) {
  return hasScore(m.sa) && hasScore(m.sb);
}

// Ranked by win %, then point difference (draws count as half a win).
// order: optional list of ids used to break ties before falling back to name.
export function computeStandings(players, rounds, order) {
  const rows = new Map(players.map(p => [p.id, { id: p.id, name: p.name, points: 0, against: 0, wins: 0, losses: 0, draws: 0, played: 0, diff: 0, pct: 0 }]));
  for (const r of rounds) for (const m of r.matches) {
    const done = isMatchDone(m);
    const sa = done ? Number(m.sa) : 0, sb = done ? Number(m.sb) : 0;
    const add = (x, sf, sA) => {
      x.played++;
      if (!done) return;
      x.points += sf; x.against += sA;
      if (sf > sA) x.wins++; else if (sf < sA) x.losses++; else x.draws++;
    };
    for (const id of m.a) { const x = rows.get(id); if (x) add(x, sa, sb); }
    for (const id of m.b) { const x = rows.get(id); if (x) add(x, sb, sa); }
  }
  const scored = x => x.wins + x.losses + x.draws;
  for (const x of rows.values()) {
    x.diff = x.points - x.against;
    if (scored(x)) x.pct = (x.wins + x.draws / 2) / scored(x);
  }
  const same = (x, y) =>
    !!scored(x) === !!scored(y) &&
    Math.abs(x.pct - y.pct) <= 1e-9 && x.diff === y.diff;
  const pos = order ? new Map(order.map((id, i) => [id, i])) : null;
  const tie = (x, y) => (pos ? (pos.get(x.id) ?? 1e9) - (pos.get(y.id) ?? 1e9) : 0);
  const sorted = [...rows.values()].sort((x, y) =>
    (scored(y) ? 1 : 0) - (scored(x) ? 1 : 0) ||
    y.pct - x.pct || y.diff - x.diff || tie(x, y) || x.name.localeCompare(y.name));
  let prev = null, prevRank = 0;
  sorted.forEach((row, i) => {
    if (!prev || !same(row, prev)) { prevRank = i + 1; prev = row; }
    row.rank = prevRank;
  });
  return sorted;
}

const TAG_RE = /^[\p{L}\p{N}_-]+$/u;

function parseTagToken(token) {
  if (!token || token[0] !== '#') return null;
  const body = token.slice(1);
  return TAG_RE.test(body) ? body.toLowerCase() : null;
}

// Rules are one per line:
//   [hard:|soft [N]:] #a [not] with|against #b
//   [hard:|soft [N]:] not repeat partner|opponent
//   [soft [N]:] balance teams|matches
// Unmarked rules are soft priority 1; higher N is more important.
export function parseRules(text) {
  const rules = [], errors = [];
  const lines = String(text || '').split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = idx + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    let hard = false, priority = 1, body = trimmed;
    const prefix = trimmed.match(/^(hard|soft(?:\s+\d+)?)\s*:\s*(.*)$/i);
    if (prefix) {
      const head = prefix[1].toLowerCase();
      body = prefix[2].trim();
      if (head === 'hard') { hard = true; priority = null; }
      else {
        const num = head.match(/^soft\s+(\d+)$/);
        priority = num ? Number(num[1]) : 1;
        if (priority < 1) { errors.push({ line, message: 'Priority must be a positive integer' }); return; }
      }
    }
    if (!body) { errors.push({ line, message: 'Missing rule' }); return; }
    const parts = body.split(/\s+/);
    const lower = parts.map(x => x.toLowerCase());
    const t1 = parseTagToken(parts[0]);
    const t2 = parseTagToken(parts[parts.length - 1]);
    const looksTagged = parts[0][0] === '#' || parts[parts.length - 1][0] === '#';
    let rule = null;
    if (looksTagged) {
      let neg = false, assoc = null;
      if (parts.length === 3 && (lower[1] === 'with' || lower[1] === 'against')) assoc = lower[1];
      else if (parts.length === 4 && lower[1] === 'not' && (lower[2] === 'with' || lower[2] === 'against')) { neg = true; assoc = lower[2]; }
      if (!assoc) errors.push({ line, message: 'Expected #a [not] with|against #b' });
      else if (!t1 || !t2) errors.push({ line, message: 'Tags use letters, digits, _ or - after #' });
      else {
        rule = { type: assoc, a: t1, b: t2, neg, hard, priority, line, label: `#${t1}${neg ? ' not' : ''} ${assoc} #${t2}` };
      }
    } else if (lower[0] === 'not' && lower[1] === 'repeat' && lower.length === 3 && (lower[2] === 'partner' || lower[2] === 'opponent')) {
      rule = { type: lower[2] === 'partner' ? 'repeat-partner' : 'repeat-opponent', hard, priority, line, label: `not repeat ${lower[2]}` };
    } else if (lower[0] === 'balance' && lower.length === 2 && (lower[1] === 'teams' || lower[1] === 'matches')) {
      const type = lower[1] === 'teams' ? 'balance-teams' : 'balance-matches';
      if (hard) errors.push({ line, message: 'Objectives cannot be hard' });
      else rule = { type, hard: false, priority, line, label: `balance ${lower[1]}` };
    } else {
      errors.push({ line, message: 'Unknown rule' });
    }
    if (rule) rules.push(rule);
  });
  return { rules, errors };
}

export function validateRules(state, parsed = parseRules(state.rules)) {
  const mode = state.mode === 'fixed' ? 'fixed' : 'rotating';
  const errors = [...parsed.errors];
  for (const r of parsed.rules) {
    if (mode === 'fixed' && (r.type === 'with' || r.type === 'repeat-partner')) {
      errors.push({ line: r.line, message: 'Partner rules require Rotating partners' });
    } else if (mode === 'fixed' && r.type === 'balance-teams') {
      errors.push({ line: r.line, message: 'balance teams requires Rotating partners' });
    }
  }
  const activeTags = new Set();
  for (const p of state.players || []) {
    if ((state.paused || []).includes(p.id)) continue;
    for (const t of p.tags || []) activeTags.add(t);
  }
  const missing = new Map();
  for (const r of parsed.rules) {
    for (const t of [r.a, r.b]) {
      if (t && !activeTags.has(t) && !missing.has(t)) missing.set(t, r.line);
    }
  }
  const unit = mode === 'fixed' ? 'side' : 'player';
  const warnings = [...missing].map(([tag, line]) => ({ line, message: `No active ${unit} has #${tag}` }));
  return { errors, warnings };
}

export function needsScores(state, parsed = parseRules(state.rules)) {
  return parsed.rules.some(r => r.type === 'balance-teams' || r.type === 'balance-matches');
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function choose(n, k) {
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 1; i <= k; i++) r = r * (n - k + i) / i;
  return Math.round(r);
}

function pairingCount(n) {
  let r = 1;
  for (let x = n - 1; x > 1; x -= 2) r *= x;
  return r;
}

function pairHistory(rounds) {
  const partner = new Map(), opp = new Map();
  const key = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  const inc = (map, a, b) => { const k = key(a, b); map.set(k, (map.get(k) || 0) + 1); };
  for (const r of rounds) for (const m of r.matches) {
    if (m.a.length > 1) inc(partner, m.a[0], m.a[1]);
    if (m.b.length > 1) inc(partner, m.b[0], m.b[1]);
    for (const x of m.a) for (const y of m.b) inc(opp, x, y);
  }
  return {
    partner: (a, b) => partner.get(key(a, b)) || 0,
    opp: (a, b) => opp.get(key(a, b)) || 0,
  };
}

function* pairings(list) {
  if (!list.length) { yield []; return; }
  const [first, ...rest] = list;
  for (let i = 0; i < rest.length; i++) {
    const next = rest[i];
    const rem = rest.slice(0, i).concat(rest.slice(i + 1));
    for (const p of pairings(rem)) yield [[first, next], ...p];
  }
}

function* combinations(arr, k, start = 0, out = []) {
  if (out.length === k) { yield out.slice(); return; }
  for (let i = start; i <= arr.length - (k - out.length); i++) {
    out.push(arr[i]);
    yield* combinations(arr, k, i + 1, out);
    out.pop();
  }
}

// All size-k matchings (k disjoint pairs) from list.
function* matchings(list, k) {
  if (k === 0) { yield []; return; }
  if (list.length < 2 * k) return;
  const [first, ...rest] = list;
  if (rest.length >= 2 * k) yield* matchings(rest, k);
  for (let j = 0; j < rest.length; j++) {
    const rem = rest.slice(0, j).concat(rest.slice(j + 1));
    if (rem.length < 2 * (k - 1)) continue;
    for (const m of matchings(rem, k - 1)) yield [[first, rest[j]], ...m];
  }
}

function* fixedCandidates(items, k) {
  for (const matching of matchings(items, k)) {
    yield matching.map(([u, v]) => ({ a: [u], b: [v] }));
  }
}

function* rotatingCandidates(items, k) {
  for (const subset of combinations(items, 4 * k)) {
    for (const teams of pairings(subset)) {
      for (const matching of pairings(teams)) {
        yield matching.map(([t1, t2]) => ({ a: t1, b: t2 }));
      }
    }
  }
}

function randomPairs(items, rng) {
  const a = shuffle(items.slice(), rng);
  const pairs = [];
  for (let i = 0; i < a.length; i += 2) pairs.push([a[i], a[i + 1]]);
  return pairs;
}

function sampleCandidate(items, k, mode, counts, rng) {
  const need = mode === 'fixed' ? 2 * k : 4 * k;
  let chosen;
  if (rng() < 0.55) {
    chosen = shuffle(items.slice(), rng).slice(0, need);
  } else {
    const keyed = items.map(id => ({ id, key: (counts.get(id) || 0) + rng() * 1.5 }));
    keyed.sort((a, b) => a.key - b.key);
    chosen = keyed.slice(0, need).map(x => x.id);
  }
  if (mode === 'fixed') {
    return randomPairs(chosen, rng).map(([u, v]) => ({ a: [u], b: [v] }));
  }
  const teams = randomPairs(chosen, rng);
  return randomPairs(teams, rng).map(([t1, t2]) => ({ a: t1, b: t2 }));
}

// shortcut: exact enumeration below EXACT_LIMIT; larger fields use randomized
// sampling capped by SAMPLE_TRIALS/time. Upgrade to a real local search if large
// constrained fields become common.
const EXACT_LIMIT = 20000;
const SAMPLE_TRIALS = 4000;
const SAMPLE_MS = 1200;

function tupleLess(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

function activeUnits(state) {
  const paused = state.paused || [];
  return (state.players || []).filter(p => !paused.includes(p.id));
}

export function minActiveUnits(state) {
  return state.mode === 'fixed' ? 2 : 4;
}

export function canGenerate(state) {
  return (state.courts ?? 2) >= 1 && activeUnits(state).length >= minActiveUnits(state);
}

function makeEvaluator(ctx) {
  const { rules, mode, tagSets, history, ranks, activeIds, counts, preferPlay, lastBench, histBurden, priorities } = ctx;
  const hasTag = (id, tag) => !!tagSets.get(id)?.has(tag);
  const teamHas = (team, tag) => team.some(id => hasTag(id, tag));
  const strength = team => team.reduce((s, id) => s + (ranks.get(id) || 0), 0);

  return function evaluate(matches, withSummary = false) {
    const selected = new Set();
    for (const m of matches) {
      for (const id of m.a) selected.add(id);
      for (const id of m.b) selected.add(id);
    }
    const finalCounts = activeIds.map(id => (counts.get(id) || 0) + (selected.has(id) ? 1 : 0));
    finalCounts.sort((a, b) => a - b);
    const cost = finalCounts.map(c => -c);
    let pref = 0;
    for (const id of preferPlay) if (selected.has(id)) pref++;
    cost.push(-pref);
    let benchSum = 0;
    for (const id of activeIds) if (!selected.has(id)) benchSum += lastBench.get(id) || 0;
    cost.push(benchSum);

    const charges = new Map();
    const buckets = new Map(priorities.map(p => [p, 0]));
    let defPartner = 0, defOpp = 0;
    const outcomes = withSummary ? [] : null;
    let strengths = null;
    const getStrengths = () => {
      if (!strengths) {
        strengths = [];
        for (const m of matches) { strengths.push(strength(m.a)); strengths.push(strength(m.b)); }
      }
      return strengths;
    };
    const charge = id => charges.set(id, (charges.get(id) || 0) + 1);
    const chargeTeam = team => { for (const id of team) charge(id); };

    for (const r of rules) {
      if (r.type === 'balance-teams' || r.type === 'balance-matches') {
        const s = getStrengths();
        let value;
        if (r.type === 'balance-matches') {
          value = 0;
          for (let i = 0; i < s.length; i += 2) value += Math.abs(s[i] - s[i + 1]);
        } else {
          const arr = s.slice().sort((a, b) => a - b);
          let prefix = 0, spread = 0;
          for (let i = 0; i < arr.length; i++) { spread += arr[i] * i - prefix; prefix += arr[i]; }
          value = spread;
        }
        buckets.set(r.priority, buckets.get(r.priority) + value);
        continue;
      }

      let count = 0;
      const unitCharges = [];
      const teamOffends = team => {
        if (team.length < 2) return false;
        const [x, y] = team;
        const xa = hasTag(x, r.a), xb = hasTag(x, r.b), ya = hasTag(y, r.a), yb = hasTag(y, r.b);
        return r.neg
          ? (xa && yb) || (ya && xb)
          : (xa && !yb) || (xb && !ya) || (ya && !xb) || (yb && !xa);
      };

      if (r.type === 'with') {
        for (const m of matches) for (const team of [m.a, m.b]) {
          if (teamOffends(team)) { count++; unitCharges.push(team); }
        }
      } else if (r.type === 'against') {
        for (const m of matches) {
          const A = m.a, B = m.b;
          if (!r.neg) {
            const offA = (teamHas(A, r.a) && !teamHas(B, r.b)) || (teamHas(A, r.b) && !teamHas(B, r.a));
            const offB = (teamHas(B, r.a) && !teamHas(A, r.b)) || (teamHas(B, r.b) && !teamHas(A, r.a));
            if (offA || offB) {
              count++;
              if (offA) unitCharges.push(A);
              if (offB) unitCharges.push(B);
            }
          } else {
            const bad = (teamHas(A, r.a) && teamHas(B, r.b)) || (teamHas(A, r.b) && teamHas(B, r.a));
            if (bad) { count++; unitCharges.push(A, B); }
          }
        }
      } else if (r.type === 'repeat-partner') {
        for (const m of matches) for (const team of [m.a, m.b]) {
          if (team.length === 2 && history.partner(team[0], team[1]) > 0) {
            count++; unitCharges.push(team);
          }
        }
      } else if (r.type === 'repeat-opponent') {
        for (const m of matches) {
          let repeated = false;
          for (const x of m.a) for (const y of m.b) if (history.opp(x, y) > 0) repeated = true;
          if (repeated) { count++; unitCharges.push(m.a, m.b); }
        }
      }

      if (!count) continue;
      if (r.hard) {
        if (!outcomes) return null;
        outcomes.push({ rule: r.label, count, hard: true });
        continue;
      }
      for (const team of unitCharges) chargeTeam(team);
      if (r.default) {
        if (r.type === 'repeat-partner') defPartner += count;
        else defOpp += count;
      } else {
        buckets.set(r.priority, buckets.get(r.priority) + count);
      }
      if (outcomes && !r.default) outcomes.push({ rule: r.label, count });
    }

    for (const p of priorities) cost.push(buckets.get(p));
    if (ctx.hasDefaultPartner) cost.push(defPartner);
    if (ctx.hasDefaultOpponent) cost.push(defOpp);
    const burdens = activeIds.map(id => (histBurden.get(id) || 0) + (charges.get(id) || 0));
    burdens.sort((a, b) => b - a);
    cost.push(...burdens);
    return { cost, charges, outcomes };
  };
}

// Shared by generation and manual-edit re-checks so both judge rules identically.
function buildContext(state, rounds, rng, rulesText = state.rules) {
  const text = rulesText || '';
  const parsed = parseRules(text);
  const validation = validateRules(state, parsed);
  if (validation.errors.length) return null;
  const mode = state.mode === 'fixed' ? 'fixed' : 'rotating';
  const active = activeUnits(state);
  const activeIds = active.map(p => p.id);
  const activeSet = new Set(activeIds);
  const rules = parsed.rules.slice();
  const hasDefaultPartner = mode === 'rotating' && !rules.some(r => r.type === 'repeat-partner');
  const hasDefaultOpponent = !rules.some(r => r.type === 'repeat-opponent');
  if (hasDefaultPartner) rules.push({ type: 'repeat-partner', hard: false, priority: null, default: true, line: 0, label: 'not repeat partner' });
  if (hasDefaultOpponent) rules.push({ type: 'repeat-opponent', hard: false, priority: null, default: true, line: 0, label: 'not repeat opponent' });
  const priorities = [...new Set(rules.filter(r => !r.hard && !r.default).map(r => r.priority))].sort((a, b) => b - a);

  const counts = new Map();
  const lastBench = new Map();
  const histBurden = new Map();
  rounds.forEach((r, i) => {
    for (const m of r.matches) {
      for (const id of m.a) counts.set(id, (counts.get(id) || 0) + 1);
      for (const id of m.b) counts.set(id, (counts.get(id) || 0) + 1);
    }
    for (const id of r.bench || []) lastBench.set(id, i + 1);
    for (const [id, n] of Object.entries(r.charges || {})) {
      if (Number.isInteger(n) && n > 0) histBurden.set(id, (histBurden.get(id) || 0) + n);
    }
  });
  const preferPlay = new Set(rounds.length ? (rounds[rounds.length - 1].bench || []) : []);
  const history = pairHistory(rounds);
  const tagSets = new Map((state.players || []).map(p => [p.id, new Set(p.tags || [])]));
  const tieOrder = shuffle(activeIds.slice(), rng);
  const standings = computeStandings(active, rounds, tieOrder);
  const ranks = new Map(standings.map((row, i) => [row.id, i + 1]));
  const evaluate = makeEvaluator({
    rules, mode, tagSets, history, ranks, activeIds, counts, preferPlay, lastBench, histBurden, priorities,
    hasDefaultPartner, hasDefaultOpponent,
  });
  return { mode, active, activeIds, activeSet, evaluate, counts, rulesText: text };
}

export function generateRound(state, rng = Math.random) {
  const rounds = state.rounds || [];
  const ctx = buildContext(state, rounds, rng);
  if (!ctx) return null;
  const { mode, active, activeIds, activeSet, evaluate, counts, rulesText } = ctx;
  const maxK = Math.min(state.courts ?? 2, Math.floor(active.length / (mode === 'fixed' ? 2 : 4)));
  if (maxK < 1) return null;
  const solveDeadline = Date.now() + SAMPLE_MS;

  for (let k = maxK; k >= 1; k--) {
    const exactCount = mode === 'fixed'
      ? choose(activeIds.length, 2 * k) * pairingCount(2 * k)
      : choose(activeIds.length, 4 * k) * pairingCount(4 * k) * pairingCount(2 * k);
    let best = null;
    const consider = matches => {
      const res = evaluate(matches);
      if (res && (!best || tupleLess(res.cost, best.cost))) best = { matches, cost: res.cost };
    };
    if (exactCount <= EXACT_LIMIT) {
      const gen = mode === 'fixed' ? fixedCandidates(activeIds, k) : rotatingCandidates(activeIds, k);
      for (const matches of gen) consider(matches);
    } else {
      for (let trial = 0; trial < SAMPLE_TRIALS; trial++) {
        if ((trial & 63) === 0 && Date.now() > solveDeadline) break;
        consider(sampleCandidate(activeIds, k, mode, counts, rng));
      }
    }
    if (!best) continue;

    const res = evaluate(best.matches, true);
    const selected = new Set();
    for (const m of best.matches) {
      for (const id of m.a) selected.add(id);
      for (const id of m.b) selected.add(id);
    }
    const charges = {};
    for (const [id, n] of res.charges) if (n > 0 && activeSet.has(id)) charges[id] = n;
    return {
      matches: best.matches.map(m => ({ a: m.a.slice(), b: m.b.slice() })),
      bench: activeIds.filter(id => !selected.has(id)),
      violations: res.outcomes || [],
      charges,
      rules: rulesText,
    };
  }
  return null;
}

// Recompute the last round's violations/charges after a manual swap, using the rules
// and history that round was generated with.
export function recheckRound(state, rng = Math.random) {
  const rounds = state.rounds || [];
  const round = rounds[rounds.length - 1];
  if (!round) return null;
  const ctx = buildContext(state, rounds.slice(0, -1), rng, round.rules);
  if (!ctx) return null;
  const res = ctx.evaluate(round.matches, true);
  const inRound = new Set([...round.bench, ...round.matches.flatMap(m => [...m.a, ...m.b])]);
  const charges = {};
  for (const [id, n] of res.charges) if (n > 0 && inRound.has(id)) charges[id] = n;
  return { violations: res.outcomes || [], charges };
}

// Manually swap two player slots in the last round. Only bench and unscored-match slots
// are swappable; same-team pairs are ignored.
export function swapLastRound(state, a, b) {
  const rounds = state.rounds || [];
  const round = rounds[rounds.length - 1];
  if (!round) return false;
  const slot = s => {
    if (!s) return null;
    if (s.bench !== undefined) {
      return s.bench >= 0 && s.bench < round.bench.length ? { arr: round.bench, idx: s.bench } : null;
    }
    const m = round.matches[s.mi];
    if (!m || (s.side !== 'a' && s.side !== 'b') || hasScore(m['s' + s.side])) return null;
    const arr = m[s.side];
    return s.idx >= 0 && s.idx < arr.length ? { arr, idx: s.idx } : null;
  };
  const ra = slot(a), rb = slot(b);
  if (!ra || !rb || ra.arr === rb.arr) return false;
  [ra.arr[ra.idx], rb.arr[rb.idx]] = [rb.arr[rb.idx], ra.arr[ra.idx]];
  const check = recheckRound(state);
  // shortcut: if the round's rules can't be evaluated (invalid edited rules, no snapshot),
  // violations/charges keep their previous values until the next successful re-check.
  if (check) {
    round.violations = check.violations;
    round.charges = check.charges;
  }
  return true;
}
