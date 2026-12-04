// Tidebound Foundry v0.3.0 — pure simulation core (no DOM, no Three.js).
//
// A 3D domino-chain puzzle: brass dominoes stand on a flooded foundry
// floor (a 12x9 grid of dry stone, water, fixed iron blocks, bells and
// one starter hammer). The player tap-places pieces within a budget,
// rotates them in discrete 90° taps, then taps TOPPLE: the hammer
// falls onto the first piece, each falling domino knocks the next cell
// in its facing direction, and every bell in the chamber must ring in
// one topple to clear it. Placement + rotation is the skill.
//
// Chain rules (documented, deterministic — no randomness anywhere):
//  - A struck domino falls in its facing direction and triggers the
//    cell in front of it.
//  - A bell struck by the chain rings, and the chain continues past
//    it to the next cell in the same direction (bell pass-through).
//  - A normal domino / splitter / heavy standing on water SINKS when
//    struck — the chain stops there. A floater stands on water and
//    falls normally.
//  - A domino falling toward an empty cell, a water cell with no
//    piece, an iron block, the hammer, or off the grid stops the
//    chain. A piece already fallen (or sunk) stops the chain too:
//    every piece falls at most once per topple.
//  - Special pieces (sim rules defined + unit-tested in M1, LOCKED in
//    the UI until the M4 economy unlocks them):
//      splitter — when struck, triggers THREE cells: forward (its
//        facing), left-perpendicular and right-perpendicular,
//        resolved in that order.
//      heavy — when struck, triggers the cell TWO ahead, jumping
//        over the adjacent cell (which is not triggered — a bell
//        jumped over does not ring).
//      floater — a domino that works on water.
//  - NO oracle: nothing here predicts the chain outcome for the
//    player. The ghost shows placement + facing only; the topple
//    animation is the feedback (Orbit lesson).
//
// Every input is a discrete tap (place / rotate / remove / topple),
// never a hold, so tap-only playtest tooling can genuinely play it
// (Tide/Cycle lessons). Every denied input names its reason.
//
// Coordinates: grid cells, x = 0..11 (west..east), z = 0..8
// (near..far). Directions: N (0,-1), E (1,0), S (0,1), W (-1,0);
// rotation is clockwise N->E->S->W.

export const VERSION = '0.3.0';

// ---------------------------------------------------------------- helpers
export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- grid + dirs
export const GRID_W = 12;
export const GRID_D = 9;
export const CELL = { DRY: '.', WATER: '~', IRON: '#', BELL: 'B', HAMMER: 'H' };
export const DIRS = {
  N: { x: 0, z: -1 },
  E: { x: 1, z: 0 },
  S: { x: 0, z: 1 },
  W: { x: -1, z: 0 },
};
export const DIR_ORDER = ['N', 'E', 'S', 'W'];
export function rotateDir(dir, steps = 1) {
  const i = DIR_ORDER.indexOf(dir);
  if (i < 0) return 'E';
  return DIR_ORDER[(i + steps % 4 + 4) % 4];
}
export function cellKey(x, z) { return x + ',' + z; }

export const PIECE_TYPES = ['domino', 'splitter', 'heavy', 'floater'];
export const LOCKED_TYPES = ['splitter', 'heavy', 'floater']; // M4 unlocks via economy
export const PIECE_NAMES = { domino: 'Domino', splitter: 'Splitter', heavy: 'Heavy', floater: 'Floater' };

export const SCORE = {
  clear: 1000,
  bell: 500,
  pieceBonus: 100, // per unused piece in the budget at clear
  timeBonusPerSec: 10,
};

// ---------------------------------------------------------------- chambers
function parseChamber(def) {
  const bells = [];
  let hammer = null;
  const rows = def.grid;
  for (let z = 0; z < rows.length; z++) {
    for (let x = 0; x < rows[z].length; x++) {
      const c = rows[z][x];
      if (c === CELL.BELL) bells.push({ x, z, index: bells.length });
      if (c === CELL.HAMMER) hammer = { x, z, dir: def.hammerDir || 'E' };
    }
  }
  return { ...def, bells, hammer };
}

