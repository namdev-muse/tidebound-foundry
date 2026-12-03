# Tidebound Foundry

A 3D domino-chain puzzle built with Three.js, set in a flooded brass foundry at lamplight. Tap-place brass dominoes on a floor of stone and water within a piece budget, rotate them in discrete 90° taps, then tap TOPPLE: the starter hammer falls, the chain runs cell by cell, and every cast-bronze bell in the chamber must ring in one topple. Placement + rotation is the skill.

**Status: v0.1.0 — M1 core, live.** Play at https://namdev-muse.github.io/tidebound-foundry/ — the M1 core ships 3 hand-crafted chambers (First Casting / The Bend / High Water), a deterministic chain sim with solver-certified pars, the water-sink and bell pass-through rules, special-piece sim rules (Splitter / Heavy / Floater) defined and unit-tested but locked in the UI until the M4 economy, a live animated menu with a demo chain toppling behind the panels, and a custom stamped-brass UI kit.

![Menu](docs/screenshots/menu-1280x720.png)
![Gameplay](docs/screenshots/gameplay-1280x720.png)

## How to play

- **Place**: click a cell (or move the brass cursor with arrows / WASD and press Space). The ghost piece shows where the domino will sit and which way it faces — placement feedback only, never an outcome preview.
- **Rotate** (ROTATE button or R): turns the ghost — or the piece under the cursor — 90° clockwise. **Remove** (REMOVE mode, right-click, or X) takes a piece back. **Reset** stands every piece back up; placements stay, so failure is cheap.
- **Topple** (TOPPLE button or T): the starter hammer falls onto the first piece. Each falling domino knocks the next cell in its facing direction. A bell struck by the chain **rings and lets the chain pass through**. Ring **every bell** in one topple to clear the chamber.
- **Water**: a domino struck while standing on a flooded cell **sinks** and the chain dies there. Route around the water. Iron blocks stop the chain dead; so does an empty cell.
- **Budget**: every chamber limits how many pieces you may place (par+2 or par+3, where par is the solver-certified minimum). Denied placements name their reason — never silence.
- Score: 1000 for the clear, 500 per bell, 100 per unused piece, plus a time bonus. Best score and rank (S/A/B) are saved per chamber; clearing unlocks the next.
- The **?** slots in the piece tray are special pieces the foundry hasn't cast yet (Splitter, Heavy, Floater — their sim rules exist and are unit-tested; the M4 economy unlocks them).

## Chambers (M1 — 3 chambers)

| # | Chamber | Bells | Budget | Par | Identity |
|---|---------|-------|--------|-----|----------|
| 1 | First Casting | 1 | 9 | 6 | Teaching chamber — straight line from hammer to bell, no water |
| 2 | The Bend | 2 | 8 | 6 | L-bend: one bell on the straight (pass-through), one around the corner (rotate) |
| 3 | High Water | 2 | 13 | 11 | A flooded strip crosses the direct line — route around or the chain sinks |

Pars are certified by a Dijkstra solver over chain-head states and replayed through the public `placePiece`/`rotatePiece`/`topple` inputs in the bot harness. Budgets sit at par+2/par+3 so random placement cannot flail into a win.

## Chain rules (documented, deterministic)

- A struck domino falls in its facing direction and triggers the cell in front of it.
- A bell rings when struck; the chain continues past it to the next cell in the same direction.
- A normal domino (or splitter/heavy) on water **sinks** when struck — chain stops. A **floater** stands on water and falls normally.
- **Splitter** (locked in M1 UI): when struck, triggers three cells — forward, left-perpendicular, right-perpendicular — in that order.
- **Heavy** (locked in M1 UI): when struck, triggers the cell **two ahead**, jumping over the adjacent cell (a bell jumped over does not ring).
- Every piece falls at most once per topple; a chain that reaches a fallen piece stops.
- No oracle: no chain preview, no "will it ring" indicator. The topple animation is the feedback.

## Design rules

- **One verb: place.** Discrete taps only, never holds — so tap-only playtest tooling can genuinely play it.
- **Teach at first contact**: chamber 1 is a straight line, chamber 2 teaches rotation at a bend, chamber 3 teaches water. Failure is cheap (instant reset, placements stay).
- **Every denied input names its reason** (occupied, iron, bell, hammer, budget, locked…) — never silence.
- Deterministic sim: pure chain resolution in `physics.js`, no randomness.

## Tech

- Three.js 0.160.0 via import map (pinned CDN module), no build step, static files.
- `physics.js` is a pure, deterministic simulation core (no DOM/Three.js). `game.js` is the presentation layer (rendering, input, audio, feel, screen stack).
- Web Audio synth SFX (clink, knock, bell, splash) + generative music that lifts as bells ring. Accessibility toggles: shake %, reduce flashing, text size, high contrast, plus a performance readout and an FPS guard.
- Look: brass / verdigris / dark-teal water / warm lamplight / blackened iron. Stamped brass dominoes with engraved pips (canvas texture), cast-bronze lathe bells on iron frames, a riveted starter hammer, animated water, foundry arches and hanging lamps, ACES tone mapping with a shadow-casting key light. No neon glow anywhere.

## Tests

```sh
npm test            # smoke + bot gates
npm run smoke       # sim rules: chain propagation, bell pass-through, water
                    # sink, splitter/heavy/floater, budget denials, score/
                    # rank/save, par certification, version 0.1.0
npm run bot         # anti-slop gates: solver clears all 3 chambers in
                    # exactly par via public inputs; random placement
                    # 0/50 per chamber; straight-line spam fails 2-3;
                    # no-input never clears
npm run render-check  # headless Chromium: menu over live demo, real-click
                      # place/rotate/topple clears chamber 1, denied names
                      # reason, complete + rank + save/unlock, pause,
                      # ?chamber=3, FPS guard, portrait
npm run screenshots   # size sweep 1280x720 / 2560x1080 / 1080x2340
npm run serve         # local server on port 8952
```

## Playtest path (not in the player UI)

- `?chamber=N` jumps straight into chamber N; `?unlock=1` unlocks all chambers; `?seed=N` fixes the run seed.
- `window.__foundry` exposes `version`, `state`, `chambers()`, `solution(n)`, `startChamber(n)`, `placeAt(x,z)`, `rotateAt(x,z)`, `removeAt(x,z)`, `topple()`, `reset()`, `autopilot(on)`, `info()`, `feel()`, `audio()`, `fps()`, `cellScreen(x,z)` for tests and playtests.

## Known issues (v0.1.0)

- **First live build (M1 core).** Three chambers only — the full 12-chamber curve, feel pass, depth systems and graphics max-out land in M2–M5 of the sprint.
- **Special pieces are locked.** Splitter / Heavy / Floater rules exist in the sim and are unit-tested, but the UI shows them as "?" slots; the M4 salvage economy unlocks them.
- **Portrait framing.** On tall phone aspect ratios the 12-wide floor fits the width, leaving vertical bands above/below — a geometry limit of fitting a wide floor in a narrow viewport.

## License

MIT — see [LICENSE](LICENSE).
