import { generateRound, canGenerate, minActiveUnits, computeStandings, isMatchDone, hasScore, parseRules, validateRules, needsScores, swapLastRound } from './algo.js';

const doc = typeof document !== 'undefined' ? document : null;
const KEY = 'rallyup-v4';
const MODES = {
  rotating: { name: 'Rotating partners', desc: 'Two players per side, new partners each round' },
  fixed: { name: 'Fixed sides', desc: 'One player or pair per side, same sides every round' },
};
const TAG_RE = /^[\p{L}\p{N}_-]+$/u;

function emptyState() {
  return { mode: 'rotating', entered: false, courts: 2, players: [], paused: [], rules: '', rounds: [] };
}

const cleanName = s => String(s || '').trim().replace(/\s+/g, ' ');
const normName = s => cleanName(s).toLowerCase();
const entryText = p => [p.name, ...(p.tags || []).map(t => '#' + t)].join(' ');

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

export function parseState(raw) {
  try {
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return emptyState();
    const s = emptyState();
    if (Object.hasOwn(MODES, saved.mode)) s.mode = saved.mode;
    s.courts = Math.min(10, Math.max(1, Number(saved.courts) || 2));
    s.rules = typeof saved.rules === 'string' ? saved.rules : '';

    const seen = new Set(), seenIds = new Set();
    const rawPlayers = Array.isArray(saved.players) ? saved.players : [];
    for (const p of rawPlayers) {
      if (!p || typeof p.id !== 'string' || !/^[\w-]+$/.test(p.id) || typeof p.name !== 'string') continue;
      if (seenIds.has(p.id)) continue;
      const name = cleanName(p.name);
      if (!name || name.includes('#') || seen.has(normName(name))) continue;
      const tags = [];
      if (Array.isArray(p.tags)) {
        for (const t of p.tags) {
          if (typeof t !== 'string' || !TAG_RE.test(t)) continue;
          const tag = t.toLowerCase();
          if (!tags.includes(tag)) tags.push(tag);
        }
      }
      seen.add(normName(name));
      seenIds.add(p.id);
      s.players.push({ id: p.id, name, tags });
    }
    const ids = new Set(s.players.map(p => p.id));
    s.paused = Array.isArray(saved.paused) ? [...new Set(saved.paused.filter(id => ids.has(id)))] : [];

    const sideSize = s.mode === 'fixed' ? 1 : 2;
    const validScore = v => v === null || v === undefined || v === '' || hasScore(v);
    const copyMatch = m => {
      const out = { a: [...m.a], b: [...m.b] };
      if (hasScore(m.sa)) out.sa = Number(m.sa);
      if (hasScore(m.sb)) out.sb = Number(m.sb);
      return out;
    };
    const validMatch = m => m && Array.isArray(m.a) && Array.isArray(m.b) &&
      m.a.length === sideSize && m.b.length === sideSize &&
      [...m.a, ...m.b].every(id => ids.has(id)) && validScore(m.sa) && validScore(m.sb);
    const validRound = r => r && Array.isArray(r.matches) && Array.isArray(r.bench) &&
      r.matches.every(validMatch) && r.bench.every(id => ids.has(id));
    s.rounds = Array.isArray(saved.rounds) ? saved.rounds.filter(validRound).map(r => {
      const charges = {};
      if (r.charges && typeof r.charges === 'object') {
        for (const [id, n] of Object.entries(r.charges)) {
          if (ids.has(id) && Number.isInteger(n) && n > 0) charges[id] = n;
        }
      }
      const violations = Array.isArray(r.violations)
        ? r.violations.filter(v => v && typeof v.rule === 'string' && Number.isInteger(v.count) && v.count > 0)
          .map(v => (v.hard ? { rule: v.rule, count: v.count, hard: true } : { rule: v.rule, count: v.count }))
        : [];
      const out = { matches: r.matches.map(copyMatch), bench: [...r.bench], violations, charges };
      if (typeof r.rules === 'string') out.rules = r.rules;
      return out;
    }) : [];
    s.paused = s.paused.filter(id => s.rounds.some(r => r.bench.includes(id) || r.matches.some(m => m.a.includes(id) || m.b.includes(id))));
    s.entered = !!saved.entered || s.rounds.length > 0;
    return s;
  } catch {
    return emptyState();
  }
}
function load() { return parseState(localStorage.getItem(KEY)); }
function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ESC[c]);
}
let nameMap = new Map();
const nameOf = id => nameMap.get(id) ?? '?';
const started = () => state.rounds.length > 0;
const unit = s => (s.mode === 'fixed' ? 'side' : 'player');
const plural = n => (n === 1 ? '' : 's');

