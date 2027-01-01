import { test } from 'node:test';
import assert from 'node:assert';
import { emptyState, addPlayers, parseEntryLine, entriesError } from '../src/model.js';
import { defaultRules } from '../src/modes.js';
import { createStore, derived, screenOf, noRoundMessage, UNDO_LIMIT } from '../src/ui.js';
import { roundViolationMarksAll } from '../src/derive.js';
import { parseState, serializeState } from '../src/storage.js';

function startedApp(names = ['A', 'B', 'C', 'D']) {
  const s = addPlayers(emptyState(), names.map(name => ({ name, keys: {} })));
  return createStore(s || emptyState());
}

test('screens: unstarted is always setup; a started tournament uses the view screen', () => {
  let app = startedApp();
  assert.equal(screenOf(app.state, 'standings'), 'setup');
  app.dispatch({ type: 'nextRound', seed: 7 });
  assert.equal(screenOf(app.state, 'play'), 'play');
  assert.equal(screenOf(app.state, 'standings'), 'standings');
  assert.equal(screenOf(app.state, 'setup'), 'setup');
});

test('players: add, duplicate error, edit, pause, remove, clear, undo', () => {
  let app = startedApp([]);
  const alice = parseEntryLine('Alice gender=f');
  app.dispatch({ type: 'addPlayers', entries: [alice] });
  assert.equal(app.state.players.length, 1);
  assert.deepEqual(app.state.players[0].keys, { gender: 'f' });
  assert.equal(app.canUndo(), false);

  const dup = parseEntryLine('alice');
  assert.match(entriesError(app.state, [dup]), /already exists/);
  app.dispatch({ type: 'addPlayers', entries: [dup] });
  assert.equal(app.state.players.length, 1);

  const aliceId = app.state.players[0].id;
  assert.ok(entriesError(app.state, [parseEntryLine('Alice gender=m')], aliceId) === '');
  app.dispatch({ type: 'updatePlayer', id: aliceId, entry: parseEntryLine('Alice gender=m') });
  assert.equal(app.state.players[0].keys.gender, 'm');

  app.dispatch({ type: 'togglePause', id: aliceId });
  assert.equal(app.state.players[0].paused, true);
  assert.equal(app.canUndo(), false);

  app.dispatch({ type: 'removePlayer', id: aliceId, undo: 'Removed Alice' });
  assert.equal(app.state.players.length, 0);
  assert.equal(app.canUndo(), true);
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.players.length, 1);
  assert.equal(app.state.players[0].paused, true);

  app.dispatch({ type: 'clearPlayers', undo: 'Deleted all 1 player' });
  assert.equal(app.state.players.length, 0);
  assert.equal(app.canUndo(), true);
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.players.length, 1);
});

test('editing another player to an existing name is rejected', () => {
  let app = startedApp([]);
  app.dispatch({ type: 'addPlayers', entries: [parseEntryLine('Alice'), parseEntryLine('Bob')] });
  const bobId = app.state.players[1].id;
  assert.match(entriesError(app.state, [parseEntryLine('alice')], bobId), /already exists/);
  app.dispatch({ type: 'updatePlayer', id: bobId, entry: parseEntryLine('alice') });
  assert.equal(app.state.players[1].name, 'Bob');
});

test('rules input keeps canonical rules and parse errors together; blocked while invalid', () => {
  let app = startedApp();
  app.dispatch({ type: 'rulesInput', value: 'fair: time\nwat' });
  assert.equal(app.state.rulesText, 'fair: time\nwat');
  assert.deepEqual(derived(app.state).info.rules.map(r => r.kind), ['time']);
  assert.equal(derived(app.state).info.errors.length, 1);
  assert.equal(derived(app.state).footer.disabled, true);

  app.dispatch({ type: 'nextRound', seed: 1 });
  assert.equal(app.state.rounds.length, 0);

  app.dispatch({ type: 'rulesInput', value: defaultRules('doubles') });
  assert.equal(derived(app.state).footer.disabled, false);
});

