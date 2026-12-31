import { MODES } from './modes.js';

// Rules are one per line, top to bottom = highest to lowest soft priority:
//   team!:|match!: <constraint>
//   team|match: same|different <key>
//   team: key.value [not] with key.value   match: key.value [not] against key.value
//   balance: teams | matches | partners
//   fair: bench | time | burden
//   variety: partner | opponent
// Each rule kind is one RULE_KINDS entry: its built-in line, validation, scoring and
// violation wording live together so parser, scheduler and view stay in sync.

export const TAG_RE = /^[\p{L}\p{N}_-]+$/u;
export const cleanTag = v => (typeof v === 'string' && TAG_RE.test(v) ? v.toLowerCase() : null);
const dotText = t => `${t.key}.${t.value}`;

/** @type {Record<string, any>} */
export const RULE_KINDS = {
  same: {
    validate: requireKey, describe: describeRelation, evaluate: relationEvaluate,
    docs: [
      { category: 'team', doublesOnly: true, syntax: ['team: same <key>'], help: 'Partners must share the attribute.' },
      { category: 'match', syntax: ['match: same <key>'], help: 'Every opposing pair must share the attribute.' },
    ],
  },
  different: {
    validate: requireKey, describe: describeRelation, evaluate: relationEvaluate,
    docs: [
      { category: 'team', doublesOnly: true, syntax: ['team: different <key>'], help: 'Partners must differ in the attribute.' },
      { category: 'match', syntax: ['match: different <key>'], help: 'Every opposing pair must differ in the attribute.' },
    ],
  },
  with: {
    doublesOnly: true, validate: warnTokens, describe: describeWith,
    docs: [{ category: 'team', doublesOnly: true, syntax: ['team: key.value with key.value', 'team: key.value not with key.value'], help: 'Require / forbid partnerships between values. Symmetric; values may mix keys; unlabelled players are unconstrained.' }],
    evaluate(rule, { matches, getAttr }) {
      const violations = [];
      matches.forEach((m, mi) => {
        for (const side of ['a', 'b']) {
          if (withOffends(rule, m[side], getAttr)) violations.push({ mi, where: side, count: 1, charge: [[m[side], 1]] });
        }
      });
      return violations;
    },
  },
  against: {
    validate: warnTokens, describe: describeAgainst,
    docs: [{ category: 'match', syntax: ['match: key.value against key.value', 'match: key.value not against key.value'], help: 'Require / forbid matchups between values. Symmetric; values may mix keys; unlabelled players are unconstrained.' }],
    evaluate(rule, { matches, getAttr }) {
      const violations = [];
      matches.forEach((m, mi) => {
        const { offA, offB } = againstOffence(rule, m.a, m.b, getAttr);
        if (!offA && !offB) return;
        const charge = [];
        if (offA) charge.push([m.a, 1]);
        if (offB) charge.push([m.b, 1]);
        violations.push({ mi, where: 'match', count: 1, charge });
      });
      return violations;
    },
  },

  teams: {
    line: 'balance: teams', doublesOnly: true, needsScores: true, objective: true,
    evaluate: (rule, ctx) => [balanceValue('teams', ctx.getStrengths())],
    docs: [{ category: 'balance', doublesOnly: true, syntax: ['balance: teams'], help: 'Even combined standings strength across teams.' }],
  },
  matches: {
    line: 'balance: matches', needsScores: true, objective: true,
    evaluate: (rule, ctx) => [balanceValue('matches', ctx.getStrengths())],
    docs: [{ category: 'balance', syntax: ['balance: matches'], help: 'Closest opponents within each match.' }],
  },
  partners: {
    line: 'balance: partners', doublesOnly: true, needsScores: true, objective: true,
    evaluate(rule, { matches, ranks }) {
      let value = 0;
      for (const m of matches) for (const team of [m.a, m.b]) {
        const rs = team.map(id => ranks.get(id) || 0);
        value += Math.max(...rs) - Math.min(...rs);
      }
      return [value];
    },
    docs: [{ category: 'balance', doublesOnly: true, syntax: ['balance: partners'], help: 'Partners of similar standings strength.' }],
  },

  bench: {
    line: 'fair: bench', objective: true,
    evaluate(rule, ctx) {
      let pref = 0;
      for (const id of ctx.preferPlay) if (ctx.selected.has(id)) pref++;
      let benchSum = 0;
      for (const id of ctx.activeIds) if (!ctx.selected.has(id)) benchSum += ctx.lastBench.get(id) || 0;
      return [-pref, benchSum];
    },
    docs: [{ category: 'fair', syntax: ['fair: bench'], help: 'Avoid benching someone twice in a row; rest whoever has gone longest without a rest.' }],
  },
  time: {
    line: 'fair: time', objective: true,
    evaluate: (rule, ctx) => ctx.activeIds.map(id => (ctx.missed.get(id) || 0) + (ctx.selected.has(id) ? 0 : 1)).sort((a, b) => b - a),
    docs: [{ category: 'fair', syntax: ['fair: time'], help: 'Spread games played evenly; late joiners and returning players start level.' }],
  },
  burden: {
    line: 'fair: burden', deferred: true,
    docs: [{ category: 'fair', syntax: ['fair: burden'], help: 'Spread unavoidable rule breaks across players.' }],
  },

  partner: {
    line: 'variety: partner', doublesOnly: true,
    describe: describeRepeatPartner,
    docs: [{ category: 'variety', doublesOnly: true, syntax: ['variety: partner'], help: 'Avoid repeat partners; unavoidable repeats spread out.' }],
    evaluate(rule, { matches, history }) {
      const violations = [];
      matches.forEach((m, mi) => {
        for (const side of ['a', 'b']) {
          const team = m[side];
          const n = team.length === 2 ? history.partner(team[0], team[1]) : 0;
          if (n) violations.push({ mi, where: side, count: n, charge: [[team, n]] });
        }
      });
      return violations;
    },
  },
  opponent: {
    line: 'variety: opponent',
    describe: describeRepeatOpponent,
    docs: [{ category: 'variety', syntax: ['variety: opponent'], help: 'Avoid repeat opponents; unavoidable repeats spread out.' }],
    evaluate(rule, { matches, history }) {
      const violations = [];
      matches.forEach((m, mi) => {
        let n = 0;
        const met = [];
        for (const x of m.a) for (const y of m.b) {
          const k = history.opp(x, y);
          if (k) { n += k; met.push([x, y, k]); }
        }
        if (n) violations.push({ mi, where: 'match', count: n, charge: [[m.a, n], [m.b, n]], detail: { met } });
      });
      return violations;
    },
  },
};

