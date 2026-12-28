import { generateRound, canGenerate, computeStandings, isMatchDone } from './algo.js';

const doc = typeof document !== 'undefined' ? document : null;

const KEY = 'rallyup-v3';
const FORMATS = {
  americano: { name: 'Americano', desc: 'Avoids repeats' },
  mexicano: { name: 'Mexicano', desc: 'Ranked pairings', needsScores: true },
  swiss: { name: 'Swiss', desc: 'Level matchups', needsScores: true },
};
const TEAMS = {
  rotating: { name: 'Rotating', desc: 'Rotating partners' },
  mixed: { name: 'Mixed', desc: 'One from each class' },
  fixed: { name: 'Fixed', desc: 'Pre-entered pairs' },
  singles: { name: 'Singles', desc: 'One player per side' },
};
const GROUPS = {
  open: { name: 'Open', desc: 'No split' },
  pools: { name: 'Pools', desc: 'Each group plays itself' },
  versus: { name: 'Versus', desc: 'Groups play each other' },
};

function emptyState() {
  return { format: 'americano', teams: 'rotating', groups: 'open', entered: false, courts: 2, classNames: ['Class A', 'Class B'], groupNames: ['Group A', 'Group B'], players: [], paused: [], rounds: [] };
}
const letter = i => i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
const defaultGroupName = (groups, i) => (groups === 'pools' ? 'Pool ' : 'Group ') + letter(i);
const defaultClassName = i => 'Class ' + letter(i);

const cleanName = s => String(s || '').trim().replace(/\s+/g, ' ');
const normName = s => cleanName(s).toLowerCase();
// Fixed pairs are stored as structured teams with a members list; scheduling keys on the team id.
function playerKey(teams, p) {
  if (teams === 'fixed' && Array.isArray(p.members)) {
    return p.members.map(normName).sort().join('|');
  }
  return normName(p.name);
}

