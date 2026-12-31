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

const started = s => s.rounds.length > 0;
export const screenOf = (state, screen = 'play') => (!started(state) ? 'setup' : screen);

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
 * Pure tournament state reducer. Returns the next state, or null when nothing changes.
 * @param {import('./types').TournamentState} state
 * @param {import('./types').Action} action
 * @returns {import('./types').TournamentState | null}
 */
export function reduce(state, action) {
  if (action.type === 'nextRound') {
    const info = rulesInfo(state);
    if (blockReason(state, info)) return null;
    const seed = action.seed ?? randomSeed();
    const round = generateRound(state, rngFromSeed(seed));
    return round ? { ...state, rounds: [...state.rounds, round] } : null;
  }
  if (action.type === 'importState') return action.state;
  return applyState(state, action);
}

/**
 * Tournament state plus the in-memory undo stack for destructive actions.
 * Persistence and saving live in main.js.
 * @param {import('./types').TournamentState} [initialState]
 * @returns {import('./types').Store}
 */
export function createStore(initialState = emptyState()) {
  let state = initialState;
  /** @type {import('./types').UndoEntry[]} */
  let undo = [];
  return {
    get state() { return state; },
    get undo() { return undo; },
    canUndo: () => undo.length > 0,
    dispatch(action) {
      if (action.type === 'undo') {
        if (!undo.length) return false;
        state = undo[undo.length - 1].state;
        undo = undo.slice(0, -1);
        return true;
      }
      const next = reduce(state, action);
      if (!next) return false;
      // Destructive actions carry an undo label; any other state change clears pending undo.
      undo = action.undo ? [...undo, { state, message: action.undo }].slice(-UNDO_LIMIT) : [];
      state = next;
      return true;
    },
    replace(next) { state = next; undo = []; },
  };
}
