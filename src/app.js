import { h, render, Fragment, createContext } from 'preact';
import { useState, useEffect, useRef, useContext, useMemo } from 'preact/hooks';
import htm from 'htm';
import {
  MODES, entryText, playersText, unit, plural, swapGroupsFor, playSummary, scoreFromInput,
  swapSlotEnabled, participated,
} from './model.js';
import { defaultRules } from './rules.js';
import { computeStandings, rankStandings, standingsGroups, isMatchDone, hasScore } from './standings.js';
import { serializeState, importState } from './storage.js';
import { screenOf, canUndo, derived, randomSeed } from './ui.js';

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
const UNDO_ICON = svg(html`<${Fragment}><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></${Fragment}>`);
const SHUFFLE_ICON = svg(html`<${Fragment}><path d="M16 3h5v5" /><path d="M4 20 21 3" /><path d="M21 16v5h-5" /><path d="m15 15 6 6" /><path d="m4 4 5 5" /></${Fragment}>`);
const STANDINGS_ICON = svg(html`<${Fragment}><path d="M4 20h16" /><path d="M7 20v-7" /><path d="M12 20V4" /><path d="M17 20v-10" /></${Fragment}>`);
const PAUSE_ICON = svg(html`<path d="M9 5v14M15 5v14" />`);
const RESUME_ICON = () => html`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>`;
const REMOVE_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>`;
const HELP_ICON = svg(html`<${Fragment}><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6" /><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none" /></${Fragment}>`);
const SHARE_ICON = svg(html`<${Fragment}><path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></${Fragment}>`);
const WARN_ICON = svg(html`<${Fragment}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9.5V14" /><circle cx="12" cy="17.5" r="1" fill="currentColor" stroke="none" /></${Fragment}>`);
const TRASH_ICON = svg(html`<${Fragment}><path d="M3 5h18" /><path d="M8 5V3h8v2" /><path d="M19 5l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 5" /><path d="M10 10v6M14 10v6" /></${Fragment}>`);
const COG_ICON = svg(html`<${Fragment}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></${Fragment}>`);

// --- screen helpers ---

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

function exportPlayers(state, dispatch) {
  const text = playersText(state.players);
  if (!text) return;
  const setStatus = msg => dispatch({ type: 'setStatus', text: msg });
  if (typeof navigator?.share === 'function') {
    navigator.share({ title: `RallyUp ${unit(state)}s`, text })
      .then(() => setStatus('Shared'))
      .catch(err => { if (err?.name !== 'AbortError') downloadText(text, `rallyup-${unit(state)}s.txt`, 'text/plain', setStatus); });
    return;
  }
  downloadText(text, `rallyup-${unit(state)}s.txt`, 'text/plain', setStatus);
}

function downloadText(text, filename, type, done) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (done) done('Exported');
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
    dispatch({ type: 'importState', state: res.state });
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

