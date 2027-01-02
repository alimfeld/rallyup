import { expect, test } from 'vitest';
import { emptyState, setScore } from '../src/model.ts';
import { RULE_KINDS, labelOf, parseRules } from '../src/rules.ts';
import { generateRound, rngFromSeed } from '../src/schedule.ts';
import { roundViolationMarks, roundViolationMarksAll, roundViolations, roundCharges } from '../src/derive.ts';
import { parseState, serializeState } from '../src/storage.ts';
import type { AttrMap, Player, State } from '../src/types.ts';

// Deterministic fuzz over random rosters/rules/rounds: the solver and derivation
// contracts are universal, so check invariants rather than hand-picked cases.
function* randomCases(rng: () => number, count: number): Generator<State> {
  const keys = ['gender', 'club'] as const;
  const vals: Record<typeof keys[number], string[]> = { gender: ['f', 'm', 'x'], club: ['1', '2', '3'] };
  const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];
  for (let c = 0; c < count; c++) {
    const fixed = rng() < 0.35;
    const n = fixed ? 2 + Math.floor(rng() * 7) : 4 + Math.floor(rng() * 6);
    const players: Player[] = Array.from({ length: n }, (_, i) => {
      const k: AttrMap = {};
      for (const key of keys) if (rng() < 0.9) k[key] = pick(vals[key]);
      return { id: 'p' + (i + 1), name: 'P' + (i + 1), keys: k, paused: false };
    });
    // Keep every player labelled for keys used by same/different rules.
    for (const p of players) for (const key of keys) if (!p.keys[key]) p.keys[key] = pick(vals[key]);
    const rules: string[] = [];
    if (!fixed && rng() < 0.6) {
      const g = pick(vals.gender), h = pick(vals.gender);
      rules.push(`${rng() < 0.5 ? 'team!:' : 'team:'} gender.${g} ${rng() < 0.3 ? 'not ' : ''}with gender.${h}`);
    }
    if (rng() < 0.5) {
      const c1 = pick(vals.club), c2 = pick(vals.club);
      rules.push(`${rng() < 0.4 ? 'match!:' : 'match:'} club.${c1} ${rng() < 0.3 ? 'not ' : ''}against club.${c2}`);
    }
    if (rng() < 0.35) rules.push(`team: ${pick(['same', 'different'])} gender`);
    if (rng() < 0.35) rules.push(`match: ${pick(['same', 'different'])} club`);
    for (const r of ['fair: time', 'variety: opponent']) if (rng() < 0.5) rules.push(r);
    if (!fixed && rng() < 0.5) rules.push('variety: partner');
    if (rng() < 0.25) rules.push('balance: matches');
    // Hard rule on same/different only if the key exists on everyone (it does here).
    if (rng() < 0.2) rules.push(`match!: different club`);
    if (!fixed && rng() < 0.2) rules.push(`team!: different gender`);

    const rulesText = rules.join('\n');
    const parsed = parseRules(rulesText);
    if (parsed.errors.length) continue;
    let state: State = { ...emptyState(), mode: fixed ? 'fixed' : 'doubles', courts: 1 + Math.floor(rng() * 3), players, rulesText };

    const priorCount = 1 + Math.floor(rng() * 3);
    for (let i = 0; i < priorCount; i++) {
      const r = generateRound(state, rngFromSeed(Math.floor(rng() * 1e9)));
      if (!r) break;
      state = { ...state, rounds: [...state.rounds, r] };
      for (const m of r.matches) {
        if (rng() < 0.8) {
          const mi = r.matches.indexOf(m), ri = state.rounds.length - 1;
          state = setScore(state, ri, mi, 'a', String(Math.floor(rng() * 12))) || state;
          state = setScore(state, ri, mi, 'b', String(Math.floor(rng() * 12))) || state;
        }
      }
    }
    yield state;
  }
}

