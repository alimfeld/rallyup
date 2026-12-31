import { h, render, Fragment } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import {
  generateRound, computeStandings, rankStandings, standingsGroups, isMatchDone, hasScore,
  swapRound, roundViolationMarks, roundViolationMarksAll, defaultRules,
} from './algo.js';
import {
  STORE_KEY, BACKUP_KEY, MODES, emptyState, clampCourts, playersText, parseEntryLine, parseEntryLines,
  parseState, serializeState, importState, rulesInfo as computeRulesInfo, footerState, modeLabel,
  addPlayers, editPlayer, removePlayer, togglePaused, setMode, setScore, deleteRound, clearRounds,
  sortPlayers, playSummary, parseSlot, swapSlotEnabled, swapGroupsFor, parseRoute, unit, plural, entryText,
  minUnitsHint, blockReason,
} from './core.js';

const html = htm.bind(h);
const doc = typeof document !== 'undefined' ? document : null;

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
let saveFailed = false;
function save() {
  try {
    localStorage.setItem(STORE_KEY, serializeState(state));
    saveFailed = false;
  } catch {
    saveFailed = true;
  }
}
let nameMap = new Map();
const nameOf = id => nameMap.get(id) ?? '?';
const started = () => state.rounds.length > 0;
const rulesInfo = (s = state) => computeRulesInfo(s);
const hintIsError = info => !!errorMsg || info.errors.length > 0;

let state = doc ? load() : emptyState();
const initialRulesError = rulesInfo().errors.length > 0;
const readHash = () => { try { return location.hash; } catch { return ''; } };
let screen = 'setup';
let standingsAttr = null; // expanded attribute filter button
let standingsFilter = null; // { key, value } active attribute filter
function applyRoute(route) {
  if (route !== 'standings') resetStandingsFilter();
  screen = route === 'standings' || route === 'setup' ? route : 'play';
}
applyRoute(parseRoute(readHash(), started() && !initialRulesError));
// Default screen (pre-start Setup or Play) stays hash-free; other screens use the hash.
const currentRoute = () => (!started() ? 'setup' : screen);
function setHash(route) {
  const target = !started() || route === 'play' ? '' : '#' + route;
  if (!doc || readHash() === target) return;
  try { history.replaceState(null, '', location.pathname + location.search + target); }
  catch { location.hash = target ? route : ''; }
}

let editingId = null;
let selected = null; // { ri, slot } for a pending manual swap
let addError = '';
let errorMsg = '';
let rosterStatus = '';
let rosterStatusTimer;
let rulesHelpOpen = false;
let violationsAt = null; // { ri, mi }
let playerInput = '';

// Preact schedules renders asynchronously; keep the current refresh hook here.
let bump = () => {};
function refresh() {
  setHash(currentRoute());
  bump();
}
function commit() {
  save();
  refresh();
}
const afterRender = fn => setTimeout(fn, 0);

