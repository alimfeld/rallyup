# RallyUp

Minimal single-screen PWA to run a small tournament (pickleball, etc.). Capped at 10 courts and rosters up to twice what can play at once (80 players in Doubles, 40 sides in Fixed sides), keeping round generation responsive and the roster easy to manage.

1. On the Setup screen pick **Format**: **Doubles** (two players per side, teams picked each round) or **Fixed sides** (one player or pair per side — `Alice` or `Alice & Bob`), set courts, add players and optionally add rules, then press **Start tournament**.
2. Enter scores on the Play screen; standings update live. The footer action **Generate next round** lives on the Play screen (when scores are required by a rules objective, they must be entered first).
3. After Start, the Play header shows **Standings** and **Setup** icons; those screens show a **Back** arrow to return to Play. The screen is kept in the URL hash (`#/standings`, `#/setup`), so reload and the back button keep you on the same screen. **Rules, format and the attributes of players who have already played are frozen** at Start; Setup still edits courts, adds players, pauses/resumes, renames players and removes unplayed ones. **Clear rounds** (delete all rounds and scores) lives in Tournament data only after Start (keeps format, players and rules; resumes paused players and returns to Setup, unfreezing rules and attributes).
4. **Play** shows the current round as cards (matches plus bench), with earlier rounds under **Past rounds**; latest first. Scores stay editable in any round.

## Players and attributes

Each entry is one line: a name plus optional trailing `key=value` attributes.

```
Alice gender=f club=1
Bob gender=m club=2
Alice & Bob club=1
```

- Attributes are trailing whitespace-separated `key=value` words; keys and values are case-insensitive, letters/digits/`_`/`-`, one value per key (a duplicate key on a line is an error). `=` cannot appear in a name. An entry with no attributes is fine and unconstrained.
- In **Fixed sides**, each line is one side (a single player or a pair — opaque to the app). In **Doubles**, each line is one player.
- The roster shows a table: players as rows, attribute keys as columns (sorted; derived from the players), blank cells for missing values. Tap a name to edit it in the input. Each row has a pause/resume button and a remove button; remove is disabled once a player has played. Paused rows stay visible and editable. Once a tournament has started, a player who has already played can only be renamed — their attributes are fixed, and they can only be paused, not removed.

## Rules (optional)

Rule syntax and examples are in the **Syntax** dialog next to the Rules heading while rules are editable (full-screen on small screens). One rule per line, keywords case-insensitive, blank lines ignored. Every line starts with a category: `team:`, `match:`, `balance:`, `fair:` or `variety:`. **Line order is priority: higher lines win.** Add `!` after the category (`team!:`, `match!:`) to make a rule hard — it must never be broken; everything else is a soft preference. Built-in rules are ordinary lines prefilled for a new tournament — delete a line to turn it off, move it to re-rank it.

```
team!: gender.m with gender.f
team: different gender
match: different club
balance: teams
balance: matches
```

- **`team: same <key>` / `team: different <key>`** (Doubles only) — the two partners must share / differ in the attribute; every active player needs the key (a missing value is a rule break).
- **`match: same <key>` / `match: different <key>`** — same relation over every opposing pair: `different` means no opposing pair shares the value, `same` means every opposing pair shares it (all four players in Doubles, both sides in Fixed). Every active player needs the key.
- **`team: key.value with key.value` / `... not with ...`** (Doubles only) — explicit partner rules, symmetric: every player carrying the first value must partner the second value (and vice versa); `not` forbids the partnership; same value forbids two such partners. Values may mix keys.
- **`match: key.value against key.value` / `... not against ...`** — explicit opponent rules (both modes), symmetric: teams carrying the first value must face the second (and vice versa); `not` forbids the matchup. Values may mix keys.
- **`balance: teams`** (Doubles only) / **`balance: matches`** / **`balance: partners`** (Doubles only) — standings objectives, using combined standings rank: even strength across all teams in the round, close opponents within each match, or partners of similar strength. Scores are required before generating the next round while any balance objective is present.
- **`fair: time`** — spread games played evenly as a share of eligible rounds; ties go to whoever has gone longest without a game.
- **`variety: partner`** (Doubles only) / **`variety: opponent`** — avoid repeat pairings; unavoidable repeats spread evenly. Every soft constraint rule spreads its own unavoidable violations across players over rounds, ranked below its violation count.

Default prefill for a new tournament (Doubles; Fixed sides omits `variety: partner`):

```
fair: time
variety: partner
variety: opponent
```

Insert your own rule above `variety: partner` (Fixed sides: `variety: opponent`) to outrank variety, above `fair: time` to outrank fairness. Balance, fair and variety rules cannot be hard.

**Validation:** syntax errors, mode-mismatched rules (any Doubles-only rule in Fixed sides), and a `same`/`different` rule whose key some active player lacks are errors that block Start and round generation until fixed by labelling/pausing the player or changing the rule; explicit rules referencing a value no active player has show a warning only.

## Scheduling behaviour

