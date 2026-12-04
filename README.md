# Tidebound Foundry

A 3D domino-chain puzzle built with Three.js, set in a flooded brass foundry at lamplight. Tap-place brass dominoes on a floor of stone and water within a piece budget, rotate them in discrete 90° taps, then tap TOPPLE: the starter hammer falls, the chain runs cell by cell, and every cast-bronze bell in the chamber must ring in one topple. Placement + rotation is the skill.

**Status: v0.3.0 — M3 feel & juice, live.** Play at https://namdev-muse.github.io/tidebound-foundry/ — 12 hand-crafted chambers with solver-certified pars strictly increasing 6→19, a deterministic chain sim, the water-sink and bell pass-through rules, special-piece sim rules (Splitter / Heavy / Floater) defined and unit-tested but locked in the UI until the M4 economy, a full feedback tier per event (sound + particles + shake + flash + pops + hit-stop within ~100ms), chain ripples that follow every knock, swinging bells with glint spray, a proper water splash, generative music that lifts audibly as bells ring, a live animated menu with a demo chain toppling behind the panels, and a custom stamped-brass UI kit.

![Menu](docs/screenshots/menu-1280x720.png)
![Gameplay](docs/screenshots/gameplay-1280x720.png)

## How to play

- **Place**: click a cell (or move the brass cursor with arrows / WASD and press Space). The ghost piece shows where the domino will sit and which way it faces — placement feedback only, never an outcome preview.
- **Rotate** (ROTATE button or R): turns the ghost — or the piece under the cursor — 90° clockwise. **Remove** (REMOVE mode, right-click, or X) takes a piece back. **Reset** stands every piece back up; placements stay, so failure is cheap.
- **Topple** (TOPPLE button or T): the starter hammer falls onto the first piece. Each falling domino knocks the next cell in its facing direction. A bell struck by the chain **rings and lets the chain pass through**. Ring **every bell** in one topple to clear the chamber.
- **Water**: a domino struck while standing on a flooded cell **sinks** and the chain dies there — with a full splash, ripples and a named cue. Placing on water warns you at once ("it will sink when struck"); the ghost tints teal over water. Route around the water. Iron blocks stop the chain dead; so does an empty cell.
- **Budget**: every chamber limits how many pieces you may place (par+2 or par+3, where par is the solver-certified minimum). Denied placements name their reason — never silence.
- Score: 1000 for the clear, 500 per bell, 100 per unused piece, plus a time bonus. Best score and rank (S/A/B) are saved per chamber; clearing unlocks the next.
- The **?** slots in the piece tray are special pieces the foundry hasn't cast yet (Splitter, Heavy, Floater — their sim rules exist and are unit-tested; the M4 economy unlocks them).

## Chambers (12 chambers, M2 craft)

| # | Chamber | Bells | Budget | Par | Identity |
|---|---------|-------|--------|-----|----------|
| 1 | First Casting | 1 | 9 | 6 | Teaching chamber — straight line from hammer to bell, no water |
| 2 | The Bend | 2 | 10 | 8 | L-bend: one bell on the straight (pass-through), one around the corner (rotate) |
| 3 | High Water | 2 | 12 | 10 | A flooded strip crosses the direct line — route around or the chain sinks |
| 4 | Twin Turns | 2 | 13 | 11 | S-bend: north bell, then south-east — two turns, facings are the skill |
| 5 | Iron Gallery | 2 | 14 | 12 | Iron pillars — weave north bell then south in one chain |
| 6 | The Crossing | 2 | 15 | 13 | Flooded cross bars the straight line — route around (Floater seed) |
| 7 | The Triangle | 3 | 16 | 14 | Three bells in a triangle — one chain visits all three |
| 8 | Flooded Vault | 2 | 17 | 15 | Drowned vault block — skirt south, low bell, then climb (Floater seed) |
| 9 | Serpent Run | 2 | 18 | 16 | Iron walls force a serpent — north, south, north again |
| 10 | Twin Lanes | 3 | 19 | 17 | U-loop: east on top, around the end, west on bottom (Splitter seed) |
| 11 | The Causeway | 2 | 20 | 18 | Dry causeway through a water field — east, north, west (Floater seed) |
| 12 | Grand Casting | 3 | 21 | 19 | Finale: iron + water + three bells — west/north, east across top, south |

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
- Web Audio synth SFX (clink, ratchet, hammer thump, climbing knocks, cast bells pitched per bell, splash + gurgle, clear chime) + generative music that lifts as bells ring (denser ticks, brighter pads, bell-shimmer echoes of the rung bells). Every event fires its full feedback bundle — sound, particles, trauma shake, flash, number pop, hit-stop, plus a chain ripple per knock — within ~100ms. Accessibility toggles: shake %, reduce flashing, text size, high contrast, plus a performance readout and an FPS guard.
- Look: brass / verdigris / dark-teal water / warm lamplight / blackened iron. Stamped brass dominoes with engraved pips (canvas texture), cast-bronze lathe bells on iron frames, a riveted starter hammer, animated water, foundry arches and hanging lamps, ACES tone mapping with a shadow-casting key light. No neon glow anywhere.

## Tests

```sh
npm test            # smoke + bot gates
npm run smoke       # sim rules: chain propagation, bell pass-through, water
                    # sink, splitter/heavy/floater, budget denials, score/
                    # rank/save, par certification, M3 feedback bundles,
                    # version 0.3.0
npm run bot         # anti-slop gates: solver clears all 12 chambers in
                    # exactly par via public inputs; random placement
                    # 0/50 per chamber; straight-line spam fails 2-12;
                    # no-input never clears
npm run render-check  # headless Chromium: menu over live demo, real-click
                      # place/rotate/topple clears chamber 1, denied names
                      # reason, M3 feel (ghost discipline, ripples, water
                      # warning, HUD states), complete + rank + save/unlock,
                      # pause, ?chamber=3 + ?chamber=12, FPS guard, portrait
npm run screenshots   # size sweep 1280x720 / 2560x1080 / 1080x2340
npm run serve         # local server on port 8952
```

## Playtest path (not in the player UI)

- `?chamber=N` jumps straight into chamber N; `?unlock=1` unlocks all chambers; `?seed=N` fixes the run seed.
- `window.__foundry` exposes `version`, `state`, `chambers()`, `solution(n)`, `startChamber(n)`, `placeAt(x,z)`, `rotateAt(x,z)`, `removeAt(x,z)`, `topple()`, `reset()`, `autopilot(on)`, `info()`, `feel()`, `audio()`, `fps()`, `cellScreen(x,z)` for tests and playtests.

## Known issues (v0.3.0)

- **M3 feel & juice.** Full feedback tiers, chain ripples, bell swing/glint, water splash, music lift and the M2 nits (water warning, ghost on denied cells, HUD spacing) are in — the depth systems (salvage economy) and graphics max-out land in M4–M5 of the sprint.
- **Special pieces are locked.** Splitter / Heavy / Floater rules exist in the sim and are unit-tested, but the UI shows them as "?" slots; the M4 salvage economy unlocks them.
- **Portrait framing.** On tall phone aspect ratios the 12-wide floor fits the width, leaving vertical bands above/below — a geometry limit of fitting a wide floor in a narrow viewport.

## License

MIT — see [LICENSE](LICENSE).