function rulesInfo(s = state) {
  const parsed = parseRules(s.rules || '');
  const validation = validateRules(s, parsed);
  return { parsed, errors: validation.errors, warnings: validation.warnings };
}

const minUnitsHint = s => {
  const need = minActiveUnits(s);
  return `Need at least ${need} ${unit(s)}${plural(need)} (not paused)`;
};

// What blocks the next step (rules first, then scores if needed, then players).
function blockReason(s) {
  const info = rulesInfo(s);
  if (info.errors.length) return 'Fix rules to continue';
  const last = s.rounds[s.rounds.length - 1];
  if (last && needsScores(s, info.parsed) && !last.matches.every(isMatchDone)) {
    const done = last.matches.filter(isMatchDone).length;
    return `Enter all scores (${done}/${last.matches.length}) to continue`;
  }
  if (!canGenerate(s)) return minUnitsHint(s);
  return null;
}

export function footerState(s) {
  const hint = blockReason(s);
  const last = s.rounds[s.rounds.length - 1];
  const unscored = last ? last.matches.filter(m => !isMatchDone(m)).length : 0;
  const notice = unscored ? `Round ${s.rounds.length} has ${unscored} unscored match${unscored === 1 ? '' : 'es'}` : null;
  return { label: s.rounds.length ? 'Generate next round' : 'Start tournament', disabled: !!hint, hint: hint || notice };
}

export function modeLabel(s) {
  return MODES[s?.mode]?.name || MODES.rotating.name;
}

let state = doc ? load() : emptyState();
const initialRulesError = rulesInfo().errors.length > 0;
let setupOpen = initialRulesError || !started();
let openPanel = initialRulesError ? null : started() ? 'round:' + (state.rounds.length - 1) : null;
let rulesOpen = initialRulesError || !!state.rules.trim();
let editingId = null;
let selected = null; // { ri, slot } for a pending manual swap
let swapMsg = '';
let addError = '';
let errorMsg = '';

// --- mode screen ---
function modeHTML() {
  const cards = Object.entries(MODES).map(([id, o]) => `
    <label class="mode-card">
      <input type="radio" name="mode" value="${id}" ${state.mode === id ? 'checked' : ''}>
      <strong>${o.name}</strong><span>${o.desc}</span>
    </label>`).join('');
  return `
  <header><h1>RallyUp</h1></header>
  <form id="modes" class="modes">
    <fieldset class="block">
      <legend>Format</legend>
      <div class="mode-grid">${cards}</div>
    </fieldset>
    ${state.players.length || state.rules.trim() ? '<p class="note">You can change format until the first round starts. Switching keeps players and rules; rules that no longer fit will show an error.</p>' : ''}
  </form>
  <footer class="bar"><div class="inner">
    <button class="primary" type="submit" form="modes">Continue</button>
  </div></footer>`;
}

// --- tournament screen ---
function participated(id) {
  return state.rounds.some(r => r.bench.includes(id) || r.matches.some(m => m.a.includes(id) || m.b.includes(id)));
}
const CHIP_ICONS = {
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg>',
  resume: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
  remove: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};
function chipHTML(p) {
  const paused = state.paused.includes(p.id);
  const editing = editingId === p.id;
  const canPause = participated(p.id) || paused;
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
    ...info.errors.map(e => `<p class="error">Line ${e.line}: ${esc(e.message)}</p>`),
    ...info.warnings.map(w => `<p class="warn">Line ${w.line}: ${esc(w.message)}</p>`),
  ].join('');
}

