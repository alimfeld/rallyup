import { expect, test } from 'vitest';
import { entry } from './helpers.ts';
import { emptyState, addPlayers, entriesError } from '../src/model.ts';
import { defaultRules } from '../src/modes.ts';
import { createStore, derived, screenOf, noRoundMessage, UNDO_LIMIT } from '../src/ui.ts';
import { roundViolationMarksAll } from '../src/derive.ts';
import { parseState, serializeState } from '../src/storage.ts';

function startedApp(names = ['A', 'B', 'C', 'D']) {
  const s = addPlayers(emptyState(), names.map(name => ({ name, keys: {} })))!;
  return createStore(s || emptyState());
}

test('screens: unstarted is always setup; a started tournament uses the view screen', () => {
  let app = startedApp();
  expect(screenOf(app.state, 'standings')).toBe('setup');
  app.dispatch({ type: 'nextRound', seed: 7 });
  expect(screenOf(app.state, 'play')).toBe('play');
  expect(screenOf(app.state, 'standings')).toBe('standings');
  expect(screenOf(app.state, 'setup')).toBe('setup');
});

test('players: add, duplicate error, edit, pause, remove, clear, undo', () => {
  let app = startedApp([]);
  const alice = entry('Alice gender=f');
  app.dispatch({ type: 'addPlayers', entries: [alice] });
  expect(app.state.players.length).toBe(1);
  expect(app.state.players[0].keys).toEqual({ gender: 'f' });
  expect(app.canUndo()).toBe(false);

  const dup = entry('alice');
  expect(entriesError(app.state, [dup])).toMatch(/already exists/);
  app.dispatch({ type: 'addPlayers', entries: [dup] });
  expect(app.state.players.length).toBe(1);

  const aliceId = app.state.players[0].id;
  expect(entriesError(app.state, [entry('Alice gender=m')], aliceId) === '').toBeTruthy();
  app.dispatch({ type: 'updatePlayer', id: aliceId, entry: entry('Alice gender=m') });
  expect(app.state.players[0].keys.gender).toBe('m');

  app.dispatch({ type: 'togglePause', id: aliceId });
  expect(app.state.players[0].paused).toBe(true);
  expect(app.canUndo()).toBe(false);

  app.dispatch({ type: 'removePlayer', id: aliceId, undo: 'Removed Alice' });
  expect(app.state.players.length).toBe(0);
  expect(app.canUndo()).toBe(true);
  app.dispatch({ type: 'undo' });
  expect(app.state.players.length).toBe(1);
  expect(app.state.players[0].paused).toBe(true);

  app.dispatch({ type: 'clearPlayers', undo: 'Deleted all 1 player' });
  expect(app.state.players.length).toBe(0);
  expect(app.canUndo()).toBe(true);
  app.dispatch({ type: 'undo' });
  expect(app.state.players.length).toBe(1);
});

test('editing another player to an existing name is rejected', () => {
  let app = startedApp([]);
  app.dispatch({ type: 'addPlayers', entries: [entry('Alice'), entry('Bob')] });
  const bobId = app.state.players[1].id;
  expect(entriesError(app.state, [entry('alice')], bobId)).toMatch(/already exists/);
  app.dispatch({ type: 'updatePlayer', id: bobId, entry: entry('alice') });
  expect(app.state.players[1].name).toBe('Bob');
});

test('rules input keeps canonical rules and parse errors together; blocked while invalid', () => {
  let app = startedApp();
  app.dispatch({ type: 'rulesInput', value: 'fair: time\nwat' });
  expect(app.state.rulesText).toBe('fair: time\nwat');
  expect(derived(app.state).info.rules.map(r => r.kind)).toEqual(['time']);
  expect(derived(app.state).info.errors.length).toBe(1);
  expect(derived(app.state).footer.disabled).toBe(true);

  app.dispatch({ type: 'nextRound', seed: 1 });
  expect(app.state.rounds.length).toBe(0);

  app.dispatch({ type: 'rulesInput', value: defaultRules('doubles') });
  expect(derived(app.state).footer.disabled).toBe(false);
});