function ViolationsDialog({ ri, mi, onClose }) {
  const { app, names } = useCtx();
  const state = app.state;
  const ref = useRef(/** @type {HTMLDialogElement | null} */ (null));
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    /** @type {HTMLElement | null} */ (d?.querySelector('.dialog-title'))?.focus();
  }, []);
  const round = state.rounds[ri];
  const m = round?.matches[mi];
  const marks = derived(state).marksAll[ri]?.[mi];
  if (!m || !marks) return null;
  const nameOf = id => names.get(id) ?? '?';
  const entries = [];
  for (const where of ['match', 'a', 'b']) {
    for (const e of marks[where] || []) entries.push({ where, e });
  }
  entries.sort((x, y) => (y.e.rule.hard ? 1 : 0) - (x.e.rule.hard ? 1 : 0) || x.e.rule.line - y.e.rule.line);
  const items = [];
  for (const { where, e } of entries) {
    for (const text of violationTexts(e.rule, m, where, e, nameOf)) items.push({ text, hard: e.rule.hard });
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
          <li><code>team: same &lt;key&gt;</code> / <code>team: different &lt;key&gt;</code> — partners must share / differ in the attribute.</li>
          <li><code>team: key.value with key.value</code> / <code>... not with ...</code> — require / forbid partnerships between values. Symmetric; values may mix keys; unlabelled players are unconstrained.</li>
        </ul>
      </${Fragment}>`}
      <h3>match:</h3>
      <ul class="hint dialog-list">
        <li><code>match: same &lt;key&gt;</code> / <code>match: different &lt;key&gt;</code> — every opposing pair must share / differ in the attribute.</li>
        <li><code>match: key.value against key.value</code> / <code>... not against ...</code> — require / forbid matchups between values. Symmetric; values may mix keys; unlabelled players are unconstrained.</li>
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
  const { app } = useCtx();
  const info = derived(app.state).info;
  return html`<${Fragment}>
    ${info.errors.map((e, i) => html`<p class="hint error" key=${'e' + i}><${Alert} text=${`Line ${e.line}: ${e.message}`} /></p>`)}
    ${info.warnings.map((w, i) => html`<p class="hint warn" key=${'w' + i}><${Alert} text=${`Line ${w.line}: ${w.message}`} /></p>`)}
  </${Fragment}>`;
}

function RosterTable() {
  const { app, dispatch } = useCtx();
  const state = app.state;
  const view = app.view;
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
        const paused = state.paused.includes(p.id);
        const editing = view.editingId === p.id;
        const canPause = participated(state, p.id);
        const label = canPause ? `${paused ? 'Resume' : 'Pause'} ${p.name}` : `Remove ${p.name}`;
        const icon = canPause
          ? (paused ? html`<${RESUME_ICON} />` : html`<${PAUSE_ICON} />`)
          : html`<${REMOVE_ICON} />`;
        return html`
        <tr key=${p.id} class=${`roster-row${paused ? ' paused' : ''}${editing ? ' editing' : ''}`}
          onClick=${() => dispatch({ type: 'editPlayer', id: p.id })}>
          <td class="name-cell"><button type="button" class="roster-name" onClick=${e => { e.stopPropagation(); dispatch({ type: 'editPlayer', id: p.id }); }} aria-label=${`Edit ${entryText(p)}`}>${p.name}</button></td>
          ${keyCols.map(k => html`<td class="attr-cell" key=${k}>${(p.keys || {})[k] ?? ''}</td>`)}
          <td class="action-cell"><button type="button" class="roster-action" onClick=${e => {
            e.stopPropagation();
            if (canPause) dispatch({ type: 'togglePause', id: p.id });
            else if (confirm(`Remove ${p.name}?`)) dispatch({ type: 'removePlayer', id: p.id });
          }} aria-label=${label} title=${label}>${icon}</button></td>
        </tr>`;
      })}
    </tbody>
  </table></div>`;
}