export function parseState(raw) {
  try {
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return emptyState();
    const s = { ...emptyState(), ...saved };
    if (!FORMATS[s.format]) s.format = 'americano';
    // Old saves stored one mode as type/composition; keep fixed pairs as one side.
    if (!TEAMS[saved.teams]) {
      s.teams = saved.type === 'fixed' ? 'fixed'
        : saved.composition === 'mixed' ? 'mixed'
        : saved.type === 'singles' ? 'singles' : 'rotating';
    }
    if (!GROUPS[saved.groups]) {
      s.groups = saved.composition === 'pools' || saved.composition === 'versus' ? saved.composition : 'open';
    }
    s.courts = Math.min(10, Math.max(1, Number(s.courts) || 2));
    const classes = Array.isArray(saved.classNames) ? saved.classNames : [];
    s.classNames = [0, 1].map(i => typeof classes[i] === 'string' && classes[i].trim() ? classes[i] : defaultClassName(i));
    const names = Array.isArray(saved.groupNames) ? saved.groupNames : [];
    const groupCount = Math.max(2, Math.min(26, names.length || 2));
    s.groupNames = Array.from({ length: groupCount }, (_, i) =>
      typeof names[i] === 'string' && names[i].trim() ? names[i] : defaultGroupName(s.groups, i));
    const rawPlayers = Array.isArray(saved.players) ? saved.players : [];
    const seenPlayers = new Set();
    s.players = rawPlayers
      .filter(p => p && typeof p.id === 'string' && /^[\w-]+$/.test(p.id) &&
        (typeof p.name === 'string' || (s.teams === 'fixed' && Array.isArray(p.members))))
      .map(p => {
        let out;
        if (s.teams === 'fixed') {
          let members = Array.isArray(p.members) && p.members.length === 2
            ? p.members.map(cleanName) : null;
          if (!(members && members[0] && members[1])) {
            const parts = typeof p.name === 'string' ? p.name.split(' & ').map(cleanName) : [];
            members = parts.length === 2 && parts[0] && parts[1] ? parts : null;
          }
          // Legacy fixed saves stored pairs as one "A & B" name.
          out = members
            ? { id: p.id, name: members.join(' & '), members }
            : { id: p.id, name: String(p.name || '') };
        } else {
          out = { id: p.id, name: p.name };
        }
        if (s.groups !== 'open') {
          const group = Number(p.group);
          if (Number.isInteger(group) && group >= 1 && group <= s.groupNames.length) out.group = group;
        }
        if (s.teams === 'mixed') {
          const cls = Number(p.cls);
          if (cls === 1 || cls === 2) out.cls = cls;
        }
        return out;
      })
      .filter(p => {
        const key = playerKey(s.teams, p);
        if (seenPlayers.has(key)) return false;
        seenPlayers.add(key);
        return true;
      });
    const ids = new Set(s.players.map(p => p.id));
    s.paused = Array.isArray(saved.paused) ? saved.paused.filter(id => ids.has(id)) : [];
    const validScore = v => v === null || v === undefined || v === '' || (typeof v !== 'boolean' && Number.isFinite(Number(v)));
    const validMatch = m => m && Array.isArray(m.a) && Array.isArray(m.b) &&
      validScore(m.sa) && validScore(m.sb) && [...m.a, ...m.b].every(id => ids.has(id));
    const validRound = r => r && Array.isArray(r.matches) && Array.isArray(r.bench) &&
      r.matches.every(validMatch) && r.bench.every(id => ids.has(id));
    s.rounds = Array.isArray(saved.rounds) ? saved.rounds.filter(validRound) : [];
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
const usesGroups = () => state.groups !== 'open';
const groupIds = () => state.groupNames.map((_, i) => i + 1);

// What blocks the next step (scores first, then enough active players).
function blockReason(s) {
  const last = s.rounds[s.rounds.length - 1];
  if (last && FORMATS[s.format].needsScores && !last.matches.every(isMatchDone)) {
    const done = last.matches.filter(isMatchDone).length;
    return `Enter all scores (${done}/${last.matches.length}) to continue`;
  }
  if (!canGenerate(s)) return last ? 'Need more active players' : 'Need more players';
  return null;
}

export function footerState(s) {
  const reason = blockReason(s);
  return reason
    ? { label: reason, disabled: true }
    : { label: s.rounds.length ? 'Next round' : 'Start tournament', disabled: false };
}

let state = doc ? load() : emptyState();
let openPanel = started() ? 'round:' + (state.rounds.length - 1) : 'players';
let standView = 'overall';

// --- mode screen ---
function modeHTML() {
  const card = (name, id, label, desc, on, disabled = false) => `
    <label class="mode-card">
      <input type="radio" name="${name}" value="${id}" ${on ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
      <strong>${label}</strong><span>${desc}</span>
    </label>`;
  const fieldset = (legend, name, entries, current) => `
  <fieldset class="block">
    <legend>${legend}</legend>
    <div class="mode-grid">
      ${Object.entries(entries).map(([id, o]) => card(name, id, o.name, o.desc, current === id)).join('')}
    </div>
  </fieldset>`;
  return `
  <header><h1>RallyUp</h1></header>
  <form id="modes" class="modes">
    ${fieldset('Format', 'format', FORMATS, state.format)}
    ${fieldset('Teams', 'teams', TEAMS, state.teams)}
    ${fieldset('Groups', 'groups', GROUPS, state.groups)}
  </form>
  <footer class="bar"><div class="inner">
    <button class="primary" type="submit" form="modes">Continue</button>
  </div></footer>`;
}

// --- tournament screen ---
function participated(id) {
  return state.rounds.some(r => r.bench.includes(id) || r.matches.some(m => m.a.includes(id) || m.b.includes(id)));
}
function chipHTML(p) {
  const paused = state.paused.includes(p.id);
  const played = participated(p.id);
  const label = played ? `${paused ? 'Resume' : 'Pause'} ${esc(p.name)}` : `Remove ${esc(p.name)}`;
  const glyph = played ? (paused ? '▶' : '❚❚') : '✕';
  return `<button class="chip ${paused ? 'paused' : ''}" data-action="${played ? 'toggle-pause' : 'remove-player'}" data-id="${esc(p.id)}" aria-label="${label}"><span>${esc(p.name)}</span><span class="chip-glyph" aria-hidden="true">${glyph}</span></button>`;
}

function classColHTML(group, cls) {
  const list = state.players.filter(p => p.cls === cls && (!usesGroups() || p.group === group));
  const label = state.classNames[cls - 1];
  return `
  <div class="class-col">
    <div class="class-title" data-cls-title="${cls}">${esc(label)}</div>
    <div class="chips">${list.map(chipHTML).join('') || '<span class="note">No players yet</span>'}</div>
    <form class="add-row" data-group="${usesGroups() ? group : 0}" data-cls="${cls}" autocomplete="off">
      <input placeholder="Add player" aria-label="${esc(label)}">
      <button type="submit">Add</button>
    </form>
  </div>`;
}
function addRowHTML(group, placeholder, aria) {
  if (state.teams === 'fixed') {
    return `
    <form class="add-row" data-group="${group}" autocomplete="off">
      <input placeholder="Player 1" aria-label="Player 1">
      <input placeholder="Player 2" aria-label="Player 2">
      <button type="submit">Add</button>
    </form>`;
  }
  return `
    <form class="add-row" data-group="${group}" autocomplete="off">
      <input placeholder="${placeholder}" aria-label="${aria}">
      <button type="submit">Add</button>
    </form>`;
}
function groupBlockHTML(group) {
  const title = usesGroups()
    ? `<input class="group-name" data-g="${group}" value="${esc(state.groupNames[group - 1])}" aria-label="Group ${group} name">`
    : '';
  if (state.teams === 'mixed') {
    return `
    <div class="group">
      ${title}
      <div class="class-cols">${[1, 2].map(c => classColHTML(group, c)).join('')}</div>
    </div>`;
  }
  const list = usesGroups() ? state.players.filter(p => p.group === group) : state.players;
  const placeholder = state.teams === 'singles' ? 'Player name' : 'Add player';
  const aria = usesGroups() ? esc(state.groupNames[group - 1]) : 'Player name';
  return `
  <div class="group">
    ${title}
    <div class="chips">${list.map(chipHTML).join('') || '<span class="note">No players yet</span>'}</div>
    ${addRowHTML(usesGroups() ? group : 0, placeholder, aria)}
  </div>`;
}

function classNamesHTML() {
  return `
  <p class="note">Class names</p>
  <div class="class-names">
    ${[1, 2].map(c => `<input class="class-name" data-c="${c}" value="${esc(state.classNames[c - 1])}" aria-label="Class ${c} name">`).join('')}
  </div>`;
}

function setupGroupIds() {
  const ids = groupIds();
  return state.groups === 'versus' ? ids.slice(0, 2) : ids;
}

function playersPanelHTML() {
  const savedExtra = groupIds().length > setupGroupIds().length;
  return `
  <label>Courts <input id="courts" type="number" min="1" max="10" inputmode="numeric" value="${state.courts}"></label>
  ${state.groups === 'pools' ? `<label>Groups <input id="groups" type="number" min="2" max="26" inputmode="numeric" value="${state.groupNames.length}"></label>` : ''}
  ${state.teams === 'mixed' ? classNamesHTML() : ''}
  ${usesGroups() ? setupGroupIds().map(groupBlockHTML).join('') : groupBlockHTML(0)}
  ${savedExtra ? `<p class="note">Versus uses ${setupGroupIds().map(g => esc(state.groupNames[g - 1])).join(' and ')}; other groups and their players stay saved for Pools.</p>` : ''}
  <div class="io-row">
    <label class="file-btn">Import CSV
      <input id="import-players" type="file" accept=".csv,text/csv,.txt,text/plain">
    </label>
    <button type="button" class="ghost" data-action="export-roster">Export CSV</button>
  </div>
  <p class="note" id="import-note"></p>`;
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
  ${bench.length ? `<div class="bench"><span>Bench:</span>${bench.map(n => `<span class="chip">${esc(n)}</span>`).join('')}</div>` : ''}
  ${!FORMATS[state.format].needsScores || ri === state.rounds.length - 1 ? `<div class="round-actions"><button class="ghost" data-action="delete-round" data-round="${ri}">Delete round</button></div>` : ''}`;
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
  if (usesGroups() && groupIds().some(g => String(g) === standView)) {
    return state.players.filter(p => p.group === Number(standView));
  }
  return state.players;
}

function standingsBodyHTML() {
  const note = `<p class="note">Ranked by win %, then point difference (+/−).</p>`;
  if (!usesGroups()) return standingsTableHTML(state.players, 'standing-rows') + note;
  const options = ['overall', ...groupIds().map(String), 'totals'].map(f => {
    const label = f === 'overall' ? 'Overall' : f === 'totals' ? 'Totals' : esc(state.groupNames[Number(f) - 1]);
    return `<option value="${f}" ${standView === f ? 'selected' : ''}>${label}</option>`;
  }).join('');
  const view = `<label>View <select id="stand-view">${options}</select></label>`;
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
  return `${view}${body}${note}`;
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
    else groups.push({ rank: r.rank, names: [r.name] });
  }
  return groups.map(g => g.names.join(' / ')).join(' · ');
}

function standingsSummary() {
  if (!standingsHasScores()) return '';
  if (usesGroups() && standView === 'totals') {
    return groupTotals().slice(0, 3).map(t => t.name).join(' · ');
  }
  return topSummary(standingsList());
}

const ICONS = {
  players: '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 5.5a3 3 0 0 1 0 5.5M17 20a6 6 0 0 0-2-4.5"/>',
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
      <span class="acc-title">${title}</span>
      <span class="acc-sum" data-sum="${panel}">${summary}</span>
    </summary>
    <div class="acc-body">${body}</div>
  </details>`;
}

export function modeLabel(s) {
  const teams = TEAMS[s.teams]?.name || TEAMS.rotating.name;
  return s.groups && s.groups !== 'open' && GROUPS[s.groups] ? `${teams} · ${GROUPS[s.groups].name}` : teams;
}

function tournamentHTML() {
  const footer = footerState(state);
  const panels = [accHTML('players', 'Setup', esc(playersSummary()), playersPanelHTML())];
  if (started()) {
    panels.push(accHTML('standings', 'Standings', esc(standingsSummary()), standingsBodyHTML()));
    for (let ri = state.rounds.length - 1; ri >= 0; ri--) {
      panels.push(accHTML('round:' + ri, `Round ${ri + 1}`, roundSummary(ri), roundBodyHTML(ri)));
    }
  }
  return `
  <header>
    <div class="title"><h1>RallyUp</h1><span class="sub">${FORMATS[state.format].name} · ${modeLabel(state)}</span></div>
    <div class="actions"><button class="ghost" data-action="reset">End</button></div>
  </header>
  <div class="accordions">${panels.join('')}</div>
  <footer class="bar"><div class="inner">
    <button class="primary" id="next" data-action="next" ${footer.disabled ? 'disabled' : ''}>${footer.label}</button>
  </div></footer>`;
}

function render() {
  nameMap = new Map(state.players.map(p => [p.id, p.name]));
  document.getElementById('app').innerHTML = !state.entered ? modeHTML() : tournamentHTML();
}

// --- actions ---
function nextRound() {
  if (blockReason(state)) return;
  const round = generateRound(state);
  if (!round) return;
  state.rounds.push(round);
  openPanel = 'round:' + (state.rounds.length - 1);
  save();
  render();
}

function csvRows(text) {
  const rows = [[]];
  let cur = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; }
        else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows[rows.length - 1].push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      rows[rows.length - 1].push(cur); cur = '';
      rows.push([]);
    } else cur += c;
  }
  rows[rows.length - 1].push(cur);
  return rows.filter(r => r.some(f => f.trim() !== ''));
}

