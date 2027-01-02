import { MODES } from './modes.ts';
import type {
  AttrToken, EvalContext, History, Match, Player, Rule, RuleCategory, RuleEvalResult, RuleIssue,
  RuleKind, RuleMark, RuleMarks, State, ValidationResult, Violation,
} from './types.ts';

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
export const cleanTag = (v: unknown): string | null => (typeof v === 'string' && TAG_RE.test(v) ? v.toLowerCase() : null);
const dotText = (t: AttrToken) => `${t.key}.${t.value}`;
const names = (ids: string[], nameOf: (id: string) => string) => ids.map(nameOf).join(' & ');

type RuleDoc = { category: RuleCategory; doublesOnly?: boolean; syntax: string[]; help: string };
type ValidateContext = {
  active: Player[];
  unit: string;
  names: (list: string[]) => string;
  skipRoster: boolean;
  seenKey: Set<string>;
  seenVal: Set<string>;
};
type ValidateResult = { errors: string[]; warnings: string[] };
type RuleDef = {
  line?: string;
  doublesOnly?: boolean;
  needsScores?: boolean;
  objective?: boolean;
  validate?: (rule: Rule, ctx: ValidateContext) => ValidateResult;
  evaluate?: (rule: Rule, ctx: EvalContext) => Violation[] | number[];
  docs?: RuleDoc[];
};