export const CHAMBERS = [
  parseChamber({
    id: 1,
    name: 'First Casting',
    hint: 'Click a stone cell to place a domino, then tap TOPPLE. Build a line from the hammer to the bell — every domino knocks the next one down.',
    accent: '#b08d57',
    par: 6,
    budget: 9, // par+3, generous teaching budget
    parTime: 120,
    parScore: 2700,
    hammerDir: 'E',
    grid: [
      '............',
      '............',
      '............',
      '............',
      '.H......B...',
      '............',
      '............',
      '............',
      '............',
    ],
  }),
  parseChamber({
    id: 2,
    name: 'The Bend',
    hint: 'Two bells — one on the straight, one around the corner. A rung bell lets the chain pass through. Rotate a domino (R) to turn the chain.',
    accent: '#43b3a2',
    par: 8,
    budget: 10, // par+2 (M2 retune: second bell moved east for a longer bend)
    parTime: 160,
    parScore: 2840,
    hammerDir: 'E',
    grid: [
      '............',
      '............',
      '.........#..',
      '......#.....',
      '.H...B......',
      '............',
      '............',
      '........B...',
      '............',
    ],
  }),
  parseChamber({
    id: 3,
    name: 'High Water',
    hint: 'The flooded strip crosses the direct line — a domino struck on water sinks and the chain dies. Route around the water, then ring both bells.',
    accent: '#ffb46b',
    par: 10,
    budget: 12, // par+2 (M2 retune: bells adjacent past the strip)
    parTime: 220,
    parScore: 3080,
    hammerDir: 'E',
    grid: [
      '............',
      '............',
      '............',
      '......~.....',
      '.H....~.BB..',
      '......~.....',
      '......~.....',
      '............',
      '............',
    ],
  }),
  parseChamber({
    id: 4,
    name: 'Twin Turns',
    hint: 'Two bells, two turns — north first, then south-east. Mind your facings; the chain only goes where each domino points.',
    accent: '#e07a4a',
    par: 11,
    budget: 13, // par+2
    parTime: 240,
    parScore: 3160,
    hammerDir: 'E',
    grid: [
      '............',
      '............',
      '....B.......',
      '............',
      '.H..........',
      '............',
      '........B...',
      '............',
      '............',
    ],
  }),
  parseChamber({
    id: 5,
    name: 'Iron Gallery',
    hint: 'Iron pillars break up the floor. Weave between them — north bell, then south, in one unbroken chain.',
    accent: '#8d9db6',
    par: 12,
    budget: 14, // par+2
    parTime: 260,
    parScore: 3240,
    hammerDir: 'E',
    grid: [
      '............',
      '............',
      '.......B....',
      '..#...#.....',
      '.H..#....#..',
      '..#...#.....',
      '.......B....',
      '............',
      '............',
    ],
  }),
  parseChamber({
    id: 6,
    name: 'The Crossing',
    hint: 'The flooded cross bars the straight line — route around it and ring both bells. A domino struck on water sinks.',
    accent: '#1a9a8a',
    par: 13,
    budget: 15, // par+2 (M4 seed: flooded cross a Floater would cut)
    parTime: 280,
    parScore: 3320,
    hammerDir: 'E',
    grid: [
      '............',
      '............',
      '.....~......',
      '.....~......',
      '.H.~~~....B.',
      '.....~......',
      '.....~......',
      '.......B....',
      '............',
    ],
  }),
  parseChamber({
    id: 7,
    name: 'The Triangle',
    hint: 'Three bells in a triangle. One chain must visit all three — order matters, and every turn costs a facing.',
    accent: '#e8cd8f',
    par: 14,
    budget: 16, // par+2
    parTime: 300,
    parScore: 3900,
    hammerDir: 'E',
    grid: [
      '............',
      '...B........',
      '............',
      '............',
      '.H...B......',
      '............',
      '..........B.',
      '............',
      '............',
    ],
  }),
  parseChamber({
    id: 8,
    name: 'Flooded Vault',
    hint: 'The vault floor is drowned. Skirt the water to the south, ring the low bell, then climb to the high one.',
    accent: '#14586e',
    par: 15,
    budget: 17, // par+2 (M4 seed: drowned vault a Floater would cross)
    parTime: 320,
    parScore: 3480,
    hammerDir: 'E',
    grid: [
      '............',
      '............',
      '....~~~~~...',
      '....~~~~~...',
      '.H..~~~~~.B.',
      '....~~~~~...',
      '....~~~~~...',
      '....~~~~~B..',
      '............',
    ],
  }),
  parseChamber({
    id: 9,
    name: 'Serpent Run',
    hint: 'Iron walls force a serpent. North around the first, south around the second, north again to the far bell.',
    accent: '#a44a3f',
    par: 16,
    budget: 18, // par+2
    parTime: 340,
    parScore: 3560,
    hammerDir: 'E',
    grid: [
      '......#.....',
      '......#.....',
      '......#.....',
      '......#.....',
      '.H.#..#..#.B',
      '...#.....#..',
      '...#.B...#..',
      '...#.....#..',
      '...#.....#..',
    ],
  }),
  parseChamber({
    id: 10,
    name: 'Twin Lanes',
    hint: 'Twin lanes, one chain: east along the top, around the end, then west along the bottom. Every bell on the way must ring.',
    accent: '#f2d492',
    par: 17,
    budget: 19, // par+2 (M4 seed: U-loop junction a Splitter would fork)
    parTime: 360,
    parScore: 4140,
    hammerDir: 'E',
    grid: [
      '............',
      '............',
      '............',
      '.H..B....B..',
      '..#######...',
      '.B..........',
      '............',
      '............',
      '............',
    ],
  }),
  parseChamber({
    id: 11,
    name: 'The Causeway',
    hint: 'Only the causeway is dry. East along the bottom, north at the end, west along the top — mind the water on both sides.',
    accent: '#3a7ca5',
    par: 18,
    budget: 20, // par+2 (M4 seed: water field a Floater would shortcut)
    parTime: 380,
    parScore: 3720,
    hammerDir: 'E',
    grid: [
      '~~~~~~~~~~~~',
      '~~~~~~~~~~~~',
      '~..B.......~',
      '~~~~~~~~~~.~',
      '~~~~~~~~~~.~',
      '~~~~~~~~~~.~',
      '~H...B.....~',
      '~~~~~~~~~~~~',
      '~~~~~~~~~~~~',
    ],
  }),
  parseChamber({
    id: 12,
    name: 'Grand Casting',
    hint: 'The Grand Casting: iron, water and three bells. West and north first, east across the top, then south to the last bell.',
    accent: '#ffd166',
    par: 19,
    budget: 21, // par+2 (M4 seeds: water gap + top junction)
    parTime: 400,
    parScore: 4300,
    hammerDir: 'E',
    grid: [
      '..B.....B...',
      '............',
      '.####..###..',
      '............',
      '.H..~....B..',
      '....~.......',
      '.####..###..',
      '............',
      '............',
    ],
  }),
];

