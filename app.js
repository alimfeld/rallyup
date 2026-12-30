import { generateRound, canGenerate, minActiveUnits, computeStandings, isMatchDone, hasScore, parseRules, validateRules, needsScores, swapLastRound, recheckRounds, roundViolationMarks, TAG_RE } from './algo.js';

const doc = typeof document !== 'undefined' ? document : null;
const KEY = 'rallyup-v5';
const BACKUP_KEY = 'rallyup-v5-damaged';
const MODES = {
  rotating: { name: 'Rotating partners', desc: 'Two players per side, new partners each round' },
  fixed: { name: 'Fixed sides', desc: 'One player or pair per side, same sides every round' },
};

function emptyState() {
  return { mode: null, courts: 2, players: [], paused: [], rules: '', rounds: [] };
}

export const clampCourts = (v, fallback = 2) => {
  const n = v === '' || v == null ? NaN : Number(v);
  return Math.min(10, Math.max(1, Math.round(Number.isFinite(n) ? n : fallback)));
};
const cleanName = s => String(s || '').trim().replace(/\s+/g, ' ');
const normName = s => cleanName(s).toLowerCase();
const entryText = p => [p.name, ...(p.tags || []).map(t => '#' + t)].join(' ');
export const playersText = players => players.map(entryText).join('\n');

export function parseEntryLine(line) {
  let s = cleanName(line);
  if (!s) return { error: 'Enter a name' };
  const tokens = s.split(' ');
  const rawTags = [];
  while (tokens.length && tokens[tokens.length - 1].startsWith('#')) rawTags.unshift(tokens.pop());
  const name = tokens.join(' ').trim();
  if (!name) return { error: 'Enter a name' };
  if (name.includes('#')) return { error: 'Tags must be trailing words starting with #' };
  const tags = [];
  for (const token of rawTags) {
    const body = token.slice(1);
    if (!TAG_RE.test(body)) return { error: `Invalid tag ${token}` };
    const tag = body.toLowerCase();
    if (!tags.includes(tag)) tags.push(tag);
  }
  return { name, tags };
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
    state.players.push({ id: 'p' + n, name: e.name, tags: e.tags });
  }
  return '';
}

