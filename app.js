import { generateRound, canGenerate, minActiveUnits, computeStandings, rankStandings, standingsGroups, isMatchDone, hasScore, parseRules, validateRules, needsScores, swapLastRound, recheckRounds, roundViolationMarks, roundViolationMarksAll, defaultRules, TAG_RE } from './algo.js';

const doc = typeof document !== 'undefined' ? document : null;
const KEY = 'rallyup-v7';
const BACKUP_KEY = 'rallyup-v7-damaged';
const MODES = {
  rotating: { name: 'Doubles', desc: 'Two players per side, teams picked each round' },
  fixed: { name: 'Fixed sides', desc: 'One player or pair per side, same sides every round' },
};

function emptyState() {
  return { mode: 'rotating', courts: 2, players: [], paused: [], rules: defaultRules('rotating'), rounds: [] };
}

export const clampCourts = (v, fallback = 2) => {
  const n = v === '' || v == null ? NaN : Number(v);
  return Math.min(10, Math.max(1, Math.round(Number.isFinite(n) ? n : fallback)));
};
const cleanName = s => String(s || '').trim().replace(/\s+/g, ' ');
const normName = s => cleanName(s).toLowerCase();
const cleanTag = t => (typeof t === 'string' && TAG_RE.test(t) ? t.toLowerCase() : null);
const entryText = p => [p.name, ...Object.entries(p.keys || {}).map(([k, v]) => `${k}=${v}`)].join(' ');
export const playersText = players => players.map(entryText).join('\n');

export function parseEntryLine(line) {
  let s = cleanName(line);
  if (!s) return { error: 'Enter a name' };
  const tokens = s.split(' ');
  const raw = [];
  while (tokens.length && tokens[tokens.length - 1].includes('=')) raw.unshift(tokens.pop());
  const name = tokens.join(' ').trim();
  if (!name) return { error: 'Enter a name' };
  if (name.includes('=')) return { error: 'Attributes must be trailing key=value words' };
  const keys = {};
  for (const token of raw) {
    const eq = token.indexOf('=');
    const k = cleanTag(token.slice(0, eq)), v = cleanTag(token.slice(eq + 1));
    if (!k || !v) return { error: `Invalid attribute ${token}` };
    if (Object.hasOwn(keys, k)) return { error: `Duplicate key ${k}` };
    keys[k] = v;
  }
  return { name, keys };
}

export function parseEntryLines(text) {
  const entries = [];
  const errors = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    if (!cleanName(line)) return;
    const parsed = parseEntryLine(line);
    if (parsed.error) errors.push(`Line ${i + 1}: ${parsed.error}`);
    else entries.push(parsed);
  });
  return { entries, errors };
}

function appendPlayers(entries) {
  const names = new Set(state.players.map(p => normName(p.name)));
  for (const e of entries) {
    const key = normName(e.name);
    if (names.has(key)) return `A ${unit(state)} with that name already exists`;
    names.add(key);
  }
  let n = state.players.length + 1;
  for (const e of entries) {
    while (state.players.some(p => p.id === 'p' + n)) n++;
    state.players.push({ id: 'p' + n, name: e.name, keys: e.keys });
  }
  return '';
}

function readPlayers(raw) {
  let damaged = false;
  const players = [], seen = new Set(), seenIds = new Set();
  if (raw != null && !Array.isArray(raw)) damaged = true;
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!p || typeof p.id !== 'string' || !/^[\w-]+$/.test(p.id) || typeof p.name !== 'string') { damaged = true; continue; }
    if (seenIds.has(p.id)) { damaged = true; continue; }
    const name = cleanName(p.name);
    if (!name || name.includes('=') || seen.has(normName(name))) { damaged = true; continue; }
    const keys = {};
    if (p.keys != null) {
      if (typeof p.keys !== 'object' || Array.isArray(p.keys)) damaged = true;
      else {
        for (const [rawKey, rawVal] of Object.entries(p.keys)) {
          const key = cleanTag(rawKey), val = cleanTag(rawVal);
          if (!key || !val || Object.hasOwn(keys, key)) { damaged = true; continue; }
          keys[key] = val;
        }
      }
    }
    seen.add(normName(name));
    seenIds.add(p.id);
    players.push({ id: p.id, name, keys });
  }
  return { players, damaged };
}

function readPaused(raw, ids) {
  let damaged = false;
  if (raw != null && !Array.isArray(raw)) damaged = true;
  const list = Array.isArray(raw) ? raw : [];
  const paused = [...new Set(list.filter(id => ids.has(id)))];
  if (paused.length !== list.length) damaged = true;
  return { paused, damaged };
}

function readRounds(raw, ids, sideSize) {
  let damaged = false;
  if (raw != null && !Array.isArray(raw)) damaged = true;
  const validScore = v => v == null || v === '' || hasScore(v);
  const copyMatch = m => {
    const out = { a: [...m.a], b: [...m.b] };
    if (hasScore(m.sa)) out.sa = Number(m.sa);
    if (hasScore(m.sb)) out.sb = Number(m.sb);
    return out;
  };
  const validMatch = m => m && Array.isArray(m.a) && Array.isArray(m.b) &&
    m.a.length === sideSize && m.b.length === sideSize &&
    [...m.a, ...m.b].every(id => ids.has(id)) && validScore(m.sa) && validScore(m.sb);
  const validRound = r => {
    if (!r || !Array.isArray(r.matches) || !Array.isArray(r.bench)) return false;
    if (!r.matches.every(validMatch) || !r.bench.every(id => ids.has(id))) return false;
    const used = [...r.bench, ...r.matches.flatMap(m => [...m.a, ...m.b])];
    return new Set(used).size === used.length;
  };
  const rounds = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!validRound(r)) { damaged = true; continue; }
    if (typeof r.rules !== 'string') damaged = true;
    const charges = {};
    if (r.charges && typeof r.charges === 'object') {
      for (const [id, n] of Object.entries(r.charges)) {
        if (ids.has(id) && Number.isInteger(n) && n > 0) charges[id] = n;
        else damaged = true;
      }
    } else if (r.charges != null) damaged = true;
    let violations = [];
    if (Array.isArray(r.violations)) {
      const kept = r.violations.filter(v => v && typeof v.rule === 'string' && Number.isInteger(v.count) && v.count > 0);
      if (kept.length !== r.violations.length) damaged = true;
      violations = kept.map(v => (v.hard ? { rule: v.rule, count: v.count, hard: true } : { rule: v.rule, count: v.count }));
    } else if (r.violations != null) damaged = true;
    let keys;
    if (r.keys != null) {
      if (typeof r.keys !== 'object' || Array.isArray(r.keys)) damaged = true;
      else {
        keys = {};
        for (const [id, obj] of Object.entries(r.keys)) {
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { damaged = true; continue; }
          if (!ids.has(id)) continue; // removed player: stale snapshot entry
          const clean = {};
          for (const [rawKey, rawVal] of Object.entries(obj)) {
            const key = cleanTag(rawKey), val = cleanTag(rawVal);
            if (!key || !val) { damaged = true; continue; }
            clean[key] = val;
          }
          keys[id] = clean;
        }
      }
    }
    const out = { matches: r.matches.map(copyMatch), bench: [...r.bench], violations, charges };
    if (typeof r.rules === 'string') out.rules = r.rules;
    if (keys) out.keys = keys;
    rounds.push(out);
  }
  return { rounds, damaged };
}

