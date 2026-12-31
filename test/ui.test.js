import { test } from 'node:test';
import assert from 'node:assert';
import { emptyState, addPlayers, setRulesText, parseEntryLine } from '../src/model.js';
import { defaultRules } from '../src/rules.js';
import { createApp, reduce, derived, screenOf, hashFor, canUndo, UNDO_LIMIT, initialView } from '../src/ui.js';
import { roundViolationMarksAll } from '../src/derive.js';
import { parseState } from '../src/storage.js';
import { generateRound, rngFromSeed } from '../src/schedule.js';

const addPlayersByName = (s, names) => addPlayers(s, names.map(name => ({ name, keys: {} })));

function startedApp(names = ['A', 'B', 'C', 'D']) {
  const s = emptyState();
  addPlayersByName(s, names);
  return createApp(s);
}

test('route: unstarted is always setup; started routes by hash', () => {
  let app = startedApp();
  app = reduce(app, { type: 'route', hash: '#standings' });
  assert.equal(screenOf(app), 'setup');
  assert.equal(hashFor(app), '');

  let started = reduce(startedApp(), { type: 'nextRound', seed: 7 });
  assert.equal(screenOf(started), 'play');
  assert.equal(hashFor(started), '');
  started = reduce(started, { type: 'route', hash: '#standings' });
  assert.equal(screenOf(started), 'standings');
  assert.equal(hashFor(started), '#standings');
  started = reduce(started, { type: 'route', hash: '#setup' });
  assert.equal(screenOf(started), 'setup');
  assert.equal(hashFor(started), '#setup');
  started = reduce(started, { type: 'route', hash: '' });
  assert.equal(screenOf(started), 'play');
  started = reduce(started, { type: 'nav', screen: 'standings', focusId: 'standings-heading' });
  assert.equal(screenOf(started), 'standings');
  assert.deepEqual(started.view.fx.focus, { kind: 'id', id: 'standings-heading' });
});

test('players: add, duplicate error, edit, pause, remove, clear, undo', () => {
  let app = startedApp([]);
  app = reduce(app, { type: 'playerInput', value: 'Alice gender=f' });
  app = reduce(app, { type: 'submitPlayer' });
  assert.equal(app.state.players.length, 1);
  assert.deepEqual(app.state.players[0].keys, { gender: 'f' });
  assert.equal(app.view.playerInput, '');
  assert.ok(canUndo(app));

  app = reduce(app, { type: 'playerInput', value: 'alice' });
  app = reduce(app, { type: 'submitPlayer' });
  assert.match(app.view.addError, /already exists/);

  const aliceId = app.state.players[0].id;
  app = reduce(app, { type: 'editPlayer', id: aliceId });
  assert.equal(app.view.playerInput, 'Alice gender=f');
  app = reduce(app, { type: 'playerInput', value: 'Alice gender=m' });
  app = reduce(app, { type: 'submitPlayer' });
  assert.equal(app.state.players[0].keys.gender, 'm');

  app = reduce(app, { type: 'togglePause', id: aliceId });
  assert.deepEqual(app.state.paused, [aliceId]);
  app = reduce(app, { type: 'undo' });
  assert.deepEqual(app.state.paused, []);

  app = reduce(app, { type: 'removePlayer', id: aliceId });
  assert.equal(app.state.players.length, 0);
  app = reduce(app, { type: 'undo' });
  assert.equal(app.state.players.length, 1);
  app = reduce(app, { type: 'clearPlayers' });
  assert.equal(app.state.players.length, 0);
});

test('paste adds multiple players atomically and reports line errors', () => {
  let app = startedApp([]);
  app = reduce(app, { type: 'pastePlayers', text: 'A gender=f\nB gender=m\n' });
  assert.deepEqual(app.state.players.map(p => p.name), ['A', 'B']);
  app = reduce(app, { type: 'pastePlayers', text: 'C gender=f\nBad gender=!' });
  assert.match(app.view.addError, /Line 2/);
  assert.equal(app.state.players.length, 2);
});

