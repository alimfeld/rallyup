// Shared helpers for the test files.
import { isEntryError, parseEntryLine } from '../src/model.ts';
import type { AttrMap, Match, ParsedEntry, Player, Round } from '../src/types.ts';

export const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => 'p' + (i + 1));
export const players = (n: number, keys: AttrMap[] = []): Player[] =>
  ids(n).map((id, i) => ({ id, name: id, keys: keys[i] || {}, paused: false }));
export const gamesPlayed = (rounds: Round[], id: string): number =>
  rounds.reduce((n, r) => n + r.matches.filter(m => m.a.includes(id) || m.b.includes(id)).length, 0);
export const allIds = (ms: Match[]): string[] => ms.flatMap(m => [...m.a, ...m.b]);
export const seeded = (seed = 1): () => number => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
export const pairKey = (...pair: string[]) => [...pair].sort().join('|');
export const withRules = <T extends { rulesText: string }>(base: T, text: string): T => ({ ...base, rulesText: text });
export const entry = (line: string): ParsedEntry => {
  const parsed = parseEntryLine(line);
  if (isEntryError(parsed)) throw new Error(parsed.error);
  return parsed;
};
