// Rules are one per line, top to bottom = highest to lowest soft priority:
//   team!:|match!: <constraint>
//   team|match: same|different <key>
//   team: key.value [not] with key.value   match: key.value [not] against key.value
//   balance: teams | matches | partners
//   fair: bench | time | burden
//   variety: partner | opponent

export const TAG_RE = /^[\p{L}\p{N}_-]+$/u;
const cleanAttr = v => (typeof v === 'string' && TAG_RE.test(v) ? v.toLowerCase() : null);
const dotText = t => `${t.key}.${t.value}`;

const cleanDot = obj => {
  if (!obj || typeof obj !== 'object') return null;
  const key = cleanAttr(obj.key), value = cleanAttr(obj.value);
  return key && value ? { key, value } : null;
};

/** @type {Record<string, (...args: any[]) => any>} */
const ruleFactories = {

  builtin: (type, line) => {
    const d = RULE_TYPES[type];
    return { type, category: d.category, hard: false, line, label: d.label };
  },
  relation: (type, scope, key, hard, line) => ({
    type, scope, key, hard, category: scope, line,
    label: `${scope}${hard ? '!' : ''}: ${type} ${key}`,
  }),
  values: (type, neg, a, b, hard, line) => {
    const category = type === 'with' ? 'team' : 'match';
    return {
      type, neg, a, b, hard, category, line,
      label: `${category}${hard ? '!' : ''}: ${dotText(a)}${neg ? ' not' : ''} ${type} ${dotText(b)}`,
    };
  },
};

// --- rule-type table: one definition per type covers formatting, validation, scoring and violation marks ---

function tokenHas(id, tok, getAttr) { return getAttr(id, tok.key) === tok.value; }
function teamHas(team, tok, getAttr) { return team.some(id => tokenHas(id, tok, getAttr)); }

export function withOffends(rule, team, getAttr) {
  if (team.length < 2) return false;
  const [x, y] = team;
  const xa = tokenHas(x, rule.a, getAttr), xb = tokenHas(x, rule.b, getAttr);
  const ya = tokenHas(y, rule.a, getAttr), yb = tokenHas(y, rule.b, getAttr);
  return rule.neg
    ? (xa && yb) || (ya && xb)
    : (xa && !yb) || (xb && !ya) || (ya && !xb) || (yb && !xa);
}

export function againstOffence(rule, A, B, getAttr) {
  if (!rule.neg) {
    const offA = (teamHas(A, rule.a, getAttr) && !teamHas(B, rule.b, getAttr)) ||
      (teamHas(A, rule.b, getAttr) && !teamHas(B, rule.a, getAttr));
    const offB = (teamHas(B, rule.a, getAttr) && !teamHas(A, rule.b, getAttr)) ||
      (teamHas(B, rule.b, getAttr) && !teamHas(A, rule.a, getAttr));
    return { offA, offB };
  }
  const both = (teamHas(A, rule.a, getAttr) && teamHas(B, rule.b, getAttr)) ||
    (teamHas(A, rule.b, getAttr) && teamHas(B, rule.a, getAttr));
  return { offA: both, offB: both };
}

// Team-scope relative rule: missing values are offences; otherwise compare the partners.
export function teamRelOffence(rule, team, getAttr) {
  if (team.length < 2) return null;
  const missing = team.filter(id => getAttr(id, rule.key) === undefined);
  if (missing.length) return { missing };
  const vals = team.map(id => getAttr(id, rule.key));
  const allSame = vals.every(v => v === vals[0]);
  return (rule.type === 'same' ? !allSame : allSame) ? {} : null;
}

// Match-scope relative rule over every opposing pair: missing values are offences.
export function matchRelOffence(rule, A, B, getAttr) {
  const missing = [...A, ...B].filter(id => getAttr(id, rule.key) === undefined);
  if (missing.length) return { missing };
  for (const x of A) for (const y of B) {
    const eq = getAttr(x, rule.key) === getAttr(y, rule.key);
    if (rule.type === 'same' ? !eq : eq) return {};
  }
  return null;
}