export function chamberById(id) {
  return CHAMBERS.find((c) => c.id === id) || null;
}

export function cellAt(chamber, x, z) {
  if (x < 0 || x >= GRID_W || z < 0 || z >= GRID_D) return null;
  return chamber.grid[z][x];
}

// ---------------------------------------------------------------- chain sim
// Pure chain resolution on a pieces map (key -> {type, dir}).
// Returns the ordered event list the renderer animates, the rung
// bell indices, and whether every bell rang. Deterministic: fixed
// trigger order (splitter: forward, left, right), depth-first.
export function simulateChain(chamber, pieces) {
  const events = [];
  const rung = new Set();
  const fallen = new Set();
  const sunk = new Set();
  const bellAt = new Map(chamber.bells.map((b) => [cellKey(b.x, b.z), b.index]));

  function trigger(x, z, dir) {
    const cell = cellAt(chamber, x, z);
    if (cell === null) { events.push({ type: 'stop', x, z, dir, reason: 'edge' }); return; }
    if (cell === CELL.BELL) {
      const bi = bellAt.get(cellKey(x, z));
      if (!rung.has(bi)) {
        rung.add(bi);
        events.push({ type: 'ring', x, z, dir, index: bi });
      } else {
        events.push({ type: 'pass', x, z, dir, index: bi });
      }
      const d = DIRS[dir];
      trigger(x + d.x, z + d.z, dir);
      return;
    }
    if (cell === CELL.IRON) { events.push({ type: 'stop', x, z, dir, reason: 'iron' }); return; }
    if (cell === CELL.HAMMER) { events.push({ type: 'stop', x, z, dir, reason: 'hammer' }); return; }
    const key = cellKey(x, z);
    const piece = pieces.get(key);
    if (!piece) {
      events.push({ type: 'stop', x, z, dir, reason: cell === CELL.WATER ? 'water' : 'empty' });
      return;
    }
    if (fallen.has(key) || sunk.has(key)) { events.push({ type: 'stop', x, z, dir, reason: 'down' }); return; }
    if (cell === CELL.WATER && piece.type !== 'floater') {
      sunk.add(key);
      events.push({ type: 'sink', x, z, dir, piece: piece.type });
      return;
    }
    fallen.add(key);
    events.push({ type: 'fall', x, z, dir: piece.dir, piece: piece.type });
    const f = DIRS[piece.dir];
    if (piece.type === 'heavy') {
      trigger(x + 2 * f.x, z + 2 * f.z, piece.dir);
    } else if (piece.type === 'splitter') {
      trigger(x + f.x, z + f.z, piece.dir);
      const left = rotateDir(piece.dir, 3);
      const right = rotateDir(piece.dir, 1);
      const l = DIRS[left];
      const r = DIRS[right];
      trigger(x + l.x, z + l.z, left);
      trigger(x + r.x, z + r.z, right);
    } else { // domino, floater
      trigger(x + f.x, z + f.z, piece.dir);
    }
  }

  const h = chamber.hammer;
  const hd = DIRS[h.dir];
  events.push({ type: 'hammer', x: h.x, z: h.z, dir: h.dir });
  trigger(h.x + hd.x, h.z + hd.z, h.dir);
  return {
    events,
    rung: [...rung].sort((a, b) => a - b),
    fallen: [...fallen],
    sunk: [...sunk],
    cleared: rung.size === chamber.bells.length,
  };
}

