import { emptyState } from './model.js';
import { STORE_KEY, BACKUP_KEY, UNDO_KEY, parseState, parseUndoEntry, serializeState } from './storage.js';
import { createApp, reduce, hashFor } from './ui.js';
import { mountApp } from './app.js';

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const parsed = parseState(raw);
    if (parsed.damaged && raw) {
      try { localStorage.setItem(BACKUP_KEY, raw); } catch {}
    }
    return parsed;
  } catch { return emptyState(); }
}

const readHash = () => { try { return location.hash; } catch { return ''; } };

function loadUndo() {
  try {
    const entry = parseUndoEntry(localStorage.getItem(UNDO_KEY));
    return entry ? [entry] : [];
  } catch { return []; }
}

let app = reduce(createApp(load()), { type: 'route', hash: readHash() });
const restoredUndo = loadUndo();
if (restoredUndo.length) app = { ...app, undo: restoredUndo };
const listeners = new Set();
/** @type {ReturnType<typeof setTimeout> | null} */
let saveTimer = null;
let lastSaved = serializeState(app.state);
const undoJson = u => (u.length ? JSON.stringify(u[u.length - 1]) : '');
let lastUndo = undoJson(app.undo);

function saveUndo() {
  const json = undoJson(app.undo);
  if (json === lastUndo) return;
  lastUndo = json;
  try {
    if (json) localStorage.setItem(UNDO_KEY, json);
    else localStorage.removeItem(UNDO_KEY);
  } catch {}
}

function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const json = serializeState(app.state);
  if (json === lastSaved) return;
  try {
    localStorage.setItem(STORE_KEY, json);
    lastSaved = json;
    dispatch({ type: 'saveResult', failed: false });
  } catch {
    dispatch({ type: 'saveResult', failed: true });
  }
}

function queueSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 250);
}

function syncHash() {
  const target = hashFor(app);
  if (readHash() === target) return;
  try { history.replaceState(null, '', location.pathname + location.search + target); }
  catch { location.hash = target ? target.slice(1) : ''; }
}

function dispatch(action) {
  const prevState = app.state;
  const next = reduce(app, action);
  if (next === app) return;
  app = next;
  saveUndo();
  if (app.state !== prevState) queueSave();
  syncHash();
  for (const fn of listeners) fn(app);
}

const store = {
  get: () => app,
  dispatch,
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => dispatch({ type: 'route', hash: readHash() }));
  window.addEventListener('pagehide', flushSave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave();
  });
  // Adopt changes made in another tab instead of silently overwriting them.
  window.addEventListener('storage', e => {
    if (e.key !== STORE_KEY || e.newValue == null || e.newValue === lastSaved) return;
    const parsed = parseState(e.newValue);
    if (parsed.damaged) return;
    lastSaved = e.newValue;
    dispatch({ type: 'externalState', state: parsed });
  });
  syncHash();
  mountApp(store);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
}