function SetupScreen() {
  const { app, dispatch } = useCtx();
  const state = app.state;
  const view = app.view;
  const isStarted = started(state);
  const editing = view.editingId ? state.players.find(p => p.id === view.editingId) : null;
  const fixed = state.mode === 'fixed';
  const label = fixed ? 'Side' : 'Player';
  const placeholder = fixed ? 'e.g. Alice & Bob club=a' : 'e.g. Alice gender=f club=a';
  const info = derived(state).info;
  const activeCount = state.players.length - state.paused.length;
  const playerInputEl = useRef(/** @type {HTMLInputElement | null} */ (null));
  useEffect(() => {
    if (app.view.fx.focus?.kind === 'entry') {
      const el = playerInputEl.current;
      el?.focus();
      el?.setSelectionRange?.(el.value.length, el.value.length);
    }
  }, [app.view.fx.seq]);
  useEffect(() => {
    const text = view.rosterStatus;
    if (!text) return;
    const t = setTimeout(() => dispatch({ type: 'clearStatus', text }), 2000);
    return () => clearTimeout(t);
  }, [view.rosterStatus]);
  const shareLabel = view.rosterStatus || (typeof navigator?.share === 'function' ? 'Share' : 'Export');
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
    ${isStarted && html`<p class="hint">Changes apply to future rounds.</p>`}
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
        <h2 class="section-title">${fixed ? 'Sides' : 'Players'} <span class="section-count">${activeCount} active${state.paused.length ? ` · ${state.paused.length} paused` : ''}</span></h2>
        <span class="sr-only" id="roster-status" role="status" aria-live="polite">${view.rosterStatus || null}</span>
      </div>
      <form class="add-row" id="add-player" autocomplete="off" onSubmit=${e => { e.preventDefault(); dispatch({ type: 'submitPlayer' }); }}>
        <input id="player-input" ref=${playerInputEl} value=${view.playerInput}
          placeholder=${placeholder} aria-label=${editing ? 'Edit ' + unit(state) : label}
          onInput=${e => dispatch({ type: 'playerInput', value: e.target.value })}
          onPaste=${e => {
            if (view.editingId) return;
            const text = e.clipboardData?.getData('text') || '';
            if (!/[\r\n]/.test(text.trim())) return;
            e.preventDefault();
            dispatch({ type: 'pastePlayers', text });
          }} />
        <button type="submit">${editing ? 'Save' : 'Add'}</button>
        ${editing && html`<button type="button" class="ghost" onClick=${() => dispatch({ type: 'cancelEdit' })}>Cancel</button>`}
      </form>
      <p class="hint error" id="add-error" role="alert">${view.addError ? html`<${Alert} text=${view.addError} />` : null}</p>
      ${state.players.length > 0 && html`<${RosterTable} />`}
      ${state.players.length > 0 && html`
      <div class="section-actions">
        ${!isStarted && html`<button type="button" class="ghost section-btn" onClick=${() => {
          const n = state.players.length;
          if (!n || !confirm(`Delete all ${n} ${unit(state)}${plural(n)}?`)) return;
          dispatch({ type: 'clearPlayers' });
        }}><${TRASH_ICON} /><span>Delete all</span></button>`}
        <button type="button" class="ghost section-btn" onClick=${() => exportPlayers(state, dispatch)} aria-label=${`${shareLabel} ${unit(state)}`}>
          <${SHARE_ICON} /><span class="share-label">${shareLabel}</span>
        </button>
      </div>`}
    </section>
    </div>
    <div class="setup-col">
    <section class="setup-section">
      <h2 class="section-title"><label for="rules">Rules</label> <span class="section-count" id="rules-count">${info.rules.length} rule${plural(info.rules.length)}</span></h2>
      <textarea id="rules" spellcheck="false" aria-describedby="rules-msg" aria-invalid=${info.errors.length ? 'true' : 'false'}
        value=${state.rulesText} onInput=${e => dispatch({ type: 'rulesInput', value: e.target.value })}></textarea>
      <div class="rules-msg" id="rules-msg"><${RulesMsg} /></div>
      ${view.rulesHelpOpen && html`<${HelpDialog} onClose=${() => dispatch({ type: 'closeRulesHelp' })} />`}
      <div class="section-actions">
        <button type="button" class="ghost section-btn" id="defaults-rules" hidden=${state.rulesText === defaultRules(state.mode)} onClick=${() => {
          if (confirm('Replace rules with the defaults?')) dispatch({ type: 'defaultsRules' });
        }}>Defaults</button>
        <button type="button" class="ghost section-btn" id="clear-rules" hidden=${!state.rulesText} onClick=${() => {
          if (confirm('Clear all rules? Fairness and variety defaults are removed too.')) dispatch({ type: 'clearRules' });
        }}><${TRASH_ICON} /><span>Clear</span></button>
        <button type="button" class="ghost section-btn" onClick=${() => dispatch({ type: 'openRulesHelp' })}><${HELP_ICON} /><span>Syntax</span></button>
      </div>
    </section>

    <section class="setup-section">
      <h2 class="section-title">Tournament data</h2>
      <div class="section-actions">
        <button type="button" class="ghost section-btn" onClick=${() => exportStateFile(state)}><${SHARE_ICON} /><span>Export</span></button>
        <button type="button" class="ghost section-btn" onClick=${() => importStateFile(dispatch)}><${SHARE_ICON} /><span>Import</span></button>
      </div>
    </section>
    ${isStarted && html`
    <section class="setup-section">
      <h3 class="section-title">Danger zone</h3>
      <div class="section-actions">
        <button type="button" class="ghost section-btn danger" onClick=${() => {
          if (confirm('Clear all rounds and scores? Players, rules and courts stay.')) dispatch({ type: 'clearRounds' });
        }}><${TRASH_ICON} /><span>Clear all rounds &amp; scores</span></button>
      </div>
    </section>`}
    </div>
    </div>
    ${!isStarted && html`<${PlayFooter} />`}
  </${Fragment}>`;
}

// --- play ---
function Slot({ ri, slot, id, sel, can }) {
  const { names, dispatch } = useCtx();
  const name = names.get(id) ?? '?';
  if (!can) return html`<span class="slot" data-round=${ri} data-slot=${slot} data-id=${id}>${name}</span>`;
  const on = sel === slot;
  const target = sel && can && !on;
  return html`<button class=${`slot editable${on ? ' selected' : ''}${target ? ' target' : ''}`} type="button"
    data-round=${ri} data-slot=${slot} data-id=${id}
    onClick=${() => dispatch({ type: 'swap', ri, slot })} aria-pressed=${String(on)} aria-label=${slotActionLabel(true, on, name)}>${name}</button>`;
}

function MatchCard({ m, mi, ri, marks }) {
  const { app, names, dispatch } = useCtx();
  const state = app.state;
  const view = app.view;
  const nameOf = id => names.get(id) ?? '?';
  const round = state.rounds[ri];
  const sel = view.selected && view.selected.ri === ri ? view.selected.slot : null;
  const canSlot = key => !!round && swapSlotEnabled(round, sel, key);
  const entries = [...(marks.match || []), ...(marks.a || []), ...(marks.b || [])];
  const warn = entries.length > 0 && html`
    <button type="button" class=${`rule-warn${entries.some(e => e.rule.hard) ? ' hard' : ''}`}
      onClick=${() => dispatch({ type: 'openViolations', ri, mi })}
      aria-label="Show rule violations" title="Rule violations"><${WARN_ICON} /></button>`;
  const team = (ids, side) => {
    const nameList = ids.map(nameOf).join(' & ');
    const win = sideWins(m, side);
    const slots = ids.map((id, idx) => {
      const slot = `${mi}-${side}-${idx}`;
      return html`<${Fragment} key=${idx}>${idx > 0 && html` <span class="amp">&amp;</span> `}<${Slot} ri=${ri} slot=${slot} id=${id} sel=${sel} can=${canSlot(slot)} /></${Fragment}>`;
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
  </div>`;
}

