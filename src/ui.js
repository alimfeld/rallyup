import {
  emptyState, parseEntryLine, parseEntryLines, addPlayers, editPlayer, removePlayer, togglePaused,
  setMode, setScore, setRulesText, rulesInfo, blockReason, footerState, minUnitsHint, parseRoute,
  parseSlot, entryText, clampCourts, MODES,
} from './model.js';
import { defaultRules, labelOf } from './rules.js';
import { parseState, serializeState } from './storage.js';
import { generateRound, swapRound, rngFromSeed, canGenerate } from './schedule.js';
import { roundViolationMarksAll } from './derive.js';
import { hasScore } from './standings.js';

export const UNDO_LIMIT = 20;
export const randomSeed = () => Math.floor(Math.random() * 0x100000000);

/** @returns {import('./types').View} */
export function initialView() {
  return {
    screen: 'setup', editingId: null, selected: null, addError: '', errorMsg: '',
    rosterStatus: '', playerInput: '', rulesHelpOpen: false, violationsAt: null,
    standingsAttr: null, standingsFilter: null, saveFailed: false,
    fx: { seq: 0, focus: null, scrollTop: false },
  };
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

export function hashFor(app) {
  if (!started(app.state)) return '';
  const screen = screenOf(app);
  return screen === 'standings' ? '#standings' : screen === 'setup' ? '#setup' : '';
}

// One derived snapshot per state object; assumes every state change returns a new top-level object.
/** @type {{ state: import('./types').TournamentState | null, value: any }} */
let derivedCache = { state: null, value: null };
/**
 * @param {import('./types').TournamentState} state
 * @returns {import('./types').Derived}
 */
export function derived(state) {
  if (derivedCache.state === state) return derivedCache.value;
  const info = rulesInfo(state);
  const value = {
    info,
    marksAll: roundViolationMarksAll(state.rounds || [], state),
    footer: footerState(state, info),
  };
  derivedCache = { state, value };
  return value;
}

/**
 * @param {import('./types').View} view
 * @param {import('./types').Focus | null} [focus]
 * @param {boolean} [scrollTop]
 */
function setFx(view, focus = null, scrollTop = false) {
  view.fx = { seq: (view.fx?.seq || 0) + 1, focus, scrollTop };
}

/**
 * @param {import('./types').App} app
 * @returns {import('./types').App}
 */
function nextApp(app) {
  return { state: { ...app.state }, view: { ...app.view }, undo: app.undo };
}

function pushUndo(next, app) {
  next.undo = [...app.undo, serializeState(app.state)].slice(-UNDO_LIMIT);
}

const clonePlayers = state => state.players.map(p => ({ ...p, keys: { ...(p.keys || {}) } }));

function noRoundMessage(state, info) {
  const hard = info.rules.filter(r => r.hard);
  return hard.length
    ? `No round satisfies hard rules: ${hard.map(labelOf).join('; ')}.`
    : minUnitsHint(state);
}

function sanitizeView(v, s) {
  const nv = { ...v };
  nv.selected = nv.selected && s.rounds[nv.selected.ri] ? nv.selected : null;
  nv.violationsAt = nv.violationsAt && s.rounds[nv.violationsAt.ri]?.matches[nv.violationsAt.mi] ? nv.violationsAt : null;
  if (nv.editingId && !s.players.some(p => p.id === nv.editingId)) { nv.editingId = null; nv.playerInput = ''; }
  if (nv.standingsFilter && !s.players.some(p => p.keys?.[nv.standingsFilter.key] === nv.standingsFilter.value)) {
    nv.standingsFilter = null;
    nv.standingsAttr = null;
  }
  return nv;
}

/**
 * @param {import('./types').App} app
 * @param {import('./types').Action} action
 * @returns {import('./types').App}
 */
export function reduce(app, action) {
  const { state, view } = app;
  switch (action.type) {
    case 'route': {
      const screen = parseRoute(action.hash, started(state));
      const next = { ...app, view: { ...view, screen, errorMsg: '' } };
      if (screen !== 'standings') { next.view.standingsAttr = null; next.view.standingsFilter = null; }
      setFx(next.view, null, true);
      return next;
    }
    case 'nav': {
      const screen = action.screen === 'standings' || action.screen === 'setup' ? action.screen : 'play';
      const next = { ...app, view: { ...view, screen, errorMsg: '' } };
      if (screen !== 'standings') { next.view.standingsAttr = null; next.view.standingsFilter = null; }
      setFx(next.view, action.focusId ? { kind: 'id', id: action.focusId } : null, true);
      return next;
    }
    case 'rulesInput': {
      const next = nextApp(app);
      setRulesText(next.state, action.value);
      next.view.errorMsg = '';
      return next;
    }
    case 'playerInput': {
      const next = { ...app, view: { ...view, playerInput: action.value } };
      if (view.addError) next.view.addError = '';
      return next;
    }
    case 'editPlayer': {
      const p = state.players.find(x => x.id === action.id);
      if (!p) return app;
      const next = { ...app, view: { ...view, editingId: p.id, playerInput: entryText(p), addError: '', errorMsg: '' } };
      setFx(next.view, { kind: 'entry' });
      return next;
    }
    case 'cancelEdit': {
      const next = { ...app, view: { ...view, editingId: null, playerInput: '', addError: '' } };
      setFx(next.view, { kind: 'entry' });
      return next;
    }
    case 'submitPlayer': {
      const parsed = parseEntryLine(view.playerInput);
      if (parsed.error) return { ...app, view: { ...view, addError: parsed.error } };
      const draft = { ...state, players: clonePlayers(state) };
      const err = view.editingId ? editPlayer(draft, view.editingId, parsed) : addPlayers(draft, [parsed]);
      if (err) return { ...app, view: { ...view, addError: err } };
      const next = {
        state: draft,
        view: { ...view, editingId: null, addError: '', errorMsg: '', playerInput: '' },
        undo: app.undo,
      };
      pushUndo(next, app);
      setFx(next.view, { kind: 'entry' });
      return next;
    }
    case 'pastePlayers': {
      if (view.editingId) return app;
      const { entries, errors } = parseEntryLines(action.text || '');
      if (errors.length) return { ...app, view: { ...view, addError: errors[0] } };
      if (!entries.length) return app;
      const draft = { ...state, players: clonePlayers(state) };
      const err = addPlayers(draft, entries);
      if (err) return { ...app, view: { ...view, addError: err } };
      const next = {
        state: draft,
        view: { ...view, editingId: null, addError: '', errorMsg: '', playerInput: '' },
        undo: app.undo,
      };
      pushUndo(next, app);
      setFx(next.view, { kind: 'entry' });
      return next;
    }
    case 'clearPlayers': {
      if (!state.players.length) return app;
      const next = {
        state: { ...state, players: [], paused: [] },
        view: { ...view, editingId: null, addError: '', errorMsg: '', playerInput: '' },
        undo: app.undo,
      };
      pushUndo(next, app);
      setFx(next.view, { kind: 'id', id: 'setup-heading' });
      return next;
    }
    case 'removePlayer': {
      if (!state.players.some(p => p.id === action.id)) return app;
      const draft = { ...state, players: clonePlayers(state) };
      removePlayer(draft, action.id);
      const next = {
        state: draft,
        view: {
          ...view, editingId: view.editingId === action.id ? null : view.editingId,
          addError: '', errorMsg: '', playerInput: view.editingId === action.id ? '' : view.playerInput,
        },
        undo: app.undo,
      };
      pushUndo(next, app);
      setFx(next.view, { kind: 'id', id: 'setup-heading' });
      return next;
    }
    case 'togglePause': {
      const p = state.players.find(x => x.id === action.id);
      if (!p) return app;
      const draft = { ...state, paused: [...state.paused] };
      togglePaused(draft, action.id);
      const next = {
        state: draft,
        view: { ...view, editingId: null, addError: '', errorMsg: '' },
        undo: app.undo,
      };
      pushUndo(next, app);
      return next;
    }
    case 'setMode': {
      if (!Object.hasOwn(MODES, action.mode) || state.mode === action.mode) return app;
      const draft = { ...state };
      setMode(draft, action.mode);
      const next = { state: draft, view: { ...view, errorMsg: '' }, undo: app.undo };
      pushUndo(next, app);
      return next;
    }
    case 'setCourts': {
      const courts = clampCourts(action.raw, 1);
      if (courts === state.courts) return { ...app, view: { ...view, errorMsg: '' } };
      const next = {
        state: { ...state, courts }, view: { ...view, errorMsg: '' }, undo: app.undo,
      };
      pushUndo(next, app);
      return next;
    }
    case 'score': {
      const draft = { ...state };
      setScore(draft, action.ri, action.mi, action.side, action.raw);
      return { state: draft, view: { ...view, errorMsg: '' }, undo: app.undo };
    }
    case 'nextRound': {
      const info = rulesInfo(state);
      if (blockReason(state, info)) return app;
      const seed = action.seed ?? randomSeed();
      const round = generateRound(state, rngFromSeed(seed));
      if (!round) return { ...app, view: { ...view, errorMsg: noRoundMessage(state, info) } };
      round.seed = seed;
      const draft = { ...state, rounds: [...state.rounds, round] };
      /** @type {import('./types').App} */
      const next = {
        state: draft,
        view: { ...view, selected: null, screen: 'play', errorMsg: '' },
        undo: app.undo,
      };
      pushUndo(next, app);
      setFx(next.view, { kind: 'round', ri: draft.rounds.length - 1 }, true);
      return next;
    }
    case 'shuffleRound': {
      const ri = state.rounds.length - 1;
      const round = state.rounds[ri];
      if (!round || round.matches.some(m => hasScore(m.sa) || hasScore(m.sb))) return app;
      const info = rulesInfo(state);
      if (info.errors.length) return { ...app, view: { ...view, errorMsg: 'Fix rules or players to continue.' } };
      const base = { ...state, rounds: state.rounds.slice(0, ri) };
      if (!canGenerate(base)) return { ...app, view: { ...view, errorMsg: minUnitsHint(state) } };
      const seed = action.seed ?? randomSeed();
      const generated = generateRound(base, rngFromSeed(seed));
      if (!generated) return { ...app, view: { ...view, errorMsg: noRoundMessage(state, info) } };
      generated.seed = seed;
      const draft = { ...state, rounds: [...state.rounds.slice(0, ri), generated] };
      const next = {
        state: draft,
        view: { ...view, selected: null, errorMsg: '' },
        undo: app.undo,
      };
      pushUndo(next, app);
      setFx(next.view, { kind: 'round', ri });
      return next;
    }
    case 'swap': {
      const { ri, slot } = action;
      if (view.selected && view.selected.ri === ri && view.selected.slot !== slot) {
        const round = state.rounds[ri];
        if (round) {
          const cloned = {
            ...round,
            matches: round.matches.map(m => ({ ...m, a: [...m.a], b: [...m.b] })),
            bench: [...round.bench],
          };
          const draft = { ...state, rounds: [...state.rounds] };
          draft.rounds[ri] = cloned;
          if (swapRound(draft, ri, parseSlot(view.selected.slot), parseSlot(slot))) {
            const next = { state: draft, view: { ...view, selected: null, errorMsg: '' }, undo: app.undo };
            pushUndo(next, app);
            setFx(next.view, { kind: 'slot', ri, slot });
            return next;
          }
        }
      }
      const selected = view.selected && view.selected.ri === ri && view.selected.slot === slot
        ? null : { ri, slot };
      const next = { ...app, view: { ...view, selected, errorMsg: '' } };
      setFx(next.view, { kind: 'slot', ri, slot });
      return next;
    }
    case 'deleteRound': {
      const ri = action.ri;
      if (!state.rounds[ri]) return app;
      const draft = { ...state, rounds: state.rounds.filter((_, i) => i !== ri) };
      const next = {
        state: draft,
        view: { ...view, selected: null, errorMsg: '', violationsAt: null },
        undo: app.undo,
      };
      pushUndo(next, app);
      if (draft.rounds.length) setFx(next.view, { kind: 'round', ri: Math.min(ri, draft.rounds.length - 1) });
      else setFx(next.view, { kind: 'id', id: 'setup-heading' });
      return next;
    }
    case 'clearRounds': {
      if (!state.rounds.length && !state.paused.length) return app;
      /** @type {import('./types').App} */
      const next = {
        state: { ...state, rounds: [], paused: [] },
        view: {
          ...view, screen: 'setup', selected: null, editingId: null, addError: '', errorMsg: '',
          playerInput: '', violationsAt: null, standingsAttr: null, standingsFilter: null,
        },
        undo: app.undo,
      };
      pushUndo(next, app);
      setFx(next.view, { kind: 'id', id: 'setup-heading' }, true);
      return next;
    }
    case 'defaultsRules': {
      const next = nextApp(app);
      setRulesText(next.state, defaultRules(state.mode));
      next.view.errorMsg = '';
      pushUndo(next, app);
      setFx(next.view, { kind: 'rules' });
      return next;
    }
    case 'clearRules': {
      const next = nextApp(app);
      setRulesText(next.state, '');
      next.view.errorMsg = '';
      pushUndo(next, app);
      setFx(next.view, { kind: 'rules' });
      return next;
    }
    case 'openRulesHelp':
      return view.rulesHelpOpen ? app : { ...app, view: { ...view, rulesHelpOpen: true } };
    case 'closeRulesHelp': {
      if (!view.rulesHelpOpen) return app;
      const next = { ...app, view: { ...view, rulesHelpOpen: false } };
      setFx(next.view, { kind: 'rules' });
      return next;
    }
    case 'openViolations':
      return { ...app, view: { ...view, violationsAt: { ri: action.ri, mi: action.mi } } };
    case 'closeViolations':
      return view.violationsAt ? { ...app, view: { ...view, violationsAt: null } } : app;
    case 'standingsAttr': {
      const open = view.standingsAttr === action.key;
      const attr = open ? null : action.key;
      let filter = view.standingsFilter;
      if (!open && filter && filter.key !== action.key) filter = null;
      return { ...app, view: { ...view, standingsAttr: attr, standingsFilter: filter } };
    }
    case 'standingsFilter': {
      const on = view.standingsFilter && view.standingsFilter.key === action.key && view.standingsFilter.value === action.value;
      const filter = on ? null : { key: action.key, value: action.value };
      return { ...app, view: { ...view, standingsAttr: action.key, standingsFilter: filter } };
    }
    case 'setStatus':
      return { ...app, view: { ...view, rosterStatus: action.text || '' } };
    case 'clearStatus':
      if (!view.rosterStatus || (action.text != null && view.rosterStatus !== action.text)) return app;
      return { ...app, view: { ...view, rosterStatus: '' } };
    case 'saveResult': {
      const failed = !!action.failed;
      if (view.saveFailed === failed) return app;
      return { ...app, view: { ...view, saveFailed: failed } };
    }
    case 'importState': {
      const imported = action.state;
      /** @type {import('./types').App} */
      const next = {
        state: imported,
        view: sanitizeView({
          ...initialView(), screen: started(imported) ? 'play' : 'setup', fx: view.fx,
        }, imported),
        undo: [],
      };
      setFx(next.view, null, true);
      return next;
    }
    case 'externalState': {
      const incoming = action.state;
      /** @type {import('./types').App} */
      const next = {
        state: incoming,
        view: sanitizeView({ ...view, screen: started(incoming) ? screenOf(app) : 'setup', errorMsg: '' }, incoming),
        undo: [],
      };
      return next;
    }
    case 'undo': {
      if (!app.undo.length) return app;
      const prev = app.undo[app.undo.length - 1];
      const restored = parseState(prev);
      const undo = app.undo.slice(0, -1);
      if (restored.damaged) return { ...app, undo };
      const nextView = sanitizeView({
        ...view,
        screen: started(restored) ? view.screen : 'setup',
        selected: null, editingId: null, playerInput: '', addError: '', errorMsg: '',
        violationsAt: null, rulesHelpOpen: false,
      }, restored);
      return { state: restored, view: nextView, undo };
    }
    default:
      return app;
  }
}