export function parseState(raw) {
  const damagedState = () => ({ ...emptyState(), damaged: true });
  if (raw == null || raw === '') return emptyState();
  let saved;
  try { saved = JSON.parse(raw); } catch { return damagedState(); }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return damagedState();
  const s = emptyState();
  let damaged = false;
  const validMode = Object.hasOwn(MODES, saved.mode);
  if (validMode) s.mode = saved.mode;
  else if (saved.mode != null) damaged = true;
  s.courts = clampCourts(saved.courts);
  if (saved.rules != null && typeof saved.rules !== 'string') damaged = true;
  s.rules = typeof saved.rules === 'string' ? saved.rules : '';

  const players = readPlayers(saved.players);
  s.players = players.players;
  damaged = damaged || players.damaged;
  const ids = new Set(s.players.map(p => p.id));
  const paused = readPaused(saved.paused, ids);
  s.paused = paused.paused;
  damaged = damaged || paused.damaged;
  const rounds = readRounds(saved.rounds, ids, s.mode === 'fixed' ? 1 : 2);
  s.rounds = rounds.rounds;
  damaged = damaged || rounds.damaged;
  if (!validMode) {
    if (s.rounds.length) damaged = true;
    s.rounds = [];
  }
  if (damaged) s.damaged = true;
  return s;
}
function load() {
  try {
    const raw = localStorage.getItem(KEY);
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
    localStorage.setItem(KEY, JSON.stringify({ ...state, damaged: undefined }));
    saveFailed = false;
  } catch {
    saveFailed = true;
  }
}
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ESC[c]);
}
let nameMap = new Map();
const nameOf = id => nameMap.get(id) ?? '?';
const started = () => state.rounds.length > 0;
const unit = s => (s.mode === 'fixed' ? 'side' : 'player');
const plural = n => (n === 1 ? '' : 's');
export const scoreFromInput = v => {
  if (v === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, n) : null;
};

function rulesInfo(s = state) {
  const parsed = parseRules(s.rules || '');
  const validation = validateRules(s, parsed);
  return { parsed, errors: validation.errors, warnings: validation.warnings };
}

const minUnitsHint = s => {
  const need = minActiveUnits(s);
  return `Need at least ${need} ${unit(s)}${plural(need)} (not paused).`;
};

const RULE_ERROR_HINT = 'Fix rules or players to continue.';

// The footer hint is an alert when rules block the next step or a round failed to generate.
const hintIsError = info => !!errorMsg || info.errors.length > 0;

// What blocks the next step (rules first, then scores if needed, then players).
function blockReason(s, info = rulesInfo(s)) {
  if (info.errors.length) return RULE_ERROR_HINT;
  const last = s.rounds[s.rounds.length - 1];
  if (last && needsScores(s, info.parsed) && !last.matches.every(isMatchDone)) {
    const done = last.matches.filter(isMatchDone).length;
    return `Enter all scores (${done}/${last.matches.length}) to continue.`;
  }
  if (!canGenerate(s)) return minUnitsHint(s);
  return null;
}

export function footerState(s, info = rulesInfo(s)) {
  const hint = blockReason(s, info);
  return { label: s.rounds.length ? 'Generate next round' : 'Start tournament', disabled: !!hint, hint };
}

export function modeLabel(s) {
  return MODES[s?.mode]?.name || MODES.rotating.name;
}

