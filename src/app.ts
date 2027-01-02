import { h, render, Fragment, createContext } from 'preact';
import { useState, useEffect, useRef, useContext, useMemo } from 'preact/hooks';
import htm from 'htm';
import {
  entryText, unit, plural, playSummary, scoreFromInput, sortPlayers, isEntryError,
  swapSlotEnabled, participated, parseEntryLine, parseEntryLines, entriesError, playerEditError,
  slotKey, sameSlot, slotActionLabel, isStarted, MAX_COURTS,
} from './model.ts';
import { MODES, defaultRules } from './modes.ts';
import { ruleHelpPage, ruleText, labelOf } from './rules.ts';
import { hasScore, filteredStandings, fmtPct, fmtDiff } from './standings.ts';
import { serializeState, importState } from './storage.ts';
import { screenOf, derived, noRoundMessage } from './ui.ts';
import type { AppStore, Screen, Snapshot, StoreAction, UndoEntry } from './ui.ts';
import type { Match, Player, RuleIssue, RuleMarks, Side, Slot, StandingGroup, State } from './types.ts';

const html = htm.bind(h as any);

type CtxValue = {
  state: State;
  undo: UndoEntry[];
  dispatch: (action: StoreAction) => Snapshot;
  names: Map<string, string>;
  dv: ReturnType<typeof derived>;
  screen: Screen;
  setScreen: (next: Screen) => void;
  saveFailed: boolean;
  damaged: boolean;
};
export const Ctx = createContext<CtxValue | null>(null);

const useCtx = () => useContext(Ctx)!;

function Alert({ text, error = false }: { text: string; error?: boolean }) {
  const Icon = error ? ERROR_ICON : WARN_ICON;
  return html`<${Fragment}><${Icon} /><span>${text}</span></${Fragment}>`;
}

// --- icons ---
const svg = (body: any) => () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const STANDINGS_ICON = svg(html`<${Fragment}><path d="M4 20h16" /><path d="M7 20v-7" /><path d="M12 20V4" /><path d="M17 20v-10" /></${Fragment}>`);
const PAUSE_ICON = svg(html`<path d="M9 5v14M15 5v14" />`);
const RESUME_ICON = () => html`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>`;
const REMOVE_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>`;
const BACK_ICON = svg(html`<${Fragment}><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></${Fragment}>`);
const HELP_ICON = svg(html`<${Fragment}><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6" /><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none" /></${Fragment}>`);
const SHARE_ICON = svg(html`<${Fragment}><path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></${Fragment}>`);
const IMPORT_ICON = svg(html`<${Fragment}><path d="M12 15V3" /><path d="M8 11l4 4 4-4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></${Fragment}>`);
const WARN_ICON = svg(html`<${Fragment}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9.5V14" /><circle cx="12" cy="17.5" r="1" fill="currentColor" stroke="none" /></${Fragment}>`);
const INFO_ICON = svg(html`<${Fragment}><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><circle cx="12" cy="7.5" r="1" fill="currentColor" stroke="none" /></${Fragment}>`);
const ERROR_ICON = svg(html`<${Fragment}><circle cx="12" cy="12" r="9" /><path d="M12 8v5" /><circle cx="12" cy="16.5" r="1" fill="currentColor" stroke="none" /></${Fragment}>`);
const DEFAULT_ICON = svg(html`<${Fragment}><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></${Fragment}>`);
const TRASH_ICON = svg(html`<${Fragment}><path d="M3 5h18" /><path d="M8 5V3h8v2" /><path d="M19 5l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 5" /><path d="M10 10v6M14 10v6" /></${Fragment}>`);
const COG_ICON = svg(html`<${Fragment}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></${Fragment}>`);

// --- helpers ---

const sideWins = (m: Match, side: Side) => {
  if (!hasScore(m.sa) || !hasScore(m.sb)) return false;
  return side === 'a' ? m.sa > m.sb : m.sb > m.sa;
};

function downloadText(text: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportStateFile(state: State) {
  downloadText(serializeState(state), 'rallyup-tournament.json', 'application/json');
}

function importStateFile(dispatch: (action: StoreAction) => unknown, onError: (message: string) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    let text;
    try { text = await file.text(); } catch { onError('Could not read file'); return; }
    const res = importState(text);
    onError(res.error || '');
    if (res.error || !res.state) return;
    dispatch({ type: 'importState', state: res.state, undo: 'Imported tournament' });
  });
  input.click();
}