function balanceValue(rule, strengths) {
  if (rule.type === 'balance-matches') {
    let value = 0;
    for (let i = 0; i < strengths.length; i += 2) value += Math.abs(strengths[i] - strengths[i + 1]);
    return value;
  }
  const arr = strengths.slice().sort((a, b) => a - b);
  let prefix = 0, spread = 0;
  for (let i = 0; i < arr.length; i++) { spread += arr[i] * i - prefix; prefix += arr[i]; }
  return spread;
}

function violationScore(rule, ctx) {
  const { count, unitCharges } = countRuleViolations(rule, ctx.matches, ctx.getAttr, ctx.history);
  if (count) for (const [team, n] of unitCharges) ctx.chargeTeam(team, n);
  return [count];
}

/** @type {Record<string, any>} */
export const RULE_TYPES = {
  'equal-games': {
    category: 'fair', builtin: true, label: 'fair: time',
    score: (rule, ctx) => ctx.activeIds.map(id => (ctx.missed.get(id) || 0) + (ctx.selected.has(id) ? 0 : 1)).sort((a, b) => b - a),
  },
  'bench-fairly': {
    category: 'fair', builtin: true, label: 'fair: bench',
    score: (rule, ctx) => {
      let pref = 0;
      for (const id of ctx.preferPlay) if (ctx.selected.has(id)) pref++;
      let benchSum = 0;
      for (const id of ctx.activeIds) if (!ctx.selected.has(id)) benchSum += ctx.lastBench.get(id) || 0;
      return [-pref, benchSum];
    },
  },
  'spread-breaks': {
    category: 'fair', builtin: true, label: 'fair: burden',
    score: () => null, // filled with per-unit burdens once every rule's charges are known
  },
  'balance-teams': {
    category: 'balance', builtin: true, label: 'balance: teams', doublesOnly: true,
    score: (rule, ctx) => [balanceValue(rule, ctx.getStrengths())],
  },
  'balance-matches': {
    category: 'balance', builtin: true, label: 'balance: matches',
    score: (rule, ctx) => [balanceValue(rule, ctx.getStrengths())],
  },
  'balance-partners': {
    category: 'balance', builtin: true, label: 'balance: partners', doublesOnly: true,
    score: (rule, ctx) => {
      let value = 0;
      for (const m of ctx.matches) for (const team of [m.a, m.b]) {
        const rs = team.map(id => ctx.ranks.get(id) || 0);
        value += Math.max(...rs) - Math.min(...rs);
      }
      return [value];
    },
  },
  'repeat-partner': {
    category: 'variety', builtin: true, label: 'variety: partner', doublesOnly: true,
    score: violationScore,
    evaluate(rule, { matches, history, mark, charge, out }) {
      matches.forEach((m, mi) => {
        for (const side of ['a', 'b']) {
          const team = m[side];
          const n = team.length === 2 ? history.partner(team[0], team[1]) : 0;
          if (n) { out.count += n; charge(team, n); mark(mi, side, n); }
        }
      });
    },
  },
  'repeat-opponent': {
    category: 'variety', builtin: true, label: 'variety: opponent',
    score: violationScore,
    evaluate(rule, { matches, history, mark, charge, out }) {
      matches.forEach((m, mi) => {
        let n = 0;
        /** @type {Array<[string, string, number]> | null} */
        const met = mark ? [] : null;
        for (const x of m.a) for (const y of m.b) {
          const k = history.opp(x, y);
          if (k) { n += k; if (met) met.push([x, y, k]); }
        }
        if (n) { out.count += n; charge(m.a, n); charge(m.b, n); mark(mi, 'match', n, met ? { met } : null); }
      });
    },
  },
  'with': {
    category: 'team', doublesOnly: true,
    score: violationScore,
    validate: ['warn-tokens'],
    evaluate(rule, { matches, getAttr, mark, charge, out }) {
      matches.forEach((m, mi) => {
        for (const side of ['a', 'b']) {
          if (withOffends(rule, m[side], getAttr)) {
            out.count++;
            charge(m[side]);
            mark(mi, side);
          }
        }
      });
    },
  },
  'against': {
    category: 'match',
    score: violationScore,
    validate: ['warn-tokens'],
    evaluate(rule, { matches, getAttr, mark, charge, out }) {
      matches.forEach((m, mi) => {
        const { offA, offB } = againstOffence(rule, m.a, m.b, getAttr);
        if (offA || offB) {
          mark(mi, 'match');
          if (rule.neg) { out.count++; charge(m.a); charge(m.b); }
          else {
            out.count++;
            if (offA) charge(m.a);
            if (offB) charge(m.b);
          }
        }
      });
    },
  },
  'same': {
    category: 'team', doublesOnly: r => r.scope === 'team',
    score: violationScore,
    validate: ['require-key'],
    evaluate(rule, ctx) { relationEvaluate(rule, ctx); },
  },
  'different': {
    category: 'team', doublesOnly: r => r.scope === 'team',
    score: violationScore,
    validate: ['require-key'],
    evaluate(rule, ctx) { relationEvaluate(rule, ctx); },
  },
};