let state = doc ? load() : emptyState();
const initialRulesError = rulesInfo().errors.length > 0;
const readHash = () => { try { return location.hash; } catch { return ''; } };
export function parseRoute(hash, canPlay = true) {
  if (!canPlay) return 'setup';
  const r = String(hash || '').replace(/^#/, '').toLowerCase();
  // Only #standings and #setup are routes; Play is the hash-less default.
  return r === 'standings' || r === 'setup' ? r : 'play';
}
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

// --- tournament screen ---
function participated(id) {
  return state.rounds.some(r => r.bench.includes(id) || r.matches.some(m => m.a.includes(id) || m.b.includes(id)));
}
const STANDINGS_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h16"/><path d="M7 20v-7"/><path d="M12 20V4"/><path d="M17 20v-10"/></svg>';
const CHIP_ICONS = {
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg>',
  resume: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
  remove: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};
const HELP_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6"/><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none"/></svg>';
const SHARE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';
function rosterTableHTML() {
  const list = sortPlayers(state.players);
  const keyCols = [...new Set(list.flatMap(p => Object.keys(p.keys || {})))].sort((a, b) => a.localeCompare(b));
  const rows = list.map(p => {
    const paused = state.paused.includes(p.id);
    const editing = editingId === p.id;
    const canPause = participated(p.id);
    const label = canPause ? `${paused ? 'Resume' : 'Pause'} ${p.name}` : `Remove ${p.name}`;
    const icon = canPause ? (paused ? CHIP_ICONS.resume : CHIP_ICONS.pause) : CHIP_ICONS.remove;
    const cells = keyCols.map(k => `<td class="attr-cell">${esc((p.keys || {})[k] ?? '')}</td>`).join('');
    return `<tr class="roster-row${paused ? ' paused' : ''}${editing ? ' editing' : ''}" data-action="edit-player" data-id="${esc(p.id)}">
      <td class="name-cell"><button type="button" class="roster-name" data-action="edit-player" data-id="${esc(p.id)}" aria-label="Edit ${esc(entryText(p))}">${esc(p.name)}</button></td>
      ${cells}
      <td class="action-cell"><button type="button" class="roster-action" data-action="${canPause ? 'toggle-pause' : 'remove-player'}" data-id="${esc(p.id)}" aria-label="${esc(label)}" title="${esc(label)}">${icon}</button></td>
    </tr>`;
  }).join('');
  const head = `<tr><th scope="col">Name</th>${keyCols.map(k => `<th scope="col">${esc(k)}</th>`).join('')}<th scope="col"><span class="sr-only">Actions</span></th></tr>`;
  return `<div class="roster-scroll"><table class="roster"><thead>${head}</thead><tbody>${rows}</tbody></table></div>`;
}

function rulesMsgHTML() {
  const info = rulesInfo();
  return [
    ...info.errors.map(e => `<p class="hint error">${alertHTML('error', `Line ${e.line}: ${e.message}`)}</p>`),
    ...info.warnings.map(w => `<p class="hint warn">${alertHTML('warn', `Line ${w.line}: ${w.message}`)}</p>`),
  ].join('');
}


const RULE_EXAMPLES = {
  rotating: [
    ['Mixed doubles (soft)', 'Players need a gender attribute, e.g. gender=m or gender=f.', 'team: different gender'],
    ['Club versus (hard)', 'Players need a club attribute, e.g. club=a.', 'team!: same club\nmatch!: different club'],
  ],
  fixed: [
    ['Club versus (hard)', 'Sides need a club attribute, e.g. club=a.', 'match!: different club'],
  ],
};

function rulesHelpHTML(fixed) {
  const examples = RULE_EXAMPLES[fixed ? 'fixed' : 'rotating']
    .map(([title, note, text]) => `<p class="hint"><strong>${esc(title)}</strong> — ${esc(note)}</p>
      <pre class="rules-examples">${esc(text)}</pre>`).join('');
  return `<dialog class="help-dialog full-screen" id="rules-help" aria-labelledby="rules-help-title">
    <div class="dialog-head">
      <h2 class="dialog-title" id="rules-help-title" tabindex="-1">Rule syntax</h2>
      <button type="button" class="icon-btn" data-action="close-dialog" aria-label="Close" title="Close">${CHIP_ICONS.remove}</button>
    </div>
    <div class="help-body">
      <p class="hint">One rule per line, top to bottom: higher lines win. Categories: <code>team:</code>, <code>match:</code>, <code>balance:</code>, <code>fair:</code>, <code>variety:</code>.</p>
      <h3>Attributes</h3>
      <p class="hint">${fixed ? 'Sides' : 'Players'} can have optional <code>key=value</code> attributes, set in the ${fixed ? 'Sides' : 'Players'} section. <code>team:</code> and <code>match:</code> rules test them; other categories do not.</p>
      ${fixed ? '' : `<h3>team: (Doubles only)</h3>
      <ul class="hint dialog-list">
        <li><code>team: same &lt;key&gt;</code> / <code>team: different &lt;key&gt;</code> — partners must share / differ in the attribute.</li>
        <li><code>team: key.value with key.value</code> / <code>... not with ...</code> — require / forbid partnerships between values. Symmetric; values may mix keys; unlabelled players are unconstrained.</li>
      </ul>`}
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
    </div>
  </dialog>`;
}

function setupHTML() {
  const editing = editingId ? state.players.find(p => p.id === editingId) : null;
  const fixed = state.mode === 'fixed';
  const label = fixed ? 'Side' : 'Player';
  const placeholder = fixed ? 'e.g. Alice & Bob club=a' : 'e.g. Alice gender=f club=a';
  const info = rulesInfo();
  const shareLabelText = shareText();
  return `
  <div class="setup-grid">
  <div class="setup-col">
  ${started() ? '<p class="hint">Changes apply to future rounds.</p>' : ''}
  ${started() ? '' : formatSectionHTML()}
  <section class="setup-section">
    <h2 class="section-title"><label for="courts">Courts</label></h2>
    <input id="courts" type="number" min="1" max="10" inputmode="numeric" value="${state.courts}">
  </section>
  <section class="setup-section">
    <div class="section-head">
      <h2 class="section-title">${fixed ? 'Sides' : 'Players'} <span class="section-count">${state.players.length - state.paused.length} active${state.paused.length ? ` · ${state.paused.length} paused` : ''}</span></h2>
      <span class="sr-only" id="roster-status" role="status" aria-live="polite"></span>
    </div>
    <form class="add-row" id="add-player" autocomplete="off">
      <input id="player-input" value="${editing ? esc(entryText(editing)) : ''}" placeholder="${esc(placeholder)}" aria-label="${esc(editing ? 'Edit ' + unit(state) : label)}">
      <button type="submit">${editing ? 'Save' : 'Add'}</button>
      ${editing ? '<button type="button" class="ghost" data-action="cancel-edit">Cancel</button>' : ''}
    </form>
    <p class="hint error" id="add-error" role="alert">${addError ? alertHTML('error', addError) : ''}</p>
    ${state.players.length ? rosterTableHTML() : ''}
    ${state.players.length ? `<div class="section-actions">
      ${!started() ? `<button type="button" class="ghost section-btn" data-action="delete-all-players">${TRASH_ICON}<span>Delete all</span></button>` : ''}
      <button type="button" class="ghost section-btn" data-action="export-players" aria-label="${esc(shareLabelText)} ${unit(state)}">${SHARE_ICON}<span class="share-label">${esc(shareLabelText)}</span></button>
    </div>` : ''}
  </section>
  </div>
  <div class="setup-col">
  <section class="setup-section">
    <h2 class="section-title"><label for="rules">Rules</label> <span class="section-count" id="rules-count">${info.parsed.rules.length} rule${plural(info.parsed.rules.length)}</span></h2>
    <textarea id="rules" spellcheck="false" aria-describedby="rules-msg"${info.errors.length ? ' aria-invalid="true"' : ''}>${esc(state.rules)}</textarea>
    <div class="rules-msg" id="rules-msg">${rulesMsgHTML()}</div>
    ${rulesHelpHTML(fixed)}
    <div class="section-actions">
      <button type="button" class="ghost section-btn" id="defaults-rules" data-action="defaults-rules"${state.rules === defaultRules(state.mode) ? ' hidden' : ''}>Defaults</button>
      <button type="button" class="ghost section-btn" id="clear-rules" data-action="clear-rules"${state.rules ? '' : ' hidden'}>${TRASH_ICON}<span>Clear</span></button>
      <button type="button" class="ghost section-btn" data-action="rules-help">${HELP_ICON}<span>Syntax</span></button>
    </div>
  </section>
  ${started() ? `<section class="setup-section">
    <h3 class="section-title">Danger zone</h3>
    <div class="section-actions">
      <button type="button" class="ghost section-btn danger" data-action="clear-rounds">${TRASH_ICON}<span>Clear all rounds &amp; scores</span></button>
    </div>
  </section>` : ''}
  </div>
  </div>`;
}


export const sortPlayers = list => [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));