function rulesBadge() {
  const { errors, warnings } = rulesInfo();
  const text = [
    errors.length ? `${errors.length} error${plural(errors.length)}` : '',
    warnings.length ? `${warnings.length} warning${plural(warnings.length)}` : '',
  ].filter(Boolean).join(', ');
  return { text, cls: errors.length ? 'error' : warnings.length ? 'warn' : '', hasErrors: errors.length > 0 };
}

let rulesLiveLast = '';
function rulesLiveText() {
  const { errors, warnings } = rulesInfo();
  return [
    errors.length ? `${errors.length} rule error${plural(errors.length)}` : '',
    warnings.length ? `${warnings.length} rule warning${plural(warnings.length)}` : '',
  ].filter(Boolean).join(', ');
}
function announceRules() {
  const live = document.getElementById('rules-live');
  if (!live) return;
  const text = rulesLiveText();
  if (!text && !rulesLiveLast) return;
  if (text === rulesLiveLast) return;
  rulesLiveLast = text;
  live.textContent = text || 'No rule errors';
}

const RULE_PLACEHOLDERS = {
  rotating: 'hard: #m with #f\nsoft 2: #club1 against #club2\nnot repeat partner\nbalance teams',
  fixed: 'hard: #club1 against #club2\n#club1 not against #club1\nnot repeat opponent\nbalance matches',
};

function setupHTML() {
  const editing = editingId ? state.players.find(p => p.id === editingId) : null;
  const fixed = state.mode === 'fixed';
  const label = fixed ? 'Side' : 'Player';
  const placeholder = fixed ? 'e.g. Alice & Bob #club1' : 'e.g. Alice #f';
  const rulesPlaceholder = RULE_PLACEHOLDERS[fixed ? 'fixed' : 'rotating'].replace(/\n/g, '&#10;');
  const badge = rulesBadge();
  const resetActions = [];
  if (state.rounds.length) resetActions.push('<button type="button" class="ghost danger" data-action="clear-rounds">Clear rounds</button>');
  if (started() || state.players.length || state.rules.trim()) resetActions.push('<button type="button" class="ghost danger" data-action="new-tournament">New tournament</button>');
  const { errors } = rulesInfo();
  return `
  ${started() ? '<p class="note">Changes apply to future rounds.</p>' : ''}
  <div class="roster">
    ${state.players.length ? `<div class="chips">${state.players.map(chipHTML).join('')}</div>` : ''}
    <form class="add-row" id="add-player" autocomplete="off">
      <input id="player-input" value="${editing ? esc(entryText(editing)) : ''}" placeholder="${esc(placeholder)}" aria-label="${esc(editing ? 'Edit ' + unit(state) : label)}">
      <button type="submit">${editing ? 'Save' : 'Add'}</button>
      ${editing ? '<button type="button" class="ghost" data-action="cancel-edit">Cancel</button>' : ''}
    </form>
    <p class="error" id="add-error" role="alert">${esc(addError)}</p>
    ${state.players.length ? `<p class="note">Select a name to edit; its icon pauses, resumes or removes.</p>` : ''}
  </div>
  <label>Courts <input id="courts" type="number" min="1" max="10" inputmode="numeric" value="${state.courts}"></label>
  <details class="rules-box" ${rulesOpen ? 'open' : ''}>
    <summary>Rules (optional)<span class="rules-badge ${badge.cls}" id="rules-sum">${badge.text}</span></summary>
    <textarea id="rules" rows="5" spellcheck="false" aria-label="Rules" aria-describedby="rules-msg"${errors.length ? ' aria-invalid="true"' : ''} placeholder="${rulesPlaceholder}">${esc(state.rules)}</textarea>
    <div class="rules-msg" id="rules-msg">${rulesMsgHTML()}</div>
    <p class="sr-only" id="rules-live" aria-live="polite"></p>
    <p class="note">One rule per line. Soft by default; <code>hard:</code> enforces, <code>soft N:</code> sets priority (higher first). Fairness and no-repeat are built in.</p>
  </details>
  ${resetActions.length ? `<div class="setup-actions">${resetActions.join('<span class="sep" aria-hidden="true"></span>')}</div>` : ''}`;
}