// CSV with header name,group,class,partner (columns in any order; group/class/partner optional).
// Without a header row, each line is one player name.
export function parsePlayerCSV(text) {
  const rows = csvRows(String(text));
  if (!rows.length) return [];
  let cols = null;
  const head = rows[0].map(f => f.trim().toLowerCase());
  if (head.includes('name')) { cols = head; rows.shift(); }
  const get = (row, col) => {
    const i = cols ? cols.indexOf(col) : (col === 'name' ? 0 : -1);
    return i >= 0 ? (row[i] || '').trim() : '';
  };
  return rows
    .map(row => ({
      name: get(row, 'name'),
      partner: get(row, 'partner'),
      group: Number(get(row, 'group')) || 0,
      cls: Number(get(row, 'class')) || 0,
    }))
    .filter(p => p.name);
}

function csvField(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function rosterCSV() {
  const lines = ['name,group,class,partner'];
  for (const p of state.players) {
    const m = p.members || [p.name, ''];
    lines.push([
      m[0],
      usesGroups() ? p.group || 1 : '',
      state.teams === 'mixed' ? p.cls || 1 : '',
      m[1],
    ].map(csvField).join(','));
  }
  return lines.join('\n') + '\n';
}

function importPlayers(text) {
  const fixed = state.teams === 'fixed';
  const seen = new Set(state.players.map(p => playerKey(state.teams, p)));
  const skipped = [];
  let added = 0;
  let n = state.players.length + 1;
  for (const row of parsePlayerCSV(text)) {
    let members = null;
    if (fixed) {
      if (!row.partner) { skipped.push(row.name); continue; }
      members = [row.name, row.partner];
    }
    const key = playerKey(state.teams, members ? { members } : { name: row.name });
    if (seen.has(key)) { skipped.push(members ? members.join(' & ') : row.name); continue; }
    seen.add(key);
    let id = 'p' + n;
    while (state.players.some(p => p.id === id)) id = 'p' + (++n);
    const player = { id, name: members ? members.join(' & ') : row.name };
    if (members) player.members = members;
    if (usesGroups()) player.group = Math.min(state.groupNames.length, Math.max(1, row.group || 1));
    if (state.teams === 'mixed') player.cls = row.cls === 2 ? 2 : 1;
    state.players.push(player);
    added++;
  }
  save();
  render();
  const note = document.getElementById('import-note');
  if (note) {
    note.textContent = `${added} imported` +
      (skipped.length ? `, ${skipped.length} skipped (duplicate${fixed ? ' or missing partner' : ''}): ${skipped.join(', ')}` : '');
  }
}

function addPlayer(name, group, cls, partner) {
  name = cleanName(name);
  if (!name) return;
  let members = null;
  if (state.teams === 'fixed') {
    partner = cleanName(partner);
    if (!partner) return;
    members = [name, partner];
    name = members.join(' & ');
  }
  const key = playerKey(state.teams, members ? { members } : { name });
  if (state.players.some(p => playerKey(state.teams, p) === key)) return;
  let n = state.players.length + 1;
  let id = 'p' + n;
  while (state.players.some(p => p.id === id)) id = 'p' + (++n);
  const p = { id, name };
  if (members) p.members = members;
  if (group) p.group = group;
  if (cls) p.cls = cls;
  state.players.push(p);
  save();
  render();
  document.querySelector(`.add-row[data-group="${group || 0}"]${cls ? `[data-cls="${cls}"]` : ''} input`)?.focus();
}

// Refresh the pieces that change while typing scores; Standings body renders on open.
function refreshDerived(ri) {
  const pSum = document.querySelector('[data-sum="players"]');
  if (pSum) pSum.textContent = playersSummary();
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
  const btn = document.getElementById('next');
  if (!btn) return;
  const f = footerState(state);
  btn.disabled = f.disabled;
  btn.textContent = f.label;
}

doc?.addEventListener('click', e => {
  const t = e.target.closest('[data-action]');
  if (!t) return;
  const { action } = t.dataset;
  if (action === 'next') nextRound();
  else if (action === 'export-roster') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([rosterCSV()], { type: 'text/csv' }));
    a.download = 'rallyup-players.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  else if (action === 'delete-round') {
    const ri = Number(t.dataset.round);
    const round = state.rounds[ri];
    if (!round) return;
    const scored = round.matches.some(isMatchDone);
    if (!confirm(`Delete round ${ri + 1}${scored ? ' and its scores' : ''}?`)) return;
    state.rounds.splice(ri, 1);
    openPanel = started() ? 'round:' + Math.min(ri, state.rounds.length - 1) : 'players';
    save(); render();
  }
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

doc?.addEventListener('submit', e => {
  e.preventDefault();
  const form = e.target;
  if (form.id === 'modes') {
    state.entered = true;
    openPanel = 'players';
    save(); render();
  } else if (form.matches('.add-row')) {
    const group = Number(form.dataset.group) || 0;
    if (state.teams === 'fixed') {
      const [a, b] = [...form.querySelectorAll('input')].map(i => i.value.trim());
      if (a && b) addPlayer(a, group, 0, b);
    } else {
      addPlayer(form.querySelector('input').value, group, Number(form.dataset.cls) || 0);
    }
  }
});

doc?.addEventListener('toggle', e => {
  const d = e.target;
  if (!d.isConnected || !d.matches || !d.matches('details.acc')) return;
  if (d.open) {
    openPanel = d.dataset.acc;
    if (openPanel === 'standings') refreshDerived();
  } else if (openPanel === d.dataset.acc) openPanel = null;
}, true);

doc?.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'import-players') {
    const file = t.files[0];
    t.value = '';
    if (file) file.text().then(importPlayers);
    return;
  }
  if (t.matches('input[type=radio]')) {
    if (t.name === 'format') state.format = t.value;
    else if (t.name === 'teams') state.teams = t.value;
    else if (t.name === 'groups') state.groups = t.value;
    save(); render();
  } else if (t.id === 'stand-view') {
    standView = t.value;
    render();
  } else if (t.id === 'groups') {
    const maxGroup = state.players.reduce((n, p) => Math.max(n, p.group || 0), 0);
    const n = Math.min(26, Math.max(2, maxGroup, Number(t.value) || 2));
    state.groupNames = Array.from({ length: n }, (_, i) => state.groupNames[i] || defaultGroupName(state.groups, i));
    save(); render();
  } else if (t.id === 'courts') {
    state.courts = Math.min(10, Math.max(1, Number(t.value) || 1));
    t.value = state.courts;
    save();
    refreshDerived();
  } else if (t.classList.contains('class-name')) {
    const ci = Number(t.dataset.c) - 1;
    state.classNames[ci] = t.value.trim() || defaultClassName(ci);
    t.value = state.classNames[ci];
    document.querySelectorAll(`[data-cls-title="${ci + 1}"]`).forEach(el => { el.textContent = state.classNames[ci]; });
    document.querySelectorAll(`.add-row[data-cls="${ci + 1}"] input`).forEach(el => { el.setAttribute('aria-label', state.classNames[ci]); });
    save();
  } else if (t.classList.contains('group-name')) {
    const gi = Number(t.dataset.g) - 1;
    state.groupNames[gi] = t.value.trim() || defaultGroupName(state.groups, gi);
    t.value = state.groupNames[gi];
    save();
  }
});

doc?.addEventListener('input', e => {
  const t = e.target;
  if (!t.matches || !t.matches('input.score')) return;
  const ri = Number(t.dataset.r);
  const m = state.rounds[ri].matches[Number(t.dataset.m)];
  m['s' + t.dataset.side] = t.value === '' ? null : Math.max(0, Number(t.value) || 0);
  save();
  refreshDerived(ri);
});

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
if (doc) render();