function violationTexts(rule, m, where, entry, nameOf) {
  const names = ids => ids.map(nameOf).join(' & ');
  const { count, missing } = entry;
  const dot = t => `${t.key}.${t.value}`;
  if (rule.type === 'with' || rule.type === 'against') {
    const a = dot(rule.a), b = dot(rule.b);
    if (rule.type === 'with') return [`${names(m[where])} should ${rule.neg ? 'not ' : ''}partner ${a} with ${b}`];
    return [`${names(m.a)} vs ${names(m.b)}: ${a} should ${rule.neg ? 'not ' : ''}face ${b}`];
  }
  if (rule.type === 'same' || rule.type === 'different') {
    const rel = rule.type === 'same' ? 'the same' : 'different';
    if (rule.scope === 'team') {
      const team = names(m[where]);
      if (entry.kind === 'missing') {
        const clause = missing.length === m[where].length ? 'both have' : `${names(missing)} has`;
        return [`${team}: ${clause} no ${rule.key}`];
      }
      return [`${team} should have ${rel} ${rule.key}`];
    }
    const match = `${names(m.a)} vs ${names(m.b)}`;
    if (entry.kind === 'missing') {
      return [`${match}: ${names(missing)} ${missing.length === 1 ? 'has' : 'have'} no ${rule.key}`];
    }
    return [`${match} should have ${rel} ${rule.key}`];
  }
  if (rule.type === 'repeat-partner') {
    return [`${names(m[where])} have partnered before${count > 1 ? ` (${count} times)` : ''}`];
  }
  if (rule.type === 'repeat-opponent') {
    if (entry.met?.length) {
      return entry.met.map(([x, y, n]) => `${nameOf(x)} and ${nameOf(y)} have met before${n > 1 ? ` (${n} times)` : ''}`);
    }
    return ['Opponents have met before'];
  }
  return [rule.label];
}

