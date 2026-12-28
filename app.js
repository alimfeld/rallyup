import { generateRound, canGenerate, computeStandings, isMatchDone } from './algo.js';

const KEY = 'rallyup-v2';
const FORMATS = {
  americano: { name: 'Americano', desc: 'Avoids repeats' },
  mexicano: { name: 'Mexicano', desc: 'Ranked pairings', needsScores: true },
  swiss: { name: 'Swiss', desc: 'Level matchups', needsScores: true },
};
const TEAMS = {
  doubles: { name: 'Doubles', desc: 'Rotating partners' },
  fixed: { name: 'Fixed', desc: 'Singles or fixed pairs' },
};
const COMPOSITIONS = {
  open: { name: 'Open', desc: 'No split' },
  mixed: { name: 'Mixed', desc: 'One from each group' },
  versus: { name: 'Versus', desc: 'Groups play each other' },
};

function emptyState() {
  return { format: 'americano', type: 'doubles', composition: 'open', entered: false, courts: 2, groupNames: ['Group A', 'Group B'], players: [], paused: [], rounds: [] };
}
function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (!saved || typeof saved !== 'object') return emptyState();
    const s = { ...emptyState(), ...saved };
    const validMatch = m => m && Array.isArray(m.a) && Array.isArray(m.b);
    if (!Array.isArray(s.players) || !Array.isArray(s.paused) || !Array.isArray(s.rounds) ||
        !Array.isArray(s.groupNames) ||
        s.players.some(p => !p || typeof p.id !== 'string') ||
        s.rounds.some(r => !r || !Array.isArray(r.matches) || !Array.isArray(r.bench) || !r.matches.every(validMatch)))
      return emptyState();
    if (!FORMATS[s.format]) s.format = 'americano';
    if (!TEAMS[s.type]) s.type = 'doubles';
    if (!COMPOSITIONS[s.composition] || (s.type !== 'doubles' && s.composition === 'mixed')) s.composition = 'open';
    s.courts = Math.min(10, Math.max(1, Number(s.courts) || 2));
    s.groupNames = [0, 1].map(i => String(s.groupNames[i] || (i ? 'Group B' : 'Group A')));
    const ids = new Set(s.players.map(p => p.id));
    s.paused = s.paused.filter(id => ids.has(id));
    if (s.rounds.length) s.entered = true;
    return s;
  } catch {
    return emptyState();
  }
}
function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ESC[c]);
}
const nameOf = id => state.players.find(p => p.id === id)?.name || '?';
const started = () => state.rounds.length > 0;
const usesGroups = () => state.composition === 'mixed' || state.composition === 'versus';
const groupIds = () => state.groupNames.map((_, i) => i + 1);
const currentRound = () => state.rounds[state.rounds.length - 1];

const canStartRound = () => canGenerate(state);

const roundComplete = r => r.matches.every(isMatchDone);
const missingScores = () => FORMATS[state.format].needsScores && started() && !roundComplete(currentRound());

function footerState() {
  if (!started()) {
    return canStartRound() ? { label: 'Start tournament', disabled: false } : { label: 'Need more players', disabled: true };
  }
  if (missingScores()) {
    return { label: `Enter all scores (${roundSummary(state.rounds.length - 1)}) to continue`, disabled: true };
  }
  return canStartRound() ? { label: 'Next round', disabled: false } : { label: 'Need more active players', disabled: true };
}

let state = load();
let openPanel = started() ? 'round:' + (state.rounds.length - 1) : 'players';
let standView = 'overall';

// --- mode screen ---
function modeHTML() {
  const btn = (action, id, label, desc, on, disabled = false) => `
    <button class="mode-card ${on ? 'on' : ''}" data-action="${action}" data-id="${id}" ${disabled ? 'disabled' : ''}>
      <strong>${label}</strong><span>${desc}</span>
    </button>`;
  return `
  <header><h1>RallyUp</h1></header>
  <section class="block">
    <h2>Format</h2>
    <div class="mode-grid">
      ${Object.entries(FORMATS).map(([id, f]) => btn('pick-format', id, f.name, f.desc, state.format === id)).join('')}
    </div>
  </section>
  <section class="block">
    <h2>Teams</h2>
    <div class="mode-grid">
      ${Object.entries(TEAMS).map(([id, t]) => btn('pick-teams', id, t.name, t.desc, state.type === id)).join('')}
    </div>
  </section>
  <section class="block">
    <h2>Grouping</h2>
    <div class="mode-grid">
      ${Object.entries(COMPOSITIONS)
        .map(([id, t]) => btn('pick-comp', id, t.name, t.desc, state.composition === id, id === 'mixed' && state.type !== 'doubles')).join('')}
    </div>
  </section>
  <footer class="bar"><div class="inner">
    <button class="primary" data-action="enter">Continue</button>
  </div></footer>`;
}