// --- dialogs ---
function Dialog({ id, titleId, title, full = false, backdrop = false, onClose, children }: {
  id?: string;
  titleId: string;
  title: string;
  full?: boolean;
  backdrop?: boolean;
  onClose: () => void;
  children?: any;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    d?.querySelector<HTMLElement>('.dialog-title')?.focus();
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => { root.style.overflow = overflow; };
  }, []);
  return html`
  <dialog ref=${ref} class=${`help-dialog${full ? ' full-screen' : ''}`} id=${id} aria-labelledby=${titleId}
    onCancel=${(e: any) => { e.preventDefault(); onClose(); }}
    onClick=${(e: any) => { if (backdrop && e.target === ref.current) onClose(); }}>
    <div class="dialog-head">
      <h2 class="dialog-title" id=${titleId} tabindex="-1">${title}</h2>
      <button type="button" class="icon-btn" onClick=${onClose} aria-label="Close" title="Close"><${REMOVE_ICON} /></button>
    </div>
    <div class="dialog-body">${children}</div>
  </dialog>`;
}

function HelpDialog({ onClose }: { onClose: () => void }) {
  return html`
  <${Dialog} id="rules-help" titleId="rules-help-title" title="Rule syntax" full=${true} onClose=${onClose}>
    <div class="help-body">
      <${RulesHelpBody} />
    </div>
  </${Dialog}>`;
}

function ViolationsDialog({ mi, marks, onClose }: { mi: number; marks?: RuleMarks; onClose: () => void }) {
  if (!marks) return null;
  const items: { text: string; hard: boolean; line: number }[] = [];
  for (const where of ['match', 'a', 'b'] as const) {
    for (const e of marks[where] || []) items.push({ text: e.text, hard: !!e.rule.hard, line: e.rule.line });
  }
  if (!items.length) return null;
  items.sort((x, y) => (y.hard ? 1 : 0) - (x.hard ? 1 : 0) || x.line - y.line);
  const hard = items.some(it => it.hard);
  return html`
  <${Dialog} id="violations-dialog" titleId="violations-title" title=${`${hard ? 'Rule violations' : 'Rule notes'} — Court ${mi + 1}`} backdrop=${true} onClose=${onClose}>
    <ul class="dialog-list">${items.map((it, i) => html`<li key=${i}>${it.text}</li>`)}</ul>
  </${Dialog}>`;
}

// --- setup ---
function RulesHelpBody() {
  const { state } = useCtx();
  const page = ruleHelpPage(state.mode);
  return html`
    <${Fragment}>
      <p class="hint">${page.intro} ${page.hard}</p>
      <h3>Attributes</h3>
      <p class="hint">${page.attributes} ${page.requirement}</p>
      ${page.sections.map(({ category, title, items }) => html`
        <${Fragment} key=${category}>
          <h3>${title}</h3>
          <ul class="hint dialog-list">
            ${items.map((it, i) => html`<li key=${i}>
              ${it.syntax.map((s, j) => html`<${Fragment} key=${j}>${j > 0 && ' / '}<code>${s}</code></${Fragment}>`)} — ${it.help}
            </li>`)}
          </ul>
        </${Fragment}>`)}
      <h3>Examples</h3>
      ${page.examples.map(([title, note, text], i) => html`<${Fragment} key=${i}>
        <p class="hint"><strong>${title}</strong> — ${note}</p>
        <pre class="rules-examples">${text}</pre>
      </${Fragment}>`)}
    </${Fragment}>`;
}

function RulesMsg() {
  const { dv } = useCtx();
  const info = dv.info;
  return html`<${Fragment}>
    ${info.errors.map((e, i) => html`<p class="hint error" key=${'e' + i}><${Alert} text=${`Line ${e.line}: ${e.message}`} error /></p>`)}
    ${info.warnings.map((w: RuleIssue, i: number) => html`<p class="hint warn" key=${'w' + i}><${Alert} text=${`Line ${w.line}: ${w.message}`} /></p>`)}
  </${Fragment}>`;
}

