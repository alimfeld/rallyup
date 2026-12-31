import { emptyState } from './model.js';
import { STORE_KEY, LEGACY_STORE_KEYS, BACKUP_KEY, parseState, serializeState } from './storage.js';
import { createApp, reduce } from './ui.js';
import { mountApp } from './app.js';

function load() {
  try {
    let raw = localStorage.getItem(STORE_KEY);
    /** @type {string | null} */
    let legacyKey = null;
    if (raw == null) {
      for (const key of LEGACY_STORE_KEYS) {
        const old = localStorage.getItem(key);
        if (old != null) { raw = old; legacyKey = key; break; }
      }
    }
    const parsed = parseState(raw);
    if (legacyKey) {
      try {
        localStorage.setItem(STORE_KEY, serializeState(parsed));
        localStorage.removeItem(legacyKey);
      } catch {}
    }
    if (parsed.damaged && raw) {
      try { localStorage.setItem(BACKUP_KEY, raw); } catch {}
    }
    return parsed;
  } catch { return emptyState(); }
}

let app = createApp(load());
const listeners = new Set();
/** @type {ReturnType<typeof setTimeout> | null} */
let saveTimer = null;
let lastSaved = serializeState(app.state);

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

function dispatch(action) {
  const prevState = app.state;
  const next = reduce(app, action);
  if (next === app) return;
  app = next;
  if (app.state !== prevState) queueSave();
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
  mountApp(store);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
}