// --- helpers used by rule kinds ---

function tokenHas(id, tok, getAttr) { return getAttr(id, tok.key) === tok.value; }
function teamHas(team, tok, getAttr) { return team.some(id => tokenHas(id, tok, getAttr)); }

function withOffends(rule, team, getAttr) {
  if (team.length < 2) return false;
  const [x, y] = team;
  const xa = tokenHas(x, rule.a, getAttr), xb = tokenHas(x, rule.b, getAttr);
  const ya = tokenHas(y, rule.a, getAttr), yb = tokenHas(y, rule.b, getAttr);
  return rule.neg
    ? (xa && yb) || (ya && xb)
    : (xa && !yb) || (xb && !ya) || (ya && !xb) || (yb && !xa);
}

function againstOffence(rule, A, B, getAttr) {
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
function teamRelOffence(rule, team, getAttr) {
  if (team.length < 2) return null;
  const missing = team.filter(id => getAttr(id, rule.key) === undefined);
  if (missing.length) return { missing };
  const vals = team.map(id => getAttr(id, rule.key));
  const allSame = vals.every(v => v === vals[0]);
  return (rule.kind === 'same' ? !allSame : allSame) ? {} : null;
}

// Match-scope relative rule over every opposing pair: missing values are offences.
function matchRelOffence(rule, A, B, getAttr) {
  const missing = [...A, ...B].filter(id => getAttr(id, rule.key) === undefined);
  if (missing.length) return { missing };
  for (const x of A) for (const y of B) {
    const eq = getAttr(x, rule.key) === getAttr(y, rule.key);
    if (rule.kind === 'same' ? !eq : eq) return {};
  }
  return null;
}

function balanceValue(kind, strengths) {
  if (kind === 'matches') {
    let value = 0;
    for (let i = 0; i < strengths.length; i += 2) value += Math.abs(strengths[i] - strengths[i + 1]);
    return value;
  }
  const arr = strengths.slice().sort((a, b) => a - b);
  let prefix = 0, spread = 0;
  for (let i = 0; i < arr.length; i++) { spread += arr[i] * i - prefix; prefix += arr[i]; }
  return spread;
}

// --- per-kind validation and plain-English violation descriptions ---

function requireKey(rule, ctx) {
  if (ctx.skipRoster || ctx.seenKey.has(rule.key)) return { errors: [], warnings: [] };
  ctx.seenKey.add(rule.key);
  const missing = ctx.active.filter(p => p.keys?.[rule.key] === undefined).map(p => p.name);
  if (!missing.length) return { errors: [], warnings: [] };
  return {
    errors: [`${missing.length} active ${ctx.unit}${missing.length === 1 ? '' : 's'} ${missing.length === 1 ? 'has' : 'have'} no ${rule.key}: ${ctx.names(missing)}`],
    warnings: [],
  };
}

function warnTokens(rule, ctx) {
  const warnings = [];
  for (const tok of [rule.a, rule.b]) {
    const id = dotText(tok);
    if (ctx.seenVal.has(id)) continue;
    ctx.seenVal.add(id);
    if (!ctx.active.some(p => p.keys?.[tok.key] === tok.value)) {
      warnings.push(`No active ${ctx.unit} has ${id}`);
    }
  }
  return { errors: [], warnings };
}

function describeWith(rule, { m, where, names }) {
  return [`${names(m[where])} should ${rule.neg ? 'not ' : ''}partner ${dotText(rule.a)} with ${dotText(rule.b)}`];
}

function describeAgainst(rule, { m, names }) {
  return [`${names(m.a)} vs ${names(m.b)}: ${dotText(rule.a)} should ${rule.neg ? 'not ' : ''}face ${dotText(rule.b)}`];
}

function describeRelation(rule, { m, where, entry, names }) {
  const rel = rule.kind === 'same' ? 'the same' : 'different';
  if (rule.category === 'team') {
    const team = names(m[where]);
    if (entry.kind === 'missing') {
      const clause = entry.missing.length === m[where].length ? 'both have' : `${names(entry.missing)} has`;
      return [`${team}: ${clause} no ${rule.key}`];
    }
    return [`${team} should have ${rel} ${rule.key}`];
  }
  const match = `${names(m.a)} vs ${names(m.b)}`;
  if (entry.kind === 'missing') {
    return [`${match}: ${names(entry.missing)} ${entry.missing.length === 1 ? 'has' : 'have'} no ${rule.key}`];
  }
  return [`${match} should have ${rel} ${rule.key}`];
}

function describeRepeatPartner(rule, { m, where, entry, names }) {
  return [`${names(m[where])} have partnered before${entry.count > 1 ? ` (${entry.count} times)` : ''}`];
}

function describeRepeatOpponent(rule, { entry, nameOf }) {
  if (entry.met?.length) {
    return entry.met.map(([x, y, n]) => `${nameOf(x)} and ${nameOf(y)} have met before${n > 1 ? ` (${n} times)` : ''}`);
  }
  return ['Opponents have met before'];
}

export function describeViolation(rule, entry, m, where, nameOf) {
  const describe = RULE_KINDS[rule.kind]?.describe;
  if (!describe) return [rule.label];
  return describe(rule, { entry, m, where, nameOf, names: ids => ids.map(nameOf).join(' & ') });
}

function relationEvaluate(rule, { matches, getAttr }) {
  const violations = [];
  if (rule.category === 'team') {
    matches.forEach((m, mi) => {
      for (const side of ['a', 'b']) {
        const off = teamRelOffence(rule, m[side], getAttr);
        if (off) violations.push({
          mi, where: side, count: 1, charge: [[m[side], 1]],
          detail: off.missing ? { kind: 'missing', missing: off.missing } : null,
        });
      }
    });
  } else {
    matches.forEach((m, mi) => {
      const off = matchRelOffence(rule, m.a, m.b, getAttr);
      if (!off) return;
      const charge = [];
      if (off.missing) {
        if (m.a.some(id => off.missing.includes(id))) charge.push([m.a, 1]);
        if (m.b.some(id => off.missing.includes(id))) charge.push([m.b, 1]);
      } else {
        charge.push([m.a, 1], [m.b, 1]);
      }
      violations.push({
        mi, where: 'match', count: 1, charge,
        detail: off.missing ? { kind: 'missing', missing: off.missing } : null,
      });
    });
  }
  return violations;
}

/**
 * Single evaluation path shared by the scheduler and the violation display.
 * Constraint rules return violations; objective rules return a cost vector. Hard rules
 * only count violations; soft rules contribute one cost block each in rule order and
 * accumulate charges. ctx may omit scheduling-only fields.
 * @returns {{ marks: any[] | null, charges: Map<string, number>, blocks: number[][], hard: number }}
 */
export function evaluateRules(rules, matches, ctx, opts = {}) {
  const c = {
    activeIds: [], missed: new Map(), preferPlay: new Set(), lastBench: new Map(),
    ranks: new Map(), histBurden: new Map(),
    ...ctx, matches,
  };
  const selected = new Set();
  for (const m of matches) for (const id of [...m.a, ...m.b]) selected.add(id);
  c.selected = selected;
  if (!c.getStrengths) c.getStrengths = () => {
    const strength = team => team.reduce((s, id) => s + (c.ranks.get(id) || 0), 0);
    const out = [];
    for (const m of matches) { out.push(strength(m.a)); out.push(strength(m.b)); }
    return out;
  };
  const marks = opts.marks ? matches.map(() => ({ match: [], a: [], b: [] })) : null;
  const charges = new Map();
  const blocks = [];
  let burdenBlock = -1;
  let hard = 0;
  for (const rule of rules) {
    const def = RULE_KINDS[rule.kind];
    if (!def) continue;
    if (def.deferred) { burdenBlock = blocks.length; blocks.push(null); continue; }
    const res = def.evaluate(rule, c);
    if (def.objective) { blocks.push(res); continue; }
    let count = 0;
    for (const v of res) {
      count += v.count;
      if (marks) marks[v.mi][v.where].push({ rule, count: v.count, ...(v.detail || {}) });
      if (!rule.hard) {
        for (const [team, n] of v.charge) {
          for (const id of team) charges.set(id, (charges.get(id) || 0) + n);
        }
      }
    }
    if (rule.hard) hard += count;
    else blocks.push([count]);
  }
  if (burdenBlock >= 0) {
    const burdens = c.activeIds
      .map(id => (c.histBurden.get(id) || 0) + (charges.get(id) || 0))
      .sort((a, b) => b - a);
    blocks[burdenBlock] = burdens;
  }
  return { marks, charges, blocks, hard };
}

// --- parsing ---

const KIND_BY_LINE = Object.fromEntries(
  Object.entries(RULE_KINDS).filter(([, t]) => t.line).map(([kind, t]) => [t.line, kind]),
);

function parseDot(token) {
  const i = token.indexOf('.');
  if (i < 1 || i !== token.lastIndexOf('.')) return null;
  const key = cleanTag(token.slice(0, i)), value = cleanTag(token.slice(i + 1));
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
    const builtin = KIND_BY_LINE[`${category}: ${norm}`];
    if (builtin) {
      rules.push({ kind: builtin, category, hard: false, line, label: RULE_KINDS[builtin].line });
      return;
    }
    const rel = body.match(/^(same|different)\s+(\S+)$/i);
    if (rel) {
      if (category !== 'team' && category !== 'match') { errors.push({ line, message: 'Unknown rule' }); return; }
      const attrKey = cleanTag(rel[2]);
      if (!attrKey) { errors.push({ line, message: 'Keys use letters, digits, _ or -' }); return; }
      const kind = rel[1].toLowerCase();
      rules.push({ kind, category, key: attrKey, hard, line, label: `${category}${hard ? '!' : ''}: ${kind} ${attrKey}` });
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
    rules.push({ kind: assoc, neg, a, b, hard, category, line, label: `${category}${hard ? '!' : ''}: ${dotText(a)}${neg ? ' not' : ''} ${assoc} ${dotText(b)}` });
  });
  return { rules, errors };
}