// --- tournament screen ---
function participated(id) {
  return state.rounds.some(r => r.bench.includes(id) || r.matches.some(m => m.a.includes(id) || m.b.includes(id)));
}
function chipHTML(p) {
  const paused = state.paused.includes(p.id);
  const btn = participated(p.id)
    ? `<button class="chip-btn" data-action="toggle-pause" data-id="${p.id}" aria-label="${paused ? 'Resume' : 'Pause'} ${esc(p.name)}">${paused ? '▶' : '❚❚'}</button>`
    : `<button class="chip-btn" data-action="remove-player" data-id="${p.id}" aria-label="Remove ${esc(p.name)}">✕</button>`;
  return `<span class="chip ${paused ? 'paused' : ''}"><span>${esc(p.name)}</span>${btn}</span>`;
}

function groupBlockHTML(group) {
  const list = usesGroups() ? state.players.filter(p => p.group === group) : state.players;
  const chips = list.map(chipHTML).join('');
  const placeholder = state.type === 'fixed' ? 'Player or pair (e.g. Alex & Sam)' : 'Add player';
  const title = usesGroups()
    ? `<input class="group-name" data-g="${group}" value="${esc(state.groupNames[group - 1])}" aria-label="Group ${group} name">`
    : '';
  return `
  <div class="group">
    ${title}
    <div class="chips">${chips || '<span class="note">No players yet</span>'}</div>
    <form class="add-row" data-group="${usesGroups() ? group : 0}" autocomplete="off">
      <input placeholder="${placeholder}" aria-label="${usesGroups() ? esc(state.groupNames[group - 1]) : 'Player name'}">
      <button type="submit">Add</button>
    </form>
  </div>`;
}

function playersPanelHTML() {
  return `
  <div class="controls">
    <label>Courts <input id="courts" type="number" min="1" max="10" inputmode="numeric" value="${state.courts}"></label>
  </div>
  ${usesGroups() ? groupIds().map(groupBlockHTML).join('') : groupBlockHTML(0)}
  ${started() ? '<p class="note">Tap ❚❚ to pause from next round; new players join from next round. Scores already entered are kept.</p>' : ''}`;
}

function matchHTML(m, mi, ri) {
  const team = (ids, side) => {
    const names = esc(ids.map(nameOf).join(' & '));
    return `
    <div class="team">
      <span class="names">${names}</span>
      <input class="score" type="number" inputmode="numeric" min="0" data-r="${ri}" data-m="${mi}" data-side="${side}" value="${m['s' + side] ?? ''}" aria-label="Court ${mi + 1} team ${side === 'a' ? 1 : 2} score, ${names}">
    </div>`;
  };
  return `<div class="match"><div class="court">Court ${mi + 1}</div>${team(m.a, 'a')}${team(m.b, 'b')}</div>`;
}

function roundDoneCount(ri) {
  return state.rounds[ri].matches.filter(isMatchDone).length;
}
function roundSummary(ri) {
  return `${roundDoneCount(ri)}/${state.rounds[ri].matches.length}`;
}
function roundBodyHTML(ri) {
  const round = state.rounds[ri];
  const bench = round.bench.map(nameOf);
  return `
  <div class="matches">${round.matches.map((m, mi) => matchHTML(m, mi, ri)).join('')}</div>
  <div class="bench">
    ${bench.length ? `<span>Bench:</span>${bench.map(n => `<span class="chip">${esc(n)}</span>`).join('')}` : '<span>No one on the bench</span>'}
  </div>
  ${ri === state.rounds.length - 1 ? '<div class="round-actions"><button class="ghost" data-action="delete-round">Delete round</button></div>' : ''}`;
}

const fmtPct = p => Math.round(p * 100) + '%';
const fmtDiff = d => d > 0 ? '+' + d : String(d);

function standingsTableHTML(list, id) {
  const rows = computeStandings(list, state.rounds)
    .map(r => `<tr><td>${r.rank}. ${esc(r.name)}</td><td>${r.played}</td><td>${r.wins}</td><td>${fmtDiff(r.diff)}</td><td class="pts">${fmtPct(r.pct)}</td></tr>`)
    .join('');
  return `
  <table>
    <thead><tr><th>Player</th><th>GP</th><th>W</th><th>+/−</th><th class="pts">Win%</th></tr></thead>
    <tbody ${id ? `id="${id}"` : ''}>${rows}</tbody>
  </table>`;
}