export function playSummary(s) {
  const n = s.players.length;
  const paused = s.paused.length;
  return `${modeLabel(s)} · ${s.courts} court${plural(s.courts)} · ${n} ${unit(s)}${plural(n)}${paused ? ` · ${paused} paused` : ''}`;
}

function formatSectionHTML() {
  const cards = Object.entries(MODES).map(([id, o]) => `
    <label class="mode-card">
      <input type="radio" name="mode" value="${id}"${state.mode === id ? ' checked' : ''}>
      <strong>${o.name}</strong><span>${o.desc}</span>
    </label>`).join('');
  return `
  <section class="setup-section">
    <h2 class="section-title">Format</h2>
    <div class="mode-grid">${cards}</div>
  </section>`;
}

function editableRound(ri) {
  return ri === state.rounds.length - 1 && state.rounds[ri].matches.some(m => !hasScore(m.sa) || !hasScore(m.sb));
}

// Slot keys are "match-side-index" for players and "b-index" for the bench.
export const parseSlot = k => {
  const [a, b, c] = k.split('-');
  return a === 'b' ? { bench: Number(b) } : { mi: Number(a), side: b, idx: Number(c) };
};
const slotGroup = k => {
  const s = parseSlot(k);
  return s.bench !== undefined ? 'b' : `${s.mi}-${s.side}`;
};

function swapGroups(round) {
  const groups = [];
  round.matches.forEach((m, mi) => {
    for (const side of ['a', 'b']) {
      if (!hasScore(m['s' + side])) groups.push(`${mi}-${side}`);
    }
  });
  if (round.bench.length) groups.push('b');
  return groups;
}

// A slot can be swapped only with a different unscored team or the bench.
export function swapSlotEnabled(round, selectedSlot, key) {
  const groups = swapGroups(round);
  const g = slotGroup(key);
  if (groups.length < 2 || !groups.includes(g)) return false;
  return !selectedSlot || key === selectedSlot || g !== slotGroup(selectedSlot);
}

function canSwapSlot(ri, key) {
  if (!editableRound(ri)) return false;
  return swapSlotEnabled(state.rounds[ri], selected && selected.ri === ri ? selected.slot : null, key);
}

const slotActionLabel = (can, on, name) => (can ? `${on ? 'Deselect' : 'Select'} ${name}` : name);

function slotHTML(ri, slot, id, sel, can, button) {
  const name = esc(nameOf(id));
  if (!button || !can) return `<span class="slot" data-round="${ri}" data-slot="${slot}" data-id="${esc(id)}">${name}</span>`;
  const on = sel === slot;
  const target = sel && can && !on;
  return `<button class="slot editable${on ? ' selected' : ''}${target ? ' target' : ''}" type="button" data-action="swap" data-round="${ri}" data-slot="${slot}" data-id="${esc(id)}" aria-pressed="${on}" aria-label="${slotActionLabel(true, on, name)}">${name}</button>`;
}

const sideWins = (m, side) => {
  if (!hasScore(m.sa) || !hasScore(m.sb)) return false;
  const sa = Number(m.sa), sb = Number(m.sb);
  return side === 'a' ? sa > sb : sb > sa;
};

const WARN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9.5V14"/><circle cx="12" cy="17.5" r="1" fill="currentColor" stroke="none"/></svg>';
const alertHTML = (cls, text) => `${WARN_ICON}<span>${esc(text)}</span>`;