test('once started, rules, format and played attributes are frozen; the rest stays editable', () => {
  let app = startedApp(['A', 'B', 'C', 'D']);
  app.dispatch({ type: 'nextRound', seed: 1 });
  const startedState = app.state;
  // rules, format and defaults are ignored after Start
  assert.equal(app.dispatch({ type: 'rulesInput', value: 'fair: time' }), false);
  assert.equal(app.dispatch({ type: 'setMode', mode: 'fixed' }), false);
  assert.equal(app.dispatch({ type: 'defaultsRules' }), false);
  assert.strictEqual(app.state, startedState);
  // courts, new players and pauses still apply
  app.dispatch({ type: 'setCourts', raw: '3' });
  assert.equal(app.state.courts, 3);
  app.dispatch({ type: 'togglePause', id: 'p1' });
  assert.equal(app.state.players[0].paused, true);
  app.dispatch({ type: 'addPlayers', entries: [parseEntryLine('Eve club=1')] });
  assert.equal(app.state.players.length, 5);
  // a played player can be renamed, not re-tagged or removed
  app.dispatch({ type: 'updatePlayer', id: 'p1', entry: parseEntryLine('Ace') });
  assert.equal(app.state.players[0].name, 'Ace');
  const before = app.state;
  assert.equal(app.dispatch({ type: 'updatePlayer', id: 'p1', entry: parseEntryLine('Ace club=1') }), false);
  assert.equal(app.dispatch({ type: 'removePlayer', id: 'p1' }), false);
  assert.strictEqual(app.state, before);
  // unplayed players stay fully editable and removable
  const eve = app.state.players.find(p => p.name === 'Eve');
  app.dispatch({ type: 'updatePlayer', id: eve.id, entry: parseEntryLine('Eve club=2') });
  assert.deepEqual(app.state.players.find(p => p.id === eve.id).keys, { club: '2' });
  app.dispatch({ type: 'removePlayer', id: eve.id });
  assert.equal(app.state.players.length, 4);
  // clearing all rounds resets to setup and unfreezes rules
  assert.equal(app.dispatch({ type: 'clearPlayers' }), false);
  app.dispatch({ type: 'clearRounds', undo: 'Cleared all rounds and scores' });
  assert.equal(app.state.rounds.length, 0);
  assert.equal(screenOf(app.state), 'setup');
  app.dispatch({ type: 'rulesInput', value: 'fair: time' });
  assert.equal(app.state.rulesText, 'fair: time');
});

test('nextRound: reproducible with a seed and score gating with balance objectives', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 123 });
  assert.equal(app.state.rounds.length, 1);
  assert.deepEqual(Object.keys(app.state.rounds[0]).sort(), ['bench', 'matches']);
  const round1 = JSON.stringify(app.state.rounds[0]);

  const other = startedApp();
  other.dispatch({ type: 'nextRound', seed: 123 });
  assert.equal(JSON.stringify(other.state.rounds[0]), round1);

  // balance objective requires all scores on the last round before the next one
  const bal = startedApp();
  bal.dispatch({ type: 'rulesInput', value: 'fair: time\nbalance: matches' });
  bal.dispatch({ type: 'nextRound', seed: 5 });
  assert.equal(bal.state.rounds.length, 1);
  assert.equal(derived(bal.state).footer.disabled, true);
  bal.dispatch({ type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  bal.dispatch({ type: 'score', ri: 0, mi: 0, side: 'b', raw: '5' });
  assert.equal(derived(bal.state).footer.disabled, false);
  bal.dispatch({ type: 'nextRound', seed: 5 });
  assert.equal(bal.state.rounds.length, 2);
});

