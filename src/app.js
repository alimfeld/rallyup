import { h, render, Fragment, createContext } from 'preact';
import { useState, useEffect, useRef, useContext, useMemo } from 'preact/hooks';
import htm from 'htm';
import {
  MODES, entryText, unit, plural, swapGroupsFor, playSummary, scoreFromInput,
  swapSlotEnabled, participated, parseEntryLine, parseEntryLines, entriesError, playerEditError,
  slotKey, sameSlot,
} from './model.js';
import { defaultRules, describeViolation } from './rules.js';
import { computeStandings, rankStandings, standingsGroups, isMatchDone, hasScore } from './standings.js';
import { serializeState, importState } from './storage.js';
import { screenOf, derived } from './ui.js';

const html = htm.bind(h);
/** @type {import('preact').Context<import('./types').AppCtx>} */
export const Ctx = /** @type {any} */ (createContext(null));

const useCtx = () => useContext(Ctx);
const started = state => state.rounds.length > 0;

function Alert({ text }) {
  return html`<${Fragment}><${WARN_ICON} /><span>${text}</span></${Fragment}>`;
}

// --- icons ---
const svg = body => () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const STANDINGS_ICON = svg(html`<${Fragment}><path d="M4 20h16" /><path d="M7 20v-7" /><path d="M12 20V4" /><path d="M17 20v-10" /></${Fragment}>`);
const PAUSE_ICON = svg(html`<path d="M9 5v14M15 5v14" />`);
const RESUME_ICON = () => html`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>`;
const REMOVE_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>`;
const HELP_ICON = svg(html`<${Fragment}><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6" /><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none" /></${Fragment}>`);
const SHARE_ICON = svg(html`<${Fragment}><path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></${Fragment}>`);
const IMPORT_ICON = svg(html`<${Fragment}><path d="M12 15V3" /><path d="M8 11l4 4 4-4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></${Fragment}>`);
const WARN_ICON = svg(html`<${Fragment}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9.5V14" /><circle cx="12" cy="17.5" r="1" fill="currentColor" stroke="none" /></${Fragment}>`);
const INFO_ICON = svg(html`<${Fragment}><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><circle cx="12" cy="7.5" r="1" fill="currentColor" stroke="none" /></${Fragment}>`);
const DEFAULT_ICON = svg(html`<${Fragment}><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></${Fragment}>`);
const TRASH_ICON = svg(html`<${Fragment}><path d="M3 5h18" /><path d="M8 5V3h8v2" /><path d="M19 5l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 5" /><path d="M10 10v6M14 10v6" /></${Fragment}>`);
const COG_ICON = svg(html`<${Fragment}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></${Fragment}>`);

// --- helpers ---

const sideWins = (m, side) => {
  if (!hasScore(m.sa) || !hasScore(m.sb)) return false;
  const sa = Number(m.sa), sb = Number(m.sb);
  return side === 'a' ? sa > sb : sb > sa;
};

const fmtPct = p => Math.round(p * 1000) / 10 + '%';
const fmtDiff = d => d > 0 ? '+' + d : String(d);

const slotActionLabel = (can, on, name) => (can ? `${on ? 'Deselect' : 'Select'} ${name}` : name);

function roundSummary(state, ri) {
  const r = state.rounds[ri];
  const done = r.matches.filter(isMatchDone).length;
  return `${done}/${r.matches.length} scored`;
}

function standingsSummary(state) {
  const total = state.rounds.reduce((n, r) => n + r.matches.length, 0);
  const done = state.rounds.reduce((n, r) => n + r.matches.filter(isMatchDone).length, 0);
  if (!done) return 'No scores yet';
  return `${done}/${total} matches scored · ${state.rounds.length} round${plural(state.rounds.length)}`;
}

function downloadText(text, filename, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportStateFile(state) {
  downloadText(serializeState(state), 'rallyup-tournament.json', 'application/json');
}

function importStateFile(dispatch) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    const res = importState(await file.text());
    if (res.error) { alert(res.error); return; }
    dispatch({ type: 'importState', state: res.state, undo: 'Imported tournament' });
  });
  input.click();
}

