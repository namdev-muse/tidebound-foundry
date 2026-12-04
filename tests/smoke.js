// Tidebound Foundry v1.0.0 — smoke tests for the pure sim (physics.js).
// Run: node tests/smoke.js
import {
  VERSION, GRID_W, GRID_D, CELL, DIRS, DIR_ORDER, rotateDir, cellKey,
  PIECE_TYPES, LOCKED_TYPES, SPECIAL_TYPES, SCORE,
  ECONOMY, isSpecialUnlocked, salvageForClear, buyPiece,
  CHAMBERS, chamberById, cellAt,
  simulateChain, solveChamber, solveSpecial, SPECIAL_SOLUTIONS,
  createSim, startChamber, piecesUsed, bellsRungCount, liveScore,
  placePiece, rotatePiece, removePiece, topple, settleTopple, resetPieces, step,
  rankFor,
  defaultSave, serializeSave, parseSave, recordBest, isChamberUnlocked,
  FEEDBACK, FEEDBACK_TIERS, FEEDBACK_LAYERS,
} from '../physics.js';

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name); }
  else { failed++; console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

function pieceMap(list) {
  const m = new Map();
  for (const p of list) m.set(cellKey(p.x, p.z), { type: p.type || 'domino', dir: p.dir || 'E' });
  return m;
}

console.log('smoke: Tidebound Foundry ' + VERSION);
check('version is 1.0.0', VERSION === '1.0.0', VERSION);
check('12 chambers defined', CHAMBERS.length === 12);
check('chamber ids run 1..12 in order', CHAMBERS.every((c, i) => c.id === i + 1),
  CHAMBERS.map((c) => c.id).join(','));
check('chamber names are distinct', new Set(CHAMBERS.map((c) => c.name)).size === CHAMBERS.length);
check('chamber accents are distinct', new Set(CHAMBERS.map((c) => c.accent)).size === CHAMBERS.length);
check('grid is 12x9', GRID_W === 12 && GRID_D === 9);
check('M4 budgets: chambers 1-7 are par+2/par+3, chambers 8-12 sit BELOW domino par (economy gate)',
  CHAMBERS.slice(0, 7).every((c) => c.budget === c.par + 2 || c.budget === c.par + 3) &&
  CHAMBERS.slice(7).every((c) => c.budget < c.par),
  CHAMBERS.map((c) => `${c.budget} vs par ${c.par}`).join(' '));
check('M4 late chambers name the system they need', CHAMBERS.slice(7).every((c) => typeof c.needs === 'string' && c.needs.length > 0));
check('every par is > 1 (no one-piece chamber)', CHAMBERS.every((c) => c.par > 1));
check('chamber 1 has 1 bell, chambers 2-3 have 2',
  CHAMBERS[0].bells.length === 1 && CHAMBERS[1].bells.length === 2 && CHAMBERS[2].bells.length === 2);
check('solver pars strictly increase 6,8,10,11,12,13,14,15,16,17,18,19 (no cliff)',
  CHAMBERS.map((c) => c.par).join(',') === '6,8,10,11,12,13,14,15,16,17,18,19' &&
  CHAMBERS.every((c, i) => i === 0 || c.par > CHAMBERS[i - 1].par) &&
  CHAMBERS.every((c, i) => i === 0 || c.par - CHAMBERS[i - 1].par <= 2),
  CHAMBERS.map((c) => c.par).join(','));
check('every chamber has 1-3 bells', CHAMBERS.every((c) => c.bells.length >= 1 && c.bells.length <= 3));
check('chamber 1 has no water (teaching chamber)',
  !CHAMBERS[0].grid.join('').includes(CELL.WATER));
check('chamber 3 has a water strip', CHAMBERS[2].grid.join('').includes(CELL.WATER));
check('chamber 2 has iron blocks', CHAMBERS[1].grid.join('').includes(CELL.IRON));
check('M4 seeds planted: water chambers 3,6,8,11,12 + junction chambers 10,12',
  [3, 6, 8, 11, 12].every((id) => CHAMBERS[id - 1].grid.join('').includes(CELL.WATER)) &&
  CHAMBERS[9].bells.length === 3 && CHAMBERS[11].bells.length === 3);

for (const c of CHAMBERS) {
  check(`chamber ${c.id} ${c.name}: grid rows are ${GRID_D} x ${GRID_W}`,
    c.grid.length === GRID_D && c.grid.every((row) => row.length === GRID_W),
    c.grid.map((r) => r.length).join(','));
  check(`chamber ${c.id}: exactly one hammer`,
    c.grid.join('').split('').filter((ch) => ch === CELL.HAMMER).length === 1 && c.hammer !== null);
  check(`chamber ${c.id}: only known cell chars`,
    c.grid.join('').split('').every((ch) => Object.values(CELL).includes(ch)));
  check(`chamber ${c.id}: bells parsed with indices`,
    c.bells.every((b, i) => b.index === i && cellAt(c, b.x, b.z) === CELL.BELL));
  check(`chamber ${c.id}: hammer parsed with a facing`,
    cellAt(c, c.hammer.x, c.hammer.z) === CELL.HAMMER && DIR_ORDER.includes(c.hammer.dir));
  const sim = createSim(c, 1);
  check(`chamber ${c.id}: starting state is placing, NOT won (no-input loses)`,
    sim.phase === 'placing' && bellsRungCount(sim) === 0 && piecesUsed(sim) === 0);
  // Solver certification: par is the solver's minimum, replayed by bot.
  const sol = solveChamber(c);
  check(`chamber ${c.id}: solver clears in exactly par (${c.par})`,
    sol.cleared && sol.pieces === c.par, `pieces=${sol.pieces} cleared=${sol.cleared}`);
  check(`chamber ${c.id}: solver placements are dominoes on dry cells`,
    sol.placements.every((p) => p.type === 'domino' && cellAt(c, p.x, p.z) === CELL.DRY));
  check(`chamber ${c.id}: solver placements never reuse a cell`,
    new Set(sol.placements.map((p) => cellKey(p.x, p.z))).size === sol.placements.length);
  const res = simulateChain(c, pieceMap(sol.placements));
  check(`chamber ${c.id}: solver placements ring every bell through the chain sim`,
    res.cleared && res.rung.length === c.bells.length);
  if (c.id <= 7) {
    check(`chamber ${c.id}: domino solver solution fits the budget`, sol.pieces <= c.budget);
  } else {
    check(`chamber ${c.id}: domino-only par EXCEEDS the budget (one-strategy play fails)`, sol.pieces > c.budget,
      `par=${sol.pieces} budget=${c.budget}`);
    const special = SPECIAL_SOLUTIONS[c.id];
    check(`chamber ${c.id}: curated special solution exists`, Array.isArray(special) && special.length > 0);
    const sres = simulateChain(c, pieceMap(special));
    check(`chamber ${c.id}: special solution rings every bell`, sres.cleared && sres.rung.length === c.bells.length);
    check(`chamber ${c.id}: special solution fits the budget`, special.length <= c.budget,
      `pieces=${special.length} budget=${c.budget}`);
    check(`chamber ${c.id}: special solution uses at least one special piece`,
      special.some((p) => p.type !== 'domino'));
    check(`chamber ${c.id}: special solution never reuses a cell`,
      new Set(special.map((p) => cellKey(p.x, p.z))).size === special.length);
  }
}
check('chamberById finds chamber 2', chamberById(2) && chamberById(2).id === 2);
check('chamberById returns null for a bad id', chamberById(99) === null);
check('startChamber rejects unknown chamber', startChamber(999) === null);
check('cellAt is null out of bounds', cellAt(CHAMBERS[0], -1, 0) === null && cellAt(CHAMBERS[0], 12, 0) === null);

// --- directions ---------------------------------------------------------------
check('rotateDir turns clockwise N->E->S->W->N',
  rotateDir('N') === 'E' && rotateDir('E') === 'S' && rotateDir('S') === 'W' && rotateDir('W') === 'N');
check('rotateDir 4 steps is identity', rotateDir('E', 4) === 'E');
check('rotateDir tolerates a bad dir', rotateDir('X') === 'E');
check('DIRS are unit vectors', DIR_ORDER.every((d) => Math.abs(DIRS[d].x) + Math.abs(DIRS[d].z) === 1));

// --- placement rules + named denials -------------------------------------------
{
  const sim = startChamber(1, 1);
  check('place on dry stone works', placePiece(sim, 2, 4) === 'ok' && piecesUsed(sim) === 1);
  check('placed piece defaults to domino facing E',
    sim.pieces.get(cellKey(2, 4)).type === 'domino' && sim.pieces.get(cellKey(2, 4)).dir === 'E');
  check('place pushes a place event', sim.events.some((e) => e.type === 'place'));
  check('place on an occupied cell is denied (occupied)',
    placePiece(sim, 2, 4) === 'occupied' && sim.deniedReason === 'occupied');
  check('place on the bell is denied (bell)', placePiece(sim, 8, 4) === 'bell');
  check('place on the hammer is denied (hammer)', placePiece(sim, 1, 4) === 'hammer');
  check('place out of bounds is denied (oob)', placePiece(sim, 99, 0) === 'oob');
  check('place with a bad type is denied (badtype)', placePiece(sim, 3, 4, 'nuke') === 'badtype');
  check('place with a bad dir is denied (baddir)', placePiece(sim, 3, 4, 'domino', 'Q') === 'baddir');
  check('special pieces are locked until M4 (locked)',
    placePiece(sim, 3, 4, 'splitter') === 'locked' && placePiece(sim, 3, 4, 'heavy') === 'locked' &&
    placePiece(sim, 3, 4, 'floater') === 'locked');
  check('denials push denied events', sim.events.filter((e) => e.type === 'denied').length >= 7);
  check('rotate turns a placed piece 90° clockwise',
    rotatePiece(sim, 2, 4) === 'ok' && sim.pieces.get(cellKey(2, 4)).dir === 'S');
  check('rotate pushes a rotate event', sim.events.some((e) => e.type === 'rotate'));
  check('rotate on an empty cell is denied (empty)', rotatePiece(sim, 5, 5) === 'empty');
  check('remove takes the piece back', removePiece(sim, 2, 4) === 'ok' && piecesUsed(sim) === 0);
  check('remove on an empty cell is denied (empty)', removePiece(sim, 2, 4) === 'empty');
}
{
  const sim = startChamber(2, 1);
  check('place on iron is denied (iron)', placePiece(sim, 6, 3) === 'iron');
  const sim3 = startChamber(3, 1);
  check('place on water is allowed (it sinks only when struck)',
    placePiece(sim3, 6, 4) === 'ok' && piecesUsed(sim3) === 1);
}
{
  // Budget enforcement: fill chamber 1's budget, the next place names the reason.
  const sim = startChamber(1, 1);
  let placed = 0;
  outer: for (let z = 0; z < GRID_D; z++) {
    for (let x = 0; x < GRID_W; x++) {
      if (cellAt(sim.chamber, x, z) !== CELL.DRY) continue;
      if (placePiece(sim, x, z) === 'ok') placed++;
      if (placed >= sim.chamber.budget) break outer;
    }
  }
  check('budget fills exactly', piecesUsed(sim) === sim.chamber.budget);
  // (9,0) is dry and still empty after the row-major fill — the
  // denial must be the budget, not occupancy.
  check('one more placement is denied by name (budget)',
    placePiece(sim, 9, 0) === 'budget' && sim.deniedReason === 'budget');
}

// --- chain rules ------------------------------------------------------------------
{
  // Chamber 1 straight line, hand-built.
  const c = CHAMBERS[0];
  const line = [2, 3, 4, 5, 6, 7].map((x) => ({ x, z: 4, dir: 'E' }));
  const res = simulateChain(c, pieceMap(line));
  check('straight line rings the bell and clears', res.cleared && res.rung.length === 1);
  check('chain starts with the hammer event', res.events[0].type === 'hammer');
  check('every domino falls exactly once', res.events.filter((e) => e.type === 'fall').length === 6);
  check('ring event names the bell index', res.events.some((e) => e.type === 'ring' && e.index === 0));
  // One domino short: chain dies on the empty cell before the bell.
  const short = simulateChain(c, pieceMap(line.slice(0, 5)));
  check('a gap stops the chain (no clear)', !short.cleared && short.rung.length === 0);
  check('the stop is named (empty)', short.events.some((e) => e.type === 'stop' && e.reason === 'empty'));
  // A domino facing the wrong way redirects the chain away.
  const bent = line.map((p) => ({ ...p }));
  bent[2].dir = 'S';
  check('a rotated domino redirects the chain (no clear)', !simulateChain(c, pieceMap(bent)).cleared);
  // No pieces at all: hammer knocks empty floor.
  const none = simulateChain(c, new Map());
  check('no-input chain rings nothing', !none.cleared && none.rung.length === 0 && none.events.length === 2);
}
{
  // Chamber 2: bell pass-through + the bend (M2: bend at x=8, par 8).
  const c = CHAMBERS[1];
  const path = [
    { x: 2, z: 4, dir: 'E' }, { x: 3, z: 4, dir: 'E' }, { x: 4, z: 4, dir: 'E' },
    { x: 6, z: 4, dir: 'E' }, { x: 7, z: 4, dir: 'E' },
    { x: 8, z: 4, dir: 'S' }, { x: 8, z: 5, dir: 'S' }, { x: 8, z: 6, dir: 'S' },
  ];
  const res = simulateChain(c, pieceMap(path));
  check('L-path rings both bells (pass-through + bend)', res.cleared && res.rung.length === 2);
  check('bell A rings before the bend piece falls',
    res.events.findIndex((e) => e.type === 'ring' && e.index === 0) <
    res.events.findIndex((e) => e.type === 'fall' && e.x === 8 && e.z === 4));
  // Without the bend piece the chain dies right after bell A.
  const noBend = simulateChain(c, pieceMap(path.slice(0, 3)));
  check('bell pass-through continues past the bell (stop is beyond it)',
    !noBend.cleared && noBend.rung.length === 1 &&
    noBend.events.some((e) => e.type === 'stop' && e.x === 6 && e.z === 4));
  // Iron stops the chain.
  const intoIron = simulateChain(c, pieceMap([
    { x: 2, z: 4, dir: 'E' }, { x: 3, z: 4, dir: 'E' }, { x: 4, z: 4, dir: 'E' },
    { x: 6, z: 4, dir: 'N' },
  ]));
  check('falling toward iron stops the chain (iron)',
    !intoIron.cleared && intoIron.events.some((e) => e.type === 'stop' && e.reason === 'iron'));
}
{
  // Chamber 3: water rules.
  const c = CHAMBERS[2];
  const straight = [2, 3, 4, 5, 6, 7, 8].map((x) => ({ x, z: 4, dir: 'E' })).filter((p) => p.x !== 8);
  const wet = simulateChain(c, pieceMap(straight));
  check('a domino struck on water sinks and the chain stops',
    !wet.cleared && wet.events.some((e) => e.type === 'sink' && e.x === 6 && e.z === 4) &&
    !wet.events.some((e) => e.type === 'fall' && e.x === 7));
  const gap = simulateChain(c, pieceMap([2, 3, 4, 5].map((x) => ({ x, z: 4, dir: 'E' }))));
  check('falling toward an empty water cell stops the chain (water)',
    gap.events.some((e) => e.type === 'stop' && e.reason === 'water'));
  // Floater on water works (M2: bells adjacent at x=8,9 past the strip).
  const floated = simulateChain(c, pieceMap([
    { x: 2, z: 4, dir: 'E' }, { x: 3, z: 4, dir: 'E' }, { x: 4, z: 4, dir: 'E' }, { x: 5, z: 4, dir: 'E' },
    { x: 6, z: 4, dir: 'E', type: 'floater' }, { x: 7, z: 4, dir: 'E' },
  ]));
  check('a floater on water falls normally and rings both bells',
    floated.cleared && floated.events.some((e) => e.type === 'fall' && e.piece === 'floater'));
  check('a floater on dry stone also works like a domino',
    simulateChain(CHAMBERS[0], pieceMap([2, 3, 4, 5, 6, 7].map((x) => ({ x, z: 4, dir: 'E', type: 'floater' })))).cleared);
}
{
  // Specials (sim-only until M4): heavy jumps one cell; splitter fires three ways.
  const c = CHAMBERS[0];
  const heavy = simulateChain(c, pieceMap([
    { x: 2, z: 4, dir: 'E', type: 'heavy' }, { x: 4, z: 4, dir: 'E' }, { x: 5, z: 4, dir: 'E' },
    { x: 6, z: 4, dir: 'E' }, { x: 7, z: 4, dir: 'E' },
  ]));
  check('heavy triggers the cell two ahead (jumps the gap at x=3)',
    heavy.cleared && heavy.events.some((e) => e.type === 'fall' && e.piece === 'heavy'));
  // Heavy at (4,4) facing E triggers (6,4) — the bell at (5,4) is
  // the jumped-over cell and must NOT ring; bell B still rings.
  const heavyBell = simulateChain(CHAMBERS[1], pieceMap([
    { x: 2, z: 4, dir: 'E' }, { x: 3, z: 4, dir: 'E' }, { x: 4, z: 4, dir: 'E', type: 'heavy' },
    { x: 6, z: 4, dir: 'E' }, { x: 7, z: 4, dir: 'E' },
    { x: 8, z: 4, dir: 'S' }, { x: 8, z: 5, dir: 'S' }, { x: 8, z: 6, dir: 'S' },
  ]));
  check('heavy jumping OVER a bell does not ring it',
    !heavyBell.events.some((e) => e.type === 'ring' && e.index === 0) &&
    heavyBell.events.some((e) => e.type === 'ring' && e.index === 1));
  // Splitter: forward + both perpendiculars. Chamber 1: splitter at (4,4)
  // facing E; forward branch completes the line, side branches fall too.
  const split = simulateChain(c, pieceMap([
    { x: 2, z: 4, dir: 'E' }, { x: 3, z: 4, dir: 'E' },
    { x: 4, z: 4, dir: 'E', type: 'splitter' },
    { x: 5, z: 4, dir: 'E' }, { x: 6, z: 4, dir: 'E' }, { x: 7, z: 4, dir: 'E' },
    { x: 4, z: 3, dir: 'E' }, { x: 4, z: 5, dir: 'E' },
  ]));
  check('splitter triggers forward + both perpendicular cells',
    split.cleared &&
    split.events.some((e) => e.type === 'fall' && e.x === 4 && e.z === 3) &&
    split.events.some((e) => e.type === 'fall' && e.x === 4 && e.z === 5) &&
    split.events.some((e) => e.type === 'fall' && e.x === 5 && e.z === 4));
  check('splitter resolves forward before the side branches',
    split.events.findIndex((e) => e.type === 'fall' && e.x === 5) <
    split.events.findIndex((e) => e.type === 'fall' && e.x === 4 && e.z === 3));
  // A loop cannot re-trigger a fallen piece.
  const loop = simulateChain(c, pieceMap([
    { x: 2, z: 4, dir: 'E' }, { x: 3, z: 4, dir: 'S' }, { x: 3, z: 5, dir: 'W' },
    { x: 2, z: 5, dir: 'N' },
  ]));
  check('a chain loop stops at the already-fallen piece (down)',
    loop.events.some((e) => e.type === 'stop' && e.reason === 'down') && !loop.cleared);
  // Specials placeable only with the test flag.
  const sim = startChamber(1, 1, { allowSpecials: true });
  check('allowSpecials (tests) can place specials', placePiece(sim, 2, 4, 'heavy') === 'ok');
}

// --- topple flow, scoring, ranks -----------------------------------------------------
{
  const sim = startChamber(1, 1);
  const sol = solveChamber(sim.chamber);
  for (const p of sol.placements) {
    placePiece(sim, p.x, p.z, 'domino', 'E');
    let guard = 0;
    while (sim.pieces.get(cellKey(p.x, p.z)).dir !== p.dir && guard++ < 4) rotatePiece(sim, p.x, p.z);
  }
  sim.events.length = 0;
  check('topple resolves the chain', topple(sim) === 'toppled' && sim.phase === 'toppling');
  check('topple marks pieces fallen + bells rung',
    [...sim.pieces.values()].every((p) => p.fallen) && bellsRungCount(sim) === 1);
  check('inputs during toppling are denied by name (toppling)',
    placePiece(sim, 0, 0) === 'toppling' && topple(sim) === 'toppling' && resetPieces(sim) === 'toppling');
  check('settleTopple wins the chamber', settleTopple(sim) === 'won' && sim.phase === 'won');
  check('clear names its score parts', sim.scoreParts && sim.scoreParts.clear === SCORE.clear);
  check('score parts sum to the score',
    sim.scoreParts.play + sim.scoreParts.clear + sim.scoreParts.pieces + sim.scoreParts.time === sim.score,
    JSON.stringify(sim.scoreParts) + ' vs ' + sim.score);
  check('bell points banked in play score', sim.scoreParts.play === SCORE.bell);
  check('unused budget pays the piece bonus',
    sim.scoreParts.pieces === (sim.chamber.budget - piecesUsed(sim)) * SCORE.pieceBonus);
  check('a par solve at t=0 ranks S', rankFor(sim) === 'S', `score=${sim.score} parScore=${sim.chamber.parScore}`);
  check('inputs after the win are denied (over)', placePiece(sim, 0, 0) === 'over' && topple(sim) === 'over');
  check('liveScore mirrors the sim score', liveScore(sim) === sim.score && liveScore(null) === 0);
}
{
  // Failed topple: back to placing, pieces stay placed, reset stands them up.
  const sim = startChamber(1, 1);
  placePiece(sim, 2, 4); placePiece(sim, 3, 4);
  topple(sim);
  check('failed topple settles back to placing', settleTopple(sim) === 'placing' && sim.phase === 'placing');
  check('failed topple banks bell points only (0 bells = 0)', sim.score === 0);
  check('pieces stay placed and fallen after a failed topple',
    piecesUsed(sim) === 2 && [...sim.pieces.values()].every((p) => p.fallen));
  check('chain-end event names the tally',
    sim.events.some((e) => e.type === 'chain-end' && e.rung === 0 && e.total === 1));
  check('reset stands pieces up, placements stay',
    resetPieces(sim) === 'ok' && piecesUsed(sim) === 2 &&
    [...sim.pieces.values()].every((p) => !p.fallen && !p.sunk) && bellsRungCount(sim) === 0);
  // Editing after a topple auto-stands pieces.
  topple(sim); settleTopple(sim);
  placePiece(sim, 4, 4);
  check('editing after a topple auto-resets fallen pieces',
    [...sim.pieces.values()].every((p) => !p.fallen));
  check('rank is null when not won', rankFor(sim) === null);
}
{
  const mk = (used, score) => {
    const s = startChamber(1, 1);
    s.phase = 'won';
    for (let i = 0; i < used; i++) s.pieces.set('k' + i, { x: 0, z: 0, type: 'domino', dir: 'E', fallen: true, sunk: false });
    s.score = score;
    return s;
  };
  check('rank S needs par pieces + par score', rankFor(mk(6, 2700)) === 'S');
  check('rank A at par+1 pieces', rankFor(mk(7, 2700)) === 'A');
  check('rank B beyond par+1 pieces', rankFor(mk(9, 2700)) === 'B');
  check('rank A (not S) when par pieces but under par score', rankFor(mk(6, 1000)) === 'A');
}
{
  // Clock runs only while placing.
  const sim = startChamber(1, 1);
  step(sim, 0.5); step(sim, 0.5);
  check('placing clock advances', sim.time > 0.4 && sim.time <= 1.0, `time=${sim.time}`);
  topple(sim);
  const t0 = sim.time;
  step(sim, 0.5);
  check('clock pauses during toppling', sim.time === t0);
}
{
  // Determinism: identical inputs -> identical chain events.
  const run = () => {
    const sim = startChamber(3, 7);
    const sol = solveChamber(sim.chamber);
    for (const p of sol.placements) placePiece(sim, p.x, p.z, 'domino', p.dir);
    topple(sim);
    return JSON.stringify(sim.lastResult.events);
  };
  check('chain sim is deterministic for identical inputs', run() === run());
}

// --- save round-trip + unlock bookkeeping --------------------------------------------
{
  const save = defaultSave();
  check('default save unlocks chamber 1 only', isChamberUnlocked(save, 1) && !isChamberUnlocked(save, 2));
  check('default save shape is {version:1, best:{}, unlocked:1, settings}',
    save.version === 1 && typeof save.best === 'object' && save.unlocked === 1 && save.settings.volume === 60);
  recordBest(save, 1, { won: true, score: 3000, time: 60, rank: 'A' });
  check('recordBest banks the best score + rank', save.best[1].score === 3000 && save.best[1].rank === 'A');
  check('recordBest unlocks chamber 2 on a clear', isChamberUnlocked(save, 2));
  recordBest(save, 1, { won: false, score: 100, time: 10, rank: null });
  check('a worse score never erases the best', save.best[1].score === 3000);
  const rt = parseSave(serializeSave(save));
  check('save round-trips through JSON', rt.best[1].score === 3000 && rt.unlocked === 2 && rt.best[1].rank === 'A');
  check('parseSave survives garbage', parseSave('not json').unlocked === 1);
  check('parseSave tolerates a missing settings block', parseSave('{"unlocked":2}').settings.volume === 60);
  check('parseSave clamps unlocked to the chamber count', parseSave('{"unlocked":99}').unlocked === 12);
}

// --- M4 economy: salvage, stock, unlocks, water modifiers -------------------------------
{
  const save = defaultSave();
  check('M4: fresh save has 0 salvage and empty stock',
    save.salvage === 0 && SPECIAL_TYPES.every((t) => save.stock[t] === 0));
  check('M4: specials start locked (floater after 3, heavy after 5, splitter after 7)',
    !isSpecialUnlocked(save, 'floater') && !isSpecialUnlocked(save, 'heavy') && !isSpecialUnlocked(save, 'splitter') &&
    ECONOMY.unlockAfter.floater === 3 && ECONOMY.unlockAfter.heavy === 5 && ECONOMY.unlockAfter.splitter === 7);
  check('M4: buying a locked piece is denied by name (locked)', buyPiece(save, 'floater') === 'locked');
  recordBest(save, 3, { won: true, score: 3000, time: 60, rank: 'A' });
  check('M4: clearing chamber 3 unlocks the floater only',
    isSpecialUnlocked(save, 'floater') && !isSpecialUnlocked(save, 'heavy'));
  check('M4: buying without salvage is denied by name (poor)', buyPiece(save, 'floater') === 'poor' && save.stock.floater === 0);
  const earned = salvageForClear(CHAMBERS[2], 'A', true);
  check('M4: first-clear salvage = bells*30 + clear 20 + rank bonus',
    earned === 2 * ECONOMY.salvagePerBell + ECONOMY.clearBonus + ECONOMY.rankBonus.A, `earned=${earned}`);
  check('M4: replay salvage is a trickle (10/bell, no farm)',
    salvageForClear(CHAMBERS[2], 'S', false) === 2 * ECONOMY.replayPerBell);
  save.salvage += earned;
  check('M4: buying spends salvage and stocks the piece',
    buyPiece(save, 'floater') === 'ok' && save.stock.floater === 1 && save.salvage === earned - ECONOMY.price.floater);
  const rt = parseSave(serializeSave(save));
  check('M4: salvage + stock round-trip through the save', rt.salvage === save.salvage && rt.stock.floater === 1);
  check('M4: parseSave migrates a pre-M4 save (no salvage/stock fields)',
    parseSave('{"unlocked":4}').salvage === 0 && parseSave('{"unlocked":4}').stock.heavy === 0);
  // Campaign affordability: first-clear income covers the late needs.
  let income = 0;
  for (const c of CHAMBERS) income += salvageForClear(c, 'A', true);
  const needCost = 2 * ECONOMY.price.heavy + 2 * ECONOMY.price.heavy + ECONOMY.price.heavy + 3 * ECONOMY.price.floater + (ECONOMY.price.splitter + 2 * ECONOMY.price.heavy);
  check('M4: campaign first-clear income covers the gated chambers\' specials',
    income >= needCost, `income=${income} need=${needCost}`);
  check('M4: prices force choices (cannot buy everything twice over)', income < needCost * 2);
}
{
  // Stock consume/refund through the public inputs.
  const sim = startChamber(3, 1, { stock: { floater: 1, heavy: 0, splitter: 0 } });
  check('M4: placing a stocked special works and consumes stock',
    placePiece(sim, 6, 4, 'floater') === 'ok' && sim.stock.floater === 0);
  check('M4: placing a second special without stock is denied by name (nostock)',
    placePiece(sim, 2, 4, 'floater') === 'nostock' && sim.deniedReason === 'nostock');
  check('M4: removing a special refunds its stock',
    removePiece(sim, 6, 4) === 'ok' && sim.stock.floater === 1);
  check('M4: dominoes never touch stock', placePiece(sim, 2, 4) === 'ok' && sim.stock.floater === 1);
  const bare = startChamber(1, 1);
  check('M4: specials without an economy attached stay locked',
    placePiece(bare, 2, 4, 'heavy') === 'locked');
}
{
  // Water modifiers: heavy knocks through water, splitter sinks.
  const c = CHAMBERS[2];
  const heavyWet = simulateChain(c, pieceMap([
    { x: 2, z: 4, dir: 'E' }, { x: 3, z: 4, dir: 'E' }, { x: 4, z: 4, dir: 'E', type: 'heavy' },
    { x: 6, z: 4, dir: 'E', type: 'heavy' },
  ]));
  check('M4: a heavy struck on water knocks through (falls + jumps, rings both bells)',
    heavyWet.cleared && heavyWet.events.some((e) => e.type === 'fall' && e.piece === 'heavy' && e.x === 6) &&
    !heavyWet.events.some((e) => e.type === 'sink'));
  const splitWet = simulateChain(c, pieceMap([
    { x: 2, z: 4, dir: 'E' }, { x: 3, z: 4, dir: 'E' }, { x: 4, z: 4, dir: 'E' }, { x: 5, z: 4, dir: 'E' },
    { x: 6, z: 4, dir: 'E', type: 'splitter' }, { x: 7, z: 4, dir: 'E' },
  ]));
  check('M4: a splitter struck on water still sinks',
    !splitWet.cleared && splitWet.events.some((e) => e.type === 'sink' && e.piece === 'splitter'));
  // solveSpecial certification for the gated set.
  for (const [id, K] of [[8, 2], [9, 2], [10, 1], [12, 2]]) {
    const s = solveSpecial(chamberById(id), K);
    check(`M4: solveSpecial certifies chamber ${id} within budget with ≤${K} specials`,
      s && s.pieces <= chamberById(id).budget && s.specials <= K, s ? `pieces=${s.pieces}` : 'null');
  }
  check('M4: solveSpecial with 0 specials cannot fit chamber 11', (() => {
    const s = solveSpecial(chamberById(11), 0);
    return !s || s.pieces > chamberById(11).budget;
  })());
}

// --- feedback bundles (M3 feel pass) -----------------------------------------------------
{
  const EVENTS = ['place', 'rotate', 'remove', 'reset', 'topple', 'fall', 'ring', 'sink', 'stop', 'clear', 'chainend', 'denied', 'budget', 'waterplace', 'buy', 'salvage'];
  check('feedback bundles cover every event (incl. M3 budget + waterplace, M4 buy + salvage)', EVENTS.every((k) => FEEDBACK[k]));
  check('M3: sink is a medium-tier bundle (water feedback strength)',
    FEEDBACK.sink.tier === 'medium' && FEEDBACK.sink.particles >= 24 && FEEDBACK.sink.flash > 0);
  check('M3: ring/clear/topple carry flash + heavy particles',
    FEEDBACK.ring.flash >= 0.25 && FEEDBACK.clear.flash >= 0.5 && FEEDBACK.topple.particles >= 16);
  check('M3: budget bundle is heavier than a plain denial',
    FEEDBACK.budget.trauma > FEEDBACK.denied.trauma && FEEDBACK.budget.particles > FEEDBACK.denied.particles);
  check('M3: placing on water pushes a waterplace warning event', (() => {
    const s = startChamber(3, 1);
    placePiece(s, 6, 4);
    return s.events.some((e) => e.type === 'waterplace') && s.events.some((e) => e.type === 'place');
  })());
  check('M3: placing on dry stone pushes no waterplace event', (() => {
    const s = startChamber(1, 1);
    placePiece(s, 2, 4);
    return !s.events.some((e) => e.type === 'waterplace');
  })());
  check('feedback tiers are ordered small<medium<large',
    FEEDBACK_TIERS.small.trauma[1] < FEEDBACK_TIERS.medium.trauma[0] &&
    FEEDBACK_TIERS.medium.trauma[1] < FEEDBACK_TIERS.large.trauma[0]);
  check('feedback layers named', FEEDBACK_LAYERS.length >= 5);
  check('every feedback bundle names a tier, sfx, trauma, hitStop, particles, flash',
    EVENTS.every((k) => FEEDBACK[k] && FEEDBACK_TIERS[FEEDBACK[k].tier] &&
      typeof FEEDBACK[k].sfx === 'string' && FEEDBACK[k].sfx.length > 0 &&
      typeof FEEDBACK[k].trauma === 'number' && typeof FEEDBACK[k].hitStop === 'number' &&
      typeof FEEDBACK[k].particles === 'number' && typeof FEEDBACK[k].flash === 'number'));
  check('every bundle trauma sits inside its tier range',
    EVENTS.every((k) => {
      const t = FEEDBACK_TIERS[FEEDBACK[k].tier].trauma;
      return FEEDBACK[k].trauma >= t[0] && FEEDBACK[k].trauma <= t[1];
    }),
    EVENTS.map((k) => `${k}:${FEEDBACK[k].trauma}`).join(' '));
  check('hit-stop follows the tiers (small 0, medium ~0.05, large >= 0.08)',
    EVENTS.every((k) => {
      const f = FEEDBACK[k];
      if (f.tier === 'small') return f.hitStop === 0;
      if (f.tier === 'medium') return f.hitStop >= 0.04 && f.hitStop <= 0.06;
      return f.hitStop >= 0.08;
    }));
  check('ring/clear bundles spawn real particles',
    ['ring', 'clear'].every((k) => FEEDBACK[k].particles >= 20));
  check('piece types + locked set are consistent',
    PIECE_TYPES.length === 4 && LOCKED_TYPES.every((t) => PIECE_TYPES.includes(t)) && !LOCKED_TYPES.includes('domino'));
}

console.log(`smoke: ${passed}/${passed + failed} passed`);
if (failed > 0) process.exit(1);