// Parsing is pure and the same text is re-parsed on every derive; keep a tiny cache.
const parseCache = new Map();
export function parseRulesCached(text) {
  const key = String(text ?? '');
  if (parseCache.has(key)) return parseCache.get(key);
  const parsed = parseRules(key);
  if (parseCache.size >= 16) parseCache.delete(parseCache.keys().next().value);
  parseCache.set(key, parsed);
  return parsed;
}

export const labelOf = rule => rule?.label || '';

export const doublesOnlyRule = r => !!RULE_KINDS[r?.kind]?.doublesOnly;

export function validateRules(state, rules = parseRulesCached(state?.rulesText ?? '').rules, opts = {}) {
  const mode = Object.hasOwn(MODES, state?.mode) ? state.mode : 'doubles';
  /** @type {import('./types').RuleIssue[]} */
  const errors = [];
  for (const r of rules) {
    if (mode === 'fixed' && doublesOnlyRule(r)) errors.push({ line: r.line, message: 'Rule requires Doubles' });
  }
  const active = (state.players || []).filter(p => !p.paused);
  const unit = MODES[mode].unit;
  /** @type {import('./types').RuleIssue[]} */
  const warnings = [];
  const namesOf = names => {
    const shown = names.slice(0, 3).join(', ');
    return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown;
  };
  const ctx = { active, unit, names: namesOf, skipRoster: !!opts.skipRoster, seenKey: new Set(), seenVal: new Set() };
  for (const r of rules) {
    const validate = RULE_KINDS[r?.kind]?.validate;
    if (!validate) continue;
    const res = validate(r, ctx);
    for (const message of res.errors) errors.push({ line: r.line, message });
    for (const message of res.warnings) warnings.push({ line: r.line, message });
  }
  return { errors, warnings };
}