test('once started, rules, format and played attributes are frozen; the rest stays editable', () => {
  let app = startedApp(['A', 'B', 'C', 'D']);
  app.dispatch({ type: 'nextRound', seed: 1 });
  const startedState = app.state;
  // rules, format and defaults are ignored after Start
  expect(app.dispatch({ type: 'rulesInput', value: 'fair: time' })).toBe(false);
  expect(app.dispatch({ type: 'setMode', mode: 'fixed' as const })).toBe(false);
  expect(app.dispatch({ type: 'defaultsRules' })).toBe(false);
  expect(app.state).toBe(startedState);
  // courts, new players and pauses still apply
  app.dispatch({ type: 'setCourts', raw: '3' });
  expect(app.state.courts).toBe(3);
  app.dispatch({ type: 'togglePause', id: 'p1' });
  expect(app.state.players[0].paused).toBe(true);
  app.dispatch({ type: 'addPlayers', entries: [entry('Eve club=1')] });
  expect(app.state.players.length).toBe(5);
  // a played player can be renamed, not re-tagged or removed
  app.dispatch({ type: 'updatePlayer', id: 'p1', entry: entry('Ace') });
  expect(app.state.players[0].name).toBe('Ace');
  const before = app.state;
  expect(app.dispatch({ type: 'updatePlayer', id: 'p1', entry: entry('Ace club=1') })).toBe(false);
  expect(app.dispatch({ type: 'removePlayer', id: 'p1' })).toBe(false);
  expect(app.state).toBe(before);
  // unplayed players stay fully editable and removable
  const eve = app.state.players.find(p => p.name === 'Eve')!;
  app.dispatch({ type: 'updatePlayer', id: eve.id, entry: entry('Eve club=2') });
  expect(app.state.players.find(p => p.id === eve.id)!.keys).toEqual({ club: '2' });
  app.dispatch({ type: 'removePlayer', id: eve.id });
  expect(app.state.players.length).toBe(4);
  // clearing all rounds resets to setup and unfreezes rules
  expect(app.dispatch({ type: 'clearPlayers' })).toBe(false);
  app.dispatch({ type: 'clearRounds', undo: 'Cleared all rounds and scores' });
  expect(app.state.rounds.length).toBe(0);
  expect(screenOf(app.state)).toBe('setup');
  app.dispatch({ type: 'rulesInput', value: 'fair: time' });
  expect(app.state.rulesText).toBe('fair: time');
});

test('nextRound: reproducible with a seed and score gating with balance objectives', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 123 });
  expect(app.state.rounds.length).toBe(1);
  expect(Object.keys(app.state.rounds[0]).sort()).toEqual(['bench', 'matches']);
  const round1 = JSON.stringify(app.state.rounds[0]);

  const other = startedApp();
  other.dispatch({ type: 'nextRound', seed: 123 });
  expect(JSON.stringify(other.state.rounds[0])).toBe(round1);

  // balance objective requires all scores on the last round before the next one
  const bal = startedApp();
  bal.dispatch({ type: 'rulesInput', value: 'fair: time\nbalance: matches' });
  bal.dispatch({ type: 'nextRound', seed: 5 });
  expect(bal.state.rounds.length).toBe(1);
  expect(derived(bal.state).footer.disabled).toBe(true);
  bal.dispatch({ type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  bal.dispatch({ type: 'score', ri: 0, mi: 0, side: 'b', raw: '5' });
  expect(derived(bal.state).footer.disabled).toBe(false);
  bal.dispatch({ type: 'nextRound', seed: 5 });
  expect(bal.state.rounds.length).toBe(2);
});

