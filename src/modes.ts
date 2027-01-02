import type { Mode } from './types.ts';

// Single source of truth for tournament formats. `doubles` picks teams each round;
// `fixed` keeps one side (player or pair) per entry every round.
// sideSize = entries per side; a match needs two sides, so min active units = sideSize * 2.
export type ModeDef = {
  name: string;
  desc: string;
  sideSize: number;
  unit: string;
  entryLabel: string;
  entriesTitle: string;
  placeholder: string;
  defaultRules: string[];
};

export const MODES: Record<Mode, ModeDef> = {
  doubles: {
    name: 'Doubles',
    desc: 'Two players per side, teams picked each round',
    sideSize: 2,
    unit: 'player',
    entryLabel: 'Player',
    entriesTitle: 'Players',
    placeholder: 'e.g. Alice gender=f club=a',
    defaultRules: ['fair: time', 'variety: partner', 'variety: opponent'],
  },
  fixed: {
    name: 'Fixed sides',
    desc: 'One player or pair per side, same sides every round',
    sideSize: 1,
    unit: 'side',
    entryLabel: 'Side',
    entriesTitle: 'Sides',
    placeholder: 'e.g. Alice & Bob club=a',
    defaultRules: ['fair: time', 'variety: opponent'],
  },
};

export const defaultRules = (mode?: string) => (MODES[(mode ?? '') as Mode] ?? MODES.doubles).defaultRules.join('\n');