// ---------------------------------------------------------------- solver
// Minimum-domino solver: Dijkstra over chain-head states
// (x, z, dir, rungMask). Bell steps cost 0 (pass-through), placing
// a domino costs 1. Dominoes only (specials are locked in M1).
// Certifies par; the bot replays the placements through the public
// place/rotate/topple inputs and asserts the clear.
export function solveChamber(chamber) {
  const bellAt = new Map(chamber.bells.map((b) => [cellKey(b.x, b.z), b.index]));
  const fullMask = (1 << chamber.bells.length) - 1;
  const h = chamber.hammer;
  const hd = DIRS[h.dir];
  const start = { x: h.x + hd.x, z: h.z + hd.z, dir: h.dir, mask: 0 };
  const keyOf = (s) => `${s.x},${s.z},${s.dir},${s.mask}`;
  const dist = new Map();
  const prev = new Map(); // stateKey -> {fromKey, placement|null}
  // tiny grid: simple array-backed priority by cost buckets (0/1 costs)
  const buckets = new Map();
  function push(state, cost) {
    const k = keyOf(state);
    if (dist.has(k) && dist.get(k) <= cost) return;
    dist.set(k, cost);
    if (!buckets.has(cost)) buckets.set(cost, []);
    buckets.get(cost).push(state);
  }
  push(start, 0);
  let goalKey = null;
  let goalCost = Infinity;
  const maxCost = chamber.budget + 4;
  for (let cost = 0; cost <= maxCost; cost++) {
    const bucket = buckets.get(cost) || [];
    for (const s of bucket) {
      if (dist.get(keyOf(s)) !== cost) continue;
      if (s.mask === fullMask && cost < goalCost) { goalKey = keyOf(s); goalCost = cost; }
      const cell = cellAt(chamber, s.x, s.z);
      if (cell === null || cell === CELL.IRON || cell === CELL.HAMMER || cell === CELL.WATER) continue;
      if (cell === CELL.BELL) {
        const bi = bellAt.get(cellKey(s.x, s.z));
        const d = DIRS[s.dir];
        const next = { x: s.x + d.x, z: s.z + d.z, dir: s.dir, mask: s.mask | (1 << bi) };
        const nk = keyOf(next);
        if (!dist.has(nk) || dist.get(nk) > cost) prev.set(nk, { fromKey: keyOf(s), placement: null });
        push(next, cost);
        continue;
      }
      // dry cell: place a domino facing any direction
      for (const f of DIR_ORDER) {
        const d = DIRS[f];
        const next = { x: s.x + d.x, z: s.z + d.z, dir: f, mask: s.mask };
        const nk = keyOf(next);
        if (!dist.has(nk) || dist.get(nk) > cost + 1) {
          prev.set(nk, { fromKey: keyOf(s), placement: { x: s.x, z: s.z, dir: f, type: 'domino' } });
        }
        push(next, cost + 1);
      }
    }
    if (goalKey !== null && cost >= goalCost) break;
  }
  if (goalKey === null) return { placements: [], pieces: 0, cleared: false };
  const placements = [];
  let k = goalKey;
  const guard = new Set();
  while (prev.has(k) && !guard.has(k)) {
    guard.add(k);
    const p = prev.get(k);
    if (p.placement) placements.unshift(p.placement);
    k = p.fromKey;
  }
  return { placements, pieces: placements.length, cleared: true };
}

