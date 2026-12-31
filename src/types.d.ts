export interface Player { id: string; name: string; keys: Record<string, string> }

export interface RuleToken { key: string; value: string }

export interface Rule {
  type: string;
  category?: string;
  hard?: boolean;
  line?: number;
  label?: string;
  scope?: 'team' | 'match';
  key?: string;
  neg?: boolean;
  a?: RuleToken;
  b?: RuleToken;
}

export interface Match { a: string[]; b: string[]; sa?: number | null; sb?: number | null }

export interface Round {
  matches: Match[];
  bench: string[];
  rules?: Rule[];
  keys?: Record<string, Record<string, string>>;
  seed?: number;
}

export interface RuleIssue { line?: number; message: string }
export interface ParsedRules { rules: Rule[]; errors: RuleIssue[] }
export interface ViolationResult { count: number; unitCharges: Array<[string[], number]> }
export interface Derived {
  info: { rules: Rule[]; errors: RuleIssue[]; warnings: RuleIssue[] };
  marksAll: any[];
  footer: { label: string; disabled: boolean; hint: string | null };
}

export interface TournamentState {
  version: number;
  mode: 'rotating' | 'fixed';
  courts: number;
  players: Player[];
  paused: string[];
  rulesText: string;
  rules: Rule[];
  rulesErrors: RuleIssue[];
  rounds: Round[];
  damaged?: boolean;
}

export interface Focus { kind: 'entry' | 'id' | 'rules' | 'round' | 'slot'; id?: string; ri?: number; slot?: string }

export interface UndoEntry { state: string; label: string }
export interface Toast { seq: number; text: string; undoable: boolean }

export interface View {
  screen: 'setup' | 'play' | 'standings';
  editingId: string | null;
  selected: { ri: number; slot: string } | null;
  addError: string;
  errorMsg: string;
  playerInput: string;
  rulesHelpOpen: boolean;
  violationsAt: { ri: number; mi: number } | null;
  standingsAttr: string | null;
  standingsFilter: { key: string; value: string } | null;
  saveFailed: boolean;
  editKey: string | null;
  toast: Toast | null;
  fx: { seq: number; focus: Focus | null; scrollTop: boolean };
}

export interface App { state: TournamentState; view: View; undo: UndoEntry[] }

export interface Action { type: string; [key: string]: any }

export interface AppCtx {
  app: App;
  dispatch: (action: Action) => void;
  names: Map<string, string>;
}