export function parseState(raw) {
  const damagedState = () => ({ ...emptyState(), damaged: true });
  if (raw == null || raw === '') return emptyState();
  let saved;
  try { saved = JSON.parse(raw); } catch { return damagedState(); }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return damagedState();
  const s = emptyState();
  let damaged = false;
  if (Object.hasOwn(MODES, saved.mode)) s.mode = saved.mode;
  else if (saved.mode != null) damaged = true;
  s.courts = clampCourts(saved.courts);
  if (saved.rules != null && typeof saved.rules !== 'string') damaged = true;
  s.rules = typeof saved.rules === 'string' ? saved.rules : '';

  const seen = new Set(), seenIds = new Set();
  if (saved.players != null && !Array.isArray(saved.players)) damaged = true;
  const rawPlayers = Array.isArray(saved.players) ? saved.players : [];
  for (const p of rawPlayers) {
    if (!p || typeof p.id !== 'string' || !/^[\w-]+$/.test(p.id) || typeof p.name !== 'string') { damaged = true; continue; }
    if (seenIds.has(p.id)) { damaged = true; continue; }
    const name = cleanName(p.name);
    if (!name || name.includes('#') || seen.has(normName(name))) { damaged = true; continue; }
    const tags = [];
    if (Array.isArray(p.tags)) {
      for (const t of p.tags) {
        if (typeof t !== 'string' || !TAG_RE.test(t)) { damaged = true; continue; }
        const tag = t.toLowerCase();
        if (!tags.includes(tag)) tags.push(tag);
      }
    } else if (p.tags != null) damaged = true;
    seen.add(normName(name));
    seenIds.add(p.id);
    s.players.push({ id: p.id, name, tags });
  }
  const ids = new Set(s.players.map(p => p.id));
  if (saved.paused != null && !Array.isArray(saved.paused)) damaged = true;
  const paused = Array.isArray(saved.paused) ? saved.paused : [];
  const pausedIds = [...new Set(paused.filter(id => ids.has(id)))];
  if (pausedIds.length !== paused.length) damaged = true;
  s.paused = pausedIds;

  const sideSize = s.mode === 'fixed' ? 1 : 2;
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
  if (saved.rounds != null && !Array.isArray(saved.rounds)) damaged = true;
  const rawRounds = Array.isArray(saved.rounds) ? saved.rounds : [];
  s.rounds = rawRounds.filter(validRound).map(r => {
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
    let tags;
    if (r.tags != null) {
      if (typeof r.tags !== 'object' || Array.isArray(r.tags)) damaged = true;
      else {
        tags = {};
        for (const [id, list] of Object.entries(r.tags)) {
          if (!Array.isArray(list)) { damaged = true; continue; }
          if (!ids.has(id)) continue; // removed player: stale snapshot entry
          const clean = [];
          for (const t of list) {
            if (typeof t !== 'string' || !TAG_RE.test(t)) { damaged = true; continue; }
            const tag = t.toLowerCase();
            if (!clean.includes(tag)) clean.push(tag);
          }
          tags[id] = clean;
        }
      }
    }
    const out = { matches: r.matches.map(copyMatch), bench: [...r.bench], violations, charges };
    if (typeof r.rules === 'string') out.rules = r.rules;
    if (tags) out.tags = tags;
    return out;
  });
  if (s.rounds.length !== rawRounds.length) damaged = true;
  if (!s.mode) {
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

const ruleErrorHint = e => `Fix rules to continue — line ${e.line}: ${e.message}.`;

// The footer hint is an alert when rules block the next step or a round failed to generate.
const hintIsError = (s = state) => !!errorMsg || rulesInfo(s).errors.length > 0;

// What blocks the next step (rules first, then scores if needed, then players).
function blockReason(s) {
  const info = rulesInfo(s);
  if (info.errors.length) return ruleErrorHint(info.errors[0]);
  const last = s.rounds[s.rounds.length - 1];
  if (last && needsScores(s, info.parsed) && !last.matches.every(isMatchDone)) {
    const done = last.matches.filter(isMatchDone).length;
    return `Enter all scores (${done}/${last.matches.length}) to continue.`;
  }
  if (!canGenerate(s)) return minUnitsHint(s);
  return null;
}

export function footerState(s) {
  const hint = blockReason(s);
  return { label: s.rounds.length ? 'Generate next round' : 'Start tournament', disabled: !!hint, hint };
}

export function modeLabel(s) {
  return MODES[s?.mode]?.name || MODES.rotating.name;
}

let state = doc ? load() : emptyState();
const initialRulesError = rulesInfo().errors.length > 0;
const TAB_KEY = 'rallyup-v5-tab';
const savedTab = (() => { try { return doc ? localStorage.getItem(TAB_KEY) : null; } catch { return null; } })();
let activeTab = started() && savedTab === 'standings' ? 'standings' : 'play';
let setupOpen = !started() || initialRulesError;
let openRound = started() ? state.rounds.length - 1 : null;
const saveTab = () => { try { if (doc) localStorage.setItem(TAB_KEY, activeTab); } catch {} };
let editingId = null;
let pendingMode = 'rotating';
let selected = null; // { ri, slot } for a pending manual swap
let addError = '';
let errorMsg = '';
let rosterStatus = '';
let rosterStatusTimer;

// --- tournament screen ---
function participated(id) {
  return state.rounds.some(r => r.bench.includes(id) || r.matches.some(m => m.a.includes(id) || m.b.includes(id)));
}
const CHIP_ICONS = {
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg>',
  resume: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
  remove: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};
const SHARE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';
function chipHTML(p) {
  const paused = state.paused.includes(p.id);
  const editing = editingId === p.id;
  const canPause = participated(p.id);
  const label = canPause ? `${paused ? 'Resume' : 'Pause'} ${esc(p.name)}` : `Remove ${esc(p.name)}`;
  const tagsText = (p.tags || []).map(t => '#' + t).join(' ');
  const icon = canPause ? (paused ? CHIP_ICONS.resume : CHIP_ICONS.pause) : CHIP_ICONS.remove;
  const tags = tagsText ? `<span class="chip-tags">${p.tags.map(t => '#' + esc(t)).join(' ')}</span>` : '';
  return `<span class="chip-wrap${paused ? ' paused' : ''}${editing ? ' editing' : ''}">
    <button class="chip${paused ? ' paused' : ''}" data-action="edit-player" data-id="${esc(p.id)}" aria-label="Edit ${esc(p.name)}${tagsText ? ' ' + esc(tagsText) : ''}"><span><span class="chip-name">${esc(p.name)}</span>${tags}</span></button>
    <button class="chip-action" data-action="${canPause ? 'toggle-pause' : 'remove-player'}" data-id="${esc(p.id)}" aria-label="${label}" title="${label}">${icon}</button>
  </span>`;
}

function rulesMsgHTML() {
  const info = rulesInfo();
  return [
    ...info.errors.map(e => `<p class="hint error">${alertHTML('error', `Line ${e.line}: ${e.message}`)}</p>`),
    ...info.warnings.map(w => `<p class="hint warn">${alertHTML('warn', `Line ${w.line}: ${w.message}`)}</p>`),
  ].join('');
}

function rulesBadge(s = state) {
  const { parsed, errors, warnings } = rulesInfo(s);
  const text = [
    errors.length ? `${errors.length} rule error${plural(errors.length)}` : '',
    warnings.length ? `${warnings.length} rule warning${plural(warnings.length)}` : '',
  ].filter(Boolean).join(', ');
  return { count: parsed.rules.length, text, cls: errors.length ? 'error' : warnings.length ? 'warn' : '', hasErrors: errors.length > 0 };
}
const badgeClass = badge => 'rules-badge ' + badge.cls;

const RULE_PLACEHOLDERS = {
  rotating: 'hard: #club1 with #club1\nhard: #club2 with #club2\nhard: #club1 against #club2\nsoft 2: #f with #m\nbalance teams\nbalance matches',
  fixed: 'hard: #club1 against #club2\nbalance matches',
};

function setupHTML() {
  const editing = editingId ? state.players.find(p => p.id === editingId) : null;
  const fixed = state.mode === 'fixed';
  const label = fixed ? 'Side' : 'Player';
  const placeholder = fixed ? 'e.g. Alice & Bob #club1' : 'e.g. Alice #f';
  const rulesPlaceholder = RULE_PLACEHOLDERS[fixed ? 'fixed' : 'rotating'].replace(/\n/g, '&#10;');
  const badge = rulesBadge();
  const shareLabelText = shareText();
  return `
  ${started() ? '<p class="hint">Changes apply to future rounds.</p>' : ''}
  <div class="setup-section">
    <h3 class="section-title">Courts</h3>
    <input id="courts" type="number" min="1" max="10" inputmode="numeric" value="${state.courts}" aria-label="Courts">
  </div>
  <div class="setup-section">
    <div class="section-head">
      <h3 class="section-title">${fixed ? 'Sides' : 'Players'} <span class="section-count">(${state.players.length})</span></h3>
      ${state.players.length ? `<button type="button" class="ghost share-btn" data-action="export-players" aria-label="${esc(shareLabelText)} players">${SHARE_ICON}<span class="share-label">${esc(shareLabelText)}</span></button>` : ''}
      <span class="sr-only" id="roster-status" role="status" aria-live="polite"></span>
    </div>
    ${state.players.length ? `<div class="chips">${sortPlayers(state.players).map(chipHTML).join('')}</div>` : ''}
    <form class="add-row" id="add-player" autocomplete="off">
      <input id="player-input" value="${editing ? esc(entryText(editing)) : ''}" placeholder="${esc(placeholder)}" aria-label="${esc(editing ? 'Edit ' + unit(state) : label)}">
      <button type="submit">${editing ? 'Save' : 'Add'}</button>
      ${editing ? '<button type="button" class="ghost" data-action="cancel-edit">Cancel</button>' : ''}
    </form>
    <p class="hint error" id="add-error" role="alert">${addError ? alertHTML('error', addError) : ''}</p>
    <p class="hint">Add #tags after a name to group ${state.mode === 'fixed' ? 'sides' : 'players'} and use them in rules.${state.players.length ? ' Select a name to edit; its icon pauses, resumes or removes.' : ''}</p>
  </div>
  <div class="setup-section">
    <div class="section-head">
      <h3 class="section-title">Rules <span class="section-count" id="rules-count">(${badge.count})</span></h3>
      <span class="${badgeClass(badge)}" id="rules-sum">${badge.text}</span>
    </div>
    <textarea class="rules-textarea" id="rules" spellcheck="false" aria-label="Rules" aria-describedby="rules-msg"${badge.hasErrors ? ' aria-invalid="true"' : ''} placeholder="${rulesPlaceholder}">${esc(state.rules)}</textarea>
    <div class="rules-msg" id="rules-msg">${rulesMsgHTML()}</div>
    <p class="hint">One rule per line. Soft by default; <code>hard:</code> enforces, <code>soft N:</code> sets priority (higher first). Fairness and no-repeat are built in.</p>
  </div>
  <div class="setup-section setup-reset">
    <h3 class="section-title">Reset</h3>
    <div class="setup-actions">
      ${started() ? `<button type="button" class="ghost danger" data-action="clear-rounds">${RESTART_ICON}Clear rounds &amp; scores</button>` : ''}
      <button type="button" class="ghost danger" data-action="change-format">${EXIT_ICON}Start over (delete all)</button>
    </div>
  </div>`;
}

export const dirtySetup = (s = state) => !!(s.players.length || s.rules.trim() || s.courts !== 2 || s.rounds.length);

export const sortPlayers = list => [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));

export function setupSummary(s = state) {
  const badge = rulesBadge(s).text;
  return [modeLabel(s), badge].filter(Boolean).join(' · ');
}

export function playSummary(s) {
  const n = s.players.length;
  const paused = s.paused.length;
  return `${modeLabel(s)} · ${s.courts} court${plural(s.courts)} · ${n} ${unit(s)}${plural(n)}${paused ? ` · ${paused} paused` : ''}`;
}

function formatFormHTML() {
  const cards = Object.entries(MODES).map(([id, o]) => `
    <label class="mode-card">
      <input type="radio" name="mode" value="${id}"${pendingMode === id ? ' checked' : ''}>
      <strong>${o.name}</strong><span>${o.desc}</span>
    </label>`).join('');
  return `
  <form id="modes" class="modes">
    <fieldset class="block">
      <legend>Format</legend>
      <div class="mode-grid">${cards}</div>
    </fieldset>
  </form>`;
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

function slotId(ri, slot) {
  const round = state.rounds[ri];
  if (!round) return null;
  const s = parseSlot(slot);
  return s.bench !== undefined ? round.bench[s.bench] : round.matches[s.mi]?.[s.side]?.[s.idx];
}

function swapInstruction(ri) {
  if (!editableRound(ri) || swapGroups(state.rounds[ri]).length < 2) return '';
  if (selected && selected.ri === ri) {
    const id = slotId(ri, selected.slot);
    if (id) return `Now select who to swap with ${nameOf(id)}.`;
  }
  return `Select two ${unit(state)}s to swap.`;
}

const slotActionLabel = (can, on, name) => (can ? `${on ? 'Deselect' : 'Select'} ${name}` : name);

function slotHTML(ri, slot, id, sel, can, button) {
  const name = esc(nameOf(id));
  if (!button) return `<span class="slot">${name}</span>`;
  const on = can && sel === slot;
  return `<button class="slot${can ? ' editable' : ''}${on ? ' selected' : ''}" type="button" data-action="swap" data-round="${ri}" data-slot="${slot}"${can ? '' : ' disabled'} aria-pressed="${on}" aria-label="${slotActionLabel(can, on, name)}">${name}</button>`;
}

const sideWins = (m, side) => {
  if (!hasScore(m.sa) || !hasScore(m.sb)) return false;
  const sa = Number(m.sa), sb = Number(m.sb);
  return side === 'a' ? sa > sb : sb > sa;
};

const WARN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5V13"/><circle cx="12" cy="16.5" r="1.1" fill="currentColor" stroke="none"/></svg>';
const HARD_WARN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.4 3h11.2L21 6.4v11.2L17.6 21H6.4L3 17.6V6.4z"/><path d="M12 7.6V13"/><circle cx="12" cy="16.5" r="1.1" fill="currentColor" stroke="none"/></svg>';
const alertHTML = (cls, text) => `${cls === 'error' ? HARD_WARN_ICON : WARN_ICON}<span>${esc(text)}</span>`;

function flagHTML(rules) {
  if (!rules.length) return '';
  const hard = rules.some(r => r.hard);
  const text = rules.map(r => `${r.hard ? 'Hard' : 'Soft'}: ${r.label}`).join(' · ');
  return `<span class="rule-flag${hard ? ' hard' : ''}" role="img" aria-label="Rule violated: ${esc(text)}" title="${esc(text)}">${hard ? HARD_WARN_ICON : WARN_ICON}</span>`;
}

function matchHTML(m, mi, ri, marks = { match: [], a: [], b: [] }) {
  const sel = selected && selected.ri === ri ? selected.slot : null;
  const last = ri === state.rounds.length - 1;
  const team = (ids, side) => {
    const names = esc(ids.map(nameOf).join(' & '));
    const shown = ids.map((id, idx) => {
      const slot = `${mi}-${side}-${idx}`;
      return slotHTML(ri, slot, id, sel, canSwapSlot(ri, slot), last);
    }).join(' &amp; ');
    return `
    <div class="team${sideWins(m, side) ? ' winner' : ''}" data-side="${side}">
      <span class="names">${shown}<span class="winner-sr sr-only">${sideWins(m, side) ? ' winner' : ''}</span></span>
      ${flagHTML(marks[side])}
      <span class="win-mark" aria-hidden="true">✓</span>
      <input class="score" type="number" inputmode="numeric" min="0" step="1" data-r="${ri}" data-m="${mi}" data-side="${side}" value="${m['s' + side] ?? ''}" aria-label="Court ${mi + 1}, side ${side === 'a' ? 1 : 2}, score for ${names}">
    </div>`;
  };
  return `<div class="match" data-round="${ri}" data-match="${mi}"><div class="court">Court ${mi + 1}${flagHTML(marks.match)}</div>${team(m.a, 'a')}${team(m.b, 'b')}</div>`;
}

function roundSummary(ri) {
  const r = state.rounds[ri];
  const sum = list => list.reduce((n, v) => n + v.count, 0);
  const hard = sum((r.violations || []).filter(v => v.hard));
  const soft = sum((r.violations || []).filter(v => !v.hard));
  const done = r.matches.filter(isMatchDone).length;
  return `${done}/${r.matches.length} scored${hard ? ` · ${hard} hard violation${plural(hard)}` : ''}${soft ? ` · ${soft} soft violation${plural(soft)}` : ''}`;
}
function roundBodyHTML(ri) {
  const round = state.rounds[ri];
  const last = ri === state.rounds.length - 1;
  const sel = selected && selected.ri === ri ? selected.slot : null;
  const bench = round.bench.map((id, idx) => {
    const slot = `b-${idx}`;
    return slotHTML(ri, slot, id, sel, canSwapSlot(ri, slot), last);
  });
  const marks = roundViolationMarks(round, state);
  const swapText = last ? swapInstruction(ri) : '';
  const swapNote = last ? `<p class="hint swap-note" id="swap-note-${ri}"${swapText ? '' : ' hidden'}>${esc(swapText)}</p>` : '';
  return `
  <div class="matches">${round.matches.map((m, mi) => matchHTML(m, mi, ri, marks[mi])).join('')}</div>
  ${bench.length ? `<div class="bench"><span>Bench:</span>${bench.join('')}</div>` : ''}
  <div class="round-actions">${swapNote}<button class="icon-btn danger" data-action="delete-round" data-round="${ri}" aria-label="Delete round ${ri + 1}" title="Delete round">${TRASH_ICON}</button></div>`;
}

const fmtPct = p => Math.round(p * 1000) / 10 + '%';
const fmtDiff = d => d > 0 ? '+' + d : String(d);

function standingsBodyHTML() {
  const paused = new Set(state.paused);
  const anyScored = state.rounds.some(r => r.matches.some(isMatchDone));
  const rows = computeStandings(state.players, state.rounds)
    .map(r => {
      const scored = r.wins + r.losses + r.draws > 0;
      const tag = paused.has(r.id) ? ' <span class="paused-tag">paused</span>' : '';
      const doneCount = r.wins + r.losses + r.draws;
      const progress = !r.played ? 'no matches'
        : doneCount === r.played ? `${r.played} match${r.played === 1 ? '' : 'es'}`
        : `${doneCount}/${r.played} scored`;
      const record = doneCount ? `${r.wins}W-${r.losses}L-${r.draws}D · ${progress}` : progress;
      return `<li class="lb-row">
        <span class="lb-name"><span class="lb-rank">${r.rank}.</span> ${esc(r.name)}${tag}</span>
        <span class="lb-pct">${scored ? fmtPct(r.pct) : '–'}</span>
        <span class="lb-sub">${record}</span>
        <span class="lb-diff">${scored ? fmtDiff(r.diff) : ''}</span>
      </li>`;
    })
    .join('');
  return `
  <div class="standings-hints">
    ${anyScored ? '' : '<p class="hint">No scores yet. Enter scores on the Play tab.</p>'}
    <p class="hint">Ranked by win %, then point diff.</p>
  </div>
  <ul class="leaderboard">${rows}</ul>`;
}

const ICONS = {
  round: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
};
const COG_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const RESTART_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
const TRASH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>';
const EXIT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>';

function roundAccHTML(ri) {
  return `
  <details class="acc" data-round="${ri}" name="panels" ${openRound === ri ? 'open' : ''}>
    <summary class="acc-head">
      <span class="acc-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS.round}</svg></span>
      <span class="acc-title" role="heading" aria-level="2">Round ${ri + 1}</span>
      <span class="acc-sum" data-sum="round:${ri}">${roundSummary(ri)}</span>
    </summary>
    <div class="acc-body">${roundBodyHTML(ri)}</div>
  </details>`;
}

function footerBarHTML(inner) {
  return `<footer class="bar"><div class="inner">${inner}</div></footer>`;
}

function playFooterHTML() {
  const footer = footerState(state);
  const hint = errorMsg || footer.hint;
  const err = hintIsError();
  return footerBarHTML(`
    <p class="hint${err ? ' error' : ''}" id="next-hint" role="status" aria-live="polite">${hint ? (err ? alertHTML('error', hint) : esc(hint)) : ''}</p>
    <button class="primary" id="next" data-action="next" aria-describedby="next-hint" ${footer.disabled ? 'disabled' : ''}>${footer.label}</button>`);
}

function setupFooterHTML() {
  if (!state.mode) {
    return footerBarHTML('<button class="primary" type="submit" form="modes">Choose format</button>');
  }
  if (!started()) return playFooterHTML();
  return resumeFooterHTML();
}

// Broken rules keep you in Setup, where the offending lines are shown inline.
function resumeFooterHTML() {
  const err = rulesInfo().errors[0];
  return footerBarHTML(`
    <p class="hint${err ? ' error' : ''}" id="resume-hint" role="status" aria-live="polite">${err ? alertHTML('error', ruleErrorHint(err)) : ''}</p>
    <button class="primary" id="resume" data-action="resume-play" ${err ? 'disabled' : ''}>Resume play</button>`);
}

function playHTML() {
  const rounds = [];
  for (let ri = state.rounds.length - 1; ri >= 0; ri--) rounds.push(roundAccHTML(ri));
  const tabAttrs = tab => `role="tab" id="tab-${tab}" aria-controls="panel-${tab}" aria-selected="${activeTab === tab}" tabindex="${activeTab === tab ? 0 : -1}" data-action="tab" data-tab="${tab}"`;
  return `
  <header>
    <div class="title"><h1>RallyUp</h1><span class="sub">${esc(playSummary(state))}</span></div>
    ${cogButton()}
  </header>
  <div class="tabs" role="tablist" aria-label="Tournament views">
    <button type="button" class="tab" ${tabAttrs('play')}>Play</button>
    <button type="button" class="tab" ${tabAttrs('standings')}>Standings</button>
  </div>
  <section role="tabpanel" id="panel-play" aria-labelledby="tab-play"${activeTab === 'play' ? '' : ' hidden'}>
    <div class="accordions">${rounds.join('')}</div>
  </section>
  <section role="tabpanel" id="panel-standings" aria-labelledby="tab-standings"${activeTab === 'standings' ? '' : ' hidden'}>
    ${standingsBodyHTML()}
  </section>
  ${activeTab === 'play' ? playFooterHTML() : ''}`;
}

function cogButton() {
  return `<button type="button" class="icon-btn" data-action="open-setup" aria-label="Setup" title="Setup">${COG_ICON}</button>`;
}

function setupScreenHTML() {
  const title = `<h1 id="setup-heading" tabindex="-1">RallyUp</h1>`;
  if (!state.mode) {
    return `
    <header>
      <div class="title">${title}</div>
    </header>
    ${formatFormHTML()}
    ${setupFooterHTML()}`;
  }
  return `
  <header>
    <div class="title">${title}<span class="sub" data-sum="setup">${esc(setupSummary())}</span></div>
  </header>
  ${setupHTML()}
  ${setupFooterHTML()}`;
}

function screenHTML() {
  if (!state.mode || !started() || setupOpen) return setupScreenHTML();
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
}

function focusRound(ri) {
  document.querySelector(`details.acc[data-round="${ri}"] > summary`)?.focus();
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
    syncLive();
    return;
  }
  state.rounds.push(round);
  selected = null;
  activeTab = 'play';
  saveTab();
  setupOpen = false;
  openRound = state.rounds.length - 1;
  save();
  render();
  scrollToTop();
  focusRound(openRound);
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
    btn.setAttribute('aria-label', `${label} players`);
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
      await navigator.share({ title: 'RallyUp players', text });
      setRosterStatus('Shared');
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  const filename = 'rallyup-players.txt';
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

// Patch all live DOM in place after score/rules/courts edits (no re-render, so
// focused inputs keep focus and layout holds).
function syncLive(ri) {
  const banner = document.getElementById('banner');
  if (banner) banner.innerHTML = bannerHTML();
  const rulesEl = document.getElementById('rules');
  if (rulesEl) {
    const msg = document.getElementById('rules-msg');
    if (msg) msg.innerHTML = rulesMsgHTML();
    const badge = rulesBadge();
    const sum = document.getElementById('rules-sum');
    if (sum) { sum.textContent = badge.text; sum.className = badgeClass(badge); }
    const count = document.getElementById('rules-count');
    if (count) count.textContent = `(${badge.count})`;
    rulesEl.setAttribute('aria-invalid', String(badge.hasErrors));
  }
  const pSum = document.querySelector('[data-sum="setup"]');
  if (pSum) pSum.textContent = setupSummary();
  const btn = document.getElementById('next');
  if (btn) {
    const f = footerState(state);
    btn.disabled = f.disabled;
    btn.textContent = f.label;
    const hint = document.getElementById('next-hint');
    if (hint) {
      const text = errorMsg || f.hint || '';
      const err = hintIsError();
      hint.innerHTML = text ? (err ? alertHTML('error', text) : esc(text)) : '';
      hint.classList.toggle('error', err);
    }
  }
  const resume = document.getElementById('resume');
  if (resume) {
    const err = rulesInfo().errors[0];
    resume.disabled = !!err;
    const hint = document.getElementById('resume-hint');
    if (hint) {
      hint.innerHTML = err ? alertHTML('error', ruleErrorHint(err)) : '';
      hint.classList.toggle('error', !!err);
    }
  }
  if (ri === undefined) return;
  const round = state.rounds[ri];
  if (!round) return;
  const rSum = document.querySelector(`[data-sum="round:${ri}"]`);
  if (rSum) rSum.textContent = roundSummary(ri);
  if (selected && selected.ri === ri && !canSwapSlot(ri, selected.slot)) selected = null;
  const sel = selected && selected.ri === ri ? selected.slot : null;
  for (const slotEl of document.querySelectorAll(`.slot[data-round="${ri}"]`)) {
    const s = slotEl.dataset.slot;
    const c = canSwapSlot(ri, s);
    const on = c && sel === s;
    const name = slotEl.textContent;
    slotEl.disabled = !c;
    slotEl.classList.toggle('editable', c);
    slotEl.classList.toggle('selected', on);
    slotEl.setAttribute('aria-pressed', String(on));
    slotEl.setAttribute('aria-label', slotActionLabel(c, on, name));
  }
  const note = document.getElementById(`swap-note-${ri}`);
  if (note) {
    note.textContent = swapInstruction(ri);
    note.hidden = !note.textContent;
  }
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

function setTab(tab) {
  activeTab = tab === 'standings' ? 'standings' : 'play';
  saveTab();
  render();
  scrollToTop();
  document.getElementById('tab-' + activeTab)?.focus();
}

function resetToSetup(clearAll) {
  if (clearAll) {
    state = emptyState();
    pendingMode = 'rotating';
  } else {
    state.rounds = [];
    state.paused = [];
  }
  selected = null;
  setupOpen = true;
  activeTab = 'play';
  saveTab();
  openRound = null;
  editingId = null;
  addError = '';
  errorMsg = '';
  save();
  render();
  scrollToTop();
  focusSetupTop();
}

doc?.addEventListener('click', e => {
  const t = e.target.closest('[data-action]');
  if (!t) return;
  const { action } = t.dataset;
  if (action === 'next') nextRound();
  else if (action === 'tab') setTab(t.dataset.tab);
  else if (action === 'open-setup') {
    setupOpen = true;
    errorMsg = '';
    render();
    scrollToTop();
    focusSetupTop();
  } else if (action === 'resume-play') {
    setupOpen = false;
    errorMsg = '';
    render();
    scrollToTop();
    document.getElementById('tab-' + activeTab)?.focus();
  } else if (action === 'export-players') exportPlayers();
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
    openRound = started() ? Math.min(ri, state.rounds.length - 1) : null;
    save(); render();
    if (openRound !== null) focusRound(openRound);
  } else if (action === 'clear-rounds') {
    if (confirm('Clear all rounds and scores? Players, rules and courts stay.')) resetToSetup(false);
  } else if (action === 'change-format') {
    if (!dirtySetup() || confirm('Start over? Format, players, rules and all scores will be deleted.')) resetToSetup(true);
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
    setupOpen = true;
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
  e.preventDefault();
  const form = e.target;
  if (form.id === 'modes') {
    state.mode = pendingMode;
    setupOpen = true;
    errorMsg = '';
    save(); render();
    scrollToTop();
    focusSetupTop();
  } else if (form.id === 'add-player') {
    const parsed = parseEntryLine(form.querySelector('#player-input').value);
    if (parsed.error) { setAddError(parsed.error); return; }
    if (editingId) {
      const duplicate = state.players.some(p => p.id !== editingId && normName(p.name) === normName(parsed.name));
      if (duplicate) { setAddError(`A ${unit(state)} with that name already exists`); return; }
      const p = state.players.find(x => x.id === editingId);
      if (p) { p.name = parsed.name; p.tags = parsed.tags; }
      editingId = null;
    } else {
      const err = appendPlayers([parsed]);
      if (err) { setAddError(err); return; }
    }
    finishAdd();
  }
});

doc?.addEventListener('toggle', e => {
  const d = e.target;
  if (!d.isConnected || !d.matches) return;
  if (!d.matches('details.acc')) return;
  const ri = Number(d.dataset.round);
  if (d.open) openRound = ri;
  else if (openRound === ri) openRound = null;
}, true);

doc?.addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const t = e.target;
  if (!t?.getAttribute || t.getAttribute('role') !== 'tab') return;
  e.preventDefault();
  setTab(activeTab === 'play' ? 'standings' : 'play');
});

doc?.addEventListener('change', e => {
  const t = e.target;
  if (t.matches('input[type=radio]') && t.name === 'mode') {
    pendingMode = t.value;
  } else if (t.id === 'courts') {
    state.courts = clampCourts(t.value, 1);
    t.value = state.courts;
    errorMsg = '';
    save();
    syncLive();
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
    syncLive();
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
  syncLive(ri);
});

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
if (doc) render();
