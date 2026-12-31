# RallyUp

Minimal single-screen PWA to run a small tournament (pickleball, etc.).

1. On the Setup screen pick **Format**: **Rotating partners** (two players per side, new partners each round) or **Fixed sides** (one player or pair per side — `Alice` or `Alice & Bob`), set courts, add players and optionally add rules, then press **Start tournament**.
2. Enter scores on the Play screen; standings update live. The footer action **Generate next round** lives on the Play screen (when scores are required by a rules objective, they must be entered first).
3. After Start, the Play header has a cog that opens **Setup** (edits apply live); Setup has a Play icon in the same header spot to return. Reset actions live at the bottom of Setup only after Start: **Clear rounds & scores** (keeps format, players and rules; clears pauses) and **Start over (delete all)** (returns to an empty Setup).
4. **Play** shows the current round as cards (matches plus bench), with earlier rounds under **Past rounds**; latest first. Header icons open the **Standings** screen (leaderboard) and **Setup**; tap the active icon to return to Play. Scores stay editable in any round.

## Players and tags

Each entry is one line: a name plus optional trailing `#tags`.

```
Alice #f #club1
Bob #m #club2
Alice & Bob #club1
```

- `#` cannot appear in a name; tags are whitespace-separated words starting with `#`, case-insensitive, letters/digits/`_`/`-`. An entry with no tags is fine and unconstrained.
- In **Fixed sides**, each line is one side (a single player or a pair — opaque to the app). In **Rotating partners**, each line is one player.
- Select a player or side chip to edit its name/tags; the icon on the chip pauses/resumes played players or removes unplayed ones. Played players can be paused/resumed or have tags edited at any time.

## Rules (optional)

Rule syntax and examples are in the **Syntax** dialog next to the Rules heading. One rule per line, keywords case-insensitive, blank lines ignored. Unmarked rules are **soft priority 1**; write `hard:` to enforce, or `soft N:` for higher priority (higher N first). Rules with the same priority are compared in the order written. Objectives are always soft; `hard:` on an objective is an error.

```
hard: #m with #f
soft 2: #club1 against #club2
#club1 not against #club1
#m not with #m
soft 1: balance teams
soft 1: balance matches
```

- **`#a with #b` / `#a not with #b`** — partner rules (Rotating partners only), symmetric: every member tagged `#a` must have a partner tagged `#b` (and vice versa); `not` forbids the two tags being partners (same tag: no two `#a` partners).
- **`#a against #b` / `#a not against #b`** — opponent rules (both modes), symmetric: teams tagged `#a` must face teams tagged `#b` (and vice versa); `not` forbids the matchup.
- **`balance teams` / `balance matches`** — standings objectives: even combined strength across all teams in the round (`balance teams`, Rotating partners only) or close opponents within each match (`balance matches`). Strength is combined standings rank; scores are required before generating the next round while either objective is present.
- `#a with #b` and `#a against #b` are mutual, so strict cross-club matches need only `#club1 against #club2`; a team carrying both tags requires its partner/opponent to satisfy both.

**Validation:** syntax errors and mode-mismatched rules (partner rules / `balance teams` in Fixed sides) block Start; rules referencing tags no active player has show a warning only.

## Scheduling behaviour

- Built-in fairness: equal games, don't bench someone twice in a row unless hard rules force it, then longest-rested; no bench rules in the language.
- Built-in history: avoid repeat partners (Rotating partners only) and repeat opponents at the lowest soft priority, and spread repeats evenly across pairings when they are unavoidable; not rules, cannot be written or overridden.
- Objective order: hard rules (never violated) → play/bench fairness → soft rules by priority → built-in history defaults → cumulative soft-violation burden fairness (spreads inevitable violations across players/units over rounds).
- If hard rules cannot all be met, the round is not generated and the hard rules are named. When the candidate space is small the best arrangement is found exactly; larger fields use time-capped randomized search plus a hard-rule feasibility search, and show any soft-rule violations on the round.
- Rules can be edited before Start and between rounds, applying only to future rounds. If hard rules force fewer legal matches than courts, the round simply has fewer matches.
- In the last round, players on a side with no score yet and on the bench can be hand-edited: select two of them to swap. Violations (hard rules shown in red) and charges are recalculated with the rules and player tags that round was generated under; swapping locks for a side as soon as its score is entered, and swapping is only available in the last round. Scores remain editable in any round.
- State is saved in localStorage (`rallyup-v5`). No legacy compatibility.

## Run

Any static file server, e.g.:

```sh
python3 -m http.server 8080
```

Open http://localhost:8080. Tests: `node test.js`.