function relationEvaluate(rule, { matches, getAttr, mark, charge, out }) {
  if (rule.scope === 'team') {
    matches.forEach((m, mi) => {
      for (const side of ['a', 'b']) {
        const off = teamRelOffence(rule, m[side], getAttr);
        if (off) {
          out.count++;
          charge(m[side]);
          mark(mi, side, 1, off.missing ? { kind: 'missing', missing: off.missing } : null);
        }
      }
    });
  } else {
    matches.forEach((m, mi) => {
      const off = matchRelOffence(rule, m.a, m.b, getAttr);
      if (!off) return;
      out.count++;
      if (off.missing) {
        if (m.a.some(id => off.missing.includes(id))) charge(m.a);
        if (m.b.some(id => off.missing.includes(id))) charge(m.b);
        mark(mi, 'match', 1, { kind: 'missing', missing: off.missing });
      } else {
        charge(m.a); charge(m.b);
        mark(mi, 'match');
      }
    });
  }
}

// marks, when given, collects per-match/per-side { rule, count, ... } entries for roundViolationMarks.
/**
 * @param {import('./types').Rule} rule
 * @param {any[]} matches
 * @param {(id: string, key: string) => string | undefined} getAttr
 * @param {any} history
 * @param {any[] | null} [marks]
 * @returns {import('./types').ViolationResult}
 */
export function countRuleViolations(rule, matches, getAttr, history, marks = null) {
  const desc = RULE_TYPES[rule?.type];
  /** @type {import('./types').ViolationResult} */
  const out = { count: 0, unitCharges: [] };
  if (!desc?.evaluate) return out;
  const mark = (mi, where, n = 1, extra = null) => {
    if (marks) marks[mi][where].push({ rule, count: n, ...(extra || {}) });
  };
  const charge = (team, n = 1) => { out.unitCharges.push([team, n]); };
  desc.evaluate(rule, { matches, getAttr, history, mark, charge, out });
  return out;
}

// --- parsing ---

const BUILTIN_TEXT = {
  'balance: teams': 'balance-teams',
  'balance: matches': 'balance-matches',
  'balance: partners': 'balance-partners',
  'fair: bench': 'bench-fairly',
  'fair: time': 'equal-games',
  'fair: burden': 'spread-breaks',
  'variety: partner': 'repeat-partner',
  'variety: opponent': 'repeat-opponent',
};
// Old saved rules and round snapshots keep parsing.
const LEGACY_TEXT = {
  'team: balance': 'balance-teams',
  'match: balance': 'balance-matches',
  'team: not repeat partner': 'repeat-partner',
  'match: not repeat opponent': 'repeat-opponent',
};