function matchHTML(m, mi, ri, marks = { match: [], a: [], b: [] }) {
  const sel = selected && selected.ri === ri ? selected.slot : null;
  const last = ri === state.rounds.length - 1;
  const entries = [...(marks.match || []), ...(marks.a || []), ...(marks.b || [])];
  const warn = entries.length
    ? `<button type="button" class="rule-warn${entries.some(e => e.rule.hard) ? ' hard' : ''}" data-action="show-violations" data-round="${ri}" data-match="${mi}" aria-label="Show rule violations" title="Rule violations">${WARN_ICON}</button>`
    : '';
  const team = (ids, side) => {
    const names = esc(ids.map(nameOf).join(' & '));
    const shown = ids.map((id, idx) => {
      const slot = `${mi}-${side}-${idx}`;
      return slotHTML(ri, slot, id, sel, canSwapSlot(ri, slot), last);
    }).join(' <span class="amp">&amp;</span> ');
    return `
    <div class="team${sideWins(m, side) ? ' winner' : ''}" data-side="${side}">
      <span class="names">${shown}<span class="winner-sr sr-only">${sideWins(m, side) ? ' winner' : ''}</span></span>
      <span class="win-mark" aria-hidden="true">✓</span>
      <input class="score" type="number" inputmode="numeric" min="0" step="1" data-r="${ri}" data-m="${mi}" data-side="${side}" value="${m['s' + side] ?? ''}" aria-label="Court ${mi + 1}, side ${side === 'a' ? 1 : 2}, score for ${names}">
    </div>`;
  };
  return `<div class="match" data-round="${ri}" data-match="${mi}"><div class="court"><span class="badge">Court ${mi + 1}</span>${warn}</div>${team(m.a, 'a')}${team(m.b, 'b')}</div>`;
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

function violationsHTML(ri, mi) {
  const round = state.rounds[ri];
  const m = round?.matches[mi];
  if (!m) return '';
  const marks = roundViolationMarks(round, state, state.rounds.slice(0, ri))[mi];
  const entries = [];
  for (const where of ['match', 'a', 'b']) {
    for (const e of marks[where] || []) entries.push({ where, e });
  }
  entries.sort((x, y) => (y.e.rule.hard ? 1 : 0) - (x.e.rule.hard ? 1 : 0) || x.e.rule.line - y.e.rule.line);
  const items = [];
  for (const { where, e } of entries) {
    for (const text of violationTexts(e.rule, m, where, e)) items.push(`<li>${esc(text)}</li>`);
  }
  if (!items.length) return '';
  return `<div class="dialog-head">
    <h2 class="dialog-title" id="violations-title" tabindex="-1">Rule violations — Court ${mi + 1}</h2>
    <button type="button" class="icon-btn" data-action="close-dialog" aria-label="Close" title="Close">${CHIP_ICONS.remove}</button>
  </div>
  <ul class="dialog-list">${items.join('')}</ul>`;
}

function roundSummary(ri) {
  const r = state.rounds[ri];
  const done = r.matches.filter(isMatchDone).length;
  return `${done}/${r.matches.length} scored`;
}
function roundBodyHTML(ri, marks) {
  const round = state.rounds[ri];
  const last = ri === state.rounds.length - 1;
  const sel = selected && selected.ri === ri ? selected.slot : null;
  const bench = round.bench.map((id, idx) => {
    const slot = `b-${idx}`;
    return slotHTML(ri, slot, id, sel, canSwapSlot(ri, slot), last);
  }).join('');
  const benchCard = bench
    ? `<div class="bench-card"><div class="court"><span class="badge">Bench</span></div><div class="bench">${bench}</div></div>`
    : '';
  return `
  <div class="round-grid">${round.matches.map((m, mi) => matchHTML(m, mi, ri, marks[mi])).join('')}${benchCard}</div>`;
}

const fmtPct = p => Math.round(p * 1000) / 10 + '%';
const fmtDiff = d => d > 0 ? '+' + d : String(d);

function resetStandingsFilter() { standingsAttr = null; standingsFilter = null; }

function standingsPillsHTML() {
  const groups = standingsGroups(state.players, state.rounds, state.paused);
  if (!groups.length) return '';
  const html = groups.map(g => {
    const open = standingsAttr === g.key;
    const filtered = standingsFilter?.key === g.key ? standingsFilter.value : null;
    const subs = open ? `<div class="sub-filters">${g.values.map(v => {
      const on = filtered === v.value;
      return `<button type="button" class="filter-btn value-btn${on ? ' active' : ''}" data-action="filter-value" data-key="${esc(g.key)}" data-value="${esc(v.value)}" aria-pressed="${on}">
        <span class="v-name">${esc(v.value)}</span>
        <span class="v-stats"><span class="v-pct">${v.scored ? fmtPct(v.pct) : '–'}</span><span class="v-diff">${v.scored ? fmtDiff(v.diff) : '–'}</span></span>
      </button>`;
    }).join('')}</div>` : '';
    return `<div class="filter-group">
      <button type="button" class="filter-btn attr-btn${open ? ' active' : ''}" data-action="toggle-attr" data-key="${esc(g.key)}" aria-expanded="${open}">${esc(g.key)}</button>${subs}
    </div>`;
  }).join('');
  return `<div class="filters" role="group" aria-label="Filter standings by attribute">${html}</div>`;
}

function standingsBodyHTML() {
  const paused = new Set(state.paused);
  const all = computeStandings(state.players, state.rounds);
  let rows = all;
  if (standingsFilter) {
    const { key, value } = standingsFilter;
    const keys = new Map(state.players.map(p => [p.id, p.keys?.[key]]));
    rows = rankStandings(all.filter(r => keys.get(r.id) === value));
  }
  const body = rows.map(r => {
    const scored = r.wins + r.losses + r.draws > 0;
    const tag = paused.has(r.id) ? ' <span class="paused-tag">paused</span>' : '';
    return `<tr class="st-row">
      <td class="st-rank">${r.rank}</td>
      <td class="st-player">${esc(r.name)}${tag}</td>
      <td class="st-rounds">${r.roundsPlayed}/${r.roundsActive}</td>
      <td class="st-wld">${scored ? `${r.wins}-${r.losses}-${r.draws}` : '–'}</td>
      <td class="st-pct">${scored ? fmtPct(r.pct) : '–'}</td>
      <td class="st-diff">${scored ? fmtDiff(r.diff) : '–'}</td>
    </tr>`;
  }).join('');
  return `
  ${standingsPillsHTML()}
  <table class="standings">
    <thead><tr>
      <th scope="col">#</th>
      <th scope="col">Player</th>
      <th scope="col">Rounds</th>
      <th scope="col">W-L-D</th>
      <th scope="col">Win%</th>
      <th scope="col">+/-</th>
    </tr></thead>
    <tbody>${body}</tbody>
  </table>`;
}

const TRASH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18"/><path d="M8 5V3h8v2"/><path d="M19 5l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 5"/><path d="M10 10v6M14 10v6"/></svg>';
const COG_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

function roundSectionHTML(ri, current, marks) {
  const swapHint = current && swapGroups(state.rounds[ri]).length >= 2
    ? `<p class="hint swap-hint" data-swap-hint="${ri}">Tap two names to swap them.</p>`
    : '';
  return `
  <section class="${current ? 'current-round' : 'past-round'}" data-round="${ri}">
    <div class="round-head">
      <h2 class="round-title" tabindex="-1">Round ${ri + 1}</h2>
      <span class="round-sum" data-sum="round:${ri}">${roundSummary(ri)}</span>
    </div>
    <div class="round-body">${roundBodyHTML(ri, marks)}</div>
    <div class="round-actions">${swapHint}<button type="button" class="icon-btn danger" data-action="delete-round" data-round="${ri}" aria-label="Delete round ${ri + 1}" title="Delete round">${TRASH_ICON}</button></div>
  </section>`;
}

function footerBarHTML(inner) {
  return `<footer class="bar"><div class="inner">${inner}</div></footer>`;
}

function footerHint() {
  const info = rulesInfo();
  const footer = footerState(state, info);
  return { ...footer, text: errorMsg || footer.hint || '', err: hintIsError(info) };
}

function playFooterHTML() {
  const { label, disabled, text, err } = footerHint();
  return footerBarHTML(`
    <p class="hint${err ? ' error' : ''}" id="next-hint" role="status" aria-live="polite">${text ? (err ? alertHTML('error', text) : esc(text)) : ''}</p>
    <button class="primary" id="next" data-action="next" aria-describedby="next-hint" ${disabled ? 'disabled' : ''}>${label}</button>`);
}

function setupFooterHTML() {
  return started() ? '' : playFooterHTML();
}

function navButton(icon, label, action) {
  return `<button type="button" class="icon-btn" data-action="${action}" aria-label="${label}" title="${label}">${icon}</button>`;
}
function headerActions(back = false) {
  const controls = back
    ? navButton(CHIP_ICONS.remove, 'Back to Play', 'back-to-play')
    : navButton(STANDINGS_ICON, 'Standings', 'open-standings') + navButton(COG_ICON, 'Setup', 'open-setup');
  return `<nav class="header-actions" aria-label="Screens">${controls}</nav>`;
}

function playHTML() {
  const last = state.rounds.length - 1;
  const marks = roundViolationMarksAll(state.rounds, state);
  const past = [];
  for (let ri = last - 1; ri >= 0; ri--) past.push(roundSectionHTML(ri, false, marks[ri]));
  const pastHTML = past.length
    ? `<details class="past-rounds"><summary class="past-head">Past rounds (${past.length})</summary><div class="past-list">${past.join('')}</div></details>`
    : '';
  return `
  <header>
    <div class="title"><h1 id="play-heading">RallyUp</h1><p class="sub">${esc(playSummary(state))}</p></div>
    ${headerActions()}
  </header>
  ${roundSectionHTML(last, true, marks[last])}
  ${pastHTML}
  <dialog class="help-dialog" id="violations-dialog" aria-labelledby="violations-title"></dialog>
  ${playFooterHTML()}`;
}

function standingsSummary() {
  const total = state.rounds.reduce((n, r) => n + r.matches.length, 0);
  const done = state.rounds.reduce((n, r) => n + r.matches.filter(isMatchDone).length, 0);
  if (!done) return 'No scores yet';
  return `${done}/${total} matches scored · ${state.rounds.length} round${plural(state.rounds.length)}`;
}

function standingsScreenHTML() {
  return `
  <header>
    <div class="title"><h1 id="standings-heading" tabindex="-1">Standings</h1><p class="sub">${esc(standingsSummary())}</p></div>
    ${headerActions(true)}
  </header>
  ${standingsBodyHTML()}`;
}

function setupScreenHTML() {
  return `
  <header>
    <div class="title"><h1 id="setup-heading" tabindex="-1">${started() ? 'Setup' : 'RallyUp'}</h1>${started() ? `<p class="sub">${esc(modeLabel(state))}</p>` : ''}</div>
    ${started() ? headerActions(true) : ''}
  </header>
  ${setupHTML()}
  ${setupFooterHTML()}`;
}

function screenHTML() {
  if (!started() || screen === 'setup') return setupScreenHTML();
  if (screen === 'standings') return standingsScreenHTML();
  return playHTML();
}

function bannerHTML() {
  return [
    state.damaged ? `<p class="hint warn">${alertHTML('warn', 'Some saved data was damaged and skipped.')}</p>` : '',
    saveFailed ? `<p class="hint warn" role="alert">${alertHTML('warn', 'Could not save to this device; changes may be lost.')}</p>` : '',
  ].join('');
}

function render() {
  nameMap = new Map(state.players.map(p => [p.id, p.name]));
  document.getElementById('app').innerHTML = `<div id="banner">${bannerHTML()}</div>` + screenHTML();
  setHash(currentRoute());
}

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
    syncFooter();
    return;
  }
  state.rounds.push(round);
  selected = null;
  screen = 'play';
  save();
  render();
  scrollToTop();
  focusRound(state.rounds.length - 1);
}