// ---------------------------------------------------------------- run state
export function createSim(chamber, seed = 1, opts = {}) {
  return {
    chamber,
    phase: 'placing', // 'placing' | 'toppling' | 'won'
    pieces: new Map(), // key -> {x, z, type, dir, fallen, sunk}
    bellsRung: new Set(),
    score: 0,
    scoreParts: null,
    time: 0,
    topples: 0,
    lastResult: null,
    events: [],
    deniedReason: 'none',
    allowSpecials: !!opts.allowSpecials, // tests only in M1 (UI keeps specials locked)
    seed: seed >>> 0,
  };
}

export function startChamber(id, seed = 1, opts = {}) {
  const chamber = chamberById(id);
  if (!chamber) return null;
  return createSim(chamber, seed, opts);
}

export function piecesUsed(sim) { return sim.pieces.size; }
export function bellsRungCount(sim) { return sim.bellsRung.size; }
export function liveScore(sim) { return sim ? sim.score : 0; }

function pushEvent(sim, type, x, z, extra = {}) {
  sim.events.push({ type, x, z, ...extra });
}
function deny(sim, reason, x, z) {
  sim.deniedReason = reason;
  pushEvent(sim, 'denied', x ?? 0, z ?? 0, { reason });
  return reason;
}
// Editing after a topple stands every piece back up (placements stay).
function autoResetIfFallen(sim) {
  let anyDown = sim.bellsRung.size > 0;
  if (!anyDown) {
    for (const p of sim.pieces.values()) if (p.fallen || p.sunk) { anyDown = true; break; }
  }
  if (anyDown) resetPieces(sim);
}

// ---------------------------------------------------------------- inputs
// Every input either acts or names its denial — never silence.
export function placePiece(sim, x, z, type = 'domino', dir = 'E') {
  if (!sim) return 'over';
  if (sim.phase === 'won') return deny(sim, 'over', x, z);
  if (sim.phase === 'toppling') return deny(sim, 'toppling', x, z);
  if (!PIECE_TYPES.includes(type)) return deny(sim, 'badtype', x, z);
  if (LOCKED_TYPES.includes(type) && !sim.allowSpecials) return deny(sim, 'locked', x, z);
  if (!DIR_ORDER.includes(dir)) return deny(sim, 'baddir', x, z);
  const cell = cellAt(sim.chamber, x, z);
  if (cell === null) return deny(sim, 'oob', x, z);
  if (cell === CELL.IRON) return deny(sim, 'iron', x, z);
  if (cell === CELL.BELL) return deny(sim, 'bell', x, z);
  if (cell === CELL.HAMMER) return deny(sim, 'hammer', x, z);
  if (sim.pieces.has(cellKey(x, z))) return deny(sim, 'occupied', x, z);
  if (sim.pieces.size >= sim.chamber.budget) return deny(sim, 'budget', x, z);
  autoResetIfFallen(sim);
  sim.pieces.set(cellKey(x, z), { x, z, type, dir, fallen: false, sunk: false });
  sim.deniedReason = 'none';
  pushEvent(sim, 'place', x, z, { piece: type, dir });
  if (cell === CELL.WATER) pushEvent(sim, 'waterplace', x, z, { piece: type });
  return 'ok';
}