// --- icons ---
const STANDINGS_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h16" /><path d="M7 20v-7" /><path d="M12 20V4" /><path d="M17 20v-10" /></svg>`;
const PAUSE_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 5v14M15 5v14" /></svg>`;
const RESUME_ICON = () => html`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>`;
const REMOVE_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>`;
const HELP_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6" /><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none" /></svg>`;
const SHARE_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></svg>`;
const WARN_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9.5V14" /><circle cx="12" cy="17.5" r="1" fill="currentColor" stroke="none" /></svg>`;
const TRASH_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18" /><path d="M8 5V3h8v2" /><path d="M19 5l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 5" /><path d="M10 10v6M14 10v6" /></svg>`;
const COG_ICON = () => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>`;

function Alert({ text }) {
  return html`<${Fragment}><${WARN_ICON} /><span>${text}</span></${Fragment}>`;
}

// --- tournament screen helpers ---
function participated(id) {
  return state.rounds.some(r => r.bench.includes(id) || r.matches.some(m => m.a.includes(id) || m.b.includes(id)));
}

const sideWins = (m, side) => {
  if (!hasScore(m.sa) || !hasScore(m.sb)) return false;
  const sa = Number(m.sa), sb = Number(m.sb);
  return side === 'a' ? sa > sb : sb > sa;
};

const fmtPct = p => Math.round(p * 1000) / 10 + '%';
const fmtDiff = d => d > 0 ? '+' + d : String(d);

function resetStandingsFilter() { standingsAttr = null; standingsFilter = null; }

function canSwapSlot(ri, key) {
  const round = state.rounds[ri];
  if (!round) return false;
  return swapSlotEnabled(round, selected && selected.ri === ri ? selected.slot : null, key);
}

const slotActionLabel = (can, on, name) => (can ? `${on ? 'Deselect' : 'Select'} ${name}` : name);

function roundSummary(ri) {
  const r = state.rounds[ri];
  const done = r.matches.filter(isMatchDone).length;
  return `${done}/${r.matches.length} scored`;
}

function standingsSummary() {
  const total = state.rounds.reduce((n, r) => n + r.matches.length, 0);
  const done = state.rounds.reduce((n, r) => n + r.matches.filter(isMatchDone).length, 0);
  if (!done) return 'No scores yet';
  return `${done}/${total} matches scored · ${state.rounds.length} round${plural(state.rounds.length)}`;
}

function footerHint() {
  const info = rulesInfo();
  const footer = footerState(state, info);
  return { ...footer, text: errorMsg || footer.hint || '', err: hintIsError(info) };
}

const shareText = () => rosterStatus || (navigator?.share ? 'Share' : 'Export');

function focusRound(ri) {
  const sel = ri === state.rounds.length - 1 ? '.current-round .round-title' : `.past-round[data-round="${ri}"] .round-title`;
  document.querySelector(sel)?.focus();
}
function focusSetupTop() {
  document.getElementById('setup-heading')?.focus();
}
function focusSlot(ri, slot) {
  document.querySelector(`.slot[data-round="${ri}"][data-slot="${slot}"]`)?.focus();
}
function scrollToTop() {
  doc?.defaultView?.scrollTo(0, 0);
}
let playerInputEl = null;
function focusEntry() {
  if (!playerInputEl) return;
  playerInputEl.focus();
  playerInputEl.setSelectionRange?.(playerInputEl.value.length, playerInputEl.value.length);
}

// --- actions ---
function nextRound() {
  errorMsg = '';
  if (blockReason(state)) return;
  const round = generateRound(state);
  if (!round) {
    const info = rulesInfo();
    const hard = info.parsed.rules.filter(r => r.hard);
    errorMsg = hard.length
      ? `No round satisfies hard rules: ${hard.map(r => r.label).join('; ')}.`
      : minUnitsHint(state);
    refresh();
    return;
  }
  state.rounds.push(round);
  selected = null;
  screen = 'play';
  save();
  refresh();
  scrollToTop();
  afterRender(() => focusRound(state.rounds.length - 1));
}

function setAddError(msg) {
  addError = msg;
  refresh();
}

function setRosterStatus(msg) {
  rosterStatus = msg;
  refresh();
  clearTimeout(rosterStatusTimer);
  if (msg) rosterStatusTimer = setTimeout(() => setRosterStatus(''), 2000);
}

async function exportPlayers() {
  const text = playersText(state.players);
  if (!text) return;
  if (navigator?.share) {
    try {
      await navigator.share({ title: `RallyUp ${unit(state)}s`, text });
      setRosterStatus('Shared');
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  const filename = `rallyup-${unit(state)}s.txt`;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  doc.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setRosterStatus('Exported');
}

function exportStateFile() {
  const url = URL.createObjectURL(new Blob([serializeState(state)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'rallyup-tournament.json';
  doc.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function importStateFile() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    const res = importState(await file.text());
    if (res.error) { alert(res.error); return; }
    state = res.state;
    resetStandingsFilter();
    selected = null;
    editingId = null;
    addError = '';
    errorMsg = '';
    playerInput = '';
    screen = started() ? 'play' : 'setup';
    save();
    refresh();
    scrollToTop();
  });
  input.click();
}

function showScreen(next, focusId) {
  if (next !== 'standings') resetStandingsFilter();
  screen = next;
  errorMsg = '';
  refresh();
  scrollToTop();
  if (focusId) afterRender(() => document.getElementById(focusId)?.focus());
}

function resetToSetup() {
  resetStandingsFilter();
  clearRounds(state);
  selected = null;
  screen = 'setup';
  editingId = null;
  addError = '';
  errorMsg = '';
  playerInput = '';
  save();
  refresh();
  scrollToTop();
  afterRender(focusSetupTop);
}

function swapAction(ri, slot) {
  if (selected && selected.ri === ri && selected.slot !== slot) {
    swapRound(state, ri, parseSlot(selected.slot), parseSlot(slot));
    selected = null;
    save();
    refresh();
  } else {
    selected = selected && selected.ri === ri && selected.slot === slot ? null : { ri, slot };
    refresh();
  }
  afterRender(() => focusSlot(ri, slot));
}

function deleteRoundAction(ri) {
  const round = state.rounds[ri];
  if (!round) return;
  const scored = round.matches.some(isMatchDone);
  const later = ri < state.rounds.length - 1;
  if (!confirm(`Delete round ${ri + 1}${scored ? ' and its scores' : ''}?${later ? ' Later rounds and standings will be affected.' : ''}`)) return;
  deleteRound(state, ri);
  selected = null;
  errorMsg = '';
  save();
  refresh();
  if (started()) afterRender(() => focusRound(Math.min(ri, state.rounds.length - 1)));
}

function submitPlayer(e) {
  e.preventDefault();
  const parsed = parseEntryLine(playerInput);
  if (parsed.error) { setAddError(parsed.error); return; }
  if (editingId) {
    const err = editPlayer(state, editingId, parsed);
    if (err) { setAddError(err); return; }
    editingId = null;
  } else {
    const err = addPlayers(state, [parsed]);
    if (err) { setAddError(err); return; }
  }
  addError = '';
  errorMsg = '';
  playerInput = '';
  commit();
  afterRender(focusEntry);
}

function pastePlayers(e) {
  if (editingId) return;
  const text = e.clipboardData?.getData('text') || '';
  if (!/[\r\n]/.test(text.trim())) return;
  e.preventDefault();
  const { entries, errors } = parseEntryLines(text);
  if (errors.length) { setAddError(errors[0]); return; }
  if (!entries.length) return;
  const err = addPlayers(state, entries);
  if (err) { setAddError(err); return; }
  addError = '';
  errorMsg = '';
  playerInput = '';
  commit();
  afterRender(focusEntry);
}

function setModeAction(mode) {
  setMode(state, mode);
  errorMsg = '';
  commit();
}

function setCourtsAction(raw) {
  state.courts = clampCourts(raw, 1);
  errorMsg = '';
  commit();
}

function rulesInput(value) {
  state.rules = value;
  errorMsg = '';
  commit();
}

function scoreInput(ri, mi, side, value) {
  setScore(state, ri, mi, side, value);
  errorMsg = '';
  commit();
  return state.rounds[ri]?.matches[mi]?.['s' + side];
}

// --- dialogs ---
function HelpDialog({ onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    d?.querySelector('.dialog-title')?.focus();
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
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    d?.querySelector('.dialog-title')?.focus();
  }, []);
  const round = state.rounds[ri];
  const m = round?.matches[mi];
  if (!m) return null;
  const marks = roundViolationMarks(round, state, state.rounds.slice(0, ri))[mi];
  const entries = [];
  for (const where of ['match', 'a', 'b']) {
    for (const e of marks[where] || []) entries.push({ where, e });
  }
  entries.sort((x, y) => (y.e.rule.hard ? 1 : 0) - (x.e.rule.hard ? 1 : 0) || x.e.rule.line - y.e.rule.line);
  const items = [];
  for (const { where, e } of entries) {
    for (const text of violationTexts(e.rule, m, where, e)) items.push({ text, hard: e.rule.hard });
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
  const info = rulesInfo();
  return html`<${Fragment}>
    ${info.errors.map((e, i) => html`<p class="hint error" key=${'e' + i}><${Alert} text=${`Line ${e.line}: ${e.message}`} /></p>`)}
    ${info.warnings.map((w, i) => html`<p class="hint warn" key=${'w' + i}><${Alert} text=${`Line ${w.line}: ${w.message}`} /></p>`)}
  </${Fragment}>`;
}

function RosterTable() {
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
        const paused = state.paused.includes(p.id);
        const editing = editingId === p.id;
        const canPause = participated(p.id);
        const label = canPause ? `${paused ? 'Resume' : 'Pause'} ${p.name}` : `Remove ${p.name}`;
        const icon = canPause
          ? (paused ? html`<${RESUME_ICON} />` : html`<${PAUSE_ICON} />`)
          : html`<${REMOVE_ICON} />`;
        const edit = () => {
          editingId = p.id;
          playerInput = entryText(p);
          addError = '';
          errorMsg = '';
          refresh();
          afterRender(focusEntry);
        };
        return html`
        <tr key=${p.id} class=${`roster-row${paused ? ' paused' : ''}${editing ? ' editing' : ''}`} onClick=${edit}>
          <td class="name-cell"><button type="button" class="roster-name" onClick=${e => { e.stopPropagation(); edit(); }} aria-label=${`Edit ${entryText(p)}`}>${p.name}</button></td>
          ${keyCols.map(k => html`<td class="attr-cell" key=${k}>${(p.keys || {})[k] ?? ''}</td>`)}
          <td class="action-cell"><button type="button" class="roster-action" onClick=${e => {
            e.stopPropagation();
            if (canPause) { togglePaused(state, p.id); editingId = null; addError = ''; errorMsg = ''; commit(); }
            else removePlayerAction(p.id);
          }} aria-label=${label} title=${label}>${icon}</button></td>
        </tr>`;
      })}
    </tbody>
  </table></div>`;
}