// --- dialogs ---
function HelpDialog({ onClose }) {
  const ref = useRef(/** @type {HTMLDialogElement | null} */ (null));
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    /** @type {HTMLElement | null} */ (d?.querySelector('.dialog-title'))?.focus();
  }, []);
  return html`
  <dialog ref=${ref} class="help-dialog full-screen" id="rules-help" aria-labelledby="rules-help-title"
    onCancel=${e => { e.preventDefault(); onClose(); }}>
    <div class="dialog-head">
      <h2 class="dialog-title" id="rules-help-title" tabindex="-1">Rule syntax</h2>
      <button type="button" class="icon-btn" onClick=${onClose} aria-label="Close" title="Close"><${REMOVE_ICON} /></button>
    </div>
    <div class="help-body">
      <${RulesHelpBody} />
    </div>
  </dialog>`;
}

function ViolationsDialog({ ri, mi, marks, onClose }) {
  const { app, names } = useCtx();
  const state = app.state;
  const ref = useRef(/** @type {HTMLDialogElement | null} */ (null));
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    /** @type {HTMLElement | null} */ (d?.querySelector('.dialog-title'))?.focus();
  }, []);
  const m = state.rounds[ri]?.matches[mi];
  if (!m || !marks) return null;
  const nameOf = id => names.get(id) ?? '?';
  const entries = [];
  for (const where of ['match', 'a', 'b']) {
    for (const e of marks[where] || []) entries.push({ where, e });
  }
  entries.sort((x, y) => (y.e.rule.hard ? 1 : 0) - (x.e.rule.hard ? 1 : 0) || x.e.rule.line - y.e.rule.line);
  const items = [];
  for (const { where, e } of entries) {
    for (const text of describeViolation(e.rule, e, m, where, nameOf)) items.push({ text, hard: e.rule.hard });
  }
  if (!items.length) return null;
  return html`
  <dialog ref=${ref} class="help-dialog" id="violations-dialog" aria-labelledby="violations-title"
    onCancel=${e => { e.preventDefault(); onClose(); }}
    onClick=${e => { if (e.target === ref.current) onClose(); }}>
    <div class="dialog-head">
      <h2 class="dialog-title" id="violations-title" tabindex="-1">Rule violations — Court ${mi + 1}</h2>
      <button type="button" class="icon-btn" onClick=${onClose} aria-label="Close" title="Close"><${REMOVE_ICON} /></button>
    </div>
    <ul class="dialog-list">${items.map((it, i) => html`<li key=${i}>${it.text}</li>`)}</ul>
  </dialog>`;
}

// --- setup ---
const RULE_EXAMPLES = {
  rotating: [
    ['Mixed doubles (soft)', 'Players need a gender attribute, e.g. gender=m or gender=f.', 'team: different gender'],
    ['Club versus (hard)', 'Players need a club attribute, e.g. club=a.', 'team!: same club\nmatch!: different club'],
  ],
  fixed: [
    ['Club versus (hard)', 'Sides need a club attribute, e.g. club=a.', 'match!: different club'],
  ],
};

