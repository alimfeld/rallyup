// Shared helpers for the test files.
import { parseRules } from '../src/rules.js';
import { setRulesText } from '../src/model.js';

export const ids = n => Array.from({ length: n }, (_, i) => 'p' + (i + 1));
export const players = (n, keys = []) => ids(n).map((id, i) => ({ id, name: id, keys: keys[i] || {} }));
export const gamesPlayed = (rounds, id) => rounds.reduce((n, r) => n + r.matches.filter(m => m.a.includes(id) || m.b.includes(id)).length, 0);
export const allIds = ms => ms.flatMap(m => [...m.a, ...m.b]);
export const seeded = (seed = 1) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
export const pairKey = (a, b) => [a, b].sort().join('|');

// Canonical rules for a state/round literal.
export const R = text => parseRules(text).rules;
export const withRules = (base, text) => {
  const s = { ...base };
  setRulesText(s, text);
  return s;
};