function removePlayerAction(id) {
  const p = state.players.find(x => x.id === id);
  if (!p) return;
  if (!confirm(`Remove ${p.name}?`)) return;
  removePlayer(state, id);
  if (editingId === id) editingId = null;
  addError = '';
  errorMsg = '';
  save();
  refresh();
  afterRender(focusSetupTop);
}

function SetupScreen() {
  const editing = editingId ? state.players.find(p => p.id === editingId) : null;
  const fixed = state.mode === 'fixed';
  const label = fixed ? 'Side' : 'Player';
  const placeholder = fixed ? 'e.g. Alice & Bob club=a' : 'e.g. Alice gender=f club=a';
  const info = rulesInfo();
  const shareLabel = shareText();
  const activeCount = state.players.length - state.paused.length;
  const cards = Object.entries(MODES).map(([id, o]) => html`
    <label class="mode-card" key=${id}>
      <input type="radio" name="mode" value=${id} checked=${state.mode === id} onChange=${() => setModeAction(id)} />
      <strong>${o.name}</strong><span>${o.desc}</span>
    </label>`);
  return html`
  <${Fragment}>
    <header>
      <div class="title"><h1 id="setup-heading" tabindex="-1">${started() ? 'Setup' : 'RallyUp'}</h1>${started() && html`<p class="sub">${modeLabel(state)}</p>`}</div>
      ${started() && html`<${HeaderActions} back=${true} />`}
    </header>
    <div class="setup-grid">
    <div class="setup-col">
    ${started() && html`<p class="hint">Changes apply to future rounds.</p>`}
    ${!started() && html`
    <section class="setup-section">
      <h2 class="section-title">Format</h2>
      <div class="mode-grid">${cards}</div>
    </section>`}
    <section class="setup-section">
      <h2 class="section-title"><label for="courts">Courts</label></h2>
      <input id="courts" type="number" min="1" max="10" inputmode="numeric" value=${state.courts}
        onChange=${e => setCourtsAction(e.target.value)} />
    </section>
    <section class="setup-section">
      <div class="section-head">
        <h2 class="section-title">${fixed ? 'Sides' : 'Players'} <span class="section-count">${activeCount} active${state.paused.length ? ` · ${state.paused.length} paused` : ''}</span></h2>
        <span class="sr-only" id="roster-status" role="status" aria-live="polite">${rosterStatus || null}</span>
      </div>
      <form class="add-row" id="add-player" autocomplete="off" onSubmit=${submitPlayer}>
        <input id="player-input" ref=${el => { playerInputEl = el; }} value=${playerInput}
          placeholder=${placeholder} aria-label=${editing ? 'Edit ' + unit(state) : label}
          onInput=${e => { playerInput = e.target.value; if (addError) { addError = ''; refresh(); } }}
          onPaste=${pastePlayers} />
        <button type="submit">${editing ? 'Save' : 'Add'}</button>
        ${editing && html`<button type="button" class="ghost" onClick=${() => { editingId = null; playerInput = ''; addError = ''; refresh(); afterRender(focusEntry); }}>Cancel</button>`}
      </form>
      <p class="hint error" id="add-error" role="alert">${addError ? html`<${Alert} text=${addError} />` : null}</p>
      ${state.players.length > 0 && html`<${RosterTable} />`}
      ${state.players.length > 0 && html`
      <div class="section-actions">
        ${!started() && html`<button type="button" class="ghost section-btn" onClick=${() => {
          const n = state.players.length;
          if (!n || !confirm(`Delete all ${n} ${unit(state)}${plural(n)}?`)) return;
          state.players = [];
          state.paused = [];
          editingId = null;
          addError = '';
          errorMsg = '';
          playerInput = '';
          save(); refresh(); afterRender(focusSetupTop);
        }}><${TRASH_ICON} /><span>Delete all</span></button>`}
        <button type="button" class="ghost section-btn" onClick=${exportPlayers} aria-label=${`${shareLabel} ${unit(state)}`}>
          <${SHARE_ICON} /><span class="share-label">${shareLabel}</span>
        </button>
      </div>`}
    </section>
    </div>
    <div class="setup-col">
    <section class="setup-section">
      <h2 class="section-title"><label for="rules">Rules</label> <span class="section-count" id="rules-count">${info.parsed.rules.length} rule${plural(info.parsed.rules.length)}</span></h2>
      <textarea id="rules" spellcheck="false" aria-describedby="rules-msg" aria-invalid=${info.errors.length ? 'true' : 'false'}
        value=${state.rules} onInput=${e => rulesInput(e.target.value)}></textarea>
      <div class="rules-msg" id="rules-msg"><${RulesMsg} /></div>
      ${rulesHelpOpen && html`<${HelpDialog} onClose=${() => { rulesHelpOpen = false; refresh(); afterRender(() => document.getElementById('rules')?.focus()); }} />`}
      <div class="section-actions">
        <button type="button" class="ghost section-btn" id="defaults-rules" hidden=${state.rules === defaultRules(state.mode)} onClick=${() => {
          if (!confirm('Replace rules with the defaults?')) return;
          state.rules = defaultRules(state.mode);
          errorMsg = '';
          commit();
          afterRender(() => document.getElementById('rules')?.focus());
        }}>Defaults</button>
        <button type="button" class="ghost section-btn" id="clear-rules" hidden=${!state.rules} onClick=${() => {
          if (!confirm('Clear all rules? Fairness and variety defaults are removed too.')) return;
          state.rules = '';
          errorMsg = '';
          commit();
          afterRender(() => document.getElementById('rules')?.focus());
        }}><${TRASH_ICON} /><span>Clear</span></button>
        <button type="button" class="ghost section-btn" onClick=${() => { rulesHelpOpen = true; refresh(); }}><${HELP_ICON} /><span>Syntax</span></button>
      </div>
    </section>
    <section class="setup-section">
      <h2 class="section-title">Tournament data</h2>
      <div class="section-actions">
        <button type="button" class="ghost section-btn" onClick=${exportStateFile}><${SHARE_ICON} /><span>Export</span></button>
        <button type="button" class="ghost section-btn" onClick=${importStateFile}><${SHARE_ICON} /><span>Import</span></button>
      </div>
    </section>
    ${started() && html`
    <section class="setup-section">
      <h3 class="section-title">Danger zone</h3>
      <div class="section-actions">
        <button type="button" class="ghost section-btn danger" onClick=${() => {
          if (confirm('Clear all rounds and scores? Players, rules and courts stay.')) resetToSetup();
        }}><${TRASH_ICON} /><span>Clear all rounds &amp; scores</span></button>
      </div>
    </section>`}
    </div>
    </div>
    ${!started() && html`<${PlayFooter} />`}
  </${Fragment}>`;
}

