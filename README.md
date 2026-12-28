# RallyUp

Minimal single-screen PWA to run a small tournament (pickleball, etc.).

1. Pick a **format**: **Americano** (avoids repeat matchups), **Mexicano** (ranked pairings) or **Swiss** (level matchups).
2. Pick **teams**: **Rotating** (new partners each round), **Mixed** (rotating doubles, every team one from each of two classes), **Fixed** (pre-entered pairs — enter both names per team), or **Singles** (one player per side).
3. Pick **groups**: **Open** (no split), **Pools** (two or more groups, each group plays only within itself; set the number of groups in Setup; the court budget splits by group size), or **Versus** (two groups play against each other). Teams and groups are independent — e.g. Mixed + Pools, or Mixed + Versus.
4. Press Continue, set courts and add players, then press Start tournament. Rounds show up as you play; press Next round after entering scores.
5. Setup, Standings and each round are accordion panels. Standings appears once the tournament has started; End resets the tournament.
- Enter team scores; standings (win %, point difference +/−, wins, games played) update live.
- Players can be paused/resumed or added late; they join from the next round.
- In Setup, Mixed shows two class columns per group (class names are editable once for the tournament); Fixed shows two name fields per team.
- Setup can import players from a CSV file and export the current roster to `rallyup-players.csv`.
- State is saved in localStorage; works offline after first load.

## Player CSV format

Simple CSV, one row per player (or per fixed pair). Header row:

```csv
name,group,class,partner
Alice,1,1,
Bob,1,2,
Carol,2,1,
Dave,2,2,
```

- `name` — required. Quote fields containing commas or quotes (`"Smith, Ann"`).
- `group` — optional, 1-based group number. Defaults to group 1.
- `class` — optional, `1` or `2` (Mixed mode). Defaults to 1.
- `partner` — fixed pairs only: second member of the pair, e.g. `Alice,Bob` as `Alice,,,Bob`. Rows without a partner are skipped in Fixed mode.
- Columns may be in any order. A file with no header row (e.g. one name per line) imports names only.
- Duplicate players/pairs (ignoring case, whitespace and pair member order) are skipped; the count is shown after import.

## Run

Any static file server, e.g.:

```sh
python3 -m http.server 8080
```

Open http://localhost:8080. Tests: `node test.js`.
