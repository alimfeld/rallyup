// Pairing history is accumulated incrementally so deriving every round stays linear.
export function pairHistory(rounds) {
  const partner = new Map(), opp = new Map();
  const key = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  const inc = (map, a, b) => { const k = key(a, b); map.set(k, (map.get(k) || 0) + 1); };
  const addRound = r => { for (const m of r.matches) {
    if (m.a.length > 1) inc(partner, m.a[0], m.a[1]);
    if (m.b.length > 1) inc(partner, m.b[0], m.b[1]);
    for (const x of m.a) for (const y of m.b) inc(opp, x, y);
  } };
  for (const r of rounds) addRound(r);
  return {
    partner: (a, b) => partner.get(key(a, b)) || 0,
    opp: (a, b) => opp.get(key(a, b)) || 0,
    addRound,
  };
}

// Round key snapshots are plain { id: { key: value } } objects; anything else falls back to live players.
export function roundSnapshot(round) {
  return round?.keys && typeof round.keys === 'object' && !Array.isArray(round.keys) ? round.keys : null;
}

export function attrGetter(snapshot, state) {
  const map = snapshot
    ? new Map(Object.entries(snapshot).map(([id, keys]) => [id, keys && typeof keys === 'object' ? keys : {}]))
    : new Map((state?.players || []).map(p => [p.id, p.keys || {}]));
  return (id, key) => map.get(id)?.[key];
}