function RosterTable({ editingId, onEdit, onTogglePause, onRemove }: {
  editingId: string | null;
  onEdit: (p: Player) => void;
  onTogglePause: (p: Player) => void;
  onRemove: (p: Player) => void;
}) {
  const { state } = useCtx();
  const list = sortPlayers(state.players);
  const keyCols = [...new Set(list.flatMap(p => Object.keys(p.keys || {})))].sort((a, b) => a.localeCompare(b));
  return html`
  <div class="roster-scroll"><table class="roster">
    <thead><tr>
      <th scope="col">Name</th>
      ${keyCols.map(k => html`<th scope="col" key=${k}>${k}</th>`)}
      <th scope="col"><span class="sr-only">Actions</span></th>
    </tr></thead>
    <tbody>
      ${list.map(p => {
        const paused = !!p.paused;
        const editing = editingId === p.id;
        const canRemove = !participated(state, p.id);
        const pauseLabel = `${paused ? 'Resume' : 'Pause'} ${p.name}`;
        const removeLabel = canRemove ? `Remove ${p.name}` : `Cannot remove ${p.name}: already played`;
        return html`
        <tr key=${p.id} class=${`roster-row${paused ? ' paused' : ''}${editing ? ' editing' : ''}`}>
          <td class="name-cell"><button type="button" class="roster-name" onClick=${() => onEdit(p)} aria-label=${`Edit ${entryText(p)}`}>${p.name}</button></td>
          ${keyCols.map(k => html`<td class="attr-cell" key=${k}>${(p.keys || {})[k] ?? ''}</td>`)}
          <td class="action-cell"><div class="roster-actions">
            <button type="button" class="roster-action" onClick=${() => onTogglePause(p)}
              aria-label=${pauseLabel} title=${pauseLabel}>${paused ? html`<${RESUME_ICON} />` : html`<${PAUSE_ICON} />`}</button>
            <button type="button" class="roster-action danger" disabled=${!canRemove} onClick=${() => onRemove(p)}
              aria-label=${removeLabel} title=${removeLabel}><${REMOVE_ICON} /></button>
          </div></td>
        </tr>`;
      })}
    </tbody>
  </table></div>`;
}

