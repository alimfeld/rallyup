import {
  emptyState, entriesError, addPlayers, editPlayer, togglePaused, participated,
  setMode, scoreFromInput, rulesInfo, blockReason, footerState, minUnitsHint,
  clampCourts, clearRounds, deleteRound, removePlayer,
} from './model.js';
import { MODES, defaultRules } from './modes.js';
import { labelOf } from './rules.js';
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

// Mutates the draft state; returns false when the action changes nothing.
function applyState(state, action) {
  switch (action.type) {
    case 'rulesInput':
      if (state.rounds.length || action.value === state.rulesText) return false;
      state.rulesText = action.value;
      return true;
    case 'setMode':
      if (state.rounds.length || !Object.hasOwn(MODES, action.mode) || state.mode === action.mode) return false;
      setMode(state, action.mode);
      return true;
    case 'setCourts': {
      const courts = clampCourts(action.raw, 1);
      if (courts === state.courts) return false;
      state.courts = courts;
      return true;
    }
    case 'addPlayers': {
      const entries = action.entries || [];
      if (!entries.length || entriesError(state, entries)) return false;
      return addPlayers(state, entries) === '';
    }
    case 'updatePlayer':
      if (!state.players.some(x => x.id === action.id)) return false;
      return editPlayer(state, action.id, action.entry) === '';
    case 'removePlayer': {
      const p = state.players.find(x => x.id === action.id);
      if (!p) return false;
      return participated(state, p.id) ? false : (removePlayer(state, p.id), true);
    }
    case 'togglePause':
      if (!state.players.some(x => x.id === action.id)) return false;
      togglePaused(state, action.id);
      return true;
    case 'clearPlayers':
      if (!state.players.length || state.rounds.length) return false;
      state.players = [];
      return true;
    case 'score': {
      const m = state.rounds[action.ri]?.matches[action.mi];
      if (!m) return false;
      const field = 's' + action.side;
      const score = scoreFromInput(action.raw);
      if ((m[field] ?? null) === score) return false;
      if (score === null) delete m[field]; else m[field] = score;
      return true;
    }
    case 'swap':
      return swapRound(state, action.ri, action.a, action.b);
    case 'deleteRound':
      return deleteRound(state, action.ri);
    case 'clearRounds':
      if (!state.rounds.length && !state.players.some(p => p.paused)) return false;
      clearRounds(state);
      return true;
    case 'defaultsRules':
      if (state.rounds.length) return false;
      state.rulesText = defaultRules(state.mode);
      return true;
    default:
      return false;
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
      return {
        state: { ...app.state, rounds: [...app.state.rounds, round] },
        view: { ...app.view, screen: 'play', errorMsg: '' },
        undo: [],
      };
    }
    case 'externalState':
      return { state: action.state, view: { ...app.view, errorMsg: '' }, undo: [] };
  }
  const nextState = action.type === 'importState'
    ? action.state
    : (() => {
      const draft = structuredClone(app.state);
      return applyState(draft, action) ? draft : null;
    })();
  if (!nextState) return app;
  const undo = action.undo
    ? [...app.undo, { state: app.state, message: action.undo }].slice(-UNDO_LIMIT)
    : [];
  const screen = action.type === 'clearRounds' ? 'setup' : app.view.screen;
  return { state: nextState, view: { ...app.view, screen, errorMsg: '' }, undo };
}
