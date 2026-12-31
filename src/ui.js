import {
  emptyState, rulesInfo, blockReason, footerState, minUnitsHint,
  rulesInput, setMode, setCourts, defaultsRules, addPlayers, updatePlayer, removePlayer,
  clearPlayers, togglePaused, setScore, deleteRound, clearRounds,
} from './model.js';
import { labelOf } from './rules.js';
import { generateRound, swapRound, rngFromSeed } from './schedule.js';
import { roundViolationMarksAll } from './derive.js';

export const UNDO_LIMIT = 20;
export const randomSeed = () => Math.floor(Math.random() * 0x100000000);

/**
 * @param {import('./types').TournamentState} [state]
 * @returns {import('./types').App}
 */
export function createApp(state = emptyState()) {
  return { state, undo: [] };
}

const started = s => s.rounds.length > 0;
export const screenOf = (state, screen = 'play') => (!started(state) ? 'setup' : screen);
export const canUndo = app => app.undo.length > 0;

/** @param {import('./types').TournamentState} state */
export function derived(state) {
  const info = rulesInfo(state);
  return {
    info,
    marksAll: roundViolationMarksAll(state.rounds || [], state),
    footer: footerState(state, info),
  };
}

export function noRoundMessage(state) {
  const info = rulesInfo(state);
  const hard = info.rules.filter(r => r.hard);
  return hard.length
    ? `No round satisfies hard rules: ${hard.map(labelOf).join('; ')}.`
    : minUnitsHint(state);
}

// Every state-changing action maps to a pure transition in model.js (or swapRound);
// null means the action changed nothing.
function applyState(state, action) {
  switch (action.type) {
    case 'rulesInput': return rulesInput(state, action.value);
    case 'setMode': return setMode(state, action.mode);
    case 'setCourts': return setCourts(state, action.raw);
    case 'addPlayers': return addPlayers(state, action.entries);
    case 'updatePlayer': return updatePlayer(state, action.id, action.entry);
    case 'removePlayer': return removePlayer(state, action.id);
    case 'togglePause': return togglePaused(state, action.id);
    case 'clearPlayers': return clearPlayers(state);
    case 'score': return setScore(state, action.ri, action.mi, action.side, action.raw);
    case 'swap': return swapRound(state, action.ri, action.a, action.b);
    case 'deleteRound': return deleteRound(state, action.ri);
    case 'clearRounds': return clearRounds(state);
    case 'defaultsRules': return defaultsRules(state);
    default: return null;
  }
}

/**
 * @param {import('./types').App} app
 * @param {import('./types').Action} action
 * @returns {import('./types').App}
 */
export function reduce(app, action) {
  if (action.type === 'undo') {
    if (!app.undo.length) return app;
    return { state: app.undo[app.undo.length - 1].state, undo: app.undo.slice(0, -1) };
  }
  if (action.type === 'nextRound') {
    const info = rulesInfo(app.state);
    if (blockReason(app.state, info)) return app;
    const seed = action.seed ?? randomSeed();
    const round = generateRound(app.state, rngFromSeed(seed));
    if (!round) return app;
    return { state: { ...app.state, rounds: [...app.state.rounds, round] }, undo: [] };
  }
  if (action.type === 'externalState') return { state: action.state, undo: [] };
  const nextState = action.type === 'importState' ? action.state : applyState(app.state, action);
  if (!nextState) return app;
  // Destructive actions carry an undo label; any other state change clears pending undo.
  const undo = action.undo
    ? [...app.undo, { state: app.state, message: action.undo }].slice(-UNDO_LIMIT)
    : [];
  return { state: nextState, undo };
}
