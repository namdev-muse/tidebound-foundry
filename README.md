# Tidebound Foundry

A 3D domino-chain puzzle built with Three.js, set in a flooded brass foundry at lamplight. Tap-place brass dominoes on a floor of stone and water within a piece budget, rotate them in discrete 90° taps, then tap TOPPLE: the starter hammer falls, the chain runs cell by cell, and every cast-bronze bell in the chamber must ring in one topple. Placement + rotation is the skill.

**Status: v1.0.0 — release, live.** Play at https://namdev-muse.github.io/tidebound-foundry/ — 12 hand-crafted chambers with solver-certified pars strictly increasing 6→19, a deterministic chain sim, the water-sink and bell pass-through rules, and a **salvage economy**: rung bells pay brass salvage, spent at the Workbench on special pieces (Floater stands on water, Heavy jumps two cells and knocks through water, Splitter falls three ways) with real allocation tradeoffs. Chambers 8–12 are budgeted below domino par, so domino-only play provably cannot clear them — the economy decides the late game. A salvage cog pile and a rack of owned specials sit on the workbench bench in the world. Plus: a full feedback tier per event, chain ripples, swinging bells, generative music that lifts as bells ring, a live animated menu, and a custom stamped-brass UI kit. M5 adds the PEAK presentation pass: selective bloom on the lamplight and bell glints only, a layered foundry world (foreground crates/barrels, a flickering forge furnace, pipe runs, pillars, puddles, drifting mist, far drowned-daylight windows), authored castings (plinth + rivets + verdigris patina on the dominoes, crown loops and sound bows on the bells, a riveted striking face on the hammer), and a showpiece menu with a shimmering stamped title, staggered plate entrances and hand-drawn piece icons.

![Menu](docs/screenshots/menu-1280x720.png)
![Gameplay](docs/screenshots/gameplay-1280x720.png)

## How to play

- **Place**: click a cell (or move the brass cursor with arrows / WASD and press Space). The ghost piece shows where the domino will sit and which way it faces — placement feedback only, never an outcome preview.
- **Rotate** (ROTATE button or R): turns the ghost — or the piece under the cursor — 90° clockwise. **Remove** (REMOVE mode, right-click, or X) takes a piece back. **Reset** stands every piece back up; placements stay, so failure is cheap.
- **Topple** (TOPPLE button or T): the starter hammer falls onto the first piece. Each falling domino knocks the next cell in its facing direction. A bell struck by the chain **rings and lets the chain pass through**. Ring **every bell** in one topple to clear the chamber.
- **Water**: a domino struck while standing on a flooded cell **sinks** and the chain dies there — with a full splash, ripples and a named cue. Placing on water warns you at once ("it will sink when struck"); the ghost tints teal over water. Route around the water — or cross it with specials (below). Iron blocks stop the chain dead; so does an empty cell.
- **Budget**: every chamber limits how many pieces you may place. Chambers 1–7 sit at par+2/par+3 (par = solver-certified domino minimum); chambers 8–12 sit **below** domino par — dominoes alone cannot fit. Denied placements name their reason — never silence.
- Score: 1000 for the clear, 500 per bell, 100 per unused piece, plus a time bonus. Best score and rank (S/A/B) are saved per chamber; clearing unlocks the next.
- **Salvage & special pieces**: rung bells pay salvage (⚙30/bell + ⚙20 clear + rank bonus; replays pay ⚙10/bell). Spend it at the **Workbench** (menu or after a clear) on **Floater** (⚙50, stands on water; unlocks after chamber 3), **Heavy** (⚙80, jumps two cells and knocks through water — a bell jumped over does not ring; after chamber 5) and **Splitter** (⚙110, falls forward + both sides at once, sinks on water; after chamber 7). Placing spends one from stock, removing refunds it. Keys 1–4 pick the piece. Your cog pile and rack of owned specials stand on the workbench bench in the 3D world.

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
| 8 | Flooded Vault | 2 | 14 | 15 | Drowned vault block — budget below par: cross the water with Floaters/Heavies |
| 9 | Serpent Run | 2 | 12 | 16 | Iron serpent — Heavy jumps shorten the legs (mind the jumped bell) |
| 10 | Twin Lanes | 3 | 16 | 17 | U-loop too long for the budget — jump the iron spine or fork the lanes |
| 11 | The Causeway | 2 | 12 | 18 | The dry causeway cannot fit — cross the water field itself on Floaters |
| 12 | Grand Casting | 3 | 15 | 19 | Finale: fork the top row with a Splitter, jump the gaps, cross the water |