test('swap applies structured slots, leaves previous state untouched, and keeps pending undo', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 9 });
  app.dispatch({ type: 'nextRound', seed: 10 });
  const beforeState = app.state;
  const before = JSON.stringify(app.state.rounds[0]);
  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  assert.equal(app.undo.length, 1);
  app.dispatch({ type: 'swap', ri: 0, a: { mi: 0, side: 'a', idx: 0 }, b: { mi: 0, side: 'b', idx: 0 } });
  assert.notEqual(JSON.stringify(app.state.rounds[0]), before);
  assert.equal(JSON.stringify(beforeState.rounds[0]), before, 'previous state is never mutated');
  assert.equal(app.undo.length, 1);
  // same-group swap is a no-op
  const snapshot = app.state;
  app.dispatch({ type: 'swap', ri: 0, a: { mi: 0, side: 'a', idx: 0 }, b: { mi: 0, side: 'a', idx: 1 } });
  assert.strictEqual(app.state, snapshot);
});

test('deleteRound and clearRounds are undoable; clearRounds returns to setup', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 1 });
  app.dispatch({ type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  app.dispatch({ type: 'nextRound', seed: 2 });
  assert.equal(app.dispatch({ type: 'deleteRound', ri: 0, undo: 'Deleted round 1' }), false, 'earlier rounds cannot be deleted');
  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  assert.equal(app.state.rounds.length, 1);
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.rounds.length, 2);
  assert.equal(app.state.rounds[0].matches[0].sa, 11);

  app.dispatch({ type: 'clearRounds', undo: 'Cleared all rounds and scores' });
  assert.equal(app.state.rounds.length, 0);
  assert.equal(screenOf(app.state), 'setup');
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.rounds.length, 2);
});

test('undo stack is capped and external state clears it', () => {
  let app = startedApp(Array.from({ length: UNDO_LIMIT + 5 }, (_, i) => 'P' + i));
  for (const p of app.state.players.slice()) {
    app.dispatch({ type: 'removePlayer', id: p.id, undo: `Removed ${p.name}` });
  }
  assert.equal(app.undo.length, UNDO_LIMIT);
  const incoming = { ...emptyState() };
  app.replace(incoming);
  assert.equal(app.undo.length, 0);
  assert.equal(screenOf(app.state), 'setup');
});

test('non-destructive changes keep pending undo', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 1 });
  app.dispatch({ type: 'nextRound', seed: 2 });
  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  assert.equal(app.canUndo(), true);
  app.dispatch({ type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  assert.equal(app.canUndo(), true);
  assert.equal(app.undo.length, 1);
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.rounds.length, 2);
  assert.equal(app.state.rounds[0].matches[0].sa, undefined, 'undo restores the snapshot before the delete');

  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  app.dispatch({ type: 'addPlayers', entries: [parseEntryLine('Eve')] });
  assert.equal(app.canUndo(), true);
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.rounds.length, 2);
  assert.equal(app.state.players.length, 4, 'undo also reverts the later add');

  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  app.dispatch({ type: 'togglePause', id: 'p1' });
  assert.equal(app.canUndo(), true);
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.rounds.length, 2);
  assert.equal(app.state.players[0].paused, false, 'undo also reverts the later pause');
});