function focusEntry() {
  const input = document.getElementById('player-input');
  if (!input) return;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function setAddError(msg) {
  addError = msg;
  const el = document.getElementById('add-error');
  if (el) el.innerHTML = msg ? alertHTML('error', msg) : '';
}

const shareText = () => rosterStatus || (navigator.share ? 'Share' : 'Export');

function setRosterStatus(msg) {
  rosterStatus = msg;
  const btn = document.querySelector('[data-action="export-players"]');
  if (btn) {
    const label = shareText();
    btn.querySelector('.share-label').textContent = label;
    btn.setAttribute('aria-label', `${label} ${unit(state)}`);
  }
  const live = document.getElementById('roster-status');
  if (live && msg) live.textContent = msg;
  clearTimeout(rosterStatusTimer);
  if (msg) rosterStatusTimer = setTimeout(() => setRosterStatus(''), 2000);
}

async function exportPlayers() {
  const text = playersText(state.players);
  if (!text) return;
  if (navigator.share) {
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

// Patch live DOM in place after score/rules/courts edits (no re-render, so
// focused inputs keep focus and layout holds).
function syncBanner() {
  const banner = document.getElementById('banner');
  if (banner) banner.innerHTML = bannerHTML();
}

function syncRules() {
  const el = document.getElementById('rules');
  if (!el) return;
  const info = rulesInfo();
  const msg = document.getElementById('rules-msg');
  if (msg) msg.innerHTML = rulesMsgHTML();
  const count = document.getElementById('rules-count');
  if (count) count.textContent = `${info.parsed.rules.length} rule${plural(info.parsed.rules.length)}`;
  const clr = document.getElementById('clear-rules');
  if (clr) clr.hidden = !state.rules;
  const def = document.getElementById('defaults-rules');
  if (def) def.hidden = state.rules === defaultRules(state.mode);
  el.setAttribute('aria-invalid', String(info.errors.length > 0));
}

function syncFooter() {
  const btn = document.getElementById('next');
  if (!btn) return;
  const { label, disabled, text, err } = footerHint();
  btn.disabled = disabled;
  btn.textContent = label;
  const hint = document.getElementById('next-hint');
  if (hint) {
    hint.innerHTML = text ? (err ? alertHTML('error', text) : esc(text)) : '';
    hint.classList.toggle('error', err);
  }
}

function syncRound(ri) {
  const round = state.rounds[ri];
  if (!round) return;
  const rSum = document.querySelector(`[data-sum="round:${ri}"]`);
  if (rSum) rSum.innerHTML = roundSummary(ri);
  if (selected && selected.ri === ri && !canSwapSlot(ri, selected.slot)) selected = null;
  const sel = selected && selected.ri === ri ? selected.slot : null;
  for (const slotEl of document.querySelectorAll(`.slot[data-round="${ri}"]`)) {
    const s = slotEl.dataset.slot;
    const c = canSwapSlot(ri, s);
    const isButton = slotEl.tagName === 'BUTTON';
    if (c !== isButton) {
      slotEl.outerHTML = slotHTML(ri, s, slotEl.dataset.id, sel, c, true);
      continue;
    }
    if (!c) continue;
    const on = sel === s;
    slotEl.classList.toggle('selected', on);
    slotEl.classList.toggle('target', Boolean(sel) && c && !on);
    slotEl.setAttribute('aria-pressed', String(on));
    slotEl.setAttribute('aria-label', slotActionLabel(true, on, slotEl.textContent));
  }
  const swapHint = document.querySelector(`[data-swap-hint="${ri}"]`);
  if (swapHint) swapHint.hidden = swapGroups(round).length < 2;
  for (const el of document.querySelectorAll(`.match[data-round="${ri}"]`)) {
    const m = round.matches[Number(el.dataset.match)];
    if (!m) continue;
    for (const side of ['a', 'b']) {
      const win = sideWins(m, side);
      const teamEl = el.querySelector(`.team[data-side="${side}"]`);
      teamEl?.classList.toggle('winner', win);
      const sr = teamEl?.querySelector('.winner-sr');
      if (sr) sr.textContent = win ? ' winner' : '';
    }
  }
}

function showScreen(next, focusId) {
  if (next !== 'standings') resetStandingsFilter();
  screen = next;
  errorMsg = '';
  render();
  scrollToTop();
  if (focusId) document.getElementById(focusId)?.focus();
}

function resetToSetup() {
  resetStandingsFilter();
  state.rounds = [];
  state.paused = [];
  selected = null;
  screen = 'setup';
  editingId = null;
  addError = '';
  errorMsg = '';
  save();
  render();
  scrollToTop();
  focusSetupTop();
}

doc?.addEventListener('click', e => {
  if (e.target.matches?.('dialog.help-dialog:not(.full-screen)')) { e.target.close(); return; }
  const t = e.target.closest('[data-action]');
  if (!t) return;
  const { action } = t.dataset;
  if (action === 'next') nextRound();
  else if (action === 'rules-help') {
    const dlg = document.getElementById('rules-help');
    if (!dlg) return;
    dlg.showModal();
    dlg.querySelector('.dialog-title')?.focus();
  }
  else if (action === 'show-violations') {
    const dlg = document.getElementById('violations-dialog');
    if (!dlg) return;
    dlg.innerHTML = violationsHTML(Number(t.dataset.round), Number(t.dataset.match));
    dlg.showModal();
    dlg.querySelector('.dialog-title')?.focus();
  }
  else if (action === 'clear-rules') {
    if (!confirm('Clear all rules? Fairness and variety defaults are removed too.')) return;
    state.rules = '';
    errorMsg = '';
    save(); render();
    document.getElementById('rules')?.focus();
  }
  else if (action === 'defaults-rules') {
    if (!confirm('Replace rules with the defaults?')) return;
    state.rules = defaultRules(state.mode);
    errorMsg = '';
    save(); render();
    document.getElementById('rules')?.focus();
  }
  else if (action === 'close-dialog') t.closest('dialog')?.close();
  else if (action === 'open-standings') {
    if (screen !== 'standings') showScreen('standings', 'standings-heading');
  }
  else if (action === 'open-setup') {
    if (screen !== 'setup') showScreen('setup', 'setup-heading');
  }
  else if (action === 'back-to-play') {
    if (screen === 'play') return;
    resetStandingsFilter();
    screen = 'play';
    errorMsg = '';
    render();
    scrollToTop();
    focusRound(state.rounds.length - 1);
  }
  else if (action === 'toggle-attr') {
    const key = t.dataset.key;
    if (standingsAttr === key) standingsAttr = null;
    else { standingsAttr = key; if (standingsFilter && standingsFilter.key !== key) standingsFilter = null; }
    render();
    document.querySelector(`[data-action="toggle-attr"][data-key="${key}"]`)?.focus();
  }
  else if (action === 'filter-value') {
    const { key, value } = t.dataset;
    standingsFilter = standingsFilter && standingsFilter.key === key && standingsFilter.value === value ? null : { key, value };
    standingsAttr = key;
    render();
    document.querySelector(`[data-action="filter-value"][data-key="${key}"][data-value="${value}"]`)?.focus();
  }
  else if (action === 'export-players') exportPlayers();
  else if (action === 'swap') {
    const ri = Number(t.dataset.round);
    const key = t.dataset.slot;
    if (selected && selected.ri === ri && selected.slot !== key) {
      swapLastRound(state, parseSlot(selected.slot), parseSlot(key));
      selected = null;
      save(); render();
    } else {
      selected = selected && selected.ri === ri && selected.slot === key ? null : { ri, slot: key };
      render();
    }
    focusSlot(ri, key);
  } else if (action === 'delete-round') {
    const ri = Number(t.dataset.round);
    const round = state.rounds[ri];
    if (!round) return;
    const scored = round.matches.some(isMatchDone);
    const later = ri < state.rounds.length - 1;
    if (!confirm(`Delete round ${ri + 1}${scored ? ' and its scores' : ''}?${later ? ' Later rounds and standings will be affected.' : ''}`)) return;
    state.rounds.splice(ri, 1);
    recheckRounds(state, ri);
    selected = null;
    errorMsg = '';
    save(); render();
    if (started()) focusRound(Math.min(ri, state.rounds.length - 1));
  } else if (action === 'clear-rounds') {
    if (confirm('Clear all rounds and scores? Players, rules and courts stay.')) resetToSetup();
  } else if (action === 'remove-player') {
    const id = t.dataset.id;
    const p = state.players.find(x => x.id === id);
    if (!p) return;
    if (!confirm(`Remove ${p.name}?`)) return;
    state.players = state.players.filter(x => x.id !== id);
    state.paused = state.paused.filter(x => x !== id);
    if (editingId === id) editingId = null;
    addError = '';
    errorMsg = '';
    save(); render();
    focusSetupTop();
  } else if (action === 'delete-all-players') {
    const n = state.players.length;
    if (!n || !confirm(`Delete all ${n} ${unit(state)}${plural(n)}?`)) return;
    state.players = [];
    state.paused = [];
    editingId = null;
    addError = '';
    errorMsg = '';
    save(); render();
    focusSetupTop();
  } else if (action === 'toggle-pause') {
    const id = t.dataset.id;
    state.paused = state.paused.includes(id) ? state.paused.filter(x => x !== id) : [...state.paused, id];
    editingId = null;
    addError = '';
    errorMsg = '';
    save(); render();
    document.querySelector(`[data-action="toggle-pause"][data-id="${id}"]`)?.focus();
  } else if (action === 'edit-player') {
    editingId = t.dataset.id;
    addError = '';
    errorMsg = '';
    render();
    focusEntry();
  } else if (action === 'cancel-edit') {
    editingId = null;
    addError = '';
    render();
    focusEntry();
  }
});

function finishAdd() {
  addError = '';
  errorMsg = '';
  save(); render();
  focusEntry();
}

doc?.addEventListener('paste', e => {
  const t = e.target;
  if (!t || t.id !== 'player-input' || editingId) return;
  const text = e.clipboardData?.getData('text') || '';
  if (!/[\r\n]/.test(text.trim())) return;
  e.preventDefault();
  const { entries, errors } = parseEntryLines(text);
  if (errors.length) { setAddError(errors[0]); return; }
  if (!entries.length) return;
  const err = appendPlayers(entries);
  if (err) { setAddError(err); return; }
  finishAdd();
});

doc?.addEventListener('submit', e => {
  const form = e.target;
  if (form.id !== 'add-player') return; // leave dialog close forms native
  e.preventDefault();
  const parsed = parseEntryLine(form.querySelector('#player-input').value);
  if (parsed.error) { setAddError(parsed.error); return; }
  if (editingId) {
    const duplicate = state.players.some(p => p.id !== editingId && normName(p.name) === normName(parsed.name));
    if (duplicate) { setAddError(`A ${unit(state)} with that name already exists`); return; }
    const p = state.players.find(x => x.id === editingId);
    if (p) { p.name = parsed.name; p.keys = parsed.keys; }
    editingId = null;
  } else {
    const err = appendPlayers([parsed]);
    if (err) { setAddError(err); return; }
  }
  finishAdd();
});

doc?.addEventListener('change', e => {
  const t = e.target;
  if (t.matches('input[type=radio]') && t.name === 'mode') {
    const old = state.mode;
    state.mode = t.value;
    if (!started() && state.rules === defaultRules(old)) state.rules = defaultRules(state.mode);
    errorMsg = '';
    save(); render();
    document.querySelector(`input[name="mode"][value="${t.value}"]`)?.focus();
  } else if (t.id === 'courts') {
    state.courts = clampCourts(t.value, 1);
    t.value = state.courts;
    errorMsg = '';
    save();
    syncBanner();
    syncFooter();
  } else if (t.matches?.('input.score')) {
    const m = state.rounds[Number(t.dataset.r)]?.matches[Number(t.dataset.m)];
    if (m) t.value = m['s' + t.dataset.side] ?? '';
  }
});

doc?.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'player-input') {
    if (addError) {
      addError = '';
      const el = document.getElementById('add-error');
      if (el) el.textContent = '';
    }
    return;
  }
  if (t.id === 'rules') {
    state.rules = t.value;
    errorMsg = '';
    save();
    syncBanner();
    syncRules();
    syncFooter();
    return;
  }
  if (!t.matches || !t.matches('input.score')) return;
  const ri = Number(t.dataset.r);
  const m = state.rounds[ri]?.matches[Number(t.dataset.m)];
  if (!m) return;
  const score = scoreFromInput(t.value);
  if (score !== null && t.value !== String(score)) t.value = String(score);
  m['s' + t.dataset.side] = score;
  errorMsg = '';
  save();
  syncBanner();
  syncRound(ri);
  syncFooter();
});

doc?.defaultView?.addEventListener('hashchange', () => {
  applyRoute(parseRoute(readHash(), started()));
  errorMsg = '';
  render();
  scrollToTop();
});

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
if (doc) render();