test('swap applies structured slots, leaves previous state untouched, and keeps pending undo', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 9 });
  app.dispatch({ type: 'nextRound', seed: 10 });
  const beforeState = app.state;
  const before = JSON.stringify(app.state.rounds[0]);
  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  expect(app.undo.length).toBe(1);
  app.dispatch({ type: 'swap', ri: 0, a: { mi: 0, side: 'a', idx: 0 }, b: { mi: 0, side: 'b', idx: 0 } });
  expect(JSON.stringify(app.state.rounds[0])).not.toBe(before);
  expect(JSON.stringify(beforeState.rounds[0]), 'previous state is never mutated').toBe(before);
  expect(app.undo.length).toBe(1);
  // same-group swap is a no-op
  const snapshot = app.state;
  app.dispatch({ type: 'swap', ri: 0, a: { mi: 0, side: 'a', idx: 0 }, b: { mi: 0, side: 'a', idx: 1 } });
  expect(app.state).toBe(snapshot);
});

test('deleteRound and clearRounds are undoable; clearRounds returns to setup', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 1 });
  app.dispatch({ type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  app.dispatch({ type: 'nextRound', seed: 2 });
  expect(app.dispatch({ type: 'deleteRound', ri: 0, undo: 'Deleted round 1' }), 'earlier rounds cannot be deleted').toBe(false);
  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  expect(app.state.rounds.length).toBe(1);
  app.dispatch({ type: 'undo' });
  expect(app.state.rounds.length).toBe(2);
  expect(app.state.rounds[0].matches[0].sa).toBe(11);

  app.dispatch({ type: 'clearRounds', undo: 'Cleared all rounds and scores' });
  expect(app.state.rounds.length).toBe(0);
  expect(screenOf(app.state)).toBe('setup');
  app.dispatch({ type: 'undo' });
  expect(app.state.rounds.length).toBe(2);
});

test('undo stack is capped and external state clears it', () => {
  let app = startedApp(Array.from({ length: UNDO_LIMIT + 5 }, (_, i) => 'P' + i));
  for (const p of app.state.players.slice()) {
    app.dispatch({ type: 'removePlayer', id: p.id, undo: `Removed ${p.name}` });
  }
  expect(app.undo.length).toBe(UNDO_LIMIT);
  const incoming = { ...emptyState() };
  app.replace(incoming);
  expect(app.undo.length).toBe(0);
  expect(screenOf(app.state)).toBe('setup');
});

test('non-destructive changes keep pending undo', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 1 });
  app.dispatch({ type: 'nextRound', seed: 2 });
  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  expect(app.canUndo()).toBe(true);
  app.dispatch({ type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  expect(app.canUndo()).toBe(true);
  expect(app.undo.length).toBe(1);
  app.dispatch({ type: 'undo' });
  expect(app.state.rounds.length).toBe(2);
  expect(app.state.rounds[0].matches[0].sa, 'undo restores the snapshot before the delete').toBe(undefined);

  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  app.dispatch({ type: 'addPlayers', entries: [entry('Eve')] });
  expect(app.canUndo()).toBe(true);
  app.dispatch({ type: 'undo' });
  expect(app.state.rounds.length).toBe(2);
  expect(app.state.players.length, 'undo also reverts the later add').toBe(4);

  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  app.dispatch({ type: 'togglePause', id: 'p1' });
  expect(app.canUndo()).toBe(true);
  app.dispatch({ type: 'undo' });
  expect(app.state.rounds.length).toBe(2);
  expect(app.state.players[0].paused, 'undo also reverts the later pause').toBe(false);
});

test('destructive undo stacks and survives constructive action', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 2 });
  app.dispatch({ type: 'nextRound', seed: 3 });
  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  expect(app.undo[app.undo.length - 1].message).toBe('Deleted round 2');
  app.dispatch({ type: 'deleteRound', ri: 0, undo: 'Deleted round 1' });
  expect(app.undo.length).toBe(2);
  expect(app.undo[app.undo.length - 1].message).toBe('Deleted round 1');
  expect(app.undo.length).toBe(2);
  app.dispatch({ type: 'undo' });
  expect(app.state.rounds.length).toBe(1);
  expect(app.undo.length).toBe(1);
  expect(app.undo[app.undo.length - 1].message).toBe('Deleted round 2');
  app.dispatch({ type: 'undo' });
  expect(app.state.rounds.length).toBe(2);
  expect(app.undo.length).toBe(0);

  app.dispatch({ type: 'deleteRound', ri: 1, undo: 'Deleted round 2' });
  expect(app.canUndo()).toBe(true);
  app.dispatch({ type: 'togglePause', id: 'p1' });
  expect(app.canUndo()).toBe(true);
  expect(app.undo.length).toBe(1);
  app.dispatch({ type: 'undo' });
  expect(app.state.rounds.length).toBe(2);
  expect(app.state.players[0].paused).toBe(false);

  app.dispatch({ type: 'addPlayers', entries: [entry('Eve')] });
  const eve = app.state.players.find(p => p.name === 'Eve')!;
  app.dispatch({ type: 'removePlayer', id: eve.id, undo: 'Removed Eve' });
  expect(app.undo[app.undo.length - 1].message).toBe('Removed Eve');
  app.dispatch({ type: 'dismissUndo' });
  expect(app.canUndo()).toBe(false);
});