test('fuzz: generated rounds partition active units and satisfy hard rules', () => {
  const rng = rngFromSeed(20260101);
  let generated = 0;
  for (const state of randomCases(rng, 60)) {
    const seed = Math.floor(rng() * 0xffffffff);
    const round = generateRound(state, rngFromSeed(seed));
    if (!round) continue;
    generated++;
    const active = state.players.filter(p => !p.paused).map(p => p.id);
    const sideSize = state.mode === 'fixed' ? 1 : 2;
    const used = [...round.bench, ...round.matches.flatMap(m => [...m.a, ...m.b])];
    expect(new Set(used).size, 'no unit appears twice').toBe(used.length);
    expect([...used].sort(), 'bench + matches cover all active units').toEqual([...active].sort());
    for (const m of round.matches) {
      expect(m.a.length).toBe(sideSize);
      expect(m.b.length).toBe(sideSize);
    }
    expect(round.matches.length <= state.courts).toBeTruthy();
    expect(Object.keys(round).sort()).toEqual(['bench', 'matches']);

    // hard rules never break (checked through the same evaluator the UI marks use)
    const viols = roundViolations(round, state, state.rounds);
    expect(!viols.some(v => v.hard), 'hard violation: ' + JSON.stringify(viols)).toBeTruthy();

    // deterministic for the same seed
    expect(generateRound(state, rngFromSeed(seed))!).toEqual(round);

    // incremental marks equal per-round derivations
    const all = roundViolationMarksAll(state.rounds, state);
    expect(all).toEqual(state.rounds.map((r, i) => roundViolationMarks(r, state, state.rounds.slice(0, i))));

    // charges only reference participants and stay positive
    const charges = roundCharges(round, state, state.rounds);
    for (const [id, n] of Object.entries(charges)) {
      expect(used.includes(id)).toBeTruthy();
      expect(n > 0).toBeTruthy();
    }
  }
  expect(generated > 20, 'expected most random cases to generate: ' + generated).toBeTruthy();
});

test('fuzz: serialized state round-trips and survives arbitrary corruption without throwing', () => {
  const rng = rngFromSeed(7);
  for (const state of randomCases(rng, 25)) {
    const json = serializeState(state);
    const parsed = parseState(json);
    expect(parsed.damaged, 'clean round-trip flagged damaged').toBe(false);
    expect(parsed.state.rulesText).toBe(state.rulesText);
    expect(parseRules(parsed.state.rulesText).rules.map(labelOf)).toEqual(parseRules(state.rulesText).rules.map(labelOf));
    expect(serializeState(parsed.state), 'round-trip is stable').toBe(json);
  }

  const base = serializeState({ ...emptyState(), players: [{ id: 'p1', name: 'A', keys: { club: '1' } }] });
  for (let i = 0; i < 200; i++) {
    const pos = Math.floor(rng() * base.length);
    const ch = '{}[]",:0123456789a! '.charAt(Math.floor(rng() * 20));
    const mutated = base.slice(0, pos) + ch + base.slice(pos + 1);
    expect(() => parseState(mutated)).not.toThrow();
  }
});

test('rule type table covers parse output and formatting round-trips', () => {
  const parsed = parseRules([
    'fair: time', 'balance: teams', 'balance: matches',
    'balance: partners', 'variety: partner', 'variety: opponent',
    'team: same gender', 'match: different club', 'team: gender.m with gender.f',
    'match!: club.1 not against club.2',
  ].join('\n'));
  expect(parsed.errors).toEqual([]);
  for (const r of parsed.rules) {
    expect(RULE_KINDS[r.kind], 'missing rule kind: ' + r.kind).toBeTruthy();
    expect(typeof labelOf(r) === 'string' && labelOf(r).length > 0).toBeTruthy();
  }
  const roundTrip = parseRules(parsed.rules.map(labelOf).join('\n'));
  expect(roundTrip.errors).toEqual([]);
  expect(roundTrip.rules.map(labelOf)).toEqual(parsed.rules.map(labelOf));
});