function setupSummary() {
  const n = state.players.length;
  const paused = state.paused.length;
  const { errors, warnings } = rulesInfo();
  const rules = errors.length ? ` · ${errors.length} rule error${plural(errors.length)}`
    : warnings.length ? ` · ${warnings.length} rule warning${plural(warnings.length)}` : '';
  return `${state.courts} court${plural(state.courts)} · ${n} ${unit(state)}${plural(n)}${paused ? ` · ${paused} paused` : ''}${rules}`;
}

function editableRound(ri) {
  return ri === state.rounds.length - 1 && state.rounds[ri].matches.some(m => !hasScore(m.sa) || !hasScore(m.sb));
}

function slotId(ri, slot) {
  const round = state.rounds[ri];
  if (!round) return null;
  const [a, b, c] = slot.split('-');
  return a === 'b' ? round.bench[Number(b)] : round.matches[Number(a)]?.[b]?.[Number(c)];
}

function swapInstruction(ri) {
  if (!editableRound(ri)) return '';
  if (swapMsg) return swapMsg;
  if (selected && selected.ri === ri) {
    const id = slotId(ri, selected.slot);
    if (id) return `Now select who to swap with ${nameOf(id)}.`;
  }
  return `Select two ${unit(state)}s to swap.`;
}

function slotHTML(ri, slot, id, sel, can, button) {
  const name = esc(nameOf(id));
  if (!button) return `<span class="slot">${name}</span>`;
  const on = can && sel === slot;
  const label = can ? `${on ? 'Deselect' : 'Select'} ${name}` : name;
  return `<button class="slot${can ? ' editable' : ''}${on ? ' selected' : ''}" type="button" data-action="swap" data-round="${ri}" data-slot="${slot}"${can ? '' : ' disabled'} aria-pressed="${on}" aria-label="${label}">${name}</button>`;
}

function matchHTML(m, mi, ri) {
  const sel = selected && selected.ri === ri ? selected.slot : null;
  const last = ri === state.rounds.length - 1;
  const showCourt = state.rounds[ri].matches.length > 1;
  const both = hasScore(m.sa) && hasScore(m.sb);
  const win = side => both && (side === 'a' ? m.sa > m.sb : m.sb > m.sa);
  const team = (ids, side) => {
    const editable = editableRound(ri) && !hasScore(m['s' + side]);
    const names = esc(ids.map(nameOf).join(' & '));
    const shown = ids.map((id, idx) => slotHTML(ri, `${mi}-${side}-${idx}`, id, sel, editable, last)).join(' &amp; ');
    return `
    <div class="team${win(side) ? ' winner' : ''}" data-side="${side}">
      <span class="names">${shown}<span class="win-mark" aria-hidden="true"> ✓</span><span class="winner-sr sr-only">${win(side) ? ' winner' : ''}</span></span>
      <input class="score" type="number" inputmode="numeric" min="0" step="1" data-r="${ri}" data-m="${mi}" data-side="${side}" value="${m['s' + side] ?? ''}" aria-label="Court ${mi + 1}, side ${side === 'a' ? 1 : 2}, score for ${names}">
    </div>`;
  };
  return `<div class="match" data-round="${ri}" data-match="${mi}">${showCourt ? `<div class="court">Court ${mi + 1}</div>` : ''}${team(m.a, 'a')}${team(m.b, 'b')}</div>`;
}

function roundSummary(ri) {
  const r = state.rounds[ri];
  const hard = (r.violations || []).filter(v => v.hard).length;
  const soft = (r.violations || []).length - hard;
  const done = r.matches.filter(isMatchDone).length;
  return `${done}/${r.matches.length} scored${hard ? ` · ${hard} hard violation${plural(hard)}` : ''}${soft ? ` · ${soft} soft violation${plural(soft)}` : ''}`;
}
function roundBodyHTML(ri) {
  const round = state.rounds[ri];
  const editable = editableRound(ri);
  const last = ri === state.rounds.length - 1;
  const sel = selected && selected.ri === ri ? selected.slot : null;
  const bench = round.bench.map((id, idx) => slotHTML(ri, `b-${idx}`, id, sel, editable, last));
  const hard = (round.violations || []).filter(v => v.hard);
  const soft = (round.violations || []).filter(v => !v.hard);
  const fmt = list => list.map(v => `${esc(v.rule)} (${v.count} violation${plural(v.count)})`).join(', ');
  const violations = [
    hard.length ? `<p class="error">Hard rules violated: ${fmt(hard)}</p>` : '',
    soft.length ? `<p class="warn">Soft rules violated: ${fmt(soft)}</p>` : '',
  ].join('');
  const swapText = last ? swapInstruction(ri) : '';
  const swapNote = last ? `<p class="note swap-note" id="swap-note-${ri}"${swapText ? '' : ' hidden'}>${esc(swapText)}</p>` : '';
  return `
  ${swapNote}
  <div class="matches">${round.matches.map((m, mi) => matchHTML(m, mi, ri)).join('')}</div>
  ${violations}
  ${bench.length ? `<div class="bench"><span>Bench:</span>${bench.join('')}</div>` : ''}
  <div class="round-actions"><button class="ghost danger" data-action="delete-round" data-round="${ri}">Delete round</button></div>`;
}