test('rules input keeps canonical rules and parse errors together; blocked while invalid', () => {
  let app = startedApp();
  app = reduce(app, { type: 'rulesInput', value: 'fair: time\nwat' });
  assert.equal(app.state.rulesText, 'fair: time\nwat');
  assert.deepEqual(app.state.rules.map(r => r.type), ['equal-games']);
  assert.equal(app.state.rulesErrors.length, 1);
  assert.equal(derived(app.state).footer.disabled, true);

  app = reduce(app, { type: 'nextRound', seed: 1 });
  assert.equal(app.state.rounds.length, 0);

  app = reduce(app, { type: 'rulesInput', value: defaultRules('rotating') });
  assert.equal(derived(app.state).footer.disabled, false);
  app = reduce(app, { type: 'clearRules' });
  assert.equal(app.state.rulesText, '');
  assert.equal(app.state.rules.length, 0);
  app = reduce(app, { type: 'undo' });
  assert.equal(app.state.rulesText, defaultRules('rotating'));
});

test('nextRound: seed stored, reproducible, and score gating with balance objectives', () => {
  let app = startedApp();
  app = reduce(app, { type: 'nextRound', seed: 123 });
  assert.equal(app.state.rounds.length, 1);
  assert.equal(app.state.rounds[0].seed, 123);
  const round1 = JSON.stringify(app.state.rounds[0]);

  let other = startedApp();
  other = reduce(other, { type: 'nextRound', seed: 123 });
  assert.equal(JSON.stringify(other.state.rounds[0]), round1);

  // balance objective requires all scores on the last round before the next one
  app = reduce(app, { type: 'rulesInput', value: 'fair: time\nbalance: matches' });
  app = reduce(app, { type: 'nextRound', seed: 5 });
  assert.equal(app.state.rounds.length, 1);
  assert.equal(derived(app.state).footer.disabled, true);
  app = reduce(app, { type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  app = reduce(app, { type: 'score', ri: 0, mi: 0, side: 'b', raw: '5' });
  assert.equal(derived(app.state).footer.disabled, false);
  app = reduce(app, { type: 'nextRound', seed: 5 });
  assert.equal(app.state.rounds.length, 2);
});

test('shuffleRound regenerates the unscored latest round; locked once scored; undo restores', () => {
  let app = startedApp();
  app = reduce(app, { type: 'nextRound', seed: 1 });
  const base = app.state;
  app = reduce(app, { type: 'shuffleRound', seed: 2 });
  assert.equal(app.state.rounds.length, 1);
  assert.equal(app.state.rounds[0].seed, 2);
  // same seed reproduces the shuffle from the same prior state
  const expected = generateRound({ ...base, rounds: [] }, rngFromSeed(2));
  expected.seed = 2;
  assert.deepEqual(app.state.rounds[0], expected);

  app = reduce(app, { type: 'undo' });
  assert.equal(app.state.rounds[0].seed, 1);

  app = reduce(app, { type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  const locked = app;
  app = reduce(app, { type: 'shuffleRound', seed: 3 });
  assert.equal(app, locked);
});

test('swap action selects, swaps unscored slots, and undo restores', () => {
  let app = startedApp();
  app = reduce(app, { type: 'nextRound', seed: 9 });
  const before = JSON.stringify(app.state.rounds[0]);
  app = reduce(app, { type: 'swap', ri: 0, slot: '0-a-0' });
  assert.deepEqual(app.view.selected, { ri: 0, slot: '0-a-0' });
  app = reduce(app, { type: 'swap', ri: 0, slot: '0-b-0' });
  assert.equal(app.view.selected, null);
  assert.notEqual(JSON.stringify(app.state.rounds[0]), before);
  app = reduce(app, { type: 'undo' });
  assert.equal(JSON.stringify(app.state.rounds[0]), before);
});

test('deleteRound and clearRounds are undoable; clearRounds returns to setup', () => {
  let app = startedApp();
  app = reduce(app, { type: 'nextRound', seed: 1 });
  app = reduce(app, { type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  app = reduce(app, { type: 'nextRound', seed: 2 });
  app = reduce(app, { type: 'deleteRound', ri: 0 });
  assert.equal(app.state.rounds.length, 1);
  app = reduce(app, { type: 'undo' });
  assert.equal(app.state.rounds.length, 2);
  assert.equal(app.state.rounds[0].matches[0].sa, 11);

  app = reduce(app, { type: 'clearRounds' });
  assert.equal(app.state.rounds.length, 0);
  assert.equal(screenOf(app), 'setup');
  app = reduce(app, { type: 'undo' });
  assert.equal(app.state.rounds.length, 2);
});

test('undo stack is capped and external state clears it', () => {
  let app = startedApp([]);
  for (let i = 0; i < UNDO_LIMIT + 5; i++) {
    app = reduce(app, { type: 'playerInput', value: 'P' + i });
    app = reduce(app, { type: 'submitPlayer' });
  }
  assert.equal(app.undo.length, UNDO_LIMIT);
  const incoming = { ...emptyState() };
  app = reduce(app, { type: 'externalState', state: incoming });
  assert.equal(app.undo.length, 0);
  assert.equal(screenOf(app), 'setup');
  // sanitises stale view selections
  assert.equal(app.view.selected, null);
});

test('derived snapshot matches direct derivations and is cached per state object', () => {
  let app = startedApp();
  app = reduce(app, { type: 'nextRound', seed: 3 });
  const dv = derived(app.state);
  assert.deepEqual(dv.marksAll, roundViolationMarksAll(app.state.rounds, app.state));
  assert.equal(dv.footer.label, 'Generate next round');
  assert.strictEqual(derived(app.state), dv);
  app = reduce(app, { type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  assert.notStrictEqual(derived(app.state), dv);
});

test('parseState round-trips an app state after edits', () => {
  let app = startedApp();
  app = reduce(app, { type: 'nextRound', seed: 4 });
  app = reduce(app, { type: 'rulesInput', value: 'fair: time\nmatch: different club' });
  const parsed = parseState(JSON.stringify({
    ...app.state, version: 2, rules: undefined, rulesErrors: undefined,
  }));
  // players lack a club attribute, so validation blocks but saved data is intact
  assert.equal(parsed.damaged, undefined);
  assert.equal(parsed.rulesText, 'fair: time\nmatch: different club');
  assert.deepEqual(parsed.rules.map(r => r.type), ['equal-games', 'different']);
  assert.equal(parsed.rounds.length, 1);
  assert.equal(parsed.rounds[0].seed, 4);
});

test('view-only actions never touch persisted state and save failure is tracked', () => {
  const app = startedApp();
  let next = reduce(app, { type: 'openRulesHelp' });
  assert.strictEqual(next.state, app.state);
  assert.equal(next.view.rulesHelpOpen, true);
  next = reduce(next, { type: 'closeRulesHelp' });
  assert.equal(next.view.rulesHelpOpen, false);
  next = reduce(next, { type: 'openViolations', ri: 0, mi: 0 });
  assert.deepEqual(next.view.violationsAt, { ri: 0, mi: 0 });
  next = reduce(next, { type: 'standingsAttr', key: 'club' });
  assert.equal(next.view.standingsAttr, 'club');
  next = reduce(next, { type: 'saveResult', failed: true });
  assert.equal(next.view.saveFailed, true);
  assert.strictEqual(reduce(next, { type: 'saveResult', failed: true }), next);
  assert.equal(initialView().screen, 'setup');
});

test('app view module loads without a DOM (module-level smoke)', async () => {
  const mod = await import('../src/app.js');
  assert.equal(typeof mod.mountApp, 'function');
});
