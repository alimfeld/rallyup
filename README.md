# RallyUp

Minimal single-screen PWA to run a small tournament (pickleball, etc.).

1. On the Setup screen pick **Format**: **Doubles** (two players per side, teams picked each round) or **Fixed sides** (one player or pair per side — `Alice` or `Alice & Bob`), set courts, add players and optionally add rules, then press **Start tournament**.
2. Enter scores on the Play screen; standings update live. The footer action **Generate next round** lives on the Play screen (when scores are required by a rules objective, they must be entered first).
3. After Start, the Play header shows **Standings** and **Setup** icons; those screens show an **X** to return to Play (Setup edits apply live). **Clear all rounds & scores** lives at the bottom of Setup only after Start (keeps format, players and rules; resumes paused players and returns to Setup).
4. **Play** shows the current round as cards (matches plus bench), with earlier rounds under **Past rounds**; latest first. Scores stay editable in any round.

## Players and tags

Each entry is one line: a name plus optional trailing `#tags`.

```
Alice #f #club1
Bob #m #club2
Alice & Bob #club1
```

- `#` cannot appear in a name; tags are whitespace-separated words starting with `#`, case-insensitive, letters/digits/`_`/`-`. An entry with no tags is fine and unconstrained.
- In **Fixed sides**, each line is one side (a single player or a pair — opaque to the app). In **Doubles**, each line is one player.
- Select a player or side chip to edit its name/tags; the icon on the chip pauses/resumes played players or removes unplayed ones. Played players can be paused/resumed or have tags edited at any time.

## Rules (optional)

Rule syntax and examples are in the **Syntax** dialog next to the Rules heading. One rule per line, keywords case-insensitive, blank lines ignored. **Line order is priority: higher lines win.** Write `hard:` to enforce a tag rule; everything else is a soft preference. Built-in fairness and repeat rules are ordinary lines prefilled for a new tournament — delete a line to turn it off, move it to re-rank it.

```
hard: #m with #f
#club1 against #club2
#club1 not against #club1
#m not with #m
balance teams
balance matches
```

- **`#a with #b` / `#a not with #b`** — partner rules (Doubles only), symmetric: every member tagged `#a` must have a partner tagged `#b` (and vice versa); `not` forbids the two tags being partners (same tag: no two `#a` partners).
- **`#a against #b` / `#a not against #b`** — opponent rules (both modes), symmetric: teams tagged `#a` must face teams tagged `#b` (and vice versa); `not` forbids the matchup.
- **`equal games`** — spread games played evenly; measured by rounds missed while eligible so late joiners and paused players start level.
- **`bench fairly`** — avoid benching someone twice in a row while avoidable, then rest whoever has gone longest without a rest.
- **`not repeat partner`** (Doubles only) / **`not repeat opponent`** — avoid repeat pairings; unavoidable repeats spread evenly.
- **`spread rule breaks`** — spread unavoidable soft-rule violations across players over rounds.
- **`balance teams` / `balance matches`** — standings objectives: even combined strength across all teams in the round (`balance teams`, Doubles only) or close opponents within each match (`balance matches`). Strength is combined standings rank; scores are required before generating the next round while either objective is present.
- `#a with #b` and `#a against #b` are mutual, so strict cross-club matches need only `#club1 against #club2`; a team carrying both tags requires its partner/opponent to satisfy both.

Default prefill for a new tournament (Doubles; Fixed sides omits `not repeat partner`):

```
equal games
bench fairly
not repeat partner
not repeat opponent
spread rule breaks
```

Insert your own rule above `not repeat partner` (Fixed sides: `not repeat opponent`) to outrank repeats, above `bench fairly` to outrank fairness. Fairness, repeat and balance rules cannot be `hard:`.

**Validation:** syntax errors and mode-mismatched rules (partner rules / `balance teams` in Fixed sides) block Start; rules referencing tags no active player has show a warning only.

## Scheduling behaviour

- Rules are evaluated in line order: hard rules (never violated) → soft rules top to bottom. If hard rules cannot all be met, the round is not generated and the hard rules are named.
- A joining or returning player is treated as just rested, so they play their first round before the bench rules can pick them.
- When the candidate space is small the best arrangement is found exactly; larger fields use time-capped randomized search plus a hard-rule feasibility search.
- Every soft rule that counts violations reports them: each match card shows a single warning on the court-badge line when any rule is violated (red if hard). Click it for a human-readable list of the violations on that court.
- Rules can be edited before Start and between rounds, applying only to future rounds. If hard rules force fewer legal matches than courts, the round simply has fewer matches.
- In the last round, players on a side with no score yet and on the bench can be hand-edited: select two of them to swap. Violations (hard rules shown in red) and charges are recalculated with the rules and player tags that round was generated under; swapping locks for a side as soon as its score is entered, and swapping is only available in the last round. Scores remain editable in any round.
- State is saved in localStorage (`rallyup-v6`). No legacy compatibility.

## Run

Any static file server, e.g.:

```sh
python3 -m http.server 8080
```

Open http://localhost:8080. Tests: `node test.js`.