function RoundSection({ ri, current, marks }) {
  const { app, dispatch } = useCtx();
  const state = app.state;
  const view = app.view;
  const round = state.rounds[ri];
  const swapHint = swapGroupsFor(round).length >= 2 && html`<p class="hint swap-hint">Tap two names to swap them.</p>`;
  const sel = view.selected && view.selected.ri === ri ? view.selected.slot : null;
  const bench = round.bench.map((id, idx) => {
    const slot = `b-${idx}`;
    return html`<${Slot} key=${slot} ri=${ri} slot=${slot} id=${id} sel=${sel} can=${swapSlotEnabled(round, sel, slot)} />`;
  });
  const canShuffle = current && round.matches.every(m => !hasScore(m.sa) && !hasScore(m.sb));
  return html`
  <section class=${current ? 'current-round' : 'past-round'} data-round=${ri}>
    <div class="round-head">
      <h2 class="round-title" tabindex="-1">Round ${ri + 1}</h2>
      <span class="round-sum" data-sum=${`round:${ri}`}>${roundSummary(state, ri)}</span>
    </div>
    <div class="round-body">
      <div class="round-grid">
        ${round.matches.map((m, mi) => html`<${MatchCard} key=${mi} m=${m} mi=${mi} ri=${ri} marks=${marks[mi]} />`)}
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
        ${canShuffle && html`<button type="button" class="icon-btn" onClick=${() => dispatch({ type: 'shuffleRound', seed: randomSeed() })}
          aria-label=${`Shuffle round ${ri + 1}`} title="Shuffle round"><${SHUFFLE_ICON} /></button>`}
        <button type="button" class="icon-btn danger" onClick=${() => {
          const scored = round.matches.some(isMatchDone);
          const later = ri < state.rounds.length - 1;
          if (!confirm(`Delete round ${ri + 1}${scored ? ' and its scores' : ''}?${later ? ' Later rounds and standings will be affected.' : ''}`)) return;
          dispatch({ type: 'deleteRound', ri });
        }} aria-label=${`Delete round ${ri + 1}`} title="Delete round"><${TRASH_ICON} /></button>
      </div>
    </div>
  </section>`;
}

function HeaderActions({ back = false }) {
  const { app, dispatch } = useCtx();
  const undo = canUndo(app);
  if (back) {
    return html`
    <nav class="header-actions" aria-label="Screens">
      ${undo && html`<button type="button" class="icon-btn" onClick=${() => dispatch({ type: 'undo' })} aria-label="Undo" title="Undo"><${UNDO_ICON} /></button>`}
      <button type="button" class="icon-btn" onClick=${() => dispatch({ type: 'nav', screen: 'play' })} aria-label="Back to Play" title="Back to Play"><${REMOVE_ICON} /></button>
    </nav>`;
  }
  if (!started(app.state) && !undo) return null;
  return html`
  <nav class="header-actions" aria-label="Screens">
    ${undo && html`<button type="button" class="icon-btn" onClick=${() => dispatch({ type: 'undo' })} aria-label="Undo" title="Undo"><${UNDO_ICON} /></button>`}
    <button type="button" class="icon-btn" onClick=${() => { if (screenOf(app) !== 'standings') dispatch({ type: 'nav', screen: 'standings', focusId: 'standings-heading' }); }} aria-label="Standings" title="Standings"><${STANDINGS_ICON} /></button>
    <button type="button" class="icon-btn" onClick=${() => { if (screenOf(app) !== 'setup') dispatch({ type: 'nav', screen: 'setup', focusId: 'setup-heading' }); }} aria-label="Setup" title="Setup"><${COG_ICON} /></button>
  </nav>`;
}

function PlayFooter() {
  const { app, dispatch } = useCtx();
  const state = app.state;
  const view = app.view;
  const dv = derived(state);
  const { label, disabled, hint } = dv.footer;
  const err = !!view.errorMsg || dv.info.errors.length > 0;
  const text = view.errorMsg || hint || '';
  const onNext = () => dispatch({ type: 'nextRound', seed: randomSeed() });
  return html`
  <footer class="bar"><div class="inner">
    <p class=${`hint${err ? ' error' : ''}`} id="next-hint" role="status" aria-live="polite">${text ? (err ? html`<${Alert} text=${text} />` : text) : null}</p>
    <button class="primary" id="next" onClick=${onNext} aria-describedby="next-hint" disabled=${!!disabled}>${label}</button>
  </div></footer>`;
}

