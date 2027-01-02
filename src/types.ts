export type Mode = 'doubles' | 'fixed';
export type Side = 'a' | 'b';
export type AttrMap = Record<string, string>;

export type Player = { id: string; name: string; keys: AttrMap; paused?: boolean };
export type Match = { a: string[]; b: string[]; sa?: number; sb?: number };
export type Round = { matches: Match[]; bench: string[] };
export type State = {
  mode: Mode;
  courts: number;
  players: Player[];
  rulesText: string;
  rounds: Round[];
};

export type ParsedEntry = { name: string; keys: AttrMap; error?: undefined };
export type EntryError = { error: string; name?: undefined; keys?: undefined };
export type EntryParse = ParsedEntry | EntryError;

export type MatchSlot = { mi: number; side: Side; idx: number };
export type BenchSlot = { bench: number; idx?: number };
export type Slot = MatchSlot | BenchSlot;

export type RuleKind = 'same' | 'different' | 'with' | 'against' | 'teams' | 'matches' | 'partners' | 'time' | 'partner' | 'opponent';
export type RuleCategory = 'team' | 'match' | 'balance' | 'fair' | 'variety';
export type AttrToken = { key: string; value: string };
export type Rule = {
  kind: RuleKind;
  category: RuleCategory;
  hard: boolean;
  line: number;
  label: string;
  key?: string;
  neg?: boolean;
  a?: AttrToken;
  b?: AttrToken;
};
export type RuleIssue = { line: number; message: string };
export type ValidationResult = { errors: RuleIssue[]; warnings: RuleIssue[] };
export type RuleMark = { rule: Rule; count: number; text: string };
export type RuleMarks = { match: RuleMark[]; a: RuleMark[]; b: RuleMark[] };
export type Charge = [string[], number];
export type Violation = { mi: number; where: 'match' | Side; count: number; charge?: Charge[]; text: string };

export type History = {
  partner(a: string, b: string): number;
  opp(a: string, b: string): number;
  addRound(round: Round): void;
};

export type EvalContext = {
  matches: Match[];
  activeIds: string[];
  getAttr: (id: string, key: string) => string | undefined;
  nameOf: (id: string) => string;
  history: History;
  missed: Map<string, number>;
  eligible: Map<string, number>;
  sincePlayed: Map<string, number>;
  ranks: Map<string, number>;
  histCharges: Map<string, number>[];
  selected: Set<string>;
  getStrengths: () => number[];
};

export type RuleEvalResult = {
  marks: RuleMarks[] | null;
  charges: Map<string, number>;
  hardCharges: Map<string, number>;
  ruleCharges: Map<string, number>[];
  blocks: number[][];
  hard: number;
};

export type RankableRow = {
  name: string;
  wins: number;
  losses: number;
  draws: number;
  pct: number;
  diff: number;
  rank?: number;
};

export type StandingRow = RankableRow & {
  id: string;
  points: number;
  against: number;
  played: number;
  roundsPlayed: number;
  roundsActive: number;
  rank: number;
};

export type StandingValue = {
  value: string;
  wins: number;
  losses: number;
  draws: number;
  scored: number;
  diff: number;
  pct: number;
};

export type StandingGroup = { key: string; values: StandingValue[] };
export type StandingsFilter = { key: string; value: string } | null;
export type StandingsView = {
  summary: string;
  groups: StandingGroup[];
  rows: StandingRow[];
  filter: { key: string; value: string } | null;
};
