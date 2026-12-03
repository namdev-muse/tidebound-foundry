# Tidebound Foundry — devlog

## v0.2.0 — M2 chamber craft (2026-12-04)

Twelve hand-crafted chambers with solver-certified pars strictly increasing 6, 8, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19 (increments ≤2, no cliff), budgets at par+2 (teaching chamber par+3). Chambers 2–3 retuned to fit the curve (The Bend par 6→8, High Water par 11→10); chambers 4–12 new: Twin Turns (S-bend), Iron Gallery (pillars), The Crossing (flooded cross), The Triangle (3 bells), Flooded Vault (drowned block), Serpent Run (iron zigzag), Twin Lanes (U-loop, 3 bells), The Causeway (dry lanes through water), Grand Casting (iron + water + 3 bells). M4 seeds planted: flooded cross/vault/causeway/Grand-Casting gap for Floaters, twin-lane U-junction and Grand-Casting top junction for Splitters — all still domino-solvable now, so M4 can raise water/tighten budgets to make specials necessary. Solver reuses no cell on any chamber (layouts avoid backtrack dead-ends the Dijkstra head-state solver cannot model). Gates: smoke + bot (solver clears all 12 in exactly par via public inputs; random 0/50, straight-line spam fails 2–12, no-input never clears), headless render check + size sweep, live tap-only FUN playtest on an early/mid/late spread — details in the milestone log.

## v0.1.0 — M1 core (2026-12-04, local build)

First build of Tidebound Foundry, game #24 in the sprint chain (second 3D game of the next loop). Built locally by the Iron Salvo finale run; the GitHub repo, Pages deploy and live FUN playtest land at the first milestone run.

**The game**: 3D domino-chain puzzle in a flooded brass foundry. Tap-place brass dominoes on a 12×9 floor (dry stone, water, iron blocks, bells, one starter hammer) within a piece budget, rotate in discrete 90° taps, then TOPPLE: the hammer falls, each domino knocks the next cell in its facing direction, bells ring and pass the chain through, water sinks struck pieces. Ring every bell in one topple to clear the chamber. Score: 1000 clear + 500/bell + 100/unused piece + time bonus; best + S/A/B rank saved per chamber.

**What's in M1**:
- Pure deterministic sim (`physics.js`): chain resolution with bell pass-through, water-sink rule, iron/empty/edge stops, fallen-once guard; special-piece rules (Splitter = forward + both perpendiculars, Heavy = triggers two ahead jumping one cell, Floater = stands on water) defined and unit-tested but locked in the UI; named denials for every refused input.
- Dijkstra solver over chain-head states (x, z, dir, rungMask) certifying par: First Casting par 6, The Bend par 6, High Water par 11; budgets par+3/par+2/par+2. Solver placements replayed through the public place/rotate/topple inputs in the bot harness.
- 3 hand-crafted chambers with distinct identities (straight line → L-bend with bell pass-through → water route-around).
- Live 3D menu with a demo chain placing + toppling on a loop behind the panels, screen stack (menu / chambers / how to play / settings / pause / complete), HUD (bells, piece pips, score, time), ghost + cursor placement feedback, piece tray with visible locked "?" slots.
- Authored forms: stamped brass dominoes with engraved pip canvas texture, cast-bronze lathe bells on iron frames, riveted starter hammer, stone floor with canvas variation, animated water, foundry arches + hanging chains + warm lamp points, ACES tone mapping, shadow-casting key light, fog for depth only. Custom stamped-brass UI kit — no generic defaults, no neon.
- Feedback bundles per event (sound/particles/shake/flash/pop/hit-stop), Web Audio synth (clink, knock, bell, splash, chime) + generative music lifting with bells rung, accessibility toggles, FPS guard.
- Tests: smoke (137 checks), bot anti-slop gates, headless render check (real-click clear of chamber 1), size-sweep screenshots.

**Design rules kept**: NO chain preview or outcome oracle of any kind (Orbit lesson) — the ghost shows placement + facing only. Discrete taps only, never holds (Tide/Cycle lessons). Every denied input names its reason (Tide lesson).

**Gates (local)**: smoke 137/137; solver clears all 3 chambers in exactly par (6/6/11) replayed via public inputs; random-placement bot 0/50 per chamber; straight-line spam clears the teaching chamber but fails chambers 2–3; no-input never clears; render check + size sweep results in the milestone log.

**Honest limits**: no human hand has played this yet. The FUN verdict rests on the solver + eye-checks until the first milestone live playtest. Watch in that playtest: whether cell tapping + ghost facing reads clearly at a glance, and whether the chain animation pace feels snappy rather than slow on the 11-piece chamber.
