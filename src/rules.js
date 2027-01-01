import { MODES } from './modes.js';

// Rules are one per line, top to bottom = highest to lowest priority:
//   team!:|match!: <constraint>
//   team|match: same|different <key>
//   team: key.value [not] with key.value   match: key.value [not] against key.value
//   balance: teams | matches | partners
//   fair: time
//   variety: partner | opponent
// Each rule kind is one RULE_KINDS entry: its built-in line, validation, scoring and
// violation wording live together so parser, scheduler and view stay in sync.

export const TAG_RE = /^[\p{L}\p{N}_-]+$/u;
export const cleanTag = v => (typeof v === 'string' && TAG_RE.test(v) ? v.toLowerCase() : null);
const dotText = t => `${t.key}.${t.value}`;
const names = (ids, nameOf) => ids.map(nameOf).join(' & ');

// A constraint returns violations { mi, where, count, charge, text }.
// An objective returns a cost vector. Both are scored by evaluateRules in rule order.
export const RULE_KINDS = {
  same: {
    validate: requireKey, evaluate: relationEvaluate,
    docs: [
      { category: 'team', doublesOnly: true, syntax: ['team: same <key>'], help: 'Partners share the attribute.' },
      { category: 'match', syntax: ['match: same <key>'], help: 'Every opposing pair shares the attribute.' },
    ],
  },
  different: {
    validate: requireKey, evaluate: relationEvaluate,
    docs: [
      { category: 'team', doublesOnly: true, syntax: ['team: different <key>'], help: 'Partners have different values for the attribute.' },
      { category: 'match', syntax: ['match: different <key>'], help: 'Every opposing pair has different values for the attribute.' },
    ],
  },
  with: {
    doublesOnly: true, validate: warnTokens,
    docs: [{ category: 'team', doublesOnly: true, syntax: ['team: key.value with key.value', 'team: key.value not with key.value'], help: 'First value must partner the second, and vice versa. not forbids it.' }],
    evaluate(rule, { matches, getAttr, nameOf }) {
      const violations = [];
      matches.forEach((m, mi) => {
        for (const side of ['a', 'b']) {
          if (!withOffends(rule, m[side], getAttr)) continue;
          violations.push({
            mi, where: side, count: 1, charge: [[m[side], 1]],
            text: `${names(m[side], nameOf)} should ${rule.neg ? 'not ' : ''}partner ${dotText(rule.a)} with ${dotText(rule.b)}`,
          });
        }
      });
      return violations;
    },
  },
  against: {
    validate: warnTokens,
    docs: [{ category: 'match', syntax: ['match: key.value against key.value', 'match: key.value not against key.value'], help: 'First value must face the second, and vice versa. not forbids it.' }],
    evaluate(rule, { matches, getAttr, nameOf }) {
      const violations = [];
      matches.forEach((m, mi) => {
        const { offA, offB } = againstOffence(rule, m.a, m.b, getAttr);
        if (!offA && !offB) return;
        const charge = [];
        if (offA) charge.push([m.a, 1]);
        if (offB) charge.push([m.b, 1]);
        violations.push({
          mi, where: 'match', count: 1, charge,
          text: `${names(m.a, nameOf)} vs ${names(m.b, nameOf)}: ${dotText(rule.a)} should ${rule.neg ? 'not ' : ''}face ${dotText(rule.b)}`,
        });
      });
      return violations;
    },
  },

  teams: {
    line: 'balance: teams', doublesOnly: true, needsScores: true, objective: true,
    evaluate: (rule, ctx) => [balanceValue('teams', ctx.getStrengths())],
    docs: [{ category: 'balance', doublesOnly: true, syntax: ['balance: teams'], help: 'Minimize standings spread across teams.' }],
  },
  matches: {
    line: 'balance: matches', needsScores: true, objective: true,
    evaluate: (rule, ctx) => [balanceValue('matches', ctx.getStrengths())],
    docs: [{ category: 'balance', syntax: ['balance: matches'], help: 'Minimize standings gap in each match.' }],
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
    docs: [{ category: 'balance', doublesOnly: true, syntax: ['balance: partners'], help: 'Minimize standings gap between partners.' }],
  },

  time: {
    line: 'fair: time', objective: true,
    evaluate(rule, ctx) {
      const shares = [], waits = [];
      for (const id of ctx.activeIds) {
        const share = ((ctx.missed.get(id) || 0) + (ctx.selected.has(id) ? 0 : 1)) / ((ctx.eligible.get(id) || 0) + 1);
        shares.push(share);
        waits.push(ctx.selected.has(id) ? 0 : (ctx.sincePlayed.get(id) || 0) + 1);
      }
      shares.sort((a, b) => b - a);
      waits.sort((a, b) => b - a);
      return [...shares, ...waits];
    },
    docs: [{ category: 'fair', syntax: ['fair: time'], help: 'Minimize share of rounds missed; longest wait breaks ties.' }],
  },

  partner: {
    line: 'variety: partner', doublesOnly: true,
    docs: [{ category: 'variety', doublesOnly: true, syntax: ['variety: partner'], help: 'Avoid repeat partners; spread unavoidable repeats.' }],
    evaluate(rule, { matches, history, nameOf }) {
      const violations = [];
      matches.forEach((m, mi) => {
        for (const side of ['a', 'b']) {
          const team = m[side];
          const n = team.length === 2 ? history.partner(team[0], team[1]) : 0;
          if (!n) continue;
          violations.push({
            mi, where: side, count: n, charge: [[team, n]],
            text: `${names(team, nameOf)} have partnered before${n > 1 ? ` (${n} times)` : ''}`,
          });
        }
      });
      return violations;
    },
  },
  opponent: {
    line: 'variety: opponent',
    docs: [{ category: 'variety', syntax: ['variety: opponent'], help: 'Avoid repeat opponents; spread unavoidable repeats.' }],
    evaluate(rule, { matches, history, nameOf }) {
      const violations = [];
      matches.forEach((m, mi) => {
        for (const x of m.a) for (const y of m.b) {
          const n = history.opp(x, y);
          if (!n) continue;
          violations.push({
            mi, where: 'match', count: n, charge: [[m.a, n], [m.b, n]],
            text: `${nameOf(x)} and ${nameOf(y)} have met before${n > 1 ? ` (${n} times)` : ''}`,
          });
        }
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

// same/different over partners (team scope) or every opposing pair (match scope).
// A missing key on an active player is a violation. Message states which rule broke.
function relationEvaluate(rule, { matches, getAttr, nameOf }) {
  const rel = rule.kind === 'same' ? 'the same' : 'different';
  const violations = [];
  if (rule.category === 'team') {
    matches.forEach((m, mi) => {
      for (const side of ['a', 'b']) {
        const team = m[side];
        if (team.length < 2) continue;
        const missing = team.filter(id => getAttr(id, rule.key) === undefined);
        if (!missing.length) {
          const vals = team.map(id => getAttr(id, rule.key));
          const same = vals.every(v => v === vals[0]);
          if (rule.kind === 'same' ? same : !same) continue;
        }
        const label = names(team, nameOf);
        const text = missing.length
          ? `${label}: ${missing.length === team.length ? 'both have' : `${names(missing, nameOf)} has`} no ${rule.key}`
          : `${label} should have ${rel} ${rule.key}`;
        violations.push({ mi, where: side, count: 1, charge: [[team, 1]], text });
      }
    });
    return violations;
  }
  matches.forEach((m, mi) => {
    const missing = [...m.a, ...m.b].filter(id => getAttr(id, rule.key) === undefined);
    const ok = !missing.length && m.a.every(x =>
      m.b.every(y => (rule.kind === 'same') === (getAttr(x, rule.key) === getAttr(y, rule.key))));
    if (ok) return;
    const charge = [];
    if (missing.length) {
      if (m.a.some(id => missing.includes(id))) charge.push([m.a, 1]);
      if (m.b.some(id => missing.includes(id))) charge.push([m.b, 1]);
    } else {
      charge.push([m.a, 1], [m.b, 1]);
    }
    const match = `${names(m.a, nameOf)} vs ${names(m.b, nameOf)}`;
    const text = missing.length
      ? `${match}: ${names(missing, nameOf)} ${missing.length === 1 ? 'has' : 'have'} no ${rule.key}`
      : `${match} should have ${rel} ${rule.key}`;
    violations.push({ mi, where: 'match', count: 1, charge, text });
  });
  return violations;
}

// --- per-kind validation ---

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

/**
 * Single evaluation path shared by the scheduler and the violation display.
 * Pass 1 collects constraint violations, charges and (optionally) display marks;
 * each soft constraint rule scores [total violations, ...per-player cumulative charges
 * for that rule, worst first] so its own violations spread across players.
 * Pass 2 evaluates objective rules in rule order. Cost blocks stay aligned with rule
 * order so line order is priority.
 */
export function evaluateRules(rules, matches, ctx, opts = {}) {
  const c = {
    activeIds: [], missed: new Map(), eligible: new Map(), sincePlayed: new Map(),
    ranks: new Map(), histCharges: [], nameOf: id => id,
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
  const hardCharges = new Map();
  const ruleCharges = rules.map(() => new Map());
  const blocks = rules.map(() => []);
  let hard = 0;
  rules.forEach((rule, i) => {
    const def = RULE_KINDS[rule.kind];
    if (!def || def.objective) return;
    let count = 0;
    const own = ruleCharges[i];
    for (const v of def.evaluate(rule, c)) {
      count += v.count;
      if (marks) marks[v.mi][v.where].push({ rule, count: v.count, text: v.text });
      for (const [team, n] of v.charge || []) {
        for (const id of team) {
          if (rule.hard) hardCharges.set(id, (hardCharges.get(id) || 0) + n);
          else {
            charges.set(id, (charges.get(id) || 0) + n);
            own.set(id, (own.get(id) || 0) + n);
          }
        }
      }
    }
    if (rule.hard) { hard += count; return; }
    const past = c.histCharges[i];
    const spread = c.activeIds
      .map(id => (past?.get(id) || 0) + (own.get(id) || 0))
      .sort((a, b) => b - a);
    blocks[i] = [count, ...spread];
  });
  rules.forEach((rule, i) => {
    const def = RULE_KINDS[rule.kind];
    if (def?.objective) blocks[i] = def.evaluate(rule, c);
  });
  return { marks, charges, hardCharges, ruleCharges, blocks, hard };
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
  const rules = [];
  const errors = [];
  String(text ?? '').split(/\r?\n/).forEach((raw, idx) => {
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

export const labelOf = rule => rule?.label || '';

// Plain-language description for the read-only rules list.
export function ruleText(rule) {
  if (RULE_KINDS[rule.kind]?.line) return RULE_KINDS[rule.kind].docs?.[0]?.help || labelOf(rule);
  const hard = rule.hard, must = hard ? 'must' : 'should';
  if (rule.kind === 'same' || rule.kind === 'different') {
    const who = rule.category === 'team' ? 'Partners' : 'Opposing pairs';
    return `${who} ${must} ${rule.kind === 'same' ? 'share' : 'differ in'} ${rule.key}.`;
  }
  const a = dotText(rule.a), b = dotText(rule.b);
  if (rule.kind === 'with') {
    if (rule.neg) return hard ? `Never pair ${a} with ${b}.` : `Avoid pairing ${a} with ${b}.`;
    return hard ? `Must pair ${a} with ${b}.` : `Prefer pairing ${a} with ${b}.`;
  }
  if (rule.kind === 'against') {
    if (rule.neg) return hard ? `Never match ${a} against ${b}.` : `Avoid matching ${a} against ${b}.`;
    return hard ? `Must match ${a} against ${b}.` : `Prefer matching ${a} against ${b}.`;
  }
  return labelOf(rule);
}

export const doublesOnlyRule = r => !!RULE_KINDS[r?.kind]?.doublesOnly;

export function validateRules(state, rules = parseRules(state?.rulesText ?? '').rules, opts = {}) {
  const mode = Object.hasOwn(MODES, state?.mode) ? state.mode : 'doubles';
  const errors = [];
  for (const r of rules) {
    if (mode === 'fixed' && doublesOnlyRule(r)) errors.push({ line: r.line, message: 'Rule requires Doubles' });
  }
  const active = (state.players || []).filter(p => !p.paused);
  const unit = MODES[mode].unit;
  const warnings = [];
  const namesOf = list => {
    const shown = list.slice(0, 3).join(', ');
    return list.length > 3 ? `${shown} and ${list.length - 3} more` : shown;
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

// Parse + validate a state's rules in one call.
export function compileRules(state) {
  const parsed = parseRules(state?.rulesText ?? '');
  const validation = validateRules(state, parsed.rules);
  return { rules: parsed.rules, errors: [...parsed.errors, ...validation.errors], warnings: validation.warnings };
}

export function needsScores(state, rules = parseRules(state?.rulesText ?? '').rules) {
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
    if (doublesOnly) notes.push('doubles only');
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
    intro: 'One rule per line, top to bottom: higher lines win.',
    attributes: `${side} can have optional key=value attributes, set in the ${side} section. Only team: and match: rules use them.`,
    sections: ruleHelp(mode),
    requirement: `same/different requires the key on every active ${unit} (a missing key is an error); key.value rules ignore ${unit}s without it.`,
    hard: 'Add ! to team: or match: (e.g. team!: same club). Hard rules are never broken; all others are soft.',
    examples: RULE_EXAMPLES[fixed ? 'fixed' : 'doubles'],
  };
}