function RulesHelpBody() {
  const { app } = useCtx();
  const state = app.state;
  const fixed = state.mode === 'fixed';
  const examples = RULE_EXAMPLES[fixed ? 'fixed' : 'rotating']
    .map(([title, note, text], i) => html`<${Fragment} key=${i}>
      <p class="hint"><strong>${title}</strong> — ${note}</p>
      <pre class="rules-examples">${text}</pre>
    </${Fragment}>`);
  return html`
    <${Fragment}>
      <p class="hint">One rule per line, top to bottom: higher lines win. Categories: <code>team:</code>, <code>match:</code>, <code>balance:</code>, <code>fair:</code>, <code>variety:</code>.</p>
      <h3>Attributes</h3>
      <p class="hint">${fixed ? 'Sides' : 'Players'} can have optional <code>key=value</code> attributes, set in the ${fixed ? 'Sides' : 'Players'} section. <code>team:</code> and <code>match:</code> rules test them; other categories do not.</p>
      ${!fixed && html`<${Fragment}>
        <h3>team: (Doubles only)</h3>
        <ul class="hint dialog-list">
          <li><code>${'team: same <key>'}</code> / <code>${'team: different <key>'}</code> — partners must share / differ in the attribute.</li>
          <li><code>${'team: key.value with key.value'}</code> / <code>... not with ...</code> — require / forbid partnerships between values. Symmetric; values may mix keys; unlabelled players are unconstrained.</li>
        </ul>
      </${Fragment}>`}
      <h3>match:</h3>
      <ul class="hint dialog-list">
        <li><code>${'match: same <key>'}</code> / <code>${'match: different <key>'}</code> — every opposing pair must share / differ in the attribute.</li>
        <li><code>${'match: key.value against key.value'}</code> / <code>... not against ...</code> — require / forbid matchups between values. Symmetric; values may mix keys; unlabelled players are unconstrained.</li>
      </ul>
      <p class="hint"><code>same</code>/<code>different</code> rules require the key on every active ${unit(state)} — a missing key blocks generation. <code>key.value</code> rules ignore ${unit(state)}s without the key.</p>
      <h3>Hard rules</h3>
      <p class="hint">Add <code>!</code> after <code>team</code> or <code>match</code> (<code>team!:</code>, <code>match!:</code>); only those categories can be hard. A hard rule must never be broken; all other rules are soft preferences.</p>
      <h3>balance: (needs scores)</h3>
      <ul class="hint dialog-list">
        <li><code>balance: teams</code> — even combined standings strength across teams (Doubles only).</li>
        <li><code>balance: matches</code> — closest opponents within each match.</li>
        <li><code>balance: partners</code> — partners of similar standings strength (Doubles only).</li>
      </ul>
      <h3>fair:</h3>
      <ul class="hint dialog-list">
        <li><code>fair: bench</code> — avoid benching someone twice in a row; rest whoever has gone longest without a rest.</li>
        <li><code>fair: time</code> — spread games played evenly; late joiners and returning players start level.</li>
        <li><code>fair: burden</code> — spread unavoidable rule breaks across players.</li>
      </ul>
      <h3>variety:</h3>
      <ul class="hint dialog-list">
        <li><code>variety: partner</code> — avoid repeat partners (Doubles only); unavoidable repeats spread out.</li>
        <li><code>variety: opponent</code> — avoid repeat opponents; unavoidable repeats spread out.</li>
      </ul>
      <h3>Examples</h3>
      ${examples}
    </${Fragment}>`;
}

function RulesMsg() {
  const { dv } = useCtx();
  const info = dv.info;
  return html`<${Fragment}>
    ${info.errors.map((e, i) => html`<p class="hint error" key=${'e' + i}><${Alert} text=${`Line ${e.line}: ${e.message}`} /></p>`)}
    ${info.warnings.map((w, i) => html`<p class="hint warn" key=${'w' + i}><${Alert} text=${`Line ${w.line}: ${w.message}`} /></p>`)}
  </${Fragment}>`;
}