const DEFAULT_RULES = ['fair: time', 'fair: bench', 'variety: partner', 'variety: opponent', 'fair: burden'];
export function defaultRules(mode = 'rotating') {
  return DEFAULT_RULES.filter(n => mode !== 'fixed' || n !== 'variety: partner').join('\n');
}

function parseDot(token) {
  const i = token.indexOf('.');
  if (i < 1 || i !== token.lastIndexOf('.')) return null;
  const key = cleanAttr(token.slice(0, i)), value = cleanAttr(token.slice(i + 1));
  return key && value ? { key, value } : null;
}

export function parseRules(text) {
  /** @type {import('./types').Rule[]} */
  const rules = [];
  /** @type {import('./types').RuleIssue[]} */
  const errors = [];
  const lines = String(text ?? '').split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = idx + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const head = trimmed.match(/^(team|match|balance|fair|variety)(!)?:\s*(.*)$/i);
    if (!head) { errors.push({ line, message: 'Rule must start with team:, match:, balance:, fair: or variety:' }); return; }
    const category = head[1].toLowerCase();
    const hard = !!head[2];
    const body = head[3].trim();
    if (!body) { errors.push({ line, message: 'Missing rule' }); return; }
    if (hard && category !== 'team' && category !== 'match') { errors.push({ line, message: 'Only team and match rules can be hard' }); return; }
    const norm = body.toLowerCase().replace(/\s+/g, ' ');
    const key = `${category}: ${norm}`;
    const type = BUILTIN_TEXT[key] || LEGACY_TEXT[key];
    if (type) {
      if (hard) { errors.push({ line, message: 'Only team and match rules can be hard' }); return; }
      rules.push(ruleFactories.builtin(type, line));
      return;
    }
    const rel = body.match(/^(same|different)\s+(\S+)$/i);
    if (rel) {
      if (category !== 'team' && category !== 'match') { errors.push({ line, message: 'Unknown rule' }); return; }
      const attrKey = cleanAttr(rel[2]);
      if (!attrKey) { errors.push({ line, message: 'Keys use letters, digits, _ or -' }); return; }
      const kind = rel[1].toLowerCase();
      rules.push(ruleFactories.relation(kind, category, attrKey, hard, line));
      return;
    }
    const parts = body.split(/\s+/);
    const lower = parts.map(x => x.toLowerCase());
    let neg = false;
    /** @type {'with' | 'against' | null} */
    let assoc = null;
    if (parts.length === 3 && (lower[1] === 'with' || lower[1] === 'against')) assoc = lower[1];
    else if (parts.length === 4 && lower[1] === 'not' && (lower[2] === 'with' || lower[2] === 'against')) { neg = true; assoc = lower[2]; }
    if (!assoc || (category !== 'team' && category !== 'match')) { errors.push({ line, message: 'Unknown rule' }); return; }
    if ((category === 'team' && assoc !== 'with') || (category === 'match' && assoc !== 'against')) {
      errors.push({ line, message: category === 'team' ? 'team rules use with' : 'match rules use against' });
      return;
    }
    const a = parseDot(parts[0]), b = parseDot(parts[parts.length - 1]);
    if (!a || !b) { errors.push({ line, message: 'Values use key.value with letters, digits, _ or -' }); return; }
    rules.push(ruleFactories.values(assoc, neg, a, b, hard, line));
  });
  return { rules, errors };
}