function groupTotals() {
  return groupIds().map(g => {
    const rows = computeStandings(state.players.filter(p => p.group === g), state.rounds);
    const wins = rows.reduce((n, r) => n + r.wins, 0);
    const played = rows.reduce((n, r) => n + r.played, 0);
    const diff = rows.reduce((n, r) => n + r.diff, 0);
    return {
      name: state.groupNames[g - 1],
      wins, diff,
      pct: played ? wins / played : 0,
    };
  }).sort((a, b) => b.pct - a.pct || b.diff - a.diff || a.name.localeCompare(b.name));
}

function standingsList() {
  if (usesGroups() && (standView === '1' || standView === '2')) {
    return state.players.filter(p => p.group === Number(standView));
  }
  return state.players;
}

function standingsBodyHTML() {
  const note = `<p class="note">Ranked by win %, then point difference (+/−).</p>`;
  if (!usesGroups()) return standingsTableHTML(state.players, 'standing-rows') + note;
  const seg = ['overall', ...groupIds().map(String), 'totals'].map(f => {
    const label = f === 'overall' ? 'Overall' : f === 'totals' ? 'Totals' : esc(state.groupNames[Number(f) - 1]);
    return `<button class="seg-btn ${standView === f ? 'on' : ''}" data-action="stand-view" data-f="${f}">${label}</button>`;
  }).join('');
  let body;
  if (standView === 'totals') {
    const rows = groupTotals()
      .map((t, i) => `<tr><td>${i + 1}. ${esc(t.name)}</td><td>${t.wins}</td><td>${fmtDiff(t.diff)}</td><td class="pts">${fmtPct(t.pct)}</td></tr>`)
      .join('');
    body = `<table>
      <thead><tr><th>Group</th><th>W</th><th>+/−</th><th class="pts">Win%</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  } else {
    body = standingsTableHTML(standingsList(), 'standing-rows');
  }
  return `<div class="seg">${seg}</div>${body}${note}`;
}

function playersSummary() {
  const n = state.players.length;
  const paused = state.paused.length;
  return `${state.courts} court${state.courts === 1 ? '' : 's'} · ${n} player${n === 1 ? '' : 's'}${paused ? ` · ${paused} paused` : ''}`;
}
function standingsHasScores() {
  return state.rounds.some(r => r.matches.some(isMatchDone));
}
function topSummary(list) {
  const groups = [];
  for (const r of computeStandings(list, state.rounds)) {
    if (r.rank > 3) break;
    const last = groups[groups.length - 1];
    if (last && last.rank === r.rank) last.names.push(r.name);
    else groups.push({ rank: r.rank, pct: r.pct, names: [r.name] });
  }
  return groups.map(g => `${g.names.join(' / ')} ${fmtPct(g.pct)}`).join(' · ');
}

function standingsSummary() {
  if (!standingsHasScores()) return '';
  if (usesGroups() && standView === 'totals') {
    return groupTotals().map(t => `${t.name} ${fmtPct(t.pct)}`).join(' · ');
  }
  return topSummary(standingsList());
}

function accHTML(panel, title, summary, body, hidden = false) {
  const open = openPanel === panel && !hidden;
  return `
  <section class="acc ${open ? 'open' : ''} ${hidden ? 'hidden' : ''}" data-acc="${panel}">
    <button class="acc-head" data-action="toggle-panel" data-panel="${panel}">
      <span class="acc-title">${title}</span>
      <span class="acc-sum" data-sum="${panel}">${summary}</span>
      <span class="acc-arrow">${open ? '▾' : '▸'}</span>
    </button>
    ${open ? `<div class="acc-body">${body}</div>` : ''}
  </section>`;
}

function modeLabel() {
  if (state.type === 'fixed') return 'Fixed';
  return COMPOSITIONS[state.composition].name === 'Open' ? 'Doubles' : COMPOSITIONS[state.composition].name;
}

function tournamentHTML() {
  const footer = footerState();
  const hasScores = standingsHasScores();
  const panels = [
    accHTML('players', 'Setup', esc(playersSummary()), playersPanelHTML()),
    accHTML('standings', 'Standings', esc(standingsSummary()), standingsBodyHTML(), !hasScores),
  ];
  if (started()) {
    for (let ri = state.rounds.length - 1; ri >= 0; ri--) {
      panels.push(accHTML('round:' + ri, `Round ${ri + 1}`, roundSummary(ri), roundBodyHTML(ri)));
    }
  }
  return `
  <header>
    <div class="title"><h1>RallyUp</h1><span class="sub">${FORMATS[state.format].name} · ${modeLabel()}</span></div>
    <div class="actions"><button class="ghost" data-action="reset">End</button></div>
  </header>
  <div class="accordions">${panels.join('')}</div>
  <footer class="bar"><div class="inner">
    <button class="primary" id="next" data-action="next" ${footer.disabled ? 'disabled' : ''}>${footer.label}</button>
  </div></footer>`;
}

function render() {
  const app = document.getElementById('app');
  app.innerHTML = !state.entered ? modeHTML() : tournamentHTML();
}

// --- actions ---
function nextRound() {
  if (missingScores()) return;
  const round = generateRound(state);
  if (!round) {
    alert(started()
      ? 'Not enough active players for another round.'
      : 'Not enough players for a match. Add players (2 per group for mixed/versus).');
    return;
  }
  state.rounds.push(round);
  openPanel = 'round:' + (state.rounds.length - 1);
  save();
  render();
}

function addPlayer(name, group) {
  name = name.trim();
  if (!name) return;
  let n = state.players.length + 1;
  let id = 'p' + n;
  while (state.players.some(p => p.id === id)) id = 'p' + (++n);
  state.players.push(group ? { id, name, group } : { id, name });
  save();
  render();
  document.querySelector(`.add-row[data-group="${group || 0}"] input`)?.focus();
}

function refreshDerived(ri) {
  if (openPanel === 'standings') {
    const body = document.querySelector('[data-acc="standings"] .acc-body');
    if (body) body.innerHTML = standingsBodyHTML();
  }
  const sSum = document.querySelector('[data-sum="standings"]');
  if (sSum) sSum.textContent = standingsSummary();
  const sAcc = document.querySelector('[data-acc="standings"]');
  if (sAcc) sAcc.classList.toggle('hidden', !standingsHasScores());
  if (ri !== undefined) {
    const rSum = document.querySelector(`[data-sum="round:${ri}"]`);
    if (rSum) rSum.textContent = roundSummary(ri);
  }
  const btn = document.getElementById('next');
  if (!btn) return;
  const f = footerState();
  btn.disabled = f.disabled;
  btn.textContent = f.label;
}

document.addEventListener('click', e => {
  const t = e.target.closest('[data-action]');
  if (!t) return;
  const { action } = t.dataset;
  if (action === 'pick-format') { state.format = t.dataset.id; save(); render(); }
  else if (action === 'pick-teams') {
    state.type = t.dataset.id;
    if (state.type === 'fixed' && state.composition === 'mixed') state.composition = 'open';
    save(); render();
  }
  else if (action === 'pick-comp') { state.composition = t.dataset.id; save(); render(); }
  else if (action === 'enter') { state.entered = true; openPanel = 'players'; save(); render(); }
  else if (action === 'next') nextRound();
  else if (action === 'delete-round') {
    if (!state.rounds.length) return;
    if (!confirm(`Delete round ${state.rounds.length} and its scores?`)) return;
    state.rounds.pop();
    openPanel = started() ? 'round:' + (state.rounds.length - 1) : 'players';
    save(); render();
  }
  else if (action === 'toggle-panel') {
    const p = t.dataset.panel;
    openPanel = openPanel === p ? null : p;
    render();
  }
  else if (action === 'stand-view') { standView = t.dataset.f; render(); }
  else if (action === 'reset') {
    if (confirm('End this tournament and start over?')) {
      state = emptyState();
      openPanel = 'players';
      standView = 'overall';
      save(); render();
    }
  } else if (action === 'remove-player') {
    const id = t.dataset.id;
    state.players = state.players.filter(p => p.id !== id);
    state.paused = state.paused.filter(x => x !== id);
    save(); render();
  } else if (action === 'toggle-pause') {
    const id = t.dataset.id;
    state.paused = state.paused.includes(id) ? state.paused.filter(x => x !== id) : [...state.paused, id];
    save(); render();
  }
});

document.addEventListener('submit', e => {
  const form = e.target.closest('.add-row');
  if (!form) return;
  e.preventDefault();
  const group = Number(form.dataset.group) || 0;
  addPlayer(form.querySelector('input').value, group);
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'courts') {
    state.courts = Math.min(10, Math.max(1, Number(t.value) || 1));
    t.value = state.courts;
    save();
    const sum = document.querySelector('[data-sum="players"]');
    if (sum) sum.textContent = playersSummary();
    refreshDerived();
  } else if (t.classList.contains('group-name')) {
    state.groupNames[Number(t.dataset.g) - 1] = t.value.trim() || (Number(t.dataset.g) === 1 ? 'Group A' : 'Group B');
    t.value = state.groupNames[Number(t.dataset.g) - 1];
    save();
  } else if (t.matches('input.score')) {
    save();
  }
});

document.addEventListener('input', e => {
  const t = e.target;
  if (!t.matches || !t.matches('input.score')) return;
  const ri = Number(t.dataset.r);
  const m = state.rounds[ri].matches[Number(t.dataset.m)];
  m['s' + t.dataset.side] = t.value === '' ? null : Math.max(0, Number(t.value) || 0);
  refreshDerived(ri);
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
render();