const fmtPct = p => Math.round(p * 1000) / 10 + '%';
const fmtDiff = d => d > 0 ? '+' + d : String(d);

function standingsTableHTML(list) {
  const paused = new Set(state.paused);
  const rows = computeStandings(list, state.rounds)
    .map(r => {
      const scored = r.wins + r.losses + r.draws > 0;
      const tag = paused.has(r.id) ? ' <span class="paused-tag">paused</span>' : '';
      return `<tr><td>${r.rank}. ${esc(r.name)}${tag}</td><td>${r.played}</td><td>${scored ? `${r.wins}-${r.losses}-${r.draws}` : '–'}</td><td>${scored ? fmtDiff(r.diff) : '–'}</td><td class="pct">${scored ? fmtPct(r.pct) : '–'}</td></tr>`;
    })
    .join('');
  return `
  <table>
    <thead><tr><th>${state.mode === 'fixed' ? 'Side' : 'Player'}</th><th><abbr title="Games played">GP</abbr></th><th><abbr title="Wins-Losses-Draws">W-L-D</abbr></th><th><abbr title="Point difference">+/−</abbr></th><th class="pct">Win%</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function standingsBodyHTML() {
  return '<p class="note">GP = games scheduled · W-L-D and Win% count scored games only · ranked by Win%, then +/−.</p>' + standingsTableHTML(state.players);
}

function topSummary(list) {
  const groups = [];
  for (const r of computeStandings(list, state.rounds)) {
    if (r.rank > 3) break;
    const last = groups[groups.length - 1];
    if (last && last.rank === r.rank) last.names.push(r.name);
    else groups.push({ rank: r.rank, names: [r.name] });
  }
  return groups.length ? 'Top: ' + groups.map(g => `${g.rank}. ${g.names.join(' / ')}`).join(' · ') : '';
}
function standingsSummary() {
  return state.rounds.some(r => r.matches.some(isMatchDone)) ? topSummary(state.players) : 'No scores yet';
}

const ICONS = {
  setup: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  standings: '<path d="M3 21h18M6 21v-7M12 21V6M18 21v-11"/>',
  round: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
};

function accHTML(panel, title, summary, body) {
  const open = openPanel === panel;
  const icon = panel.startsWith('round:') ? ICONS.round : ICONS[panel];
  return `
  <details class="acc" data-acc="${panel}" name="panels" ${open ? 'open' : ''}>
    <summary class="acc-head">
      <span class="acc-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</svg></span>
      <span class="acc-title" role="heading" aria-level="2">${title}</span>
      <span class="acc-sum" data-sum="${panel}">${summary}</span>
    </summary>
    <div class="acc-body">${body}</div>
  </details>`;
}

function tournamentHTML() {
  const footer = footerState(state);
  const hint = errorMsg || footer.hint;
  const setup = (setupOpen || !started()) ? `
  <section class="setup-panel" aria-label="Setup">
    <div class="setup-head">
      <span class="acc-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS.setup}</svg></span>
      <span class="acc-title" role="heading" aria-level="2">Setup</span>
      <span class="acc-sum" data-sum="setup">${esc(setupSummary())}</span>
    </div>
    <div class="acc-body">${setupHTML()}</div>
  </section>` : '';
  const panels = [];
  if (started()) {
    panels.push(accHTML('standings', 'Standings', esc(standingsSummary()), standingsBodyHTML()));
    for (let ri = state.rounds.length - 1; ri >= 0; ri--) {
      panels.push(accHTML('round:' + ri, `Round ${ri + 1}`, roundSummary(ri), roundBodyHTML(ri)));
    }
  }
  const rulesError = rulesInfo().errors.length > 0;
  const setupBtn = started() ? `<button type="button" class="icon-btn ghost${rulesError ? ' danger' : ''}" data-action="toggle-setup" aria-label="Setup" title="Setup" aria-expanded="${setupOpen}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS.setup}</svg></button>` : '';
  return `
  <header>
    <div class="title"><h1>RallyUp</h1><span class="sub">${esc(modeLabel(state))}</span></div>
    <div class="head-actions">
      ${setupBtn}
      ${started() ? '' : '<button type="button" class="ghost" data-action="change-format">Change format</button>'}
    </div>
  </header>
  ${setup}
  ${panels.length ? `<div class="accordions">${panels.join('')}</div>` : ''}
  <footer class="bar"><div class="inner">
    <p class="hint${errorMsg ? ' error' : ''}" id="next-hint" role="status" aria-live="polite">${hint ? esc(hint) : ''}</p>
    <button class="primary" id="next" data-action="next" aria-describedby="next-hint" ${footer.disabled ? 'disabled' : ''}>${footer.label}</button>
  </div></footer>`;
}