test('undoability comes from the action label, not the action type', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 1 });
  const eve = [entry('Eve'), entry('Fox')];
  app.dispatch({ type: 'addPlayers', entries: eve });
  const id = app.state.players.find(p => p.name === 'Eve')!.id;
  app.dispatch({ type: 'removePlayer', id, undo: 'Removed Eve' });
  expect(app.canUndo()).toBe(true);
  // the same action type without a label is treated as non-destructive
  const rest = app.state.players.find(p => p.name === 'Fox')!.id;
  app.dispatch({ type: 'removePlayer', id: rest });
  expect(app.undo.length).toBe(1);
  expect(app.undo[0].message).toBe('Removed Eve');
});

test('import pushes the pre-import state onto undo instead of clearing it', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 1 });
  const before = serializeState(app.state);
  const incoming = emptyState();
  incoming.players = [{ id: 'x1', name: 'X', keys: {} }];
  app.dispatch({ type: 'importState', state: incoming, undo: 'Imported tournament' });
  expect(app.state.players[0].name).toBe('X');
  expect(app.undo[app.undo.length - 1].message).toBe('Imported tournament');
  app.dispatch({ type: 'undo' });
  expect(serializeState(app.state)).toBe(before);
});

test('derived snapshot matches direct derivations', () => {
  let app = startedApp();
  app.dispatch({ type: 'nextRound', seed: 3 });
  const dv = derived(app.state);
  expect(dv.marksAll).toEqual(roundViolationMarksAll(app.state.rounds, app.state));
  expect(dv.footer.label).toBe('Generate next round');
  expect(dv.summaries).toEqual(['0/1 scored']);
  expect(dv.standings.summary).toBe('No scores yet');
  app.dispatch({ type: 'score', ri: 0, mi: 0, side: 'a', raw: '11' });
  expect(derived(app.state).marksAll).toEqual(roundViolationMarksAll(app.state.rounds, app.state));
});

test('parseState round-trips an app state after edits', () => {
  let app = startedApp();
  app.dispatch({ type: 'rulesInput', value: 'fair: time\nvariety: opponent' });
  app.dispatch({ type: 'nextRound', seed: 4 });
  const { state: parsed, damaged } = parseState(JSON.stringify(app.state));
  expect(damaged).toBe(false);
  expect(parsed.rulesText).toBe('fair: time\nvariety: opponent');
  expect(parsed.rounds.length).toBe(1);
  expect(parsed.rounds[0]).toEqual(app.state.rounds[0]);
});

test('failed round generation leaves the app unchanged and names the hard rules', () => {
  const s = addPlayers(emptyState(), ['A', 'B', 'C', 'D'].map(name => ({ name, keys: { club: 'a' } })))!;
  let app = createStore(s);
  app.dispatch({ type: 'rulesInput', value: 'fair: time\nmatch!: club.a against club.b' });
  expect(app.dispatch({ type: 'nextRound', seed: 1 })).toBe(false);
  expect(noRoundMessage(app.state)).toMatch(/No round satisfies hard rules: match!: club\.a against club\.b/);
});

test('app view module loads without a DOM (module-level smoke)', async () => {
  const mod = await import('../src/app.ts');
  expect(typeof mod.mountApp).toBe('function');
});
