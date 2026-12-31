export interface Player { id: string; name: string; keys: Record<string, string>; paused?: boolean }

export interface Rule {
  type: string;
  category?: string;
  hard?: boolean;
  line?: number;
  label?: string;
  scope?: 'team' | 'match';
  key?: string;
  neg?: boolean;
  a?: { key: string; value: string };
  b?: { key: string; value: string };
}

export interface Match { a: string[]; b: string[]; sa?: number | null; sb?: number | null }

export interface Round {
  matches: Match[];
  bench: string[];
  rulesText: string;
  keys?: Record<string, Record<string, string>>;
  seed?: number;
}

export interface RuleIssue { line?: number; message: string }
export interface ParsedRules { rules: Rule[]; errors: RuleIssue[] }
export interface Derived {
  info: { rules: Rule[]; errors: RuleIssue[]; warnings: RuleIssue[] };
  marksAll: any[];
  footer: { label: string; disabled: boolean; hint: string | null };
}

export interface TournamentState {
  mode: 'rotating' | 'fixed';
  courts: number;
  players: Player[];
  rulesText: string;
  rounds: Round[];
  damaged?: boolean;
}

export interface Slot { mi?: number; side?: 'a' | 'b'; idx?: number; bench?: number }

export interface UndoEntry { state: TournamentState; label: string; message: string }

export interface View {
  screen: 'setup' | 'play' | 'standings';
  errorMsg: string;
  saveFailed: boolean;
}

export interface App { state: TournamentState; view: View; undo: UndoEntry[] }

export interface Action { type: string; [key: string]: any }

export interface AppCtx {
  app: App;
  dispatch: (action: Action) => void;
  names: Map<string, string>;
  dv: Derived;
}