function fitFooter() {
  const bar = document.querySelector('footer.bar');
  const app = document.getElementById('app');
  if (bar && app) app.style.paddingBottom = `${bar.offsetHeight + 14}px`;
}

function render() {
  nameMap = new Map(state.players.map(p => [p.id, p.name]));
  document.getElementById('app').innerHTML = !state.entered ? modeHTML() : tournamentHTML();
  fitFooter();
}

function focusPanel(panel) {
  document.querySelector(`.acc[data-acc="${panel}"] > summary`)?.focus();
}
function focusMode() {
  document.querySelector('.mode-card input:checked')?.focus();
}
function focusSlot(ri, slot) {
  document.querySelector(`.slot[data-round="${ri}"][data-slot="${slot}"]`)?.focus();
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
      ? `No round satisfies hard rules: ${hard.map(r => r.label).join('; ')}`
      : minUnitsHint(state);
    refreshFooter();
    return;
  }
  state.rounds.push(round);
  selected = null;
  swapMsg = '';
  setupOpen = false;
  openPanel = 'round:' + (state.rounds.length - 1);
  save();
  render();
  focusPanel(openPanel);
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
  if (el) el.textContent = msg;
}

function refreshFooter() {
  const btn = document.getElementById('next');
  if (!btn) return;
  const f = footerState(state);
  btn.disabled = f.disabled;
  btn.textContent = f.label;
  const hint = document.getElementById('next-hint');
  if (hint) {
    hint.textContent = errorMsg || f.hint || '';
    hint.classList.toggle('error', !!errorMsg);
  }
  fitFooter();
}