// A constraint returns violations { mi, where, count, charge, text }.
// An objective returns a cost vector. Both are scored by evaluateRules in rule order.
export const RULE_KINDS: Record<RuleKind, RuleDef> = {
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
      const violations: Violation[] = [];
      matches.forEach((m, mi) => {
        for (const side of ['a', 'b'] as const) {
          if (!withOffends(rule, m[side], getAttr)) continue;
          violations.push({
            mi, where: side, count: 1, charge: [[m[side], 1]],
            text: `${names(m[side], nameOf)} should ${rule.neg ? 'not ' : ''}partner ${dotText(rule.a!)} with ${dotText(rule.b!)}`,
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
      const violations: Violation[] = [];
      matches.forEach((m, mi) => {
        const { offA, offB } = againstOffence(rule, m.a, m.b, getAttr);
        if (!offA && !offB) return;
        const charge: [string[], number][] = [];
        if (offA) charge.push([m.a, 1]);
        if (offB) charge.push([m.b, 1]);
        violations.push({
          mi, where: 'match', count: 1, charge,
          text: `${names(m.a, nameOf)} vs ${names(m.b, nameOf)}: ${dotText(rule.a!)} should ${rule.neg ? 'not ' : ''}face ${dotText(rule.b!)}`,
        });
      });
      return violations;
    },
  },

  teams: {
    line: 'balance: teams', doublesOnly: true, needsScores: true, objective: true,
    evaluate: (_rule, ctx) => [balanceValue('teams', ctx.getStrengths())],
    docs: [{ category: 'balance', doublesOnly: true, syntax: ['balance: teams'], help: 'Minimize standings spread across teams.' }],
  },
  matches: {
    line: 'balance: matches', needsScores: true, objective: true,
    evaluate: (_rule, ctx) => [balanceValue('matches', ctx.getStrengths())],
    docs: [{ category: 'balance', syntax: ['balance: matches'], help: 'Minimize standings gap in each match.' }],
  },
  partners: {
    line: 'balance: partners', doublesOnly: true, needsScores: true, objective: true,
    evaluate(_rule, { matches, ranks }) {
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
    evaluate(_rule, ctx) {
      const shares: number[] = [], waits: number[] = [];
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
    evaluate(_rule, { matches, history, nameOf }) {
      const violations: Violation[] = [];
      matches.forEach((m, mi) => {
        for (const side of ['a', 'b'] as const) {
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
    evaluate(_rule, { matches, history, nameOf }) {
      const violations: Violation[] = [];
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

function tokenHas(id: string, tok: AttrToken, getAttr: (id: string, key: string) => string | undefined) {
  return getAttr(id, tok.key) === tok.value;
}
function teamHas(team: string[], tok: AttrToken, getAttr: (id: string, key: string) => string | undefined) {
  return team.some(id => tokenHas(id, tok, getAttr));
}

function withOffends(rule: Rule, team: string[], getAttr: (id: string, key: string) => string | undefined) {
  if (team.length < 2) return false;
  const [x, y] = team;
  const xa = tokenHas(x, rule.a!, getAttr), xb = tokenHas(x, rule.b!, getAttr);
  const ya = tokenHas(y, rule.a!, getAttr), yb = tokenHas(y, rule.b!, getAttr);
  return rule.neg
    ? (xa && yb) || (ya && xb)
    : (xa && !yb) || (xb && !ya) || (ya && !xb) || (yb && !xa);
}

function againstOffence(rule: Rule, A: string[], B: string[], getAttr: (id: string, key: string) => string | undefined) {
  if (!rule.neg) {
    const offA = (teamHas(A, rule.a!, getAttr) && !teamHas(B, rule.b!, getAttr)) ||
      (teamHas(A, rule.b!, getAttr) && !teamHas(B, rule.a!, getAttr));
    const offB = (teamHas(B, rule.a!, getAttr) && !teamHas(A, rule.b!, getAttr)) ||
      (teamHas(B, rule.b!, getAttr) && !teamHas(A, rule.a!, getAttr));
    return { offA, offB };
  }
  const both = (teamHas(A, rule.a!, getAttr) && teamHas(B, rule.b!, getAttr)) ||
    (teamHas(A, rule.b!, getAttr) && teamHas(B, rule.a!, getAttr));
  return { offA: both, offB: both };
}

function balanceValue(kind: 'teams' | 'matches', strengths: number[]) {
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
function relationEvaluate(rule: Rule, { matches, getAttr, nameOf }: EvalContext): Violation[] {
  const rel = rule.kind === 'same' ? 'the same' : 'different';
  const key = rule.key!;
  const violations: Violation[] = [];
  if (rule.category === 'team') {
    matches.forEach((m, mi) => {
      for (const side of ['a', 'b'] as const) {
        const team = m[side];
        if (team.length < 2) continue;
        const missing = team.filter(id => getAttr(id, key) === undefined);
        if (!missing.length) {
          const vals = team.map(id => getAttr(id, key));
          const same = vals.every(v => v === vals[0]);
          if (rule.kind === 'same' ? same : !same) continue;
        }
        const label = names(team, nameOf);
        const text = missing.length
          ? `${label}: ${missing.length === team.length ? 'both have' : `${names(missing, nameOf)} has`} no ${key}`
          : `${label} should have ${rel} ${key}`;
        violations.push({ mi, where: side, count: 1, charge: [[team, 1]], text });
      }
    });
    return violations;
  }
  matches.forEach((m, mi) => {
    const missing = [...m.a, ...m.b].filter(id => getAttr(id, key) === undefined);
    const ok = !missing.length && m.a.every(x =>
      m.b.every(y => (rule.kind === 'same') === (getAttr(x, key) === getAttr(y, key))));
    if (ok) return;
    const charge: [string[], number][] = [];
    if (missing.length) {
      if (m.a.some(id => missing.includes(id))) charge.push([m.a, 1]);
      if (m.b.some(id => missing.includes(id))) charge.push([m.b, 1]);
    } else {
      charge.push([m.a, 1], [m.b, 1]);
    }
    const match = `${names(m.a, nameOf)} vs ${names(m.b, nameOf)}`;
    const text = missing.length
      ? `${match}: ${names(missing, nameOf)} ${missing.length === 1 ? 'has' : 'have'} no ${key}`
      : `${match} should have ${rel} ${key}`;
    violations.push({ mi, where: 'match', count: 1, charge, text });
  });
  return violations;
}

// --- per-kind validation ---

function requireKey(rule: Rule, ctx: ValidateContext): ValidateResult {
  if (ctx.skipRoster || ctx.seenKey.has(rule.key!)) return { errors: [], warnings: [] };
  ctx.seenKey.add(rule.key!);
  const missing = ctx.active.filter(p => p.keys?.[rule.key!] === undefined).map(p => p.name);
  if (!missing.length) return { errors: [], warnings: [] };
  return {
    errors: [`${missing.length} active ${ctx.unit}${missing.length === 1 ? '' : 's'} ${missing.length === 1 ? 'has' : 'have'} no ${rule.key}: ${ctx.names(missing)}`],
    warnings: [],
  };
}

function warnTokens(rule: Rule, ctx: ValidateContext): ValidateResult {
  const warnings: string[] = [];
  for (const tok of [rule.a!, rule.b!]) {
    const id = dotText(tok);
    if (ctx.seenVal.has(id)) continue;
    ctx.seenVal.add(id);
    if (!ctx.active.some(p => p.keys?.[tok.key] === tok.value)) {
      warnings.push(`No active ${ctx.unit} has ${id}`);
    }
  }
  return { errors: [], warnings };
}

const EMPTY_HISTORY: History = { partner: () => 0, opp: () => 0, addRound: () => {} };

/**
 * Single evaluation path shared by the scheduler and the violation display.
 * Pass 1 collects constraint violations, charges and (optionally) display marks;
 * each soft constraint rule scores [total violations, ...per-player cumulative charges
 * for that rule, worst first] so its own violations spread across players.
 * Pass 2 evaluates objective rules in rule order. Cost blocks stay aligned with rule
 * order so line order is priority.
 */
export function evaluateRules(
  rules: Rule[],
  matches: Match[],
  ctx: Partial<EvalContext>,
  opts: { marks?: boolean } = {},
): RuleEvalResult {
  const c = {
    activeIds: [], missed: new Map(), eligible: new Map(), sincePlayed: new Map(),
    ranks: new Map(), histCharges: [] as Map<string, number>[], nameOf: (id: string) => id,
    getAttr: () => undefined, history: EMPTY_HISTORY,
    ...ctx, matches,
    selected: new Set<string>(),
  } as EvalContext;
  for (const m of matches) for (const id of [...m.a, ...m.b]) c.selected.add(id);
  if (typeof c.getStrengths !== 'function') {
    c.getStrengths = () => {
      const strength = (team: string[]) => team.reduce((s, id) => s + (c.ranks.get(id) || 0), 0);
      const out: number[] = [];
      for (const m of matches) { out.push(strength(m.a)); out.push(strength(m.b)); }
      return out;
    };
  }
  const marks: RuleMarks[] | null = opts.marks ? matches.map(() => ({ match: [], a: [], b: [] })) : null;
  const charges = new Map<string, number>();
  const hardCharges = new Map<string, number>();
  const ruleCharges: Map<string, number>[] = rules.map(() => new Map());
  const blocks: number[][] = rules.map(() => []);
  let hard = 0;
  rules.forEach((rule, i) => {
    const def = RULE_KINDS[rule.kind];
    if (!def || def.objective) return;
    let count = 0;
    const own = ruleCharges[i];
    for (const v of def.evaluate!(rule, c) as Violation[]) {
      count += v.count;
      if (marks) marks[v.mi][v.where].push({ rule, count: v.count, text: v.text } satisfies RuleMark);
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
    if (def?.objective) blocks[i] = def.evaluate!(rule, c) as number[];
  });
  return { marks, charges, hardCharges, ruleCharges, blocks, hard };
}

// --- parsing ---

const KIND_BY_LINE: Record<string, RuleKind> = Object.fromEntries(
  (Object.entries(RULE_KINDS) as [RuleKind, RuleDef][])
    .filter(([, t]) => t.line)
    .map(([kind, t]) => [t.line!, kind]),
);

function parseDot(token: string): AttrToken | null {
  const i = token.indexOf('.');
  if (i < 1 || i !== token.lastIndexOf('.')) return null;
  const key = cleanTag(token.slice(0, i)), value = cleanTag(token.slice(i + 1));
  return key && value ? { key, value } : null;
}

export function parseRules(text?: string | null): { rules: Rule[]; errors: RuleIssue[] } {
  const rules: Rule[] = [];
  const errors: RuleIssue[] = [];
  String(text ?? '').split(/\r?\n/).forEach((raw, idx) => {
    const line = idx + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const head = trimmed.match(/^(team|match|balance|fair|variety)(!)?:\s*(.*)$/i);
    if (!head) { errors.push({ line, message: 'Rule must start with team:, match:, balance:, fair: or variety:' }); return; }
    const category = head[1].toLowerCase() as RuleCategory;
    const hard = !!head[2];
    const body = head[3].trim();
    if (!body) { errors.push({ line, message: 'Missing rule' }); return; }
    if (hard && category !== 'team' && category !== 'match') { errors.push({ line, message: 'Only team and match rules can be hard' }); return; }
    const norm = body.toLowerCase().replace(/\s+/g, ' ');
    const builtin = KIND_BY_LINE[`${category}: ${norm}`];
    if (builtin) {
      rules.push({ kind: builtin, category, hard: false, line, label: RULE_KINDS[builtin].line! });
      return;
    }
    const rel = body.match(/^(same|different)\s+(\S+)$/i);
    if (rel) {
      if (category !== 'team' && category !== 'match') { errors.push({ line, message: 'Unknown rule' }); return; }
      const attrKey = cleanTag(rel[2]);
      if (!attrKey) { errors.push({ line, message: 'Keys use letters, digits, _ or -' }); return; }
      const kind = rel[1].toLowerCase() as RuleKind;
      rules.push({ kind, category, key: attrKey, hard, line, label: `${category}${hard ? '!' : ''}: ${kind} ${attrKey}` });
      return;
    }
    const parts = body.split(/\s+/);
    const lower = parts.map(x => x.toLowerCase());
    let neg = false;
    let assoc: 'with' | 'against' | null = null;
    if (parts.length === 3 && (lower[1] === 'with' || lower[1] === 'against')) assoc = lower[1] as 'with' | 'against';
    else if (parts.length === 4 && lower[1] === 'not' && (lower[2] === 'with' || lower[2] === 'against')) { neg = true; assoc = lower[2] as 'with' | 'against'; }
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

export const labelOf = (rule?: Rule) => rule?.label || '';

// Plain-language description for the read-only rules list.
export function ruleText(rule: Rule): string {
  if (RULE_KINDS[rule.kind]?.line) return RULE_KINDS[rule.kind].docs?.[0]?.help || labelOf(rule);
  const hard = rule.hard, must = hard ? 'must' : 'should';
  if (rule.kind === 'same' || rule.kind === 'different') {
    const who = rule.category === 'team' ? 'Partners' : 'Opposing pairs';
    return `${who} ${must} ${rule.kind === 'same' ? 'share' : 'differ in'} ${rule.key}.`;
  }
  const a = dotText(rule.a!), b = dotText(rule.b!);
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

export const doublesOnlyRule = (r?: Rule) => !!(r && RULE_KINDS[r.kind]?.doublesOnly);

export function validateRules(
  state: Partial<State> | undefined,
  rules = parseRules(state?.rulesText ?? '').rules,
  opts: { skipRoster?: boolean } = {},
): ValidationResult {
  const mode = state?.mode && Object.hasOwn(MODES, state.mode) ? state.mode : 'doubles';
  const errors: RuleIssue[] = [];
  for (const r of rules) {
    if (mode === 'fixed' && doublesOnlyRule(r)) errors.push({ line: r.line, message: 'Rule requires Doubles' });
  }
  const active = (state?.players || []).filter(p => !p.paused);
  const unit = MODES[mode].unit;
  const warnings: RuleIssue[] = [];
  const namesOf = (list: string[]) => {
    const shown = list.slice(0, 3).join(', ');
    return list.length > 3 ? `${shown} and ${list.length - 3} more` : shown;
  };
  const ctx: ValidateContext = { active, unit, names: namesOf, skipRoster: !!opts.skipRoster, seenKey: new Set(), seenVal: new Set() };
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
export function compileRules(state?: Partial<State>) {
  const parsed = parseRules(state?.rulesText ?? '');
  const validation = validateRules(state, parsed.rules);
  return { rules: parsed.rules, errors: [...parsed.errors, ...validation.errors], warnings: validation.warnings };
}

export function needsScores(state?: Partial<State>, rules = parseRules(state?.rulesText ?? '').rules) {
  return rules.some(r => RULE_KINDS[r?.kind]?.needsScores);
}

// Help page rows are generated from each kind's `docs` entries, grouped by category.
const HELP_CATEGORIES: RuleCategory[] = ['team', 'match', 'balance', 'fair', 'variety'];

const RULE_EXAMPLES: Record<'doubles' | 'fixed', [string, string, string][]> = {
  doubles: [
    ['Mixed doubles (soft)', 'Players need a gender attribute, e.g. gender=m or gender=f.', 'team: different gender'],
    ['Club versus (hard)', 'Players need a club attribute, e.g. club=a.', 'team!: same club\nmatch!: different club'],
  ],
  fixed: [
    ['Club versus (hard)', 'Sides need a club attribute, e.g. club=a.', 'match!: different club'],
  ],
};

export type RuleHelpSection = { category: RuleCategory; title: string; items: { syntax: string[]; help: string }[] };

export function ruleHelp(mode = 'doubles'): RuleHelpSection[] {
  const fixed = mode === 'fixed';
  const sections: RuleHelpSection[] = [];
  for (const category of HELP_CATEGORIES) {
    const items: { syntax: string[]; help: string }[] = [];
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
    const notes: string[] = [];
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