export function rotatePiece(sim, x, z) {
  if (!sim) return 'over';
  if (sim.phase === 'won') return deny(sim, 'over', x, z);
  if (sim.phase === 'toppling') return deny(sim, 'toppling', x, z);
  const piece = sim.pieces.get(cellKey(x, z));
  if (!piece) return deny(sim, 'empty', x, z);
  autoResetIfFallen(sim);
  piece.dir = rotateDir(piece.dir, 1);
  sim.deniedReason = 'none';
  pushEvent(sim, 'rotate', x, z, { dir: piece.dir });
  return 'ok';
}

export function removePiece(sim, x, z) {
  if (!sim) return 'over';
  if (sim.phase === 'won') return deny(sim, 'over', x, z);
  if (sim.phase === 'toppling') return deny(sim, 'toppling', x, z);
  if (!sim.pieces.has(cellKey(x, z))) return deny(sim, 'empty', x, z);
  autoResetIfFallen(sim);
  sim.pieces.delete(cellKey(x, z));
  sim.deniedReason = 'none';
  pushEvent(sim, 'remove', x, z, {});
  return 'ok';
}

// Topple: resolve the whole chain deterministically NOW; the
// renderer animates the returned events, then calls settleTopple.
export function topple(sim) {
  if (!sim) return 'over';
  if (sim.phase === 'won') return deny(sim, 'over', sim.chamber.hammer.x, sim.chamber.hammer.z);
  if (sim.phase === 'toppling') return deny(sim, 'toppling', sim.chamber.hammer.x, sim.chamber.hammer.z);
  const plain = new Map();
  for (const [k, p] of sim.pieces) plain.set(k, { type: p.type, dir: p.dir });
  const result = simulateChain(sim.chamber, plain);
  sim.lastResult = result;
  sim.topples += 1;
  sim.phase = 'toppling';
  sim.bellsRung = new Set(result.rung);
  for (const key of result.fallen) {
    const p = sim.pieces.get(key);
    if (p) p.fallen = true;
  }
  for (const key of result.sunk) {
    const p = sim.pieces.get(key);
    if (p) p.sunk = true;
  }
  sim.deniedReason = 'none';
  pushEvent(sim, 'topple', sim.chamber.hammer.x, sim.chamber.hammer.z, { rung: result.rung.length });
  for (const e of result.events) sim.events.push(e);
  return 'toppled';
}

// Called by the renderer when the chain animation finishes.
export function settleTopple(sim) {
  if (!sim || sim.phase !== 'toppling') return 'over';
  const result = sim.lastResult;
  if (result && result.cleared) {
    sim.phase = 'won';
    const pieceBonus = (sim.chamber.budget - sim.pieces.size) * SCORE.pieceBonus;
    const timeBonus = Math.max(0, Math.round((sim.chamber.parTime - sim.time) * SCORE.timeBonusPerSec));
    sim.scoreParts = {
      play: result.rung.length * SCORE.bell,
      clear: SCORE.clear,
      pieces: pieceBonus,
      time: timeBonus,
    };
    sim.score = sim.scoreParts.play + sim.scoreParts.clear + sim.scoreParts.pieces + sim.scoreParts.time;
    pushEvent(sim, 'clear', sim.chamber.hammer.x, sim.chamber.hammer.z, { score: sim.score });
    return 'won';
  }
  sim.phase = 'placing';
  sim.score = result ? result.rung.length * SCORE.bell : 0;
  pushEvent(sim, 'chain-end', sim.chamber.hammer.x, sim.chamber.hammer.z, {
    rung: result ? result.rung.length : 0,
    total: sim.chamber.bells.length,
  });
  return 'placing';
}

// Stand every piece back up; placements stay. Clears rung bells.
export function resetPieces(sim) {
  if (!sim) return 'over';
  if (sim.phase === 'toppling') return deny(sim, 'toppling', sim.chamber.hammer.x, sim.chamber.hammer.z);
  for (const p of sim.pieces.values()) { p.fallen = false; p.sunk = false; }
  sim.bellsRung = new Set();
  sim.lastResult = null;
  sim.score = 0;
  sim.scoreParts = null;
  if (sim.phase !== 'won') sim.phase = 'placing';
  sim.deniedReason = 'none';
  pushEvent(sim, 'reset', sim.chamber.hammer.x, sim.chamber.hammer.z, {});
  return 'ok';
}