Pars are certified by a Dijkstra solver over chain-head states and replayed through the public `placePiece`/`rotatePiece`/`topple` inputs in the bot harness. Early budgets sit at par+2/par+3 so random placement cannot flail into a win; late budgets sit below par so the salvage economy is load-bearing (the decision bot proves a solvent campaign clears all 12).

## Chain rules (documented, deterministic)

- A struck domino falls in its facing direction and triggers the cell in front of it.
- A bell rings when struck; the chain continues past it to the next cell in the same direction.
- A normal domino (or splitter) on water **sinks** when struck — chain stops. A **floater** stands on water and falls normally. A **heavy** knocks **through** water: struck on a flooded cell it still falls and jumps.
- **Splitter**: when struck, triggers three cells — forward, left-perpendicular, right-perpendicular — in that order.
- **Heavy**: when struck, triggers the cell **two ahead**, jumping over the adjacent cell (a bell jumped over does not ring).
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
- Look: brass / verdigris / dark-teal water / warm lamplight / blackened iron. Stamped brass dominoes with engraved pips and verdigris patina (canvas texture), cast-bronze lathe bells with crown loops and patina bands on iron frames, a riveted starter hammer with a brass striking face, animated water, a layered foundry world (arches, furnace, pipes, pillars, puddles, mist, far windows), ACES tone mapping, a shadow-casting key light, environment lighting, and selective bloom (lamplight + bell glints only — the FPS guard sheds bloom first, then render scale, then shadows). No neon glow anywhere.

## Tests

```sh
npm test            # smoke + bot gates
npm run smoke       # sim rules: chain propagation, bell pass-through, water
                    # sink, splitter/heavy/floater, budget denials, score/
                    # rank/save, par certification, M3 feedback bundles,
                    # M4 economy (salvage/stock/unlocks/water modifiers),
                    # version 1.0.0
npm run bot         # anti-slop gates: solver clears chambers 1-7 in par;
                    # domino-only cannot fit 8-12 (M4 gate); decision bot
                    # earns/buys/clears all 12 solvent; random + random-
                    # specials 0/50; straight-line spam fails 2-12;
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

## Known issues (v1.0.0)

- **Release build.** The M5 PEAK pass (selective bloom, layered world, authored castings, showpiece menu) scored 2.7 average with no category below 2 — v1.0.0 is the M5 playtested build with release hygiene only (version bump, docs, screenshots); no gameplay, feel or UI code changed from v0.5.0. See the milestone log for the scored evidence and the final live playthrough verdict.
- **N/S chevron occlusion.** On some camera angles the north/south facing chevrons on placed pieces can be partly occluded by the piece in front — readable in playtests, noted as a non-blocking nit.
- **Software-rendered test browsers run slowly** (~3fps under swiftshader); the FPS guard sheds bloom → render scale → shadows to compensate. Real-GPU play is unaffected.
- **Late budgets are tight by design.** Chambers 8–12 cannot be cleared with dominoes alone; if you reach them without salvage, replay earlier chambers (⚙10/bell) or chase better ranks (rank bonus) to afford the castings.
- **Portrait framing.** On tall phone aspect ratios the 12-wide floor fits the width, leaving vertical bands above/below — a geometry limit of fitting a wide floor in a narrow viewport.

## License

MIT — see [LICENSE](LICENSE).
