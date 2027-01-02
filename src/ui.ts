import {
  emptyState, isStarted, blockReason, footerState, minUnitsHint,
  rulesInput, setMode, setCourts, defaultsRules, addPlayers, updatePlayer, removePlayer,
  clearPlayers, togglePaused, pauseAll, setScore, deleteRound, clearRounds, swapRound,
} from './model.ts';
import { compileRules, labelOf } from './rules.ts';
import { generateRound, rngFromSeed } from './schedule.ts';
import { roundViolationMarksAll, roundSummary } from './derive.ts';
import { standingsView } from './standings.ts';
import type { ParsedEntry, Side, Slot, State } from './types.ts';

export const UNDO_LIMIT = 20;
export const randomSeed = () => Math.floor(Math.random() * 0x100000000);

export type Screen = 'play' | 'setup' | 'standings';
export const screenOf = (state: State, screen: Screen = 'play'): Screen => (!isStarted(state) ? 'setup' : screen);

// Everything the views read, derived once per state change.
export function derived(state: State) {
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

export function noRoundMessage(state: State, info = compileRules(state)) {
  const hard = info.rules.filter(r => r.hard);
  return hard.length
    ? `No round satisfies hard rules: ${hard.map(labelOf).join('; ')}.`
    : minUnitsHint(state);
}

export type Action =
  | { type: 'nextRound'; seed?: number; undo?: string }
  | { type: 'importState'; state: State; undo?: string }
  | { type: 'rulesInput'; value: string; undo?: string }
  | { type: 'setMode'; mode: string; undo?: string }
  | { type: 'setCourts'; raw: unknown; undo?: string }
  | { type: 'addPlayers'; entries: ParsedEntry[]; undo?: string }
  | { type: 'updatePlayer'; id: string; entry: ParsedEntry; undo?: string }
  | { type: 'removePlayer'; id: string; undo?: string }
  | { type: 'togglePause'; id: string; undo?: string }
  | { type: 'pauseAll'; undo?: string }
  | { type: 'clearPlayers'; undo?: string }
  | { type: 'score'; ri: number; mi: number; side: Side; raw: string; undo?: string }
  | { type: 'swap'; ri: number; a: Slot; b: Slot; undo?: string }
  | { type: 'deleteRound'; ri: number; undo?: string }
  | { type: 'clearRounds'; undo?: string }
  | { type: 'defaultsRules'; undo?: string };

export type StoreAction = Action | { type: 'undo' } | { type: 'dismissUndo' };

// Pure tournament state reducer. Returns the next state, or null when nothing changes.
export function reduce(state: State, action: Action): State | null {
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

export type UndoEntry = { state: State; message: string };
export type Snapshot = { state: State; undo: UndoEntry[]; saveFailed: boolean; damaged: boolean };
export type AppStore = {
  get(): Snapshot;
  dispatch(action: StoreAction): Snapshot;
  subscribe(fn: (snapshot: Snapshot) => void): () => void;
};

// Tournament state plus the in-memory undo stack for destructive actions.
// Persistence and saving live in main.ts.
export function createStore(initialState: State = emptyState()) {
  let state = initialState;
  let undo: UndoEntry[] = [];
  return {
    get state() { return state; },
    get undo() { return undo; },
    canUndo: () => undo.length > 0,
    dispatch(action: StoreAction): boolean {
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
    replace(next: State) { state = next; undo = []; },
  };
}