function RosterTable({ editingId, onEdit, onAction }) {
  const { app } = useCtx();
  const state = app.state;
  const list = [...state.players].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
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
        const canPause = participated(state, p.id);
        const label = canPause ? `${paused ? 'Resume' : 'Pause'} ${p.name}` : `Remove ${p.name}`;
        const icon = canPause
          ? (paused ? html`<${RESUME_ICON} />` : html`<${PAUSE_ICON} />`)
          : html`<${REMOVE_ICON} />`;
        return html`
        <tr key=${p.id} class=${`roster-row${paused ? ' paused' : ''}${editing ? ' editing' : ''}`}
          onClick=${() => onEdit(p)}>
          <td class="name-cell"><button type="button" class="roster-name" onClick=${e => { e.stopPropagation(); onEdit(p); }} aria-label=${`Edit ${entryText(p)}`}>${p.name}</button></td>
          ${keyCols.map(k => html`<td class="attr-cell" key=${k}>${(p.keys || {})[k] ?? ''}</td>`)}
          <td class="action-cell"><button type="button" class="roster-action" onClick=${e => {
            e.stopPropagation();
            onAction(p, canPause);
          }} aria-label=${label} title=${label}>${icon}</button></td>
        </tr>`;
      })}
    </tbody>
  </table></div>`;
}

function SetupScreen() {
  const { app, dispatch, dv } = useCtx();
  const state = app.state;
  const isStarted = started(state);
  const fixed = state.mode === 'fixed';
  const label = fixed ? 'Side' : 'Player';
  const placeholder = fixed ? 'e.g. Alice & Bob club=a' : 'e.g. Alice gender=f club=a';
  const info = dv.info;
  const pausedCount = state.players.filter(p => p.paused).length;
  const activeCount = state.players.length - pausedCount;

  const [playerInput, setPlayerInput] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [addError, setAddError] = useState('');
  const [rulesHelpOpen, setRulesHelpOpen] = useState(false);
  const playerInputEl = useRef(/** @type {HTMLInputElement | null} */ (null));
  useEffect(() => {
    if (editingId && playerInputEl.current) {
      playerInputEl.current.focus();
      playerInputEl.current.setSelectionRange?.(playerInputEl.current.value.length, playerInputEl.current.value.length);
    }
  }, [editingId]);

  const clearEdit = () => { setEditingId(null); setPlayerInput(''); setAddError(''); };
  const startEdit = p => { setEditingId(p.id); setPlayerInput(entryText(p)); setAddError(''); playerInputEl.current?.focus(); };
  const submit = () => {
    const parsed = parseEntryLine(playerInput);
    if (parsed.error) { setAddError(parsed.error); return; }
    const err = editingId ? playerEditError(state, editingId, parsed) : entriesError(state, [parsed]);
    if (err) { setAddError(err); return; }
    if (editingId) dispatch({ type: 'updatePlayer', id: editingId, entry: parsed });
    else dispatch({ type: 'addPlayers', entries: [parsed] });
    setEditingId(null);
    setPlayerInput('');
    setAddError('');
    playerInputEl.current?.focus();
  };
  const onPaste = e => {
    if (editingId) return;
    const text = e.clipboardData?.getData('text') || '';
    if (!/[\r\n]/.test(text.trim())) return;
    e.preventDefault();
    const { entries, errors } = parseEntryLines(text);
    if (errors.length) { setAddError(errors[0]); return; }
    if (!entries.length) return;
    const err = entriesError(state, entries);
    if (err) { setAddError(err); return; }
    dispatch({ type: 'addPlayers', entries });
    setPlayerInput('');
    setAddError('');
  };
  const onRosterAction = (p, canPause) => {
    if (canPause) { dispatch({ type: 'togglePause', id: p.id }); return; }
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
      <div class="title"><h1 id="setup-heading" tabindex="-1">${isStarted ? 'Setup' : 'RallyUp'}</h1>${isStarted && html`<p class="sub">${MODES[state.mode]?.name || MODES.rotating.name}</p>`}</div>
      <${HeaderActions} back=${isStarted} />
    </header>
    <div class="setup-grid">
    <div class="setup-col">
    ${isStarted && html`<p class="hint" id="locked-hint">Rules and played players' attributes are fixed. Delete all rounds to edit them.</p>`}
    ${!isStarted && html`
    <section class="setup-section">
      <h2 class="section-title">Format</h2>
      <div class="mode-grid">${cards}</div>
    </section>`}
    <section class="setup-section">
      <h2 class="section-title"><label for="courts">Courts</label></h2>
      <input id="courts" type="number" min="1" max="10" inputmode="numeric" value=${state.courts}
        onChange=${e => dispatch({ type: 'setCourts', raw: e.target.value })} />
    </section>
    <section class="setup-section">
      <div class="section-head">
        <h2 class="section-title">${fixed ? 'Sides' : 'Players'} <span class="section-count">${activeCount} active${pausedCount ? ` · ${pausedCount} paused` : ''}</span></h2>
      </div>
      <form class="add-row" id="add-player" autocomplete="off" onSubmit=${e => { e.preventDefault(); submit(); }}>
        <input id="player-input" ref=${playerInputEl} value=${playerInput}
          placeholder=${placeholder} aria-label=${editingId ? 'Edit ' + unit(state) : label}
          onInput=${e => { setPlayerInput(e.target.value); if (addError) setAddError(''); }}
          onPaste=${onPaste} />
        <button type="submit">${editingId ? 'Save' : 'Add'}</button>
        ${editingId && html`<button type="button" class="ghost" onClick=${clearEdit}>Cancel</button>`}
      </form>
      <p class="hint error" id="add-error" role="alert">${addError ? html`<${Alert} text=${addError} />` : null}</p>
      ${state.players.length > 0 && html`<${RosterTable} editingId=${editingId} onEdit=${startEdit} onAction=${onRosterAction} />`}
      ${state.players.length > 0 && !isStarted && html`
      <div class="section-actions">
        <button type="button" class="ghost section-btn" onClick=${() => {
          dispatch({ type: 'clearPlayers', undo: `Deleted all ${state.players.length} ${unit(state)}${plural(state.players.length)}` });
          clearEdit();
        }}><${TRASH_ICON} /><span>Delete all</span></button>
      </div>`}
    </section>
    </div>
    <div class="setup-col">
    <section class="setup-section">
      <h2 class="section-title"><label for="rules">Rules</label> <span class="section-count" id="rules-count">${info.rules.length} rule${plural(info.rules.length)}</span></h2>
      <textarea id="rules" spellcheck="false" aria-describedby=${isStarted ? 'rules-msg locked-hint' : 'rules-msg'} aria-invalid=${info.errors.length ? 'true' : 'false'}
        readOnly=${isStarted} value=${state.rulesText} onInput=${e => dispatch({ type: 'rulesInput', value: e.target.value })}></textarea>
      <div class="rules-msg" id="rules-msg"><${RulesMsg} /></div>
      ${rulesHelpOpen && html`<${HelpDialog} onClose=${() => setRulesHelpOpen(false)} />`}
      <div class="section-actions">
        ${!isStarted && html`<button type="button" class="ghost section-btn" id="defaults-rules" hidden=${state.rulesText === defaultRules(state.mode)} onClick=${() => dispatch({ type: 'defaultsRules', undo: 'Replaced rules with defaults' })}><${DEFAULT_ICON} /><span>Defaults</span></button>`}
        <button type="button" class="ghost section-btn" onClick=${() => setRulesHelpOpen(true)}><${HELP_ICON} /><span>Syntax</span></button>
      </div>
    </section>

    <section class="setup-section">
      <h2 class="section-title">Tournament data</h2>
      <div class="section-actions">
        <button type="button" class="ghost section-btn" onClick=${() => exportStateFile(state)}><${SHARE_ICON} /><span>Export</span></button>
        <button type="button" class="ghost section-btn" onClick=${() => importStateFile(dispatch)}><${IMPORT_ICON} /><span>Import</span></button>
        ${isStarted && html`<button type="button" class="ghost section-btn" onClick=${() => dispatch({ type: 'clearRounds', undo: 'Cleared all rounds and scores' })} aria-label="Delete all rounds & scores"><${TRASH_ICON} /><span>Delete</span></button>`}
      </div>
    </section>
    </div>
    </div>
    ${!isStarted && html`<${PlayFooter} />`}
  </${Fragment}>`;
}

// --- play ---
function Slot({ slot, id, sel, can, onSlot }) {
  const { names } = useCtx();
  const name = names.get(id) ?? '?';
  const key = slotKey(slot);
  if (!can) return html`<span class="slot" data-id=${id}>${name}</span>`;
  const on = sameSlot(sel, slot);
  const target = !!sel && !on;
  return html`<button class=${`slot editable${on ? ' selected' : ''}${target ? ' target' : ''}`} type="button"
    data-id=${id} data-slot=${key}
    onClick=${() => onSlot(slot)} aria-pressed=${String(on)} aria-label=${slotActionLabel(true, on, name)}>${name}</button>`;
}

function MatchCard({ m, mi, ri, marks, sel, onSlot }) {
  const { app, names, dispatch } = useCtx();
  const round = app.state.rounds[ri];
  const [showViolations, setShowViolations] = useState(false);
  const nameOf = id => names.get(id) ?? '?';
  const canSlot = slot => !!round && swapSlotEnabled(round, sel, slot);
  const entries = [...(marks.match || []), ...(marks.a || []), ...(marks.b || [])];
  const hard = entries.some(e => e.rule.hard);
  const warn = entries.length > 0 && html`
    <button type="button" class=${`rule-warn${hard ? ' hard' : ''}`}
      onClick=${() => setShowViolations(true)}
      aria-label=${hard ? 'Show hard rule violations' : 'Show rule notes'}
      title=${hard ? 'Rule violations' : 'Rule notes'}><${hard ? WARN_ICON : INFO_ICON} /></button>`;
  const team = (ids, side) => {
    const nameList = ids.map(nameOf).join(' & ');
    const win = sideWins(m, side);
    const slots = ids.map((id, idx) => {
      const slot = { mi, side, idx };
      return html`<${Fragment} key=${idx}>${idx > 0 && html` <span class="amp">&</span> `}<${Slot} slot=${slot} id=${id} sel=${sel} can=${canSlot(slot)} onSlot=${onSlot} /></${Fragment}>`;
    });
    return html`
    <div class=${`team${win ? ' winner' : ''}`} data-side=${side}>
      <span class="names">${slots}<span class="winner-sr sr-only">${win ? ' winner' : ''}</span></span>
      <span class="win-mark" aria-hidden="true">✓</span>
      <input class="score" type="number" inputmode="numeric" min="0" step="1"
        data-r=${ri} data-m=${mi} data-side=${side} value=${m['s' + side] ?? ''}
        onInput=${e => {
          const raw = e.target.value;
          dispatch({ type: 'score', ri, mi, side, raw });
          const score = scoreFromInput(raw);
          const target = score == null ? '' : String(score);
          if (e.target.value !== target) e.target.value = target;
        }}
        aria-label=${`Court ${mi + 1}, side ${side === 'a' ? 1 : 2}, score for ${nameList}`} />
    </div>`;
  };
  return html`
  <div class="match" data-round=${ri} data-match=${mi}>
    <div class="court"><span class="badge">Court ${mi + 1}</span>${warn}</div>
    ${team(m.a, 'a')}
    ${team(m.b, 'b')}
    ${showViolations && html`<${ViolationsDialog} ri=${ri} mi=${mi} marks=${marks} onClose=${() => setShowViolations(false)} />`}
  </div>`;
}

function RoundSection({ ri, current, marks, sel, onSlot, onDelete, titleRef }) {
  const { app } = useCtx();
  const state = app.state;
  const round = state.rounds[ri];
  const swapHint = swapGroupsFor(round).length >= 2 && html`<p class="hint swap-hint">Tap two names to swap them.</p>`;
  const bench = round.bench.map((id, idx) => {
    const slot = { bench: idx };
    return html`<${Fragment} key=${slotKey(slot)}>${idx > 0 && html`<span class="amp">,</span>`}<${Slot} slot=${slot} id=${id} sel=${sel} can=${swapSlotEnabled(round, sel, slot)} onSlot=${onSlot} /></${Fragment}>`;
  });
  return html`
  <section class=${current ? 'current-round' : 'past-round'} data-round=${ri}>
    <div class="round-head">
      <h2 class="round-title" tabindex="-1" ref=${titleRef}>Round ${ri + 1}</h2>
      <span class="round-sum" data-sum=${`round:${ri}`}>${roundSummary(state, ri)}</span>
    </div>
    <div class="round-body">
      <div class="round-grid">
        ${round.matches.map((m, mi) => html`<${MatchCard} key=${mi} m=${m} mi=${mi} ri=${ri} marks=${marks[mi]} sel=${sel} onSlot=${onSlot} />`)}
        ${bench.length > 0 && html`
        <div class="bench-card">
          <div class="court"><span class="badge">Bench</span></div>
          <div class="bench">${bench}</div>
        </div>`}
      </div>
    </div>
    <div class="round-actions">
      ${swapHint}
      <div class="round-btns">
        <button type="button" class="icon-btn" onClick=${() => onDelete(ri)} aria-label=${`Delete round ${ri + 1}`} title="Delete round"><${TRASH_ICON} /></button>
      </div>
    </div>
  </section>`;
}

function HeaderActions({ back = false }) {
  const { app, dispatch } = useCtx();
  if (back) {
    return html`
    <nav class="header-actions" aria-label="Screens">
      <button type="button" class="icon-btn" onClick=${() => dispatch({ type: 'nav', screen: 'play' })} aria-label="Back to Play" title="Back to Play"><${REMOVE_ICON} /></button>
    </nav>`;
  }
  if (!started(app.state)) return null;
  return html`
  <nav class="header-actions" aria-label="Screens">
    <button type="button" class="icon-btn" onClick=${() => { if (screenOf(app) !== 'standings') dispatch({ type: 'nav', screen: 'standings' }); }} aria-label="Standings" title="Standings"><${STANDINGS_ICON} /></button>
    <button type="button" class="icon-btn" onClick=${() => { if (screenOf(app) !== 'setup') dispatch({ type: 'nav', screen: 'setup' }); }} aria-label="Setup" title="Setup"><${COG_ICON} /></button>
  </nav>`;
}

function PlayFooter() {
  const { app, dispatch, dv } = useCtx();
  const { label, disabled, hint } = dv.footer;
  const err = !!app.view.errorMsg || dv.info.errors.length > 0;
  const text = app.view.errorMsg || hint || '';
  const onNext = () => dispatch({ type: 'nextRound' });
  return html`
  <footer class="bar"><div class="inner">
    <p class=${`hint${err ? ' error' : ''}`} id="next-hint" role="status" aria-live="polite">${text ? (err ? html`<${Alert} text=${text} />` : text) : null}</p>
    <button class="primary" id="next" onClick=${onNext} aria-describedby="next-hint" disabled=${!!disabled}>${label}</button>
  </div></footer>`;
}

function PlayScreen() {
  const { app, dispatch, dv } = useCtx();
  const state = app.state;
  const marks = dv.marksAll;
  const last = state.rounds.length - 1;
  const [selected, setSelected] = useState(/** @type {{ ri: number, slot: import('./types').Slot } | null} */ (null));
  const prevCount = useRef(state.rounds.length);
  const titleRef = useRef(/** @type {HTMLHeadingElement | null} */ (null));

  useEffect(() => {
    if (state.rounds.length !== prevCount.current) setSelected(null);
    if (state.rounds.length > prevCount.current) titleRef.current?.focus();
    prevCount.current = state.rounds.length;
  }, [state.rounds.length]);

  const sel = selected && selected.ri === last ? selected.slot : null;
  const onSlot = (ri, slot) => {
    if (selected && selected.ri === ri) {
      if (sameSlot(selected.slot, slot)) { setSelected(null); return; }
      dispatch({ type: 'swap', ri, a: selected.slot, b: slot });
      setSelected(null);
      return;
    }
    setSelected({ ri, slot });
    return;
  };
  const onDelete = ri => { setSelected(null); dispatch({ type: 'deleteRound', ri, undo: `Deleted round ${ri + 1}` }); };
  const past = [];
  for (let ri = last - 1; ri >= 0; ri--) past.push(ri);
  return html`
  <${Fragment}>
    <header>
      <div class="title"><h1 id="play-heading">RallyUp</h1><p class="sub">${playSummary(state)}</p></div>
      <${HeaderActions} />
    </header>
    <${RoundSection} ri=${last} current=${true} marks=${marks[last]} sel=${sel} onSlot=${slot => onSlot(last, slot)} onDelete=${onDelete} titleRef=${titleRef} />
    ${past.length > 0 && html`
    <details class="past-rounds">
      <summary class="past-head">Past rounds (${past.length})</summary>
      <div class="past-list">
        ${past.map(ri => html`<${RoundSection} key=${ri} ri=${ri} current=${false} marks=${marks[ri]}
          sel=${selected && selected.ri === ri ? selected.slot : null} onSlot=${slot => onSlot(ri, slot)} onDelete=${onDelete} />`)}
      </div>
    </details>`}
    <${PlayFooter} />
  </${Fragment}>`;
}

// --- standings ---
function StandingsPills({ groups, attr, filter, onAttr, onFilter }) {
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
  const { app } = useCtx();
  const state = app.state;
  const [attr, setAttr] = useState(/** @type {string | null} */ (null));
  const [filter, setFilter] = useState(/** @type {{key: string, value: string} | null} */ (null));
  const paused = new Set(state.players.filter(p => p.paused).map(p => p.id));
  const all = computeStandings(state.players, state.rounds);
  const groups = standingsGroups(state.players, state.rounds);
  // Selections are local; drop any that no longer match the derived groups.
  const filterOn = filter && groups.some(g => g.key === filter.key && g.values.some(v => v.value === filter.value))
    ? filter : null;
  const attrOn = attr && groups.some(g => g.key === attr) ? attr : null;
  const onAttr = key => {
    const open = attrOn === key;
    setAttr(open ? null : key);
    if (!open && filterOn && filterOn.key !== key) setFilter(null);
  };
  const onFilter = (key, value) => {
    const on = filterOn && filterOn.key === key && filterOn.value === value;
    setFilter(on ? null : { key, value });
    setAttr(key);
  };
  let rows = all;
  if (filterOn) {
    const { key, value } = filterOn;
    const keys = new Map(state.players.map(p => [p.id, p.keys?.[key]]));
    rows = rankStandings(all.filter(r => keys.get(r.id) === value));
  }
  return html`
  <${Fragment}>
    <header>
      <div class="title"><h1 id="standings-heading" tabindex="-1">Standings</h1><p class="sub">${standingsSummary(state)}</p></div>
      <${HeaderActions} back=${true} />
    </header>
    <${StandingsPills} groups=${groups} attr=${attrOn} filter=${filterOn} onAttr=${onAttr} onFilter=${onFilter} />
    <table class="standings">
      <thead><tr>
        <th scope="col">#</th>
        <th scope="col">Player</th>
        <th scope="col">Rounds</th>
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
  </${Fragment}>`;
}

function UndoSnackbar() {
  const { app, dispatch } = useCtx();
  const entry = app.undo[app.undo.length - 1];
  if (!entry) return null;
  return html`
  <div class="toast" role="status" aria-live="polite">
    <span>${entry.message}</span>
    <button type="button" class="toast-undo" aria-label="Undo" onClick=${() => dispatch({ type: 'undo' })}>Undo</button>
  </div>`;
}

function Banner() {
  const { app } = useCtx();
  const state = app.state;
  return html`
  <div id="banner">
    ${state.damaged && html`<p class="hint warn"><${Alert} text="Some saved data was damaged and skipped." /></p>`}
    ${app.view.saveFailed && html`<p class="hint warn" role="alert"><${Alert} text="Could not save to this device; changes may be lost." /></p>`}
  </div>`;
}

function Body() {
  const { app } = useCtx();
  const screen = screenOf(app);
  if (screen === 'setup') return html`<${SetupScreen} />`;
  if (screen === 'standings') return html`<${StandingsScreen} />`;
  return html`<${PlayScreen} />`;
}

export function mountApp(store) {
  function Root() {
    const [app, setApp] = useState(store.get());
    useEffect(() => store.subscribe(setApp), []);
    const dv = useMemo(() => derived(app.state), [app.state]);
    const names = useMemo(() => new Map(app.state.players.map(p => [p.id, p.name])), [app.state.players]);
    const ctx = useMemo(() => ({ app, dispatch: store.dispatch, names, dv }), [app, names, dv]);
    const screen = screenOf(app);
    useEffect(() => { window.scrollTo(0, 0); }, [screen]);
    return html`<${Ctx.Provider} value=${ctx}><${Banner} /><${UndoSnackbar} /><${Body} /></${Ctx.Provider}>`;
  }
  const container = document.getElementById('app');
  if (container) render(html`<${Root} />`, container);
}
