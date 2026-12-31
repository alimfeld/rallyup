export interface Player { id: string; name: string; keys: Record<string, string>; paused: boolean }

export interface Rule {
  kind: string;
  category?: string;
  hard?: boolean;
  line?: number;
  label?: string;
  key?: string;
  neg?: boolean;
  a?: { key: string; value: string };
  b?: { key: string; value: string };
}

export interface Entry { name: string; keys: Record<string, string> }

export interface Match { a: string[]; b: string[]; sa?: number; sb?: number }

export interface Round {
  matches: Match[];
  bench: string[];
}

export interface RuleIssue { line?: number; message: string }
export interface ParsedRules { rules: Rule[]; errors: RuleIssue[] }
export interface Derived {
  info: { rules: Rule[]; errors: RuleIssue[]; warnings: RuleIssue[] };
  marksAll: any[];
  footer: { label: string; disabled: boolean; hint: string | null };
}

export interface TournamentState {
  mode: 'doubles' | 'fixed';
  courts: number;
  players: Player[];
  rulesText: string;
  rounds: Round[];
}

export interface Slot { mi?: number; side?: 'a' | 'b'; idx?: number; bench?: number }

export interface UndoEntry { state: TournamentState; message: string }

export type Screen = 'setup' | 'play' | 'standings';

export interface Snapshot { state: TournamentState; undo: UndoEntry[]; saveFailed: boolean; damaged: boolean }

export interface Store {
  readonly state: TournamentState;
  readonly undo: UndoEntry[];
  canUndo(): boolean;
  dispatch(action: Action): boolean;
  replace(state: TournamentState): void;
}

interface ActionBase { undo?: string }
export type Action = ActionBase & (
  | { type: 'rulesInput'; value: string }
  | { type: 'setMode'; mode: 'doubles' | 'fixed' }
  | { type: 'setCourts'; raw: string }
  | { type: 'addPlayers'; entries: Entry[] }
  | { type: 'updatePlayer'; id: string; entry: Entry }
  | { type: 'removePlayer'; id: string }
  | { type: 'togglePause'; id: string }
  | { type: 'clearPlayers' }
  | { type: 'score'; ri: number; mi: number; side: 'a' | 'b'; raw: string }
  | { type: 'swap'; ri: number; a: Slot; b: Slot }
  | { type: 'deleteRound'; ri: number }
  | { type: 'clearRounds' }
  | { type: 'defaultsRules' }
  | { type: 'importState'; state: TournamentState }
  | { type: 'nextRound'; seed?: number }
  | { type: 'undo' }
);

export interface AppCtx {
  state: TournamentState;
  undo: UndoEntry[];
  dispatch: (action: Action) => Snapshot;
  names: Map<string, string>;
  dv: Derived;
  screen: Screen;
  setScreen: (screen: Screen) => void;
  saveFailed: boolean;
  damaged: boolean;
}