function SetupScreen() {
  const { state, dispatch, dv } = useCtx();
  const started = isStarted(state);
  const mode = MODES[state.mode];
  const info = dv.info;
  const pausedCount = state.players.filter(p => p.paused).length;
  const activeCount = state.players.length - pausedCount;

  const [playerInput, setPlayerInput] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [addError, setAddError] = useState('');
  const [dataError, setDataError] = useState('');
  const [rulesHelpOpen, setRulesHelpOpen] = useState(false);
  const playerInputEl = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editingId && playerInputEl.current) {
      playerInputEl.current.focus();
      playerInputEl.current.setSelectionRange?.(playerInputEl.current.value.length, playerInputEl.current.value.length);
    }
  }, [editingId]);

  const clearEdit = () => { setEditingId(null); setPlayerInput(''); setAddError(''); };
  const startEdit = (p: Player) => { setEditingId(p.id); setPlayerInput(entryText(p)); setAddError(''); playerInputEl.current?.focus(); };
  const editingPlayed = editingId && participated(state, editingId);
  const submit = () => {
    const parsed = parseEntryLine(playerInput);
    if (isEntryError(parsed)) { setAddError(parsed.error); return; }
    const err = editingId ? playerEditError(state, editingId, parsed) : entriesError(state, [parsed]);
    if (err) { setAddError(err); return; }
    if (editingId) dispatch({ type: 'updatePlayer', id: editingId, entry: parsed });
    else dispatch({ type: 'addPlayers', entries: [parsed] });
    setEditingId(null);
    setPlayerInput('');
    setAddError('');
    playerInputEl.current?.focus();
  };
  const onPaste = (e: any) => {
    if (editingId) return;
    const text = e.clipboardData?.getData('text') || '';
    if (!/[\r\n]/.test(text.trim())) return;
    e.preventDefault();
    const { entries, errors } = parseEntryLines(text);
    if (errors.length) {
      const bad = String(text).split(/\r?\n/).map(l => l.trim()).find(l => l && isEntryError(parseEntryLine(l)));
      if (bad) setPlayerInput(bad);
      setAddError(errors.join(' '));
      return;
    }
    if (!entries.length) return;
    const err = entriesError(state, entries);
    if (err) { setAddError(err); return; }
    dispatch({ type: 'addPlayers', entries });
    setPlayerInput('');
    setAddError('');
  };
  const onTogglePause = (p: Player) => dispatch({ type: 'togglePause', id: p.id });
  const onRemove = (p: Player) => {
    dispatch({ type: 'removePlayer', id: p.id, undo: `Removed ${p.name}` });
    if (editingId === p.id) clearEdit();
  };

  const cards = Object.entries(MODES).map(([id, o]) => html`
    <label class="mode-card" key=${id}>
      <input type="radio" name="mode" value=${id} checked=${state.mode === id} onChange=${() => dispatch({ type: 'setMode', mode: id })} />
      <strong>${o.name}</strong><span>${o.desc}</span>
    </label>`);
  return html`
  <${Fragment}>
    <header>
      <div class="title"><h1 id="setup-heading" tabindex="-1">${started ? 'Setup' : 'RallyUp'}</h1>${started && html`<p class="sub">${mode.name}</p>`}</div>
      <${HeaderActions} back=${started} />
    </header>
    <div class="setup-grid">
    <div class="setup-col">
    ${started && html`<p class="hint" id="locked-hint">Rules and played players' attributes are fixed. Clear all rounds to edit them.</p>`}
    ${!started && html`
    <section class="setup-section">
      <h2 class="section-title">Format</h2>
      <div class="mode-grid">${cards}</div>
    </section>`}
    <section class="setup-section">
      <h2 class="section-title"><label for="courts">Courts</label></h2>
      <div class="court-control">
        <input id="courts" type="range" min="1" max=${MAX_COURTS} step="1" value=${state.courts}
          onInput=${(e: any) => dispatch({ type: 'setCourts', raw: e.target.value })} />
        <output for="courts">${state.courts}</output>
      </div>
    </section>
    <section class="setup-section">
      <h2 class="section-title">${mode.entriesTitle} <span class="section-count">${pausedCount ? `${activeCount}/${state.players.length}` : activeCount} active</span></h2>
      <form class="add-row" id="add-player" autocomplete="off" onSubmit=${(e: any) => { e.preventDefault(); submit(); }}>
        <input id="player-input" ref=${playerInputEl} value=${playerInput}
          placeholder=${mode.placeholder} aria-label=${editingId ? 'Edit ' + unit(state) : mode.entryLabel}
          onInput=${(e: any) => { setPlayerInput(e.target.value); if (addError) setAddError(''); }}
          onKeyDown=${(e: any) => { if (e.key === 'Escape' && editingId) { e.preventDefault(); clearEdit(); } }}
          onPaste=${onPaste} />
        <button type="submit">${editingId ? 'Save' : 'Add'}</button>
        ${editingId && html`<button type="button" class="ghost" onClick=${clearEdit}>Cancel</button>`}
      </form>
      ${editingPlayed && html`<p class="hint" id="edit-frozen-hint">Attributes are fixed once played; only the name can change.</p>`}
      <p class="hint error" id="add-error" role="alert">${addError ? html`<${Alert} text=${addError} error />` : null}</p>
      ${state.players.length > 0 && html`<${RosterTable} editingId=${editingId} onEdit=${startEdit} onTogglePause=${onTogglePause} onRemove=${onRemove} />`}
      ${state.players.length > 0 && html`
      <div class="section-actions">
        <button type="button" class="ghost section-btn" onClick=${() => dispatch({ type: 'pauseAll' })}>
          ${activeCount > 0 ? html`<${PAUSE_ICON} />` : html`<${RESUME_ICON} />`}<span>${activeCount > 0 ? 'Pause all' : 'Resume all'}</span></button>
        ${!started && html`<button type="button" class="ghost section-btn danger" onClick=${() => {
          dispatch({ type: 'clearPlayers', undo: `Deleted all ${state.players.length} ${unit(state)}${plural(state.players.length)}` });
          clearEdit();
        }}><${TRASH_ICON} /><span>Delete all</span></button>`}
      </div>`}
    </section>
    </div>
    <div class="setup-col">
    <section class="setup-section">
      <h2 class="section-title">${started ? 'Rules' : html`<label for="rules">Rules</label>`} <span class="section-count" id="rules-count">${info.rules.length} rule${plural(info.rules.length)}</span></h2>
      ${started
        ? (info.rules.length
          ? html`<dl class="rules-list" id="rules" aria-describedby="rules-msg locked-hint">${info.rules.map((r, i) => html`<div class="rule-row" key=${i}><dt>${labelOf(r)}</dt><dd>${ruleText(r)}</dd></div>`)}</dl>`
          : html`<p class="hint" id="rules">No rules.</p>`)
        : html`<textarea id="rules" spellcheck="false" aria-describedby="rules-msg" aria-invalid=${info.errors.length ? 'true' : 'false'}
          value=${state.rulesText} onInput=${(e: any) => dispatch({ type: 'rulesInput', value: e.target.value })}></textarea>`}
      <div class="rules-msg" id="rules-msg"><${RulesMsg} /></div>
      ${!started && html`
      ${rulesHelpOpen && html`<${HelpDialog} onClose=${() => setRulesHelpOpen(false)} />`}
      <div class="section-actions">
        <button type="button" class="ghost section-btn" id="defaults-rules" hidden=${state.rulesText === defaultRules(state.mode)} onClick=${() => dispatch({ type: 'defaultsRules', undo: 'Replaced rules with defaults' })}><${DEFAULT_ICON} /><span>Reset rules</span></button>
        <button type="button" class="ghost section-btn" onClick=${() => setRulesHelpOpen(true)}><${HELP_ICON} /><span>Syntax</span></button>
      </div>`}
    </section>

    <section class="setup-section">
      <h2 class="section-title">Tournament data</h2>
      <div class="section-actions">
        <button type="button" class="ghost section-btn" onClick=${() => exportStateFile(state)}><${SHARE_ICON} /><span>Export</span></button>
        <button type="button" class="ghost section-btn" onClick=${() => importStateFile(dispatch, setDataError)}><${IMPORT_ICON} /><span>Import</span></button>
        ${started && html`<button type="button" class="ghost section-btn danger" title="Delete all rounds and scores" onClick=${() => dispatch({ type: 'clearRounds', undo: 'Cleared all rounds and scores' })}><${TRASH_ICON} /><span>Clear rounds</span></button>`}
      </div>
      <p class="hint error" role="alert">${dataError ? html`<${Alert} text=${dataError} error />` : null}</p>
    </section>
    </div>
    </div>
    ${!started && html`<${PlayFooter} />`}
  </${Fragment}>`;
}

// --- play ---
function Slot({ slot, id, sel, can, onSlot }: {
  slot: Slot;
  id: string;
  sel?: Slot | null;
  can: boolean;
  onSlot?: (slot: Slot) => void;
}) {
  const { names } = useCtx();
  const name = names.get(id) ?? '?';
  if (!can) return html`<span class="slot">${name}</span>`;
  const on = sameSlot(sel, slot);
  const target = !!sel && !on;
  return html`<button class=${`slot editable${on ? ' selected' : ''}${target ? ' target' : ''}`} type="button"
    onClick=${() => onSlot?.(slot)} aria-pressed=${String(on)} aria-label=${slotActionLabel(true, on, name)}>${name}</button>`;
}

function ScoreInput({ value, onRaw, label }: {
  value?: number;
  onRaw: (raw: string) => void;
  label: string;
}) {
  const [raw, setRaw] = useState(value == null ? '' : String(value));
  useEffect(() => {
    if (scoreFromInput(raw) !== (value ?? null)) setRaw(value == null ? '' : String(value));
  }, [raw, value]);
  return html`<input class="score" type="number" inputmode="numeric" min="0" step="1"
    value=${raw}
    onInput=${(e: any) => {
      const next = e.target.value;
      setRaw(next);
      // Ignore transient non-numeric input so typing '-' doesn't clear the stored score.
      if (next === '' || scoreFromInput(next) !== null) onRaw(next);
    }}
    onBlur=${() => { const v = scoreFromInput(raw); setRaw(v == null ? '' : String(v)); }}
    aria-label=${label} />`;
}

function MatchCard({ m, mi, ri, marks, sel, onSlot, onWarn }: {
  m: Match;
  mi: number;
  ri: number;
  marks: RuleMarks;
  sel?: Slot | null;
  onSlot?: (slot: Slot) => void;
  onWarn: (ri: number, mi: number) => void;
}) {
  const { state, names, dispatch } = useCtx();
  const round = state.rounds[ri];
  const nameOf = (id: string) => names.get(id) ?? '?';
  const canSlot = (slot: Slot) => !!round && ri === state.rounds.length - 1 && swapSlotEnabled(round, sel, slot);
  const entries = [...(marks.match || []), ...(marks.a || []), ...(marks.b || [])];
  const hard = entries.some(e => e.rule.hard);
  const warn = entries.length > 0 && html`
    <button type="button" class=${`rule-warn${hard ? ' hard' : ''}`}
      onClick=${() => onWarn(ri, mi)}
      aria-label=${hard ? 'Show hard rule violations' : 'Show rule notes'}
      title=${hard ? 'Rule violations' : 'Rule notes'}><${hard ? WARN_ICON : INFO_ICON} /></button>`;
  const team = (ids: string[], side: Side) => {
    const nameList = ids.map(nameOf).join(' & ');
    const win = sideWins(m, side);
    const slots = ids.map((id, idx) => {
      const slot: Slot = { mi, side, idx };
      return html`<${Fragment} key=${idx}>${idx > 0 && html` <span class="amp">&</span> `}<${Slot} slot=${slot} id=${id} sel=${sel} can=${canSlot(slot)} onSlot=${onSlot} /></${Fragment}>`;
    });
    return html`
    <div class=${`team${win ? ' winner' : ''}`}>
      <span class="names">${slots}<span class="winner-sr sr-only">${win ? ' winner' : ''}</span></span>
      <span class="win-mark" aria-hidden="true">✓</span>
      <${ScoreInput} value=${side === 'a' ? m.sa : m.sb} onRaw=${(raw: string) => dispatch({ type: 'score', ri, mi, side, raw })}
        label=${`Court ${mi + 1}, side ${side === 'a' ? 1 : 2}, score for ${nameList}`} />
    </div>`;
  };
  return html`
  <div class="match">
    <div class="court"><span class="badge">Court ${mi + 1}</span>${warn}</div>
    ${team(m.a, 'a')}
    ${team(m.b, 'b')}
  </div>`;
}

function RoundSection({ ri, marks, sel, onSlot, onDelete, onWarn, titleRef }: {
  ri: number;
  marks: RuleMarks[];
  sel?: Slot | null;
  onSlot?: (slot: Slot) => void;
  onDelete?: (ri: number) => void;
  onWarn: (ri: number, mi: number) => void;
  titleRef?: any;
}) {
  const { state, dv } = useCtx();
  const round = state.rounds[ri];
  if (!round) return null;
  const isLast = ri === state.rounds.length - 1;
  const bench = round.bench.map((id, idx) => {
    const slot: Slot = { bench: idx };
    return html`<${Fragment} key=${slotKey(slot)}>${idx > 0 && html`<span class="amp">,</span>`}<${Slot} slot=${slot} id=${id} sel=${sel} can=${isLast && swapSlotEnabled(round, sel, slot)} onSlot=${onSlot} /></${Fragment}>`;
  });
  return html`
  <section class="round">
    <div class="round-head">
      <h2 class="round-title" tabindex="-1" ref=${titleRef}>Round ${ri + 1}</h2>
      ${isLast && html`<span class="round-sum">${dv.summaries[ri]}</span>`}
    </div>
    <div class="round-grid">
      ${round.matches.map((m, mi) => html`<${MatchCard} key=${mi} m=${m} mi=${mi} ri=${ri} marks=${marks[mi]} sel=${sel} onSlot=${onSlot} onWarn=${onWarn} />`)}
    </div>
    ${(bench.length > 0 || isLast) && html`
    <div class="round-foot">
      ${bench.length > 0 && html`
      <div class="bench" role="group" aria-label="Bench">
        <span class="bench-label">Bench</span>
        ${bench}
      </div>`}
      ${isLast && html`
      <button type="button" class="icon-btn round-delete" onClick=${() => onDelete?.(ri)} aria-label=${`Delete round ${ri + 1}`} title="Delete round"><${TRASH_ICON} /></button>`}
    </div>`}
  </section>`;
}

function HeaderActions({ back = false }: { back?: boolean }) {
  const { state, screen, setScreen } = useCtx();
  if (back) {
    return html`
    <nav class="header-actions" aria-label="Screens">
      <button type="button" class="icon-btn" onClick=${() => setScreen('play')} aria-label="Back to Play" title="Back to Play"><${BACK_ICON} /></button>
    </nav>`;
  }
  if (!isStarted(state)) return null;
  return html`
  <nav class="header-actions" aria-label="Screens">
    <button type="button" class="icon-btn" onClick=${() => { if (screen !== 'standings') setScreen('standings'); }} aria-label="Standings" title="Standings"><${STANDINGS_ICON} /></button>
    <button type="button" class="icon-btn" onClick=${() => { if (screen !== 'setup') setScreen('setup'); }} aria-label="Setup" title="Setup"><${COG_ICON} /></button>
  </nav>`;
}

function PlayFooter({ swapHint = '' }: { swapHint?: string }) {
  const { state, dispatch, dv } = useCtx();
  const { label, disabled, hint } = dv.footer;
  const [errMsg, setErrMsg] = useState('');
  useEffect(() => { setErrMsg(''); }, [state]);
  const err = !!errMsg || dv.info.errors.length > 0;
  // A blocked button always explains itself; the swap hint only takes over when nothing blocks generation.
  const text = errMsg || (disabled ? hint : swapHint || hint) || '';
  const onNext = () => {
    const before = state;
    if (dispatch({ type: 'nextRound' }).state === before) setErrMsg(noRoundMessage(before, dv.info));
  };
  return html`
  <footer class="bar"><div class="inner">
    <p class=${`hint${err ? ' error' : ''}`} id="next-hint" role="status" aria-live="polite">${text ? (err ? html`<${Alert} text=${text} error />` : text) : null}</p>
    <button class="primary" id="next" onClick=${onNext} aria-describedby="next-hint" disabled=${!!disabled}>${label}</button>
  </div></footer>`;
}

function PlayScreen() {
  const { state, dispatch, dv, names } = useCtx();
  const marks = dv.marksAll;
  const last = state.rounds.length - 1;
  const [selected, setSelected] = useState<Slot | null>(null);
  const [violation, setViolation] = useState<{ ri: number; mi: number } | null>(null);
  const prevCount = useRef(state.rounds.length);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => { setSelected(null); }, [state]);
  useEffect(() => {
    if (state.rounds.length > prevCount.current) titleRef.current?.focus();
    prevCount.current = state.rounds.length;
  }, [state.rounds.length]);
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelected(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  const onSlot = (slot: Slot) => {
    if (!selected) { setSelected(slot); return; }
    if (sameSlot(selected, slot)) { setSelected(null); return; }
    dispatch({ type: 'swap', ri: last, a: selected, b: slot });
    setSelected(null);
  };
  const onDelete = (ri: number) => { setSelected(null); setViolation(null); dispatch({ type: 'deleteRound', ri, undo: `Deleted round ${ri + 1}` }); };
  const onWarn = (ri: number, mi: number) => setViolation({ ri, mi });
  const currentRound = state.rounds[last];
  const selId = selected && currentRound
    ? ('bench' in selected ? currentRound.bench[selected.bench] : currentRound.matches[selected.mi]?.[selected.side]?.[selected.idx])
    : undefined;
  const selName = selId ? names.get(selId) : undefined;
  const past: number[] = [];
  for (let ri = last - 1; ri >= 0; ri--) past.push(ri);
  return html`
  <${Fragment}>
    <header>
      <div class="title"><h1 id="play-heading">RallyUp</h1><p class="sub">${playSummary(state)}</p></div>
      <${HeaderActions} />
    </header>
    <${RoundSection} ri=${last} marks=${marks[last]} sel=${selected} onSlot=${onSlot} onDelete=${onDelete} onWarn=${onWarn} titleRef=${titleRef} />
    ${past.length > 0 && html`
    <details class="past-rounds">
      <summary class="past-head">Past rounds (${past.length})</summary>
      <div class="past-list">
        ${past.map(ri => html`<${RoundSection} key=${ri} ri=${ri} marks=${marks[ri]} onWarn=${onWarn} />`)}
      </div>
    </details>`}
    ${violation && html`<${ViolationsDialog} mi=${violation.mi} marks=${marks[violation.ri]?.[violation.mi]} onClose=${() => setViolation(null)} />`}
    <${PlayFooter} swapHint=${selName ? `Tap where to swap ${selName}, or tap ${selName} again to cancel.` : ''} />
  </${Fragment}>`;
}

// --- standings ---
function StandingsPills({ groups, attr, filter, onAttr, onFilter }: {
  groups: StandingGroup[];
  attr: string | null;
  filter: { key: string; value: string } | null;
  onAttr: (key: string) => void;
  onFilter: (key: string, value: string) => void;
}) {
  if (!groups.length) return null;
  return html`
  <div class="filters" role="group" aria-label="Filter standings by attribute">
    ${groups.map(g => {
      const open = attr === g.key;
      const filtered = filter && filter.key === g.key ? filter.value : null;
      return html`
      <div class="filter-group" key=${g.key}>
        <button type="button" class=${`filter-btn attr-btn${open ? ' active' : ''}`}
          onClick=${() => onAttr(g.key)} aria-expanded=${String(open)}>${g.key}</button>
        ${open && html`
        <div class="sub-filters">
          ${g.values.map(v => {
            const on = filtered === v.value;
            return html`
            <button type="button" key=${v.value} class=${`filter-btn value-btn${on ? ' active' : ''}`}
              onClick=${() => onFilter(g.key, v.value)}
              aria-pressed=${String(on)}>
              <span class="v-name">${v.value}</span>
              <span class="v-stats"><span class="v-pct">${v.scored ? fmtPct(v.pct) : '–'}</span><span class="v-diff">${v.scored ? fmtDiff(v.diff) : '–'}</span></span>
            </button>`;
          })}
        </div>`}
      </div>`;
    })}
  </div>`;
}

function StandingsScreen() {
  const { state, dv } = useCtx();
  const [attr, setAttr] = useState<string | null>(null);
  const [filter, setFilter] = useState<{ key: string; value: string } | null>(null);
  const paused = new Set(state.players.filter(p => p.paused).map(p => p.id));
  // Selections are local; the view drops any that no longer match the derived groups.
  const view = filteredStandings(dv.standings, state.players, filter);
  const { groups, rows } = view;
  const filterOn = view.filter;
  const attrOn = attr && groups.some(g => g.key === attr) ? attr : null;
  useEffect(() => { if (filter && !view.filter) setFilter(null); }, [filter, view.filter]);
  const onAttr = (key: string) => {
    if (attrOn === key) {
      setAttr(null);
      if (filterOn?.key === key) setFilter(null);
    } else {
      setAttr(key);
      if (filterOn && filterOn.key !== key) setFilter(null);
    }
  };
  const onFilter = (key: string, value: string) => {
    const on = filterOn && filterOn.key === key && filterOn.value === value;
    setFilter(on ? null : { key, value });
    setAttr(key);
  };
  return html`
  <${Fragment}>
    <header>
      <div class="title"><h1 id="standings-heading" tabindex="-1">Standings</h1><p class="sub">${view.summary}</p></div>
      <${HeaderActions} back=${true} />
    </header>
    <${StandingsPills} groups=${groups} attr=${attrOn} filter=${filterOn} onAttr=${onAttr} onFilter=${onFilter} />
    <div class="standings-wrap">
    <table class="standings">
      <thead><tr>
        <th scope="col">#</th>
        <th scope="col">Player</th>
        <th scope="col" title="Rounds played / eligible rounds">Rounds</th>
        <th scope="col">W-L-D</th>
        <th scope="col">Win%</th>
        <th scope="col">+/-</th>
      </tr></thead>
      <tbody>
        ${rows.map(r => {
          const scored = r.wins + r.losses + r.draws > 0;
          return html`
          <tr class="st-row" key=${r.id}>
            <td class="st-rank">${r.rank}</td>
            <td class="st-player">${r.name}${paused.has(r.id) && html` <span class="paused-tag">paused</span>`}</td>
            <td class="st-rounds">${r.roundsPlayed}/${r.roundsActive}</td>
            <td class="st-wld">${scored ? `${r.wins}-${r.losses}-${r.draws}` : '–'}</td>
            <td class="st-pct">${scored ? fmtPct(r.pct) : '–'}</td>
            <td class="st-diff">${scored ? fmtDiff(r.diff) : '–'}</td>
          </tr>`;
        })}
      </tbody>
    </table>
    </div>
  </${Fragment}>`;
}

function UndoSnackbar() {
  const { undo, dispatch } = useCtx();
  const entry = undo[undo.length - 1];
  if (!entry) return null;
  return html`
  <div class="toast-wrap">
    <div class="toast" role="status" aria-live="polite">
      <span class="toast-msg">${entry.message}</span>
      <div class="toast-actions">
        <button type="button" class="toast-undo" aria-label="Undo" onClick=${() => dispatch({ type: 'undo' })}>Undo</button>
        <button type="button" class="toast-undo" aria-label="Dismiss undo" onClick=${() => dispatch({ type: 'dismissUndo' })}>Dismiss</button>
      </div>
    </div>
  </div>`;
}

function Banner() {
  const { damaged, saveFailed } = useCtx();
  return html`
  <div id="banner">
    ${damaged && html`<p class="hint warn"><${Alert} text="Some saved data was damaged and skipped." /></p>`}
    ${saveFailed && html`<p class="hint warn" role="alert"><${Alert} text="Could not save to this device; changes may be lost." /></p>`}
  </div>`;
}

function Body() {
  const { screen } = useCtx();
  if (screen === 'setup') return html`<${SetupScreen} />`;
  if (screen === 'standings') return html`<${StandingsScreen} />`;
  return html`<${PlayScreen} />`;
}

const readScreen = (): Screen => {
  const hash = window.location.hash;
  return hash === '#/standings' ? 'standings' : hash === '#/setup' ? 'setup' : 'play';
};

export function mountApp(store: AppStore) {
  function Root() {
    const [snap, setSnap] = useState(store.get());
    const { state, undo, saveFailed, damaged } = snap;
    useEffect(() => store.subscribe(setSnap), []);
    // Navigation lives in the URL hash so reload and the back button work; an
    // unstarted tournament always shows setup.
    const [screen, setScreenState] = useState<Screen>(readScreen);
    useEffect(() => {
      const onHash = () => setScreenState(readScreen());
      window.addEventListener('hashchange', onHash);
      return () => window.removeEventListener('hashchange', onHash);
    }, []);
    const setScreen = (next: Screen) => {
      const hash = next === 'play' ? '' : '#/' + next;
      if (window.location.hash !== hash) window.location.hash = hash;
      setScreenState(next);
    };
    const hasRounds = isStarted(state);
    const prevStarted = useRef(hasRounds);
    useEffect(() => {
      if (hasRounds && !prevStarted.current) setScreen('play');
      prevStarted.current = hasRounds;
    }, [hasRounds]);
    const active = screenOf(state, screen);
    const dv = useMemo(() => derived(state), [state]);
    const names = useMemo(() => new Map(state.players.map(p => [p.id, p.name])), [state.players]);
    const ctx = useMemo<CtxValue>(() => ({ state, undo, dispatch: store.dispatch, names, dv, screen: active, setScreen, saveFailed, damaged }), [state, undo, names, dv, active, saveFailed, damaged]);
    useEffect(() => { window.scrollTo(0, 0); }, [active]);
    return html`<${Ctx.Provider} value=${ctx}><${Banner} /><${UndoSnackbar} /><${Body} /></${Ctx.Provider}>`;
  }
  const container = document.getElementById('app');
  if (container) render(html`<${Root} />` as any, container);
}