export function needsScores(state, rules = parseRulesCached(state?.rulesText ?? '').rules) {
  return rules.some(r => RULE_KINDS[r?.kind]?.needsScores);
}

// Help page rows are generated from each kind's `docs` entries, grouped by category.
const HELP_CATEGORIES = ['team', 'match', 'balance', 'fair', 'variety'];

const RULE_EXAMPLES = {
  doubles: [
    ['Mixed doubles (soft)', 'Players need a gender attribute, e.g. gender=m or gender=f.', 'team: different gender'],
    ['Club versus (hard)', 'Players need a club attribute, e.g. club=a.', 'team!: same club\nmatch!: different club'],
  ],
  fixed: [
    ['Club versus (hard)', 'Sides need a club attribute, e.g. club=a.', 'match!: different club'],
  ],
};

export function ruleHelp(mode = 'doubles') {
  const fixed = mode === 'fixed';
  const sections = [];
  for (const category of HELP_CATEGORIES) {
    const items = [];
    let doublesOnly = true, needsScores = true;
    for (const def of Object.values(RULE_KINDS)) {
      for (const d of def.docs || []) {
        if (d.category !== category) continue;
        if (fixed && d.doublesOnly) continue;
        items.push({ syntax: d.syntax, help: d.help });
        if (!d.doublesOnly) doublesOnly = false;
        if (!def.needsScores) needsScores = false;
      }
    }
    if (!items.length) continue;
    const notes = [];
    if (doublesOnly) notes.push('Doubles only');
    if (needsScores) notes.push('needs scores');
    sections.push({ category, title: `${category}:${notes.length ? ` (${notes.join('; ')})` : ''}`, items });
  }
  return sections;
}

// Everything the Syntax dialog renders, so the prose and the rule table stay in one place.
export function ruleHelpPage(mode = 'doubles') {
  const fixed = mode === 'fixed';
  const unit = MODES[fixed ? 'fixed' : 'doubles'].unit;
  const side = fixed ? 'Sides' : 'Players';
  return {
    intro: 'One rule per line, top to bottom: higher lines win. Categories: team:, match:, balance:, fair:, variety:.',
    attributes: `${side} can have optional key=value attributes, set in the ${side} section. team: and match: rules test them; other categories do not.`,
    sections: ruleHelp(mode),
    requirement: `same/different rules require the key on every active ${unit} — a missing key blocks generation. key.value rules ignore ${unit}s without the key.`,
    hard: 'Add ! after team or match (team!:, match!:); only those categories can be hard. A hard rule must never be broken; all other rules are soft preferences.',
    examples: RULE_EXAMPLES[fixed ? 'fixed' : 'doubles'],
  };
}
