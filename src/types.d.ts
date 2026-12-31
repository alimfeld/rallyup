export interface Player { id: string; name: string; keys: Record<string, string>; paused?: boolean }

export interface Rule {
  type: string;
  category?: string;
  hard?: boolean;
  line?: number;
  label?: string;
  key?: string;
  neg?: boolean;
  a?: { key: string; value: string };
  b?: { key: string; value: string };
}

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
  damaged?: boolean;
}

export interface Slot { mi?: number; side?: 'a' | 'b'; idx?: number; bench?: number }

export interface UndoEntry { state: TournamentState; message: string }

export interface App { state: TournamentState; undo: UndoEntry[] }

export type Screen = 'setup' | 'play' | 'standings';

export interface Snapshot { app: App; saveFailed: boolean }

export interface Action { type: string; [key: string]: any }

export interface AppCtx {
  app: App;
  dispatch: (action: Action) => App;
  names: Map<string, string>;
  dv: Derived;
  screen: Screen;
  setScreen: (screen: Screen) => void;
  saveFailed: boolean;
}