// Validate a stored rule object (import/localStorage) and rebuild its derived label.
export function normalizeStoredRule(obj, line = 1) {
  if (!obj || typeof obj !== 'object') return null;
  const desc = RULE_TYPES[obj.type];
  if (!desc || !desc.builtin && obj.type !== 'same' && obj.type !== 'different' && obj.type !== 'with' && obj.type !== 'against') return null;
  if (desc.builtin) return obj.hard ? null : ruleFactories.builtin(obj.type, line);
  const hard = !!obj.hard;
  if (obj.type === 'same' || obj.type === 'different') {
    if (obj.scope !== 'team' && obj.scope !== 'match') return null;
    const key = cleanAttr(obj.key);
    return key ? ruleFactories.relation(obj.type, obj.scope, key, hard, line) : null;
  }
  if (typeof obj.neg !== 'boolean') return null;
  const a = cleanDot(obj.a), b = cleanDot(obj.b);
  return a && b ? ruleFactories.values(obj.type, obj.neg, a, b, hard, line) : null;
}

export function cloneRule(r) {
  const out = { ...r };
  if (r.a) out.a = { ...r.a };
  if (r.b) out.b = { ...r.b };
  return out;
}

export function labelOf(rule) {
  const desc = RULE_TYPES[rule?.type];
  if (!desc) return '';
  if (desc.builtin) return desc.label;
  return rule.label || ruleFactories[rule.type === 'with' || rule.type === 'against' ? 'values' : 'relation'](
    rule.type, rule.neg, rule.a, rule.b, !!rule.hard, rule.line,
  ).label;
}

export const formatRule = labelOf;
export const rulesToText = rules => (rules || []).map(labelOf).join('\n');

export const doublesOnlyRule = r => {
  const d = RULE_TYPES[r?.type]?.doublesOnly;
  return typeof d === 'function' ? d(r) : !!d;
};

function validateRule(rule, ctx) {
  const desc = RULE_TYPES[rule.type];
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  for (const check of desc?.validate || []) {
    if (check === 'require-key') {
      if (ctx.skipRoster || ctx.seenKey.has(rule.key)) continue;
      ctx.seenKey.add(rule.key);
      const missing = ctx.active.filter(p => p.keys?.[rule.key] === undefined).map(p => p.name);
      if (missing.length) {
        errors.push(`${missing.length} active ${ctx.unit}${missing.length === 1 ? '' : 's'} ${missing.length === 1 ? 'has' : 'have'} no ${rule.key}: ${ctx.names(missing)}`);
      }
    } else if (check === 'warn-tokens') {
      for (const tok of [rule.a, rule.b]) {
        const id = dotText(tok);
        if (ctx.seenVal.has(id)) continue;
        ctx.seenVal.add(id);
        if (!ctx.active.some(p => p.keys?.[tok.key] === tok.value)) {
          warnings.push(`No active ${ctx.unit} has ${id}`);
        }
      }
    }
  }
  return { errors, warnings };
}

export function validateRules(state, rules = state.rules || [], opts = {}) {
  const mode = state.mode === 'fixed' ? 'fixed' : 'rotating';
  /** @type {import('./types').RuleIssue[]} */
  const errors = [];
  for (const r of rules) {
    if (mode === 'fixed' && doublesOnlyRule(r)) errors.push({ line: r.line, message: 'Rule requires Doubles' });
  }
  const paused = state.paused || [];
  const active = (state.players || []).filter(p => !paused.includes(p.id));
  const unit = mode === 'fixed' ? 'side' : 'player';
  /** @type {import('./types').RuleIssue[]} */
  const warnings = [];
  const namesOf = list => {
    const shown = list.slice(0, 3).join(', ');
    return list.length > 3 ? `${shown} and ${list.length - 3} more` : shown;
  };
  const ctx = { active, unit, names: namesOf, skipRoster: !!opts.skipRoster, seenKey: new Set(), seenVal: new Set() };
  for (const r of rules) {
    if (!RULE_TYPES[r?.type]) continue;
    const res = validateRule(r, ctx);
    for (const message of res.errors) errors.push({ line: r.line, message });
    for (const message of res.warnings) warnings.push({ line: r.line, message });
  }
  return { errors, warnings };
}

export function needsScores(state, rules = state.rules || []) {
  return rules.some(r => r.type === 'balance-teams' || r.type === 'balance-matches' || r.type === 'balance-partners');
}