function PlayScreen() {
  const { app, dispatch } = useCtx();
  const state = app.state;
  const dv = derived(state);
  const marks = dv.marksAll;
  const last = state.rounds.length - 1;
  const past = [];
  for (let ri = last - 1; ri >= 0; ri--) past.push(ri);
  return html`
  <${Fragment}>
    <header>
      <div class="title"><h1 id="play-heading">RallyUp</h1><p class="sub">${playSummary(state)}</p></div>
      <${HeaderActions} />
    </header>
    <${RoundSection} ri=${last} current=${true} marks=${marks[last]} />
    ${past.length > 0 && html`
    <details class="past-rounds">
      <summary class="past-head">Past rounds (${past.length})</summary>
      <div class="past-list">
        ${past.map(ri => html`<${RoundSection} key=${ri} ri=${ri} current=${false} marks=${marks[ri]} />`)}
      </div>
    </details>`}
    ${app.view.violationsAt && html`<${ViolationsDialog} ri=${app.view.violationsAt.ri} mi=${app.view.violationsAt.mi} onClose=${() => dispatch({ type: 'closeViolations' })} />`}
    <${PlayFooter} />
  </${Fragment}>`;
}

// --- standings ---
function StandingsPills() {
  const { app, dispatch } = useCtx();
  const state = app.state;
  const view = app.view;
  const groups = standingsGroups(state.players, state.rounds, state.paused);
  if (!groups.length) return null;
  return html`
  <div class="filters" role="group" aria-label="Filter standings by attribute">
    ${groups.map(g => {
      const open = view.standingsAttr === g.key;
      const filter = view.standingsFilter;
      const filtered = filter && filter.key === g.key ? filter.value : null;
      return html`
      <div class="filter-group" key=${g.key}>
        <button type="button" class=${`filter-btn attr-btn${open ? ' active' : ''}`}
          onClick=${() => dispatch({ type: 'standingsAttr', key: g.key })} aria-expanded=${String(open)}>${g.key}</button>
        ${open && html`
        <div class="sub-filters">
          ${g.values.map(v => {
            const on = filtered === v.value;
            return html`
            <button type="button" key=${v.value} class=${`filter-btn value-btn${on ? ' active' : ''}`}
              onClick=${() => dispatch({ type: 'standingsFilter', key: g.key, value: v.value })}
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
  const view = app.view;
  const paused = new Set(state.paused);
  const all = computeStandings(state.players, state.rounds);
  let rows = all;
  if (view.standingsFilter) {
    const { key, value } = view.standingsFilter;
    const keys = new Map(state.players.map(p => [p.id, p.keys?.[key]]));
    rows = rankStandings(all.filter(r => keys.get(r.id) === value));
  }
  return html`
  <${Fragment}>
    <header>
      <div class="title"><h1 id="standings-heading" tabindex="-1">Standings</h1><p class="sub">${standingsSummary(state)}</p></div>
      <${HeaderActions} back=${true} />
    </header>
    <${StandingsPills} />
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

function applyFx(app) {
  const fx = app.view.fx;
  if (fx.scrollTop) window.scrollTo(0, 0);
  const f = fx.focus;
  if (!f) return;
  if (f.kind === 'id') { document.getElementById(f.id)?.focus(); return; }
  if (f.kind === 'rules') { document.getElementById('rules')?.focus(); return; }
  if (f.kind === 'round') {
    const last = app.state.rounds.length - 1;
    const sel = f.ri === last ? '.current-round .round-title' : `.past-round[data-round="${f.ri}"] .round-title`;
    /** @type {HTMLElement | null} */ (document.querySelector(sel))?.focus();
    return;
  }
  if (f.kind === 'slot') {
    /** @type {HTMLElement | null} */ (document.querySelector(`.slot[data-round="${f.ri}"][data-slot="${f.slot}"]`))?.focus();
  }
}

export function mountApp(store) {
  function Root() {
    const [app, setApp] = useState(store.get());
    useEffect(() => store.subscribe(setApp), []);
    const names = useMemo(() => new Map(app.state.players.map(p => [p.id, p.name])), [app.state.players]);
    const ctx = useMemo(() => ({ app, dispatch: store.dispatch, names }), [app, names]);
    useEffect(() => { applyFx(app); }, [app.view.fx]);
    return html`<${Ctx.Provider} value=${ctx}><${Banner} /><${Body} /></${Ctx.Provider}>`;
  }
  const container = document.getElementById('app');
  if (container) render(html`<${Root} />`, container);
}
