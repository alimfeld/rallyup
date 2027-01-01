import {
  emptyState, isStarted, blockReason, footerState, minUnitsHint,
  rulesInput, setMode, setCourts, defaultsRules, addPlayers, updatePlayer, removePlayer,
  clearPlayers, togglePaused, pauseAll, setScore, deleteRound, clearRounds, swapRound,
} from './model.js';
import { compileRules, labelOf } from './rules.js';
import { generateRound, rngFromSeed } from './schedule.js';
import { roundViolationMarksAll, roundSummary } from './derive.js';
import { standingsView } from './standings.js';

export const UNDO_LIMIT = 20;
export const randomSeed = () => Math.floor(Math.random() * 0x100000000);

export const screenOf = (state, screen = 'play') => (!isStarted(state) ? 'setup' : screen);

// Everything the views read, derived once per state change.
export function derived(state) {
  const info = compileRules(state);
  const rounds = state.rounds || [];
  return {
    info,
    marksAll: roundViolationMarksAll(rounds, state, info.rules),
    footer: footerState(state, info),
    standings: standingsView(state.players || [], rounds),
    summaries: rounds.map((_, ri) => roundSummary(state, ri)),
  };
}

export function noRoundMessage(state, info = compileRules(state)) {
  const hard = info.rules.filter(r => r.hard);
  return hard.length
    ? `No round satisfies hard rules: ${hard.map(labelOf).join('; ')}.`
    : minUnitsHint(state);
}

// Pure tournament state reducer. Returns the next state, or null when nothing changes.
export function reduce(state, action) {
  switch (action.type) {
    case 'nextRound': {
      const info = compileRules(state);
      if (blockReason(state, info)) return null;
      const seed = action.seed ?? randomSeed();
      const round = generateRound(state, rngFromSeed(seed), info);
      return round ? { ...state, rounds: [...state.rounds, round] } : null;
    }
    case 'importState': return action.state;
    case 'rulesInput': return rulesInput(state, action.value);
    case 'setMode': return setMode(state, action.mode);
    case 'setCourts': return setCourts(state, action.raw);
    case 'addPlayers': return addPlayers(state, action.entries);
    case 'updatePlayer': return updatePlayer(state, action.id, action.entry);
    case 'removePlayer': return removePlayer(state, action.id);
    case 'togglePause': return togglePaused(state, action.id);
    case 'pauseAll': return pauseAll(state);
    case 'clearPlayers': return clearPlayers(state);
    case 'score': return setScore(state, action.ri, action.mi, action.side, action.raw);
    case 'swap': return swapRound(state, action.ri, action.a, action.b);
    case 'deleteRound': return deleteRound(state, action.ri);
    case 'clearRounds': return clearRounds(state);
    case 'defaultsRules': return defaultsRules(state);
    default: return null;
  }
}

// Tournament state plus the in-memory undo stack for destructive actions.
// Persistence and saving live in main.js.
export function createStore(initialState = emptyState()) {
  let state = initialState;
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
      if (action.type === 'dismissUndo') {
        if (!undo.length) return false;
        undo = [];
        return true;
      }
      const next = reduce(state, action);
      if (!next) return false;
      // Destructive actions carry an undo label; other actions keep pending undo.
      if (action.undo) undo = [...undo, { state, message: action.undo }].slice(-UNDO_LIMIT);
      state = next;
      return true;
    },
    replace(next) { state = next; undo = []; },
  };
}