// Clock: runs while placing (the time bonus is about thinking time).
export function step(sim, dt) {
  if (!sim) return;
  if (sim.phase === 'placing') sim.time += Math.min(dt, 0.25);
}

export function rankFor(sim) {
  if (!sim || sim.phase !== 'won') return null;
  if (sim.pieces.size <= sim.chamber.par && sim.score >= sim.chamber.parScore) return 'S';
  if (sim.pieces.size <= sim.chamber.par + 1) return 'A';
  return 'B';
}

// ---------------------------------------------------------------- save
export function defaultSave() {
  return {
    version: 1,
    unlocked: 1,
    best: {},
    settings: {
      volume: 60,
      shake: 100,
      music: true,
      sfx: true,
      muted: false,
      flash: true,
      textSize: 'normal',
      contrast: false,
    },
  };
}

export function serializeSave(save) {
  return JSON.stringify(save);
}

export function parseSave(text) {
  const base = defaultSave();
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') return base;
    if (typeof data.unlocked === 'number') base.unlocked = clamp(Math.floor(data.unlocked), 1, CHAMBERS.length);
    if (data.best && typeof data.best === 'object') {
      for (const [k, v] of Object.entries(data.best)) {
        if (v && typeof v.score === 'number') {
          base.best[k] = { score: v.score, time: typeof v.time === 'number' ? v.time : 0, rank: ['S', 'A', 'B'].includes(v.rank) ? v.rank : null };
        }
      }
    }
    if (data.settings && typeof data.settings === 'object') {
      Object.assign(base.settings, data.settings);
    }
    return base;
  } catch {
    return base;
  }
}

export function recordBest(save, chamberId, result) {
  const prev = save.best[chamberId];
  if (!prev || result.score > prev.score) {
    save.best[chamberId] = { score: result.score, time: result.time || 0, rank: result.rank || null };
  }
  if (result.won) {
    save.unlocked = Math.max(save.unlocked, Math.min(CHAMBERS.length, chamberId + 1));
  }
  return save;
}

export function isChamberUnlocked(save, chamberId) {
  return chamberId <= (save.unlocked || 1);
}

// ---------------------------------------------------------------- feedback tiers
export const FEEDBACK_TIERS = {
  small: { trauma: [0.10, 0.20], hitStop: 0 },
  medium: { trauma: [0.30, 0.50], hitStop: 0.05 },
  large: { trauma: [0.70, 1.00], hitStop: 0.12 },
};
export const FEEDBACK_LAYERS = ['sound', 'particles', 'shake', 'flash', 'pop', 'hitstop'];
export const FEEDBACK = {
  place: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'place', particles: 6, flash: 0 },
  rotate: { tier: 'small', trauma: 0.11, hitStop: 0, sfx: 'rotate', particles: 4, flash: 0 },
  remove: { tier: 'small', trauma: 0.14, hitStop: 0, sfx: 'remove', particles: 8, flash: 0 },
  reset: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'ui', particles: 8, flash: 0 },
  topple: { tier: 'medium', trauma: 0.38, hitStop: 0.05, sfx: 'topple', particles: 18, flash: 0.12 },
  fall: { tier: 'small', trauma: 0.13, hitStop: 0, sfx: 'fall', particles: 7, flash: 0 },
  ring: { tier: 'medium', trauma: 0.45, hitStop: 0.05, sfx: 'ring', particles: 32, flash: 0.3 },
  sink: { tier: 'medium', trauma: 0.32, hitStop: 0.05, sfx: 'sink', particles: 28, flash: 0.08 },
  stop: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'stop', particles: 8, flash: 0 },
  clear: { tier: 'large', trauma: 0.9, hitStop: 0.12, sfx: 'clear', particles: 80, flash: 0.55 },
  chainend: { tier: 'small', trauma: 0.16, hitStop: 0, sfx: 'lost', particles: 10, flash: 0 },
  denied: { tier: 'small', trauma: 0.14, hitStop: 0, sfx: 'denied', particles: 6, flash: 0 },
  budget: { tier: 'small', trauma: 0.18, hitStop: 0, sfx: 'denied', particles: 8, flash: 0 },
  waterplace: { tier: 'small', trauma: 0.10, hitStop: 0, sfx: 'waterplace', particles: 10, flash: 0 },
};
