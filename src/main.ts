import './style.css';
import { emptyState } from './model.ts';
import { STORE_KEY, BACKUP_KEY, parseState, serializeState } from './storage.ts';
import { createStore } from './ui.ts';
import type { AppStore, Snapshot, StoreAction } from './ui.ts';
import { mountApp } from './app.ts';
import type { State } from './types.ts';

function load(): { state: State; damaged: boolean } {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const parsed = parseState(raw);
    if (parsed.damaged && raw) {
      try { localStorage.setItem(BACKUP_KEY, raw); } catch {}
    }
    return parsed;
  } catch { return { state: emptyState(), damaged: false }; }
}

const loaded = load();
const core = createStore(loaded.state);
let damaged = loaded.damaged;
let saveFailed = false;
const listeners = new Set<(snapshot: Snapshot) => void>();
let lastSaved = serializeState(core.state);

const snapshot = (): Snapshot => ({ state: core.state, undo: core.undo, saveFailed, damaged });
function notify() { for (const fn of listeners) fn(snapshot()); }

// The payload is tiny and localStorage writes are synchronous, so save on every change.
function save() {
  const json = serializeState(core.state);
  if (json === lastSaved) {
    if (saveFailed) { saveFailed = false; notify(); }
    return;
  }
  let failed = false;
  try { localStorage.setItem(STORE_KEY, json); lastSaved = json; } catch { failed = true; }
  if (failed !== saveFailed) { saveFailed = failed; notify(); }
}

function dispatch(action: StoreAction): Snapshot {
  const prevState = core.state;
  if (!core.dispatch(action)) return snapshot();
  notify();
  if (core.state !== prevState) save();
  return snapshot();
}

const store: AppStore = {
  get: snapshot,
  dispatch,
  subscribe(fn) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
};

if (typeof window !== 'undefined') {
  // Adopt changes made in another tab instead of silently overwriting them.
  window.addEventListener('storage', e => {
    if (e.key !== STORE_KEY || e.newValue == null || e.newValue === lastSaved) return;
    const parsed = parseState(e.newValue);
    if (parsed.damaged) return;
    lastSaved = e.newValue;
    core.replace(parsed.state);
    notify();
    save();
  });
  mountApp(store);
}