- Rules are evaluated in line order: hard rules (never violated) → soft rules top to bottom. If hard rules cannot all be met, the round is not generated and the hard rules are named.
- Eligibility counts only rounds a player was active, so joining late or pausing does not inflate a player's missed share; ties go to whoever has gone longest without a game.
- Hard rules are enforced first through the same evaluator the UI uses: round generation searches for a hard-feasible arrangement at the highest court count first (complete backtracking with early pruning, grouping players that hard rules treat identically), so a full-court round is returned whenever one exists; only when that court count is proven infeasible does it try fewer matches. Soft rules are then optimized from that feasible arrangement by seeded randomized hill climbing with player and team swaps, scoring rules in line order over a fixed deterministic budget (a heuristic, not a proof of optimality).
- Every soft rule that counts violations reports them: each match card shows a single warning on the court-badge line when any rule is violated (red if hard). Click it for a human-readable list of the violations on that court.
- Rules are fixed once the tournament has started (edit them before Start, or clear all rounds); after Start they show as a readable list without the editor, Syntax or Reset controls. If hard rules force fewer legal matches than courts, the round simply has fewer matches.
- Structure is history once superseded, scores are not. In the last round only, players on a side with no score yet and on the bench can be hand-edited: select two of them to swap (a side locks as soon as its score is entered). Only the last round can be deleted; clear all rounds and scores remains the wholesale reset. Earlier rounds are frozen because later rounds were generated from their pairings and participation. Violations (hard rules shown in red) and charges are always derived from the tournament's rules and the players' current attributes plus the rounds before it, so editing a round needs no recalculation pass. Scores remain editable in any round, since they only feed balance objectives as soft preferences.
- State is saved in localStorage (`rallyup`) as plain JSON (`version`, `mode`, `courts`, `players` (attributes and a paused flag), `rulesText`, and `rounds` — each round holds only `matches` and `bench`). On load every field is validated and normalized; saves without a `version` predate versioning and are accepted, a different `version` is flagged damaged, unknown fields are ignored, invalid records are skipped and flagged, and the raw damaged payload is copied to `rallyup-damaged`.
- Every change is saved immediately; another open tab's changes are adopted instead of overwritten. Destructive actions (delete round, clear all rounds & scores, remove player, delete all players, reset rules, import) pass an undo message when dispatched and are undoable from a persistent bottom snackbar instead of a confirm dialog. Consecutive destructive actions stay undoable one by one (up to 20 steps); other state changes keep the pending undo, and undoing restores the snapshot taken before the destructive action (reverting later edits too). The snackbar can also dismiss pending undo. There is no redo. Undo entries are in-memory snapshots of previous state objects kept by the store (state transitions are pure and never mutate state in place); undo resets on reload and another tab's save clears it.
- **Tournament data → Export / Import** in Setup downloads or loads the whole tournament as a JSON file (players, rules, rounds, scores) for backup or moving devices.

## Algorithm notes

Round generation is a two-phase solver:

- **Hard rules — exact search.** `feasibleArrangement` in `src/schedule.js` checks whether a hard-feasible round exists before soft rules are considered. It groups players that hard rules treat identically, then runs a complete backtracking search with constraint pruning; it returns a full-court round whenever one exists and only reduces the match count when no arrangement is possible. Constraint checks reuse the shared rule evaluator, so rule parsing, UI warnings and scheduling stay consistent. Search cost can grow exponentially in the worst case.
- **Soft rules — local search.** From a hard-feasible starting arrangement, seeded randomized hill climbing applies player and whole-team/bench swaps to reduce rule costs in line order. It is bounded and heuristic: it finds good rounds but does not guarantee an optimal one.
- **Dependencies.** No external solver is bundled. The roster cap keeps the search practical inside this offline PWA; if formats or rules grow beyond it, a dedicated constraint/optimisation solver could be adopted while keeping the shared rule definitions.

## Run

Any static file server, e.g.:

```sh
python3 -m http.server 8080
```

Open http://localhost:8080.

Tests: `npm test` (runs `node --test test/`); `test/shell.test.js` checks that `sw.js` precaches every `src/` file and vendored module.

No build step: the view layer uses Preact (MIT) and htm (Apache-2.0, copyright Google Inc.), imported as bare `preact`, `preact/hooks` and `htm` specifiers resolved by the static import map in `index.html`. `npm run vendor` wipes `vendor/` and copies exactly the files named in the `index.html` import map plus each dependency's license files from `node_modules` (stripping `sourceMappingURL` comments, since maps are not vendored); `npm run vendor:check` verifies `vendor/` matches.

Layout: `src/` holds the app — `rules.js` (one `RULE_KINDS` entry per rule kind covering validation, scoring, violation text and its Syntax-page docs; `compileRules` parses and validates a state's rules once; the help page is generated from the kind table), `derive.js` (pairing/fairness and per-rule charge history, round charges, violation marks and summaries, shared by scheduler and views), `schedule.js` (hard-rule feasibility by exact backtracking over attribute profiles, then soft-rule optimisation by seeded randomized swap hill-climbing over per-rule cost blocks, taking the compiled rules), `standings.js`, `model.js` (state shapes, input parsing, slot/swap helpers, pure state transitions), `storage.js` (validation, parse/serialize), `ui.js` (pure action reducer mapping actions to `model.js` transitions, store with the undo stack whose label rides on the action, derived snapshot holding compiled rules, violation marks, footer state, standings and round summaries), `app.js` (Preact view rendering the derived snapshot; navigation from the URL hash, form/selection state and import/save/round-generation errors are local), `main.js` (bootstrap, store wiring, immediate persistence, cross-tab sync). `test/` holds the Node test suites and `icons/` the PWA icons. `sw.js`, `index.html` and `manifest.webmanifest` stay at the root for the service worker scope.

To update the vendored files: `npm run deps:update` (bumps to the latest exact versions within the current majors — `preact@10`, `htm@3` — runs `npm run vendor`, then `npm test`). For one package: `npm install -E preact@X && npm run vendor && npm test`. For a major bump, change the major in that script first and update entry paths in the `index.html` import map if upstream renamed its dist files. Review `git diff -- package.json package-lock.json vendor/ index.html`, then commit those paths. `npm run vendor:check` verifies `vendor/` matches the lockfile (useful in CI). `vendor/` is committed; `node_modules/` is only needed for updates.