// --- play ---
function Slot({ ri, slot, id, sel, can }) {
  const name = nameOf(id);
  if (!can) return html`<span class="slot" data-round=${ri} data-slot=${slot} data-id=${id}>${name}</span>`;
  const on = sel === slot;
  const target = sel && can && !on;
  return html`<button class=${`slot editable${on ? ' selected' : ''}${target ? ' target' : ''}`} type="button"
    data-round=${ri} data-slot=${slot} data-id=${id}
    onClick=${() => swapAction(ri, slot)} aria-pressed=${String(on)} aria-label=${slotActionLabel(true, on, name)}>${name}</button>`;
}

function MatchCard({ m, mi, ri, marks }) {
  const sel = selected && selected.ri === ri ? selected.slot : null;
  const entries = [...(marks.match || []), ...(marks.a || []), ...(marks.b || [])];
  const warn = entries.length > 0 && html`
    <button type="button" class=${`rule-warn${entries.some(e => e.rule.hard) ? ' hard' : ''}`}
      onClick=${() => { violationsAt = { ri, mi }; refresh(); }}
      aria-label="Show rule violations" title="Rule violations"><${WARN_ICON} /></button>`;
  const team = (ids, side) => {
    const nameList = ids.map(nameOf).join(' & ');
    const win = sideWins(m, side);
    const slots = ids.map((id, idx) => {
      const slot = `${mi}-${side}-${idx}`;
      return html`<${Fragment} key=${idx}>${idx > 0 && html` <span class="amp">&amp;</span> `}<${Slot} ri=${ri} slot=${slot} id=${id} sel=${sel} can=${canSwapSlot(ri, slot)} /></${Fragment}>`;
    });
    return html`
    <div class=${`team${win ? ' winner' : ''}`} data-side=${side}>
      <span class="names">${slots}<span class="winner-sr sr-only">${win ? ' winner' : ''}</span></span>
      <span class="win-mark" aria-hidden="true">✓</span>
      <input class="score" type="number" inputmode="numeric" min="0" step="1"
        data-r=${ri} data-m=${mi} data-side=${side} value=${m['s' + side] ?? ''}
        onInput=${e => {
          const displayed = scoreInput(ri, mi, side, e.target.value);
          const target = displayed == null ? '' : String(displayed);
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

function violationTexts(rule, m, where, entry) {
  const names = ids => ids.map(nameOf).join(' & ');
  const { count, missing } = entry;
  const dot = t => `${t.key}.${t.value}`;
  const dotRule = rule.type === 'with' || rule.type === 'against';
  if (dotRule) {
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
  const round = state.rounds[ri];
  const swapHint = swapGroupsFor(round).length >= 2 && html`<p class="hint swap-hint">Tap two names to swap them.</p>`;
  const sel = selected && selected.ri === ri ? selected.slot : null;
  const bench = round.bench.map((id, idx) => {
    const slot = `b-${idx}`;
    return html`<${Slot} key=${slot} ri=${ri} slot=${slot} id=${id} sel=${sel} can=${canSwapSlot(ri, slot)} />`;
  });
  return html`
  <section class=${current ? 'current-round' : 'past-round'} data-round=${ri}>
    <div class="round-head">
      <h2 class="round-title" tabindex="-1">Round ${ri + 1}</h2>
      <span class="round-sum" data-sum=${`round:${ri}`}>${roundSummary(ri)}</span>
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
      <button type="button" class="icon-btn danger" onClick=${() => deleteRoundAction(ri)}
        aria-label=${`Delete round ${ri + 1}`} title="Delete round"><${TRASH_ICON} /></button>
    </div>
  </section>`;
}

function HeaderActions({ back = false }) {
  return html`
  <nav class="header-actions" aria-label="Screens">
    ${back
      ? html`<button type="button" class="icon-btn" onClick=${() => showScreen('play')} aria-label="Back to Play" title="Back to Play"><${REMOVE_ICON} /></button>`
      : html`<${Fragment}>
          <button type="button" class="icon-btn" onClick=${() => { if (screen !== 'standings') showScreen('standings', 'standings-heading'); }} aria-label="Standings" title="Standings"><${STANDINGS_ICON} /></button>
          <button type="button" class="icon-btn" onClick=${() => { if (screen !== 'setup') showScreen('setup', 'setup-heading'); }} aria-label="Setup" title="Setup"><${COG_ICON} /></button>
        </${Fragment}>`}
  </nav>`;
}

function PlayFooter() {
  const { label, disabled, text, err } = footerHint();
  return html`
  <footer class="bar"><div class="inner">
    <p class=${`hint${err ? ' error' : ''}`} id="next-hint" role="status" aria-live="polite">${text ? (err ? html`<${Alert} text=${text} />` : text) : null}</p>
    <button class="primary" id="next" onClick=${nextRound} aria-describedby="next-hint" disabled=${!!disabled}>${label}</button>
  </div></footer>`;
}

function PlayScreen() {
  const last = state.rounds.length - 1;
  const marks = roundViolationMarksAll(state.rounds, state);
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
    ${violationsAt && html`<${ViolationsDialog} ri=${violationsAt.ri} mi=${violationsAt.mi} onClose=${() => { violationsAt = null; refresh(); }} />`}
    <${PlayFooter} />
  </${Fragment}>`;
}

// --- standings ---
function StandingsPills() {
  const groups = standingsGroups(state.players, state.rounds, state.paused);
  if (!groups.length) return null;
  return html`
  <div class="filters" role="group" aria-label="Filter standings by attribute">
    ${groups.map(g => {
      const open = standingsAttr === g.key;
      const filtered = standingsFilter?.key === g.key ? standingsFilter.value : null;
      return html`
      <div class="filter-group" key=${g.key}>
        <button type="button" class=${`filter-btn attr-btn${open ? ' active' : ''}`}
          onClick=${() => {
            if (standingsAttr === g.key) standingsAttr = null;
            else { standingsAttr = g.key; if (standingsFilter && standingsFilter.key !== g.key) standingsFilter = null; }
            refresh();
          }} aria-expanded=${String(open)}>${g.key}</button>
        ${open && html`
        <div class="sub-filters">
          ${g.values.map(v => {
            const on = filtered === v.value;
            return html`
            <button type="button" key=${v.value} class=${`filter-btn value-btn${on ? ' active' : ''}`}
              onClick=${() => {
                standingsFilter = standingsFilter && standingsFilter.key === g.key && standingsFilter.value === v.value
                  ? null : { key: g.key, value: v.value };
                standingsAttr = g.key;
                refresh();
              }} aria-pressed=${String(on)}>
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
  const paused = new Set(state.paused);
  const all = computeStandings(state.players, state.rounds);
  let rows = all;
  if (standingsFilter) {
    const { key, value } = standingsFilter;
    const keys = new Map(state.players.map(p => [p.id, p.keys?.[key]]));
    rows = rankStandings(all.filter(r => keys.get(r.id) === value));
  }
  return html`
  <${Fragment}>
    <header>
      <div class="title"><h1 id="standings-heading" tabindex="-1">Standings</h1><p class="sub">${standingsSummary()}</p></div>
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
  return html`
  <div id="banner">
    ${state.damaged && html`<p class="hint warn"><${Alert} text="Some saved data was damaged and skipped." /></p>`}
    ${saveFailed && html`<p class="hint warn" role="alert"><${Alert} text="Could not save to this device; changes may be lost." /></p>`}
  </div>`;
}

function App() {
  const [, setTick] = useState(0);
  bump = () => setTick(t => t + 1);
  nameMap = new Map(state.players.map(p => [p.id, p.name]));
  let body;
  if (!started() || screen === 'setup') body = html`<${SetupScreen} />`;
  else if (screen === 'standings') body = html`<${StandingsScreen} />`;
  else body = html`<${PlayScreen} />`;
  return html`<${Fragment}><${Banner} />${body}</${Fragment}>`;
}

doc?.defaultView?.addEventListener('hashchange', () => {
  applyRoute(parseRoute(readHash(), started()));
  errorMsg = '';
  refresh();
  scrollToTop();
});

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
if (doc) {
  render(html`<${App} />`, document.getElementById('app'));
  setHash(currentRoute());
}
