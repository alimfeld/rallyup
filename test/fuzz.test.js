import { test } from 'node:test';
import assert from 'node:assert';
import { emptyState, setScore } from '../src/model.js';
import { RULE_KINDS, labelOf, parseRules } from '../src/rules.js';
import { generateRound, rngFromSeed } from '../src/schedule.js';
import {
  roundViolationMarks, roundViolationMarksAll, roundViolations, roundCharges,
} from '../src/derive.js';
import { parseState, serializeState } from '../src/storage.js';

// Deterministic fuzz over random rosters/rules/rounds: the solver and derivation
// contracts are universal, so check invariants rather than hand-picked cases.
function* randomCases(rng, count) {
  const keys = ['gender', 'club'];
  const vals = { gender: ['f', 'm', 'x'], club: ['1', '2', '3'] };
  const pick = arr => arr[Math.floor(rng() * arr.length)];
  for (let c = 0; c < count; c++) {
    const fixed = rng() < 0.35;
    const n = fixed ? 2 + Math.floor(rng() * 7) : 4 + Math.floor(rng() * 6);
    const players = Array.from({ length: n }, (_, i) => {
      const k = {};
      for (const key of keys) if (rng() < 0.9) k[key] = pick(vals[key]);
      return { id: 'p' + (i + 1), name: 'P' + (i + 1), keys: k, paused: false };
    });
    // Keep every player labelled for keys used by same/different rules.
    for (const p of players) for (const key of keys) if (!p.keys[key]) p.keys[key] = pick(vals[key]);
    const rules = [];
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
    for (const r of ['fair: time', 'fair: bench', 'fair: burden', 'variety: opponent']) if (rng() < 0.5) rules.push(r);
    if (!fixed && rng() < 0.5) rules.push('variety: partner');
    if (rng() < 0.25) rules.push('balance: matches');
    // Hard rule on same/different only if the key exists on everyone (it does here).
    if (rng() < 0.2) rules.push(`match!: different club`);
    if (!fixed && rng() < 0.2) rules.push(`team!: different gender`);

    const rulesText = rules.join('\n');
    const parsed = parseRules(rulesText);
    if (parsed.errors.length) continue;
    let state = { ...emptyState(), mode: fixed ? 'fixed' : 'doubles', courts: 1 + Math.floor(rng() * 3), players, rulesText };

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
    assert.equal(new Set(used).size, used.length, 'no unit appears twice');
    assert.deepEqual([...used].sort(), [...active].sort(), 'bench + matches cover all active units');
    for (const m of round.matches) {
      assert.equal(m.a.length, sideSize);
      assert.equal(m.b.length, sideSize);
    }
    assert.ok(round.matches.length <= state.courts);
    assert.deepEqual(Object.keys(round).sort(), ['bench', 'matches']);

    // hard rules never break (checked through the same evaluator the UI marks use)
    const viols = roundViolations(round, state, state.rounds);
    assert.ok(!viols.some(v => v.hard), 'hard violation: ' + JSON.stringify(viols));

    // deterministic for the same seed
    assert.deepEqual(generateRound(state, rngFromSeed(seed)), round);

    // incremental marks equal per-round derivations
    const all = roundViolationMarksAll(state.rounds, state);
    assert.deepEqual(all, state.rounds.map((r, i) => roundViolationMarks(r, state, state.rounds.slice(0, i))));

    // charges only reference participants and stay positive
    const charges = roundCharges(round, state, state.rounds);
    for (const [id, n] of Object.entries(charges)) {
      assert.ok(used.includes(id));
      assert.ok(n > 0);
    }
  }
  assert.ok(generated > 20, 'expected most random cases to generate: ' + generated);
});

test('fuzz: serialized state round-trips and survives arbitrary corruption without throwing', () => {
  const rng = rngFromSeed(7);
  for (const state of randomCases(rng, 25)) {
    const json = serializeState(state);
    const parsed = parseState(json);
    assert.equal(parsed.damaged, false, 'clean round-trip flagged damaged');
    assert.equal(parsed.state.rulesText, state.rulesText);
    assert.deepEqual(parseRules(parsed.state.rulesText).rules.map(labelOf), parseRules(state.rulesText).rules.map(labelOf));
    assert.equal(serializeState(parsed.state), json, 'round-trip is stable');
  }

  const base = serializeState({ ...emptyState(), players: [{ id: 'p1', name: 'A', keys: { club: '1' } }] });
  for (let i = 0; i < 200; i++) {
    const pos = Math.floor(rng() * base.length);
    const ch = '{}[]",:0123456789a! '.charAt(Math.floor(rng() * 20));
    const mutated = base.slice(0, pos) + ch + base.slice(pos + 1);
    assert.doesNotThrow(() => parseState(mutated));
  }
});

test('rule type table covers parse output and formatting round-trips', () => {
  const parsed = parseRules([
    'fair: time', 'fair: bench', 'fair: burden', 'balance: teams', 'balance: matches',
    'balance: partners', 'variety: partner', 'variety: opponent',
    'team: same gender', 'match: different club', 'team: gender.m with gender.f',
    'match!: club.1 not against club.2',
  ].join('\n'));
  assert.deepEqual(parsed.errors, []);
  for (const r of parsed.rules) {
    assert.ok(RULE_KINDS[r.kind], 'missing rule kind: ' + r.kind);
    assert.ok(typeof labelOf(r) === 'string' && labelOf(r).length > 0);
  }
  const roundTrip = parseRules(parsed.rules.map(labelOf).join('\n'));
  assert.deepEqual(roundTrip.errors, []);
  assert.deepEqual(roundTrip.rules.map(labelOf), parsed.rules.map(labelOf));
});