// Update swap affordances in place (no re-render, so score inputs keep focus and layout holds).
function refreshSlots(ri) {
  const round = state.rounds[ri];
  if (!round) return;
  swapMsg = '';
  const editable = editableRound(ri);
  const can = s => {
    if (!editable) return false;
    if (s.startsWith('b-')) return true;
    const [mi, side] = s.split('-');
    return !hasScore(round.matches[Number(mi)]['s' + side]);
  };
  if (selected && selected.ri === ri && !can(selected.slot)) selected = null;
  const sel = selected && selected.ri === ri ? selected.slot : null;
  for (const btn of document.querySelectorAll(`.slot[data-round="${ri}"]`)) {
    const s = btn.dataset.slot;
    const c = can(s);
    const on = c && sel === s;
    const name = btn.textContent;
    btn.disabled = !c;
    btn.classList.toggle('editable', c);
    btn.classList.toggle('selected', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', c ? `${on ? 'Deselect' : 'Select'} ${name}` : name);
  }
  const note = document.getElementById(`swap-note-${ri}`);
  if (note) {
    note.textContent = swapInstruction(ri);
    note.hidden = !note.textContent;
  }
}

function refreshWinners(ri) {
  const round = state.rounds[ri];
  if (!round) return;
  for (const el of document.querySelectorAll(`.match[data-round="${ri}"]`)) {
    const m = round.matches[Number(el.dataset.match)];
    if (!m) continue;
    const both = hasScore(m.sa) && hasScore(m.sb);
    for (const side of ['a', 'b']) {
      const other = side === 'a' ? 'b' : 'a';
      const win = both && Number(m['s' + side]) > Number(m['s' + other]);
      const teamEl = el.querySelector(`.team[data-side="${side}"]`);
      teamEl?.classList.toggle('winner', win);
      const sr = teamEl?.querySelector('.winner-sr');
      if (sr) sr.textContent = win ? ' winner' : '';
    }
  }
}

// Refresh the pieces that change while typing scores or rules.
function refreshDerived(ri) {
  const pSum = document.querySelector('[data-sum="setup"]');
  if (pSum) pSum.textContent = setupSummary();
  const sAcc = document.querySelector('[data-acc="standings"]');
  if (sAcc) {
    const sSum = sAcc.querySelector('.acc-sum');
    if (sSum) sSum.textContent = standingsSummary();
    if (sAcc.open) sAcc.querySelector('.acc-body').innerHTML = standingsBodyHTML();
  }
  if (ri !== undefined) {
    const rSum = document.querySelector(`[data-sum="round:${ri}"]`);
    if (rSum) rSum.textContent = roundSummary(ri);
  }
  refreshFooter();
}

doc?.addEventListener('click', e => {
  const t = e.target.closest('[data-action]');
  if (!t) return;
  const { action } = t.dataset;
  if (action === 'next') nextRound();
  else if (action === 'swap') {
    const ri = Number(t.dataset.round);
    const key = t.dataset.slot;
    const parseSlot = k => {
      const [a, b, c] = k.split('-');
      return a === 'b' ? { bench: Number(b) } : { mi: Number(a), side: b, idx: Number(c) };
    };
    if (selected && selected.ri === ri && selected.slot !== key) {
      if (swapLastRound(state, parseSlot(selected.slot), parseSlot(key))) {
        selected = null;
        swapMsg = '';
        save(); render();
        focusSlot(ri, key);
        return;
      }
      swapMsg = 'Pick one from a team and one from another team or the bench.';
      render();
      focusSlot(ri, selected.slot);
      return;
    }
    swapMsg = '';
    selected = selected && selected.ri === ri && selected.slot === key ? null : { ri, slot: key };
    render();
    focusSlot(ri, key);
  } else if (action === 'delete-round') {
    const ri = Number(t.dataset.round);
    const round = state.rounds[ri];
    if (!round) return;
    const scored = round.matches.some(isMatchDone);
    const later = ri < state.rounds.length - 1;
    if (!confirm(`Delete round ${ri + 1}${scored ? ' and its scores' : ''}?${later ? ' Later rounds and standings will be affected.' : ''}`)) return;
    state.rounds.splice(ri, 1);
    state.paused = state.paused.filter(participated);
    selected = null;
    swapMsg = '';
    errorMsg = '';
    openPanel = started() ? 'round:' + Math.min(ri, state.rounds.length - 1) : null;
    save(); render();
    if (openPanel) focusPanel(openPanel);
    else focusEntry();
  } else if (action === 'clear-rounds') {
    if (confirm('Clear rounds? Players and rules stay; rounds, scores and pauses are cleared.')) {
      state.rounds = [];
      state.paused = [];
      selected = null;
      swapMsg = '';
      setupOpen = true;
      openPanel = null;
      editingId = null;
      errorMsg = '';
      save(); render();
      focusEntry();
    }
  } else if (action === 'new-tournament') {
    const dirty = state.rounds.length || state.players.length || state.rules.trim();
    if (!dirty || confirm('Start a new tournament? Players, rules and scores will be deleted.')) {
      state = emptyState();
      selected = null;
      swapMsg = '';
      setupOpen = true;
      openPanel = null;
      rulesOpen = false;
      rulesLiveLast = '';
      editingId = null;
      addError = '';
      errorMsg = '';
      save(); render();
      focusMode();
    }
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
    focusEntry();
  } else if (action === 'toggle-pause') {
    const id = t.dataset.id;
    state.paused = state.paused.includes(id) ? state.paused.filter(x => x !== id) : [...state.paused, id];
    editingId = null;
    addError = '';
    errorMsg = '';
    save(); render();
    document.querySelector(`[data-action="toggle-pause"][data-id="${id}"]`)?.focus();
  } else if (action === 'toggle-setup') {
    setupOpen = !setupOpen;
    openPanel = setupOpen ? null : started() ? 'round:' + (state.rounds.length - 1) : null;
    render();
    document.querySelector('[data-action="toggle-setup"]')?.focus();
  } else if (action === 'change-format') {
    if (started()) return;
    state.entered = false;
    editingId = null;
    addError = '';
    errorMsg = '';
    save(); render();
    focusMode();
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

doc?.addEventListener('submit', e => {
  e.preventDefault();
  const form = e.target;
  if (form.id === 'modes') {
    state.entered = true;
    setupOpen = true;
    openPanel = null;
    save(); render();
    focusEntry();
  } else if (form.id === 'add-player') {
    const parsed = parseEntryLine(form.querySelector('#player-input').value);
    if (parsed.error) { setAddError(parsed.error); return; }
    const duplicate = state.players.some(p => p.id !== editingId && normName(p.name) === normName(parsed.name));
    if (duplicate) { setAddError(`A ${unit(state)} with that name already exists`); return; }
    if (editingId) {
      const p = state.players.find(x => x.id === editingId);
      if (p) { p.name = parsed.name; p.tags = parsed.tags; }
      editingId = null;
    } else {
      let n = state.players.length + 1;
      let id = 'p' + n;
      while (state.players.some(p => p.id === id)) id = 'p' + (++n);
      state.players.push({ id, name: parsed.name, tags: parsed.tags });
    }
    addError = '';
    errorMsg = '';
    save(); render();
    focusEntry();
  }
});

doc?.addEventListener('toggle', e => {
  const d = e.target;
  if (!d.isConnected || !d.matches) return;
  if (d.matches('.rules-box')) {
    rulesOpen = d.open;
    return;
  }
  if (!d.matches('details.acc')) return;
  if (d.open) {
    openPanel = d.dataset.acc;
    if (openPanel === 'standings') refreshDerived();
  } else if (openPanel === d.dataset.acc) openPanel = null;
}, true);

doc?.addEventListener('change', e => {
  const t = e.target;
  if (t.matches('input[type=radio]') && t.name === 'mode') {
    state.mode = t.value;
    save();
  } else if (t.id === 'courts') {
    state.courts = Math.min(10, Math.max(1, Number(t.value) || 1));
    t.value = state.courts;
    errorMsg = '';
    save();
    refreshDerived();
  } else if (t.matches?.('input.score')) {
    const m = state.rounds[Number(t.dataset.r)]?.matches[Number(t.dataset.m)];
    if (m) t.value = m['s' + t.dataset.side] ?? '';
  } else if (t.id === 'rules') {
    announceRules();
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
    save();
    const msg = document.getElementById('rules-msg');
    if (msg) msg.innerHTML = rulesMsgHTML();
    const badge = rulesBadge();
    const sum = document.getElementById('rules-sum');
    if (sum) { sum.textContent = badge.text; sum.className = 'rules-badge ' + badge.cls; }
    t.setAttribute('aria-invalid', String(badge.hasErrors));
    errorMsg = '';
    refreshDerived();
    return;
  }
  if (!t.matches || !t.matches('input.score')) return;
  const ri = Number(t.dataset.r);
  const m = state.rounds[ri].matches[Number(t.dataset.m)];
  m['s' + t.dataset.side] = t.value === '' ? null : Math.max(0, Math.round(Number(t.value) || 0));
  errorMsg = '';
  save();
  refreshWinners(ri);
  refreshSlots(ri);
  refreshDerived(ri);
});

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
if (doc) {
  render();
  window.addEventListener('resize', fitFooter);
}
