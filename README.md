# RallyUp

Minimal single-screen PWA to run a small tournament (pickleball, etc.).

1. Pick a **format**: **Americano** (avoids repeat matchups) or **Mexicano** (ranked pairings).
2. Pick **teams**: **Fixed** (singles or fixed partner — add a player or a pair like "Alex & Sam" per side; no partner rotation) or **Rotating doubles** (new partners each round).
3. Pick **grouping**: **Open** (no split), **Versus** (two groups play against each other — works with Fixed or Rotating doubles), **Mixed** (two groups, every team one from each — Rotating doubles only), or **Pools** (two or more groups, each group plays only within itself; set the number of groups in Setup; the court budget splits by group size).
4. Press Continue, set courts and add players, then press Start tournament. Rounds show up as you play; press Next round after entering scores.
5. Setup, Standings and each round are accordion panels. Standings stays hidden until the first score is entered; End resets the tournament.
- Enter team scores; standings (win %, point difference +/−, wins, games played) update live.
- Players can be paused/resumed or added late; they join from the next round.
- State is saved in localStorage; works offline after first load.

## Run

Any static file server, e.g.:

```sh
python3 -m http.server 8080
```

Open http://localhost:8080. Tests: `node test.js`.