test('destructive undo stacks and survives constructive action', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 2 });
  app.dispatch({ type: 'nextRound', seed: 3 });
  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  assert.equal(app.undo[app.undo.length - 1].message, 'Deleted round 2');
  app.dispatch({ type: 'deleteRound', ri: 0, undo: 'Deleted round 1' });
  assert.equal(app.undo.length, 2);
  assert.equal(app.undo[app.undo.length - 1].message, 'Deleted round 1');
  assert.equal(app.undo.length, 2);
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.rounds.length, 1);
  assert.equal(app.undo.length, 1);
  assert.equal(app.undo[app.undo.length - 1].message, 'Deleted round 2');
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.rounds.length, 2);
  assert.equal(app.undo.length, 0);

  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  assert.equal(app.canUndo(), true);
  app.dispatch({ type: 'togglePause', id: 'p1' });
  assert.equal(app.canUndo(), true);
  assert.equal(app.undo.length, 1);
  app.dispatch({ type: 'undo' });
  assert.equal(app.state.rounds.length, 2);
  assert.equal(app.state.players[0].paused, false);

  app.dispatch({ type: 'addPlayers', entries: [parseEntryLine('Eve')] });
  const eve = app.state.players.find(p => p.name === 'Eve');
  app.dispatch({ type: 'removePlayer', id: eve.id, undo: 'Removed Eve' });
  assert.equal(app.undo[app.undo.length - 1].message, 'Removed Eve');
  app.dispatch({ type: 'dismissUndo' });
  assert.equal(app.canUndo(), false);
});

test('undoability comes from the action label, not the action type', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 1 });
  const eve = [parseEntryLine('Eve'), parseEntryLine('Fox')];
  app.dispatch({ type: 'addPlayers', entries: eve });
  const id = app.state.players.find(p => p.name === 'Eve').id;
  app.dispatch({ type: 'removePlayer', id, undo: 'Removed Eve' });
  assert.equal(app.canUndo(), true);
  // the same action type without a label is treated as non-destructive
  const rest = app.state.players.find(p => p.name === 'Fox').id;
  app.dispatch({ type: 'removePlayer', id: rest });
  assert.equal(app.undo.length, 1);
  assert.equal(app.undo[0].message, 'Removed Eve');
});

test('import pushes the pre-import state onto undo instead of clearing it', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 1 });
  const before = serializeState(app.state);
  const incoming = emptyState();
  incoming.players = [{ id: 'x1', name: 'X', keys: {} }];
  app.dispatch({ type: 'importState', state: incoming, undo: 'Imported tournament' });
  assert.equal(app.state.players[0].name, 'X');
  assert.equal(app.undo[app.undo.length - 1].message, 'Imported tournament');
  app.dispatch({ type: 'undo' });
  assert.equal(serializeState(app.state), before);
});

test('derived snapshot matches direct derivations', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 3 });
  const dv = derived(app.state);
  assert.deepEqual(dv.marksAll, roundViolationMarksAll(app.state.rounds, app.state));
  assert.equal(dv.footer.label, 'Generate next round');
  assert.deepEqual(dv.summaries, ['0/1 scored']);
  assert.equal(dv.standings.summary, 'No scores yet');
  app.dispatch({ type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  assert.deepEqual(derived(app.state).marksAll, roundViolationMarksAll(app.state.rounds, app.state));
});

test('parseState round-trips an app state after edits', () => {
  let app = startedApp();
  app.dispatch({ type: 'rulesInput', value: 'fair: time\nvariety: opponent' });
  app.dispatch({ type: 'nextRound', seed: 4 });
  const { state: parsed, damaged } = parseState(JSON.stringify(app.state));
  assert.equal(damaged, false);
  assert.equal(parsed.rulesText, 'fair: time\nvariety: opponent');
  assert.equal(parsed.rounds.length, 1);
  assert.deepEqual(parsed.rounds[0], app.state.rounds[0]);
});

test('failed round generation leaves the app unchanged and names the hard rules', () => {
  const s = addPlayers(emptyState(), ['A', 'B', 'C', 'D'].map(name => ({ name, keys: { club: 'a' } })));
  let app = createStore(s);
  app.dispatch({ type: 'rulesInput', value: 'fair: time\nmatch!: club.a against club.b' });
  assert.equal(app.dispatch({ type: 'nextRound', seed: 1 }), false);
  assert.match(noRoundMessage(app.state), /No round satisfies hard rules: match!: club\.a against club\.b/);
});

test('app view module loads without a DOM (module-level smoke)', async () => {
  const mod = await import('../src/app.js');
  assert.equal(typeof mod.mountApp, 'function');
});
