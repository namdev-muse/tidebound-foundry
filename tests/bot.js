// Tidebound Foundry v0.5.0 — bot harness (anti-slop gates).
// Run: node tests/bot.js
//
// Gates:
//  - Solver (Dijkstra over chain-head states) clears chambers 1-7 in
//    exactly par pieces, replayed through the public
//    placePiece/rotatePiece/topple inputs — placement + rotation is
//    provably the skill.
//  - M4 economy gate: chambers 8-12 are budgeted BELOW domino par,
//    so the domino-only solver replay CANNOT fit (budget denial) —
//    one-strategy play fails late content. A decision bot that
//    earns salvage on early clears, buys specials at the workbench
//    (respecting unlocks) and replays the curated special solutions
//    through the public inputs clears all 12.
//  - Random-placement bot (fills the budget with random dominoes at
//    random cells/facings, 50 seeds per chamber) clears 0/50 on
//    every chamber: flailing is not routing. A random-specials bot
//    (random types with stock) also clears 0/50 on chambers 8-12.
//  - Straight-line spam (fill the hammer's row facing one direction)
//    clears the teaching chamber 1 but FAILS chambers 2-12: one
//    strategy cannot ring a bell around a bend or across water.
//  - No-input bot (topple with nothing placed / never topple) never
//    clears.
import {
  CHAMBERS, startChamber, solveChamber, placePiece, rotatePiece, topple, settleTopple,
  piecesUsed, bellsRungCount, cellAt, CELL, DIR_ORDER, cellKey, GRID_W, GRID_D, mulberry32,
  SPECIAL_SOLUTIONS, ECONOMY, buyPiece, salvageForClear, rankFor, recordBest, defaultSave,
} from '../physics.js';

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('  PASS ' + name);
  else { failed++; console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

// Replay solver placements through the public inputs: place facing
// the default E, then rotate tap by tap to the target facing.
function playPlacements(sim, placements) {
  for (const p of placements) {
    const out = placePiece(sim, p.x, p.z, p.type || 'domino', 'E');
    if (out !== 'ok') return out;
    let guard = 0;
    while (sim.pieces.get(cellKey(p.x, p.z)).dir !== p.dir && guard++ < 4) {
      const r = rotatePiece(sim, p.x, p.z);
      if (r !== 'ok') return r;
    }
  }
  sim.events.length = 0;
  const t = topple(sim);
  if (t !== 'toppled') return t;
  settleTopple(sim);
  sim.events.length = 0;
  return 'ok';
}

// ---------------------------------------------------------------- solver gate
for (const chamber of CHAMBERS) {
  const t0 = Date.now();
  const sol = solveChamber(chamber);
  check(`chamber ${chamber.id} ${chamber.name}: solver certifies par ${chamber.par}`,
    sol.cleared && sol.pieces === chamber.par,
    `pieces=${sol.pieces} cleared=${sol.cleared}`);
  const sim = startChamber(chamber.id, 1);
  const out = playPlacements(sim, sol.placements);
  if (chamber.id <= 7) {
    check(`chamber ${chamber.id}: solver placements replayed via public place/rotate/topple clear the chamber`,
      out === 'ok' && sim.phase === 'won',
      `out=${out} phase=${sim.phase} rung=${bellsRungCount(sim)}/${chamber.bells.length}`);
    check(`chamber ${chamber.id}: replay uses exactly par pieces`,
      piecesUsed(sim) === chamber.par, `used=${piecesUsed(sim)}`);
  } else {
    check(`chamber ${chamber.id}: domino-only replay CANNOT fit the budget (M4 economy gate)`,
      out === 'budget' && sim.phase !== 'won',
      `out=${out} phase=${sim.phase} used=${piecesUsed(sim)} budget=${chamber.budget}`);
  }
  console.log(`    (solver ${Date.now() - t0}ms, score ${sim.score}, placements ${sol.placements.map((p) => `(${p.x},${p.z})${p.dir}`).join(' ')})`);
}

// ---------------------------------------------------------------- decision bot (M4)
// Full campaign through the real economy: clear 1-7 with the domino
// solver (earning salvage), buy exactly the specials the gated
// chambers need (unlocks respected), clear 8-12 with the curated
// special solutions via public inputs + stock.
{
  const save = defaultSave();
  let earnedTotal = 0;
  let spentTotal = 0;
  const buyPlan = { 8: ['heavy', 'heavy'], 9: ['heavy', 'heavy'], 10: ['heavy'], 11: ['floater', 'floater', 'floater'], 12: ['splitter', 'heavy', 'heavy'] };
  for (const chamber of CHAMBERS) {
    for (const t of buyPlan[chamber.id] || []) {
      const out = buyPiece(save, t);
      check(`decision bot: buys ${t} before chamber ${chamber.id} (unlocked + affordable)`, out === 'ok', `out=${out} salvage=${save.salvage}`);
      spentTotal += ECONOMY.price[t];
    }
    const sim = startChamber(chamber.id, 1, { stock: { ...save.stock } });
    const placements = chamber.id <= 7 ? solveChamber(chamber).placements : SPECIAL_SOLUTIONS[chamber.id];
    const out = playPlacements(sim, placements);
    check(`decision bot: clears chamber ${chamber.id} ${chamber.name} via public inputs`,
      out === 'ok' && sim.phase === 'won', `out=${out} phase=${sim.phase} rung=${bellsRungCount(sim)}/${chamber.bells.length}`);
    if (sim.phase === 'won') {
      const firstClear = !(save.best[chamber.id] && save.best[chamber.id].rank);
      const earned = salvageForClear(chamber, rankFor(sim), firstClear);
      earnedTotal += earned;
      recordBest(save, chamber.id, { won: true, score: sim.score, time: sim.time, rank: rankFor(sim) });
      save.salvage += earned;
      save.stock = { ...sim.stock };
    }
    check(`decision bot: salvage never negative after chamber ${chamber.id}`, save.salvage >= 0, `salvage=${save.salvage}`);
  }
  console.log(`    (decision bot campaign: earned ⚙${earnedTotal}, spent ⚙${spentTotal}, balance ⚙${save.salvage})`);
  check('decision bot: campaign ends solvent with all 12 cleared',
    CHAMBERS.every((c) => save.best[c.id] && save.best[c.id].rank) && save.salvage >= 0);
}

// ---------------------------------------------------------------- no-input
for (const chamber of CHAMBERS) {
  const sim = startChamber(chamber.id, 1);
  topple(sim);
  settleTopple(sim);
  check(`chamber ${chamber.id}: no-input bot (empty topple) never clears`,
    sim.phase === 'placing' && bellsRungCount(sim) === 0,
    `phase=${sim.phase} rung=${bellsRungCount(sim)}`);
  const idle = startChamber(chamber.id, 1);
  check(`chamber ${chamber.id}: never-topple bot never clears`,
    idle.phase === 'placing' && bellsRungCount(idle) === 0);
}

// ---------------------------------------------------------------- random placement
for (const chamber of CHAMBERS) {
  let wins = 0;
  const SEEDS = 50;
  const placeable = [];
  for (let z = 0; z < GRID_D; z++) {
    for (let x = 0; x < GRID_W; x++) {
      const c = cellAt(chamber, x, z);
      if (c === CELL.DRY || c === CELL.WATER) placeable.push({ x, z });
    }
  }
  for (let s = 0; s < SEEDS; s++) {
    const rng = mulberry32(7000 + s * 131 + chamber.id * 17);
    const sim = startChamber(chamber.id, 1);
    const cells = [...placeable];
    // Fisher-Yates with the seeded rng, take budget-many cells.
    for (let i = cells.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [cells[i], cells[j]] = [cells[j], cells[i]];
    }
    for (const cell of cells.slice(0, chamber.budget)) {
      placePiece(sim, cell.x, cell.z, 'domino', DIR_ORDER[Math.floor(rng() * 4)]);
    }
    sim.events.length = 0;
    topple(sim);
    settleTopple(sim);
    if (sim.phase === 'won') wins++;
  }
  check(`chamber ${chamber.id}: random-placement bot clears 0/${SEEDS}`, wins === 0, `wins=${wins}`);
}

// ---------------------------------------------------------------- random specials (M4)
// Flailing WITH specials must fail too: random types at random cells
// with a full stock on the gated chambers.
for (const chamber of CHAMBERS.slice(7)) {
  let wins = 0;
  const SEEDS = 50;
  const placeable = [];
  for (let z = 0; z < GRID_D; z++) {
    for (let x = 0; x < GRID_W; x++) {
      const c = cellAt(chamber, x, z);
      if (c === CELL.DRY || c === CELL.WATER) placeable.push({ x, z });
    }
  }
  const TYPES = ['domino', 'splitter', 'heavy', 'floater'];
  for (let s = 0; s < SEEDS; s++) {
    const rng = mulberry32(91000 + s * 271 + chamber.id * 31);
    const sim = startChamber(chamber.id, 1, { stock: { splitter: 99, heavy: 99, floater: 99 } });
    const cells = [...placeable];
    for (let i = cells.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [cells[i], cells[j]] = [cells[j], cells[i]];
    }
    for (const cell of cells.slice(0, chamber.budget)) {
      placePiece(sim, cell.x, cell.z, TYPES[Math.floor(rng() * 4)], DIR_ORDER[Math.floor(rng() * 4)]);
    }
    sim.events.length = 0;
    topple(sim);
    settleTopple(sim);
    if (sim.phase === 'won') wins++;
  }
  check(`chamber ${chamber.id}: random-specials bot clears 0/${SEEDS}`, wins === 0, `wins=${wins}`);
}

// ---------------------------------------------------------------- straight-line spam
for (const chamber of CHAMBERS) {
  const sim = startChamber(chamber.id, 1);
  const h = chamber.hammer;
  // Fill the hammer's row, every placeable cell facing the hammer's
  // direction, until the budget is spent.
  for (let x = 0; x < GRID_W; x++) {
    const c = cellAt(chamber, x, h.z);
    if (c === CELL.DRY || c === CELL.WATER) placePiece(sim, x, h.z, 'domino', h.dir);
  }
  sim.events.length = 0;
  topple(sim);
  settleTopple(sim);
  if (chamber.id === 1) {
    check(`chamber 1: straight-line spam clears the teaching chamber (by design)`,
      sim.phase === 'won', `phase=${sim.phase} rung=${bellsRungCount(sim)}/${chamber.bells.length}`);
  } else {
    check(`chamber ${chamber.id}: straight-line spam FAILS`,
      sim.phase !== 'won', `phase=${sim.phase} rung=${bellsRungCount(sim)}/${chamber.bells.length}`);
  }
}

if (failed > 0) { console.error(`bot: ${failed} failure(s)`); process.exit(1); }
console.log('bot: all gates pass');
