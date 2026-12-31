import {
  emptyState, entriesError, addPlayers, editPlayer, removePlayer, togglePaused,
  setMode, scoreFromInput, rulesInfo, blockReason, footerState, minUnitsHint,
  clampCourts, MODES, unit, plural,
} from './model.js';
import { defaultRules, labelOf } from './rules.js';
import { generateRound, swapRound, rngFromSeed } from './schedule.js';
import { roundViolationMarksAll } from './derive.js';

export const UNDO_LIMIT = 20;
export const randomSeed = () => Math.floor(Math.random() * 0x100000000);

/** @returns {import('./types').View} */
export function initialView() {
  return { screen: 'play', errorMsg: '', saveFailed: false };
}

/**
 * @param {import('./types').TournamentState} [state]
 * @param {import('./types').View} [view]
 * @returns {import('./types').App}
 */
export function createApp(state = emptyState(), view = initialView()) {
  return { state, view, undo: [] };
}

const started = s => s.rounds.length > 0;
export const screenOf = app => (!started(app.state) ? 'setup' : app.view.screen);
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

function noRoundMessage(state, info) {
  const hard = info.rules.filter(r => r.hard);
  return hard.length
    ? `No round satisfies hard rules: ${hard.map(labelOf).join('; ')}.`
    : minUnitsHint(state);
}

const clonePlayers = state => state.players.map(p => ({ ...p, keys: { ...(p.keys || {}) } }));

// History entries record the previously committed state; state is never mutated in place.
const UNDOABLE = new Set(['removePlayer', 'clearPlayers', 'deleteRound', 'clearRounds', 'defaultsRules', 'importState']);

function undoInfo(action, state) {
  switch (action.type) {
    case 'removePlayer': {
      const name = state.players.find(x => x.id === action.id)?.name ?? '?';
      return { label: `remove ${name}`, message: `Removed ${name}` };
    }
    case 'clearPlayers': {
      const n = state.players.length;
      const what = `${n} ${unit(state)}${plural(n)}`;
      return { label: `delete all ${what}`, message: `Deleted all ${what}` };
    }
    case 'deleteRound':
      return { label: `delete round ${action.ri + 1}`, message: `Deleted round ${action.ri + 1}` };
    case 'clearRounds':
      return { label: 'clear all rounds', message: 'Cleared all rounds and scores' };
    case 'defaultsRules':
      return { label: 'reset rules', message: 'Replaced rules with defaults' };
    default:
      return { label: 'import tournament', message: 'Imported tournament' };
  }
}

// Returns the next persisted state, or null when the action changes nothing.
function applyState(state, action) {
  switch (action.type) {
    case 'rulesInput':
      return action.value === state.rulesText ? null : { ...state, rulesText: action.value };
    case 'setMode': {
      if (!Object.hasOwn(MODES, action.mode) || state.mode === action.mode) return null;
      const next = { ...state };
      setMode(next, action.mode);
      return next;
    }
    case 'setCourts': {
      const courts = clampCourts(action.raw, 1);
      return courts === state.courts ? null : { ...state, courts };
    }
    case 'addPlayers': {
      const entries = action.entries || [];
      if (!entries.length || entriesError(state, entries)) return null;
      const draft = { ...state, players: clonePlayers(state) };
      addPlayers(draft, entries);
      return draft;
    }
    case 'updatePlayer': {
      if (!state.players.some(x => x.id === action.id)) return null;
      if (entriesError(state, [action.entry], action.id)) return null;
      const draft = { ...state, players: clonePlayers(state) };
      editPlayer(draft, action.id, action.entry);
      return draft;
    }
    case 'removePlayer': {
      if (!state.players.some(x => x.id === action.id)) return null;
      const draft = { ...state, players: clonePlayers(state) };
      removePlayer(draft, action.id);
      return draft;
    }
    case 'togglePause': {
      if (!state.players.some(x => x.id === action.id)) return null;
      const draft = { ...state, players: clonePlayers(state) };
      togglePaused(draft, action.id);
      return draft;
    }
    case 'clearPlayers':
      return state.players.length ? { ...state, players: [] } : null;
    case 'score': {
      const round = state.rounds[action.ri];
      const m = round?.matches[action.mi];
      if (!m) return null;
      const score = scoreFromInput(action.raw);
      const field = 's' + action.side;
      if (m[field] === score) return null;
      const matches = round.matches.map((x, i) => (i === action.mi ? { ...x, [field]: score } : x));
      const rounds = state.rounds.map((r, i) => (i === action.ri ? { ...r, matches } : r));
      return { ...state, rounds };
    }
    case 'swap': {
      const round = state.rounds[action.ri];
      if (!round) return null;
      const cloned = {
        ...round,
        matches: round.matches.map(m => ({ ...m, a: [...m.a], b: [...m.b] })),
        bench: [...round.bench],
      };
      const draft = { ...state, rounds: state.rounds.map((r, i) => (i === action.ri ? cloned : r)) };
      return swapRound(draft, action.ri, action.a, action.b) ? draft : null;
    }
    case 'deleteRound':
      return state.rounds[action.ri] ? { ...state, rounds: state.rounds.filter((_, i) => i !== action.ri) } : null;
    case 'clearRounds': {
      if (!state.rounds.length && !state.players.some(p => p.paused)) return null;
      return {
        ...state,
        rounds: [],
        players: state.players.map(p => (p.paused ? { ...p, paused: false } : p)),
      };
    }
    case 'defaultsRules':
      return { ...state, rulesText: defaultRules(state.mode) };
    case 'importState':
      return action.state;
    default:
      return null;
  }
}

/**
 * @param {import('./types').App} app
 * @param {import('./types').Action} action
 * @returns {import('./types').App}
 */
export function reduce(app, action) {
  switch (action.type) {
    case 'nav': {
      const screen = action.screen === 'standings' || action.screen === 'setup' ? action.screen : 'play';
      return { ...app, view: { ...app.view, screen, errorMsg: '' } };
    }
    case 'saveResult': {
      const failed = !!action.failed;
      if (app.view.saveFailed === failed) return app;
      return { ...app, view: { ...app.view, saveFailed: failed } };
    }
    case 'undo': {
      if (!app.undo.length) return app;
      const prev = app.undo[app.undo.length - 1];
      return { state: prev.state, view: { ...app.view, errorMsg: '' }, undo: app.undo.slice(0, -1) };
    }
    case 'nextRound': {
      const info = rulesInfo(app.state);
      if (blockReason(app.state, info)) return app;
      const seed = action.seed ?? randomSeed();
      const round = generateRound(app.state, rngFromSeed(seed));
      if (!round) return { ...app, view: { ...app.view, errorMsg: noRoundMessage(app.state, info) } };
      round.seed = seed;
      return {
        state: { ...app.state, rounds: [...app.state.rounds, round] },
        view: { ...app.view, screen: 'play', errorMsg: '' },
        undo: [],
      };
    }
    case 'externalState':
      return { state: action.state, view: { ...app.view, errorMsg: '' }, undo: [] };
  }
  const nextState = applyState(app.state, action);
  if (!nextState) return app;
  const undo = UNDOABLE.has(action.type)
    ? [...app.undo, { state: app.state, ...undoInfo(action, app.state) }].slice(-UNDO_LIMIT)
    : [];
  const screen = action.type === 'clearRounds' ? 'setup' : app.view.screen;
  return { state: nextState, view: { ...app.view, screen, errorMsg: '' }, undo };
}
