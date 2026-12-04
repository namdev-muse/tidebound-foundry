// Tidebound Foundry v1.0.0 — headless browser render check.
// Serves the game dir over local HTTP, loads it in a headless browser,
// and asserts the M3 build by hook and by eye:
//   - the menu renders over a LIVE 3D demo (a solver chain places +
//     topples behind the menu), with no version/engine text anywhere
//     the player can see, one clear primary Play action, 12 chamber
//     cards (1 unlocked, 2-12 locked on a fresh save)
//   - Play starts chamber 1 with the HUD + controls; placing via
//     REAL canvas clicks (projected cell coordinates), rotating via
//     the real ROTATE button, and toppling via the real TOPPLE
//     button rings the bell and clears the chamber in the browser;
//     the complete screen shows score + parts + rank; the best is
//     saved; chamber 2 unlocks
//   - named denied cues: clicking the bell cell and placing a locked
//     special piece name the reason (Tide lesson), never silence
//   - feel bundles fire (place/rotate/topple/fall/ring/clear
//     counters), music runs after Play, feel returns to rest
//   - M3 feel: ghost hides on denied cells + reports water, HUD
//     bells/pieces separated with budget states, chain ripples
//     spawn per knock, water placement warns by name (waterplace),
//     sink splash bundle fires, bells swing + all-rung HUD lights
//   - pause focuses Resume; Enter resumes
//   - ?chamber=3 jumps straight into High Water (water visible);
//     ?chamber=12 jumps into Grand Casting; ?unlock=1 unlocks every card
//   - shake/flash/music toggles work; the FPS guard steps the DPR
//     cap down on a 2x-DPI page
//   - portrait layout fits with the HUD visible
//   - zero console errors and zero page errors
//
// State assertions wait with waitForFunction (polling), never fixed
// sleeps. Run: node tests/render-check.js (chromium headless shell;
// Three.js is fulfilled from a local curl cache via page.route so
// the check does not depend on CDN reachability from the browser —
// the shipped game still loads Three.js from the CDN, same setup
// as neon-barrage).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';

const GAME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS_DIR = path.join(os.tmpdir(), 'tidebound-foundry-render-check');
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
const THREE_CACHE = path.join(os.tmpdir(), 'tidebound-foundry-three-0.160.0.module.js');
const THREE_CACHE_FALLBACKS = [
  path.join(os.tmpdir(), 'neon-barrage-three-0.160.0.module.js'),
  path.join(os.tmpdir(), 'neon-magnet-three-0.160.0.module.js'),
];

async function fetchThreeModule() {
  for (const candidate of [THREE_CACHE, ...THREE_CACHE_FALLBACKS]) {
    try {
      const st = fs.statSync(candidate);
      if (st.size > 100000) return candidate;
    } catch { /* not cached yet */ }
  }
  await new Promise((resolve, reject) => {
    execFile('curl', ['-s', '-o', THREE_CACHE, THREE_URL], (err) => (err ? reject(err) : resolve()));
  });
  const st = fs.statSync(THREE_CACHE);
  if (st.size < 100000) throw new Error('downloaded Three.js module is unexpectedly small');
  return THREE_CACHE;
}

// M5: game.js imports the postprocessing chain from three/addons.
// Fulfil every addon URL from a local curl cache (same offline
// discipline as the core module) so the check never depends on
// CDN reachability from the browser.
const ADDON_PREFIX = 'https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/';
const ADDON_CACHE = path.join(os.tmpdir(), 'tidebound-foundry-addons');
async function fetchAddon(url) {
  const rel = url.slice(ADDON_PREFIX.length);
  const file = path.join(ADDON_CACHE, rel);
  try {
    if (fs.statSync(file).size > 200) return file;
  } catch { /* not cached yet */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await new Promise((resolve, reject) => {
    execFile('curl', ['-s', '-o', file, url], (err) => (err ? reject(err) : resolve()));
  });
  if (fs.statSync(file).size <= 200) throw new Error('downloaded addon is unexpectedly small: ' + rel);
  return file;
}
async function routeThree(page, cached) {
  await page.route(THREE_URL, (route) => route.fulfill({ path: cached }));
  await page.route(ADDON_PREFIX + '**', async (route) => {
    const file = await fetchAddon(route.request().url());
    await route.fulfill({ path: file, contentType: 'text/javascript' });
  });
}

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
function findHeadlessShell() {
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const entry of fs.readdirSync(base)) {
      const candidate = path.join(base, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch { /* cache dir missing */ }
  return null;
}
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [
    '../node_modules/playwright-core',
    '../../neon-barrage/node_modules/playwright-core',
    '../../neon-magnet/node_modules/playwright-core',
    '../../neon-pinball/node_modules/playwright-core',
    '../../neon-tumble/node_modules/playwright-core',
    '../../neon-surge/node_modules/playwright-core',
    '../../neon-hexfall/node_modules/playwright-core',
  ];
  for (const c of candidates) {
    try { return require(fileURLToPath(new URL(c, import.meta.url))); } catch { /* try next */ }
  }
  throw new Error('playwright-core not found (looked in tidebound-foundry and sibling game node_modules)');
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.join(GAME_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(GAME_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const { chromium } = loadPlaywright();
const errors = [];
const failures = [];
function check(name, cond, extra) {
  if (cond) console.log('  PASS ' + name);
  else { failures.push(name); console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

let browser;
try {
  const cached = await fetchThreeModule();
  const executablePath = findHeadlessShell();
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
  });
  fs.mkdirSync(SHOTS_DIR, { recursive: true });

  async function newPage(context, tag) {
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`${tag} console: ${msg.text()}`); });
    page.on('pageerror', (err) => errors.push(`${tag} pageerror: ${String(err)}`));
    await routeThree(page, cached);
    return page;
  }
  async function clickCell(page, gx, gz) {
    const p = await page.evaluate(([x, z]) => window.__foundry.cellScreen(x, z), [gx, gz]);
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(120);
  }

  // --- menu ---------------------------------------------------------------
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const page = await newPage(context, 'menu');
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => window.__foundry, null, { timeout: 30000 });
  check('hook version is 1.0.0', await page.evaluate(() => window.__foundry.version === '1.0.0'),
    await page.evaluate(() => window.__foundry.version));
  await page.waitForTimeout(1500);
  const menuText = await page.evaluate(() => document.body.innerText);
  check('menu shows the game title', /TIDEBOUND\s*FOUNDRY/i.test(menuText));
  check('menu carries no neon identity', !/NEON/i.test(menuText));
  check('menu has one clear primary Play action', await page.evaluate(() => {
    const b = document.getElementById('btn-play');
    return b && !b.classList.contains('hidden') && b.textContent.includes('Play');
  }));
  check('Play label names the selected chamber', await page.evaluate(() =>
    /Play — Chamber 1/.test(document.getElementById('btn-play').textContent) &&
    document.getElementById('menu-hint').textContent.includes('Next up: Chamber 1')),
    await page.evaluate(() => document.getElementById('btn-play').textContent + ' / ' + document.getElementById('menu-hint').textContent));
  check('no version text on the player-facing menu', !/v0\.\d+\.\d+|0\.\d+\.\d+/.test(menuText), menuText.slice(0, 200));
  check('no engine text on the player-facing menu', !/three\.js|canvas 2d|webgl/i.test(menuText));
  check('menu lists 12 chambers', await page.evaluate(() => window.__foundry.chambers().length === 12));
  check('chamber pars strictly increase 6,8,10..19; M4 budgets par+3/par+2 early, below par late', await page.evaluate(() => {
    const cs = window.__foundry.chambers();
    return cs.map((c) => c.par).join(',') === '6,8,10,11,12,13,14,15,16,17,18,19' &&
      cs.map((c) => c.budget - c.par).join(',') === '3,2,2,2,2,2,2,-1,-4,-1,-6,-4';
  }), await page.evaluate(() => JSON.stringify(window.__foundry.chambers().map((c) => [c.par, c.budget]))));
  const demo1 = await page.evaluate(() => window.__foundry.info());
  check('live demo exists behind the menu', demo1.phase === 'menu', JSON.stringify(demo1));
  await page.waitForFunction((s) => window.__foundry.info().demoStep > s, demo1.demoStep, { timeout: 30000 }).catch(() => {});
  const demo2 = await page.evaluate(() => window.__foundry.info());
  check('live demo plays behind the menu (demo steps advance)', demo2.demoStep > demo1.demoStep,
    `step ${demo1.demoStep} -> ${demo2.demoStep}`);
  await page.waitForFunction(() => window.__foundry.info().pieces > 0, null, { timeout: 30000 }).catch(() => {});
  check('demo places dominoes behind the menu', await page.evaluate(() => window.__foundry.info().pieces > 0),
    await page.evaluate(() => String(window.__foundry.info().pieces)));
  // M5 PEAK evidence: selective bloom chain live, layered world
  // populated, lamp halos + mist + furnace practical present.
  check('M5: selective bloom chain is live (composer built, bloom on)', await page.evaluate(() => {
    const f = window.__foundry.feel();
    return f.bloomAvailable === true && f.bloomOn === true;
  }), await page.evaluate(() => JSON.stringify(window.__foundry.feel())));
  check('M5: layered world populated (foreground/midground/background props)', await page.evaluate(() =>
    window.__foundry.feel().worldProps >= 40),
    await page.evaluate(() => String(window.__foundry.feel().worldProps)));
  check('M5: lamp halos, mist sheets and furnace practical present', await page.evaluate(() => {
    const f = window.__foundry.feel();
    return f.lampGlows === 3 && f.mistPlanes === 3 && f.furnaceLit === true;
  }), await page.evaluate(() => JSON.stringify(window.__foundry.feel())));
  check('M5: showpiece menu (shimmering stamp title + verb line + vignette)', await page.evaluate(() => {
    const h1 = document.querySelector('#menu h1');
    const sub = document.querySelector('#menu .title-sub');
    const vig = document.getElementById('vignette');
    return getComputedStyle(h1).animationName.includes('title-shimmer') &&
      sub && sub.textContent.includes('topple') && !!vig;
  }));
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'menu-1280x720.png') });
  console.log('render-check: menu shot captured');

  // --- chamber select ---------------------------------------------------------
  await page.click('#btn-chambers');
  await page.waitForFunction(() => !document.getElementById('chambers').classList.contains('hidden'), null, { timeout: 5000 });
  check('chamber select shows 12 chamber cards', await page.evaluate(() => document.querySelectorAll('#chamber-grid .track-card').length === 12));
  check('chamber 1 unlocked, chambers 2-12 locked on a fresh save', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#chamber-grid .track-card')];
    return !cards[0].disabled && cards.slice(1).every((c) => c.disabled);
  }));
  check('locked cards show no rank badge', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#chamber-grid .track-card')];
    return cards.slice(1).every((c) => !c.querySelector('.tc-rank') && c.textContent.includes('Locked'));
  }));
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'chambers-1280x720.png') });
  await page.click('#btn-chambers-back');
  await page.waitForFunction(() => window.__foundry.state.phase === 'menu', null, { timeout: 5000 });

  // --- play: real clicks place/rotate/topple, bell rings, chamber clears -------
  await page.click('#btn-play');
  await page.waitForFunction(() => window.__foundry.state.phase === 'playing', null, { timeout: 5000 });
  check('Play starts chamber 1', await page.evaluate(() => window.__foundry.state.chamberId === 1));
  check('HUD is visible while playing', await page.evaluate(() => !document.getElementById('hud').classList.contains('hidden')));
  check('controls are visible while playing', await page.evaluate(() => !document.getElementById('controls').classList.contains('hidden')));
  check('M4: uncast piece slots show ? silhouettes in the tray (fresh save)', await page.evaluate(() =>
    ['splitter', 'heavy', 'floater'].every((t) => {
      const b = document.getElementById('btn-piece-' + t);
      return b && b.classList.contains('locked') && b.textContent.trim() === '?';
    })));
  check('M5: domino tray plate carries its hand-drawn icon', await page.evaluate(() => {
    const b = document.getElementById('btn-piece-domino');
    return !!b.querySelector('svg.piece-icon') && b.textContent.includes('DOMINO');
  }));
  check('M4: HUD salvage readout is visible (⚙ 0 on a fresh save)', await page.evaluate(() =>
    document.getElementById('hud-salvage').textContent.includes('⚙ 0')),
    await page.evaluate(() => document.getElementById('hud-salvage').textContent));
  const audio = await page.evaluate(() => window.__foundry.audio());
  check('music loop runs after Play (audio live, scheduler on)', audio.hasAudio && audio.musicOn && audio.musicPlaying, JSON.stringify(audio));
  await page.waitForFunction(() => {
    const f = window.__foundry.feel();
    return f.ghostVisible && f.cursorVisible;
  }, null, { timeout: 30000 }).catch(() => {});
  check('ghost + cursor are visible while placing', await page.evaluate(() => {
    const f = window.__foundry.feel();
    return f.ghostVisible && f.cursorVisible;
  }), await page.evaluate(() => JSON.stringify(window.__foundry.feel())));
  // M3 ghost discipline (M2 nit): the ghost hides on denied cells
  // (bell/iron/hammer) instead of inviting a click it will deny,
  // and reports water under the cursor for the teal warning tint.
  await page.evaluate(() => window.__foundry.setCursor(8, 4));
  await page.waitForFunction(() => {
    const f = window.__foundry.feel();
    return f.ghostDenied === true && f.ghostVisible === false;
  }, null, { timeout: 30000 }).catch(() => {});
  check('M3: ghost hides on the bell cell (denied, never invites)', await page.evaluate(() => {
    const f = window.__foundry.feel();
    return f.ghostDenied === true && f.ghostVisible === false && f.cursorVisible === true;
  }), await page.evaluate(() => JSON.stringify(window.__foundry.feel())));
  await page.evaluate(() => window.__foundry.setCursor(2, 4));
  await page.waitForFunction(() => {
    const f = window.__foundry.feel();
    return f.ghostDenied === false && f.ghostVisible === true;
  }, null, { timeout: 30000 }).catch(() => {});
  check('M3: ghost returns on a dry placeable cell', await page.evaluate(() => {
    const f = window.__foundry.feel();
    return f.ghostDenied === false && f.ghostVisible === true && f.ghostOnWater === false;
  }), await page.evaluate(() => JSON.stringify(window.__foundry.feel())));
  check('M3: HUD bells readout is separated from pieces (no run-together)', await page.evaluate(() => {
    const b = document.getElementById('hud-bells');
    const p = document.getElementById('hud-pieces');
    const br = b.getBoundingClientRect();
    const pr = p.getBoundingClientRect();
    return br.right <= pr.left + 1 && b.textContent.includes('Bells 0/1');
  }), await page.evaluate(() => document.getElementById('hud-bells').textContent));
  await page.waitForTimeout(600); // let the camera settle before projecting cells

  // Denied by real click: the bell cell names its reason.
  await clickCell(page, 8, 4);
  check('clicking the bell cell is denied by name (toast, never silence)', await page.evaluate(() =>
    window.__foundry.info().lastDenied === 'bell' &&
    document.getElementById('hud-toast').textContent.includes('bell')),
    await page.evaluate(() => window.__foundry.info().lastDenied + ' / ' + document.getElementById('hud-toast').textContent));
  check('denied bundle fired (denied counter)', await page.evaluate(() => window.__foundry.feel().fxCounts.denied >= 1));
  // Unstocked special via the public hook names its reason too.
  check('M4: placing an unstocked special is denied by name (nostock)', await page.evaluate(() => {
    window.__foundry.selectPiece('splitter');
    const out = window.__foundry.placeAt(0, 0);
    window.__foundry.selectPiece('domino');
    return out === 'nostock' && window.__foundry.info().lastDenied === 'nostock' &&
      document.getElementById('hud-toast').textContent.includes('Out of stock');
  }), await page.evaluate(() => document.getElementById('hud-toast').textContent));

  // Place the first domino by real canvas click, rotate it with the
  // real ROTATE button, then rotate back (4 taps total = identity).
  await clickCell(page, 2, 4);
  check('real canvas click places a domino', await page.evaluate(() =>
    window.__foundry.info().pieces === 1 &&
    window.__foundry.info().pieceList.some((p) => p.x === 2 && p.z === 4 && p.dir === 'E')),
    await page.evaluate(() => JSON.stringify(window.__foundry.info().pieceList)));
  check('place bundle fired (place counter)', await page.evaluate(() => window.__foundry.feel().fxCounts.place >= 1));
  await page.click('#btn-rotate');
  await page.waitForTimeout(150);
  check('real ROTATE button turns the piece 90°', await page.evaluate(() =>
    window.__foundry.info().pieceList.some((p) => p.x === 2 && p.z === 4 && p.dir === 'S')),
    await page.evaluate(() => JSON.stringify(window.__foundry.info().pieceList)));
  check('rotate bundle fired (rotate counter)', await page.evaluate(() => window.__foundry.feel().fxCounts.rotate >= 1));
  await page.click('#btn-rotate');
  await page.click('#btn-rotate');
  await page.click('#btn-rotate');
  await page.waitForTimeout(150);
  check('three more ROTATE taps restore facing E', await page.evaluate(() =>
    window.__foundry.info().pieceList.some((p) => p.x === 2 && p.z === 4 && p.dir === 'E')));
  // Place the rest of the line by real clicks.
  for (const x of [3, 4, 5, 6, 7]) await clickCell(page, x, 4);
  check('real clicks built the full 6-piece line', await page.evaluate(() => window.__foundry.info().pieces === 6),
    await page.evaluate(() => String(window.__foundry.info().pieces)));
  check('piece pips follow (6 spent of 9)', await page.evaluate(() =>
    document.querySelectorAll('#hud-pieces-pips .piece-pip.spent').length === 6 &&
    document.getElementById('hud-pieces-count').textContent === '6/9'),
    await page.evaluate(() => document.getElementById('hud-pieces-count').textContent));
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'gameplay-1280x720.png') });
  console.log('render-check: gameplay shot captured');
  // Topple via the real TOPPLE button. fx counters are global (the
  // menu demo fires topple/fall/ring bundles too), so assert deltas
  // from a baseline captured right before the click.
  const fxBase = await page.evaluate(() => window.__foundry.feel().fxCounts);
  // force: the ready-state TOPPLE button pulses forever (CSS
  // animation), so Playwright's stability wait can time out under
  // swiftshader; the click still dispatches real events.
  await page.click('#btn-topple', { force: true });
  await page.waitForFunction(() => window.__foundry.info().animating === true, null, { timeout: 10000 }).catch(() => {});
  check('TOPPLE starts the chain animation', await page.evaluate(() => window.__foundry.info().animating === true));
  await page.waitForFunction((b) => window.__foundry.feel().fxCounts.topple > b.topple, fxBase, { timeout: 30000 }).catch(() => {});
  check('topple bundle fired (topple counter delta)', await page.evaluate((b) => window.__foundry.feel().fxCounts.topple > b.topple, fxBase),
    await page.evaluate(() => JSON.stringify(window.__foundry.feel().fxCounts)));
  await page.waitForFunction(() => window.__foundry.info().bellsRung >= 1 && window.__foundry.feel().bellsRungVisible === 1, null, { timeout: 60000 }).catch(() => {});
  check('the chain rings the bell on screen', await page.evaluate(() =>
    window.__foundry.info().bellsRung === 1 && window.__foundry.feel().bellsRungVisible === 1),
    await page.evaluate(() => JSON.stringify(window.__foundry.info())));
  await page.waitForFunction((b) => window.__foundry.feel().fxCounts.ring > b.ring, fxBase, { timeout: 30000 }).catch(() => {});
  check('ring bundle fired (ring counter delta)', await page.evaluate((b) => window.__foundry.feel().fxCounts.ring > b.ring, fxBase));
  await page.waitForFunction((b) => window.__foundry.feel().fxCounts.fall >= b.fall + 6, fxBase, { timeout: 60000 }).catch(() => {});
  check('fall bundles fired (fall counter delta >= 6)', await page.evaluate((b) => window.__foundry.feel().fxCounts.fall >= b.fall + 6, fxBase),
    await page.evaluate(() => String(window.__foundry.feel().fxCounts.fall)));
  check('HUD bells readout follows (1/1)', await page.evaluate(() =>
    document.getElementById('hud-bells').textContent.includes('Bells 1/1')));
  // M3 feel evidence: chain ripples spawn per knock/ring, the rung
  // bell swings, and the all-rung HUD state lights.
  check('M3: chain ripples spawned during the topple', await page.evaluate(() =>
    window.__foundry.feel().ripplesSpawned >= 6),
    await page.evaluate(() => String(window.__foundry.feel().ripplesSpawned)));
  check('M3: HUD bells show the all-rung state', await page.evaluate(() =>
    document.getElementById('hud-bells').classList.contains('all-rung')));
  await page.waitForFunction(() => window.__foundry.state.phase === 'complete', null, { timeout: 180000 });
  const final = await page.evaluate(() => window.__foundry.state.sim);
  check('real-click play clears chamber 1 in the real browser',
    final.phase === 'won' && final.chamber.id === 1, JSON.stringify({ phase: final.phase, score: final.score }));
  check('clear used exactly par pieces', await page.evaluate(() => window.__foundry.info().pieces === 6));
  check('complete screen shows the score', await page.evaluate(() => /Score \d/.test(document.getElementById('complete-score').textContent)));
  check('complete screen names the score parts', await page.evaluate(() =>
    /Bells \d+ \+ Clear \d+ \+ Pieces \d+ \+ Time \d+ = \d+/.test(document.getElementById('complete-parts').textContent)),
    await page.evaluate(() => document.getElementById('complete-parts').textContent));
  check('complete screen shows the clear rank badge', await page.evaluate(() =>
    /^RANK [SAB]$/.test(document.getElementById('complete-rank').textContent.trim())));
  check('clear bundle fired (clear counter)', await page.evaluate(() => window.__foundry.feel().fxCounts.clear >= 1));
  check('best score is saved after the clear', await page.evaluate(() => {
    const s = window.__foundry.save;
    return s.best && s.best[1] && s.best[1].score > 0;
  }));
  check('clearing chamber 1 unlocks chamber 2', await page.evaluate(() => window.__foundry.save.unlocked >= 2));
  check('rank is saved per chamber (best.rank set)', await page.evaluate(() =>
    ['S', 'A', 'B'].includes(window.__foundry.save.best[1].rank)));
  check('music lift rises with bells rung', await page.evaluate(() => window.__foundry.audio().lift >= 1),
    await page.evaluate(() => JSON.stringify(window.__foundry.audio())));
  // M4 economy in the browser: the clear paid salvage, the complete
  // screen names it, the cog pile grew in the world, and the
  // workbench refuses a locked casting by name.
  check('M4: clear paid salvage (30/bell + 20 + rank bonus)', await page.evaluate(() =>
    window.__foundry.save.salvage >= 55 && window.__foundry.info().salvage === window.__foundry.save.salvage),
    await page.evaluate(() => String(window.__foundry.save.salvage)));
  check('M4: complete screen names the salvage earned', await page.evaluate(() =>
    /Salvage earned: ⚙ \d+/.test(document.getElementById('complete-salvage').textContent)),
    await page.evaluate(() => document.getElementById('complete-salvage').textContent));
  check('M4: salvage bundle fired (salvage counter)', await page.evaluate(() => window.__foundry.feel().fxCounts.salvage >= 1));
  check('M4: cog pile grew in the world (world-visible progression)', await page.evaluate(() =>
    window.__foundry.feel().cogCount >= 1),
    await page.evaluate(() => String(window.__foundry.feel().cogCount)));
  await page.evaluate(() => window.__foundry.openWorkbench());
  await page.waitForFunction(() => !document.getElementById('workbench').classList.contains('hidden'), null, { timeout: 5000 });
  check('M4: workbench lists 3 castings with prices/stock', await page.evaluate(() =>
    document.querySelectorAll('#workbench-list .workbench-item').length === 3 &&
    document.getElementById('workbench-salvage').textContent.includes('salvage')));
  check('M4: buying a locked casting is denied by name (locked)', await page.evaluate(() =>
    window.__foundry.buy('floater') === 'locked' &&
    document.getElementById('hud-toast').textContent.includes('not cast yet')),
    await page.evaluate(() => document.getElementById('hud-toast').textContent));
  await page.click('#btn-workbench-close');
  await page.waitForFunction(() => document.getElementById('workbench').classList.contains('hidden'), null, { timeout: 5000 });
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'complete-1280x720.png') });
  console.log('render-check: complete shot captured');
  await page.evaluate(() => window.__foundry.quitToMenu());
  await page.waitForFunction(() => window.__foundry.state.phase === 'menu', null, { timeout: 30000 });
  await page.waitForFunction(() => {
    const f = window.__foundry.feel();
    return f.trauma === 0 && f.flashT === 0;
  }, null, { timeout: 30000 }).catch(() => {});
  const feelRest = await page.evaluate(() => window.__foundry.feel());
  check('feel state returns to rest (trauma 0, timeScale 1, flash 0)',
    feelRest.trauma === 0 && feelRest.timeScale === 1 && feelRest.flashT === 0,
    JSON.stringify(feelRest));
  check('chamber card shows the saved rank badge', await page.evaluate(() => {
    const card = document.querySelector('#chamber-select .track-card');
    const badge = card && card.querySelector('.tc-rank');
    return badge && /^RANK [SAB]$/.test(badge.textContent.trim()) && /rank-[SAB]/.test(badge.className);
  }));
  await context.close();

  // --- pause + ?chamber=3 playtest path -----------------------------------------
  const context2 = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const page2 = await newPage(context2, 'pause');
  await page2.goto(`http://127.0.0.1:${port}/?chamber=3`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page2.waitForFunction(() => window.__foundry, null, { timeout: 30000 });
  await page2.waitForFunction(() => window.__foundry.state.phase === 'playing', null, { timeout: 5000 });
  check('?chamber=3 jumps straight into chamber 3', await page2.evaluate(() => window.__foundry.state.chamberId === 3));
  check('chamber 3 HUD names High Water', await page2.evaluate(() =>
    document.getElementById('hud-chamber').textContent.includes('High Water')),
    await page2.evaluate(() => document.getElementById('hud-chamber').textContent));
  check('chamber 3 has 2 bells and a 12-piece budget', await page2.evaluate(() => {
    const i = window.__foundry.info();
    return i.bellsTotal === 2 && i.budget === 12;
  }), await page2.evaluate(() => JSON.stringify(window.__foundry.info())));
  check('chamber 3 water is visible on the floor', await page2.evaluate(() => window.__foundry.feel().waterVisible === 4),
    await page2.evaluate(() => String(window.__foundry.feel().waterVisible)));
  // M3: cursor over water reports the warning state; placing there
  // warns by name (rules feedback, not an oracle).
  await page2.evaluate(() => window.__foundry.setCursor(6, 4));
  await page2.waitForFunction(() => window.__foundry.feel().ghostOnWater === true, null, { timeout: 30000 }).catch(() => {});
  check('M3: ghost reports water under the cursor', await page2.evaluate(() => {
    const f = window.__foundry.feel();
    return f.ghostOnWater === true && f.ghostVisible === true;
  }), await page2.evaluate(() => JSON.stringify(window.__foundry.feel())));
  // A straight line into the water sinks (fail-state evidence).
  await page2.evaluate(() => {
    const f = window.__foundry;
    f.setGhostDir('E');
    for (const x of [2, 3, 4, 5, 6, 7]) f.placeAt(x, 4);
    f.topple();
  });
  check('M3: placing on water warned by name (waterplace bundle + toast)', await page2.evaluate(() =>
    window.__foundry.feel().fxCounts.waterplace >= 1),
    await page2.evaluate(() => JSON.stringify(window.__foundry.feel().fxCounts)));
  await page2.waitForFunction(() => window.__foundry.feel().fxCounts.sink >= 1, null, { timeout: 30000 }).catch(() => {});
  check('a domino struck on water sinks (sink bundle fired)', await page2.evaluate(() =>
    window.__foundry.feel().fxCounts.sink >= 1 && window.__foundry.info().bellsRung === 0),
    await page2.evaluate(() => JSON.stringify(window.__foundry.feel().fxCounts)));
  await page2.waitForFunction(() => window.__foundry.state.sim.phase === 'placing' && !window.__foundry.info().animating, null, { timeout: 60000 }).catch(() => {});
  check('failed topple returns to placing (pieces stay)', await page2.evaluate(() =>
    window.__foundry.state.sim.phase === 'placing' && window.__foundry.info().pieces === 6));
  check('failed topple names the tally (toast)', await page2.evaluate(() =>
    document.getElementById('hud-toast').textContent.includes('Bells rung 0/2')),
    await page2.evaluate(() => document.getElementById('hud-toast').textContent));
  await page2.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'chamber3-fail-1280x720.png') });
  console.log('render-check: chamber 3 fail-state shot captured');
  check('RESET stands pieces back up via the hook', await page2.evaluate(() => {
    const out = window.__foundry.reset();
    return out === 'ok' && window.__foundry.info().pieceList.every((p) => !p.fallen && !p.sunk);
  }));
  await page2.evaluate(() => window.__foundry.pause());
  await page2.waitForFunction(() => window.__foundry.state.phase === 'paused', null, { timeout: 5000 });
  check('pause shows the pause screen with Resume focused', await page2.evaluate(() => document.activeElement && document.activeElement.id === 'btn-resume'));
  await page2.keyboard.press('Enter');
  await page2.waitForFunction(() => window.__foundry.state.phase === 'playing', null, { timeout: 5000 });
  check('Enter resumes the run', true);
  await page2.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'chamber3-1280x720.png') });
  console.log('render-check: chamber 3 shot captured');
  await context2.close();

  // --- ?unlock=1 path -------------------------------------------------------------
  const contextU = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const pageU = await newPage(contextU, 'unlock');
  await pageU.goto(`http://127.0.0.1:${port}/?unlock=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pageU.waitForFunction(() => window.__foundry, null, { timeout: 30000 });
  check('?unlock=1 unlocks every chamber card', await pageU.evaluate(() =>
    [...document.querySelectorAll('#chamber-select .track-card')].every((c) => !c.disabled)));
  check('?unlock=1 shows 12 cards', await pageU.evaluate(() =>
    document.querySelectorAll('#chamber-select .track-card').length === 12));
  await contextU.close();

  // --- late chamber deep-link (M2 spread: chamber 12) ------------------------------
  const contextL = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const pageL = await newPage(contextL, 'late');
  await pageL.goto(`http://127.0.0.1:${port}/?chamber=12`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pageL.waitForFunction(() => window.__foundry && window.__foundry.state.phase === 'playing', null, { timeout: 30000 });
  check('?chamber=12 jumps straight into chamber 12', await pageL.evaluate(() => window.__foundry.state.chamberId === 12));
  check('chamber 12 HUD names Grand Casting', await pageL.evaluate(() =>
    document.getElementById('hud-chamber').textContent.includes('Grand Casting')),
    await pageL.evaluate(() => document.getElementById('hud-chamber').textContent));
  check('chamber 12 has 3 bells, M4 15-piece budget (below domino par 19)', await pageL.evaluate(() => {
    const i = window.__foundry.info();
    return i.bellsTotal === 3 && i.budget === 15 && window.__foundry.solution(12).length === 19;
  }), await pageL.evaluate(() => JSON.stringify(window.__foundry.info())));
  check('chamber 12 water + iron render (2 water cells)', await pageL.evaluate(() =>
    window.__foundry.feel().waterVisible === 2 && window.__foundry.feel().bellsVisible === 3),
    await pageL.evaluate(() => JSON.stringify(window.__foundry.feel())));
  await pageL.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'chamber12-1280x720.png') });
  console.log('render-check: chamber 12 shot captured');
  await contextL.close();

  // --- toggles + FPS guard -------------------------------------------------------
  const contextG = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const pageG = await newPage(contextG, 'fps-guard');
  await pageG.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pageG.waitForFunction(() => window.__foundry, null, { timeout: 30000 });
  await pageG.evaluate(() => window.__foundry.setFlash(false));
  check('flash toggle turns flashing off (persisted)', await pageG.evaluate(() => window.__foundry.feel().flashEnabled === false && window.__foundry.save.settings.flash === false));
  check('reduce-flashing stills CSS pulses via body class', await pageG.evaluate(() => document.body.classList.contains('reduce-flashing')));
  await pageG.evaluate(() => window.__foundry.setFlash(true));
  await pageG.evaluate(() => window.__foundry.setMusic(false));
  check('music toggle stops the loop', await pageG.evaluate(() => window.__foundry.audio().musicPlaying === false));
  await pageG.evaluate(() => window.__foundry.setMusic(true));
  await pageG.evaluate(() => window.__foundry.setShake(0));
  check('shake slider at 0 gates the shake (amplitude 0)', await pageG.evaluate(() => {
    const f = window.__foundry.feel();
    return f.shakeSetting === 0 && f.shakeAmp === 0;
  }));
  await pageG.evaluate(() => window.__foundry.setShake(1));
  await pageG.evaluate(() => window.__foundry.setTextSize('large'));
  check('large text applies the text-large body class and persists',
    await pageG.evaluate(() => document.body.classList.contains('text-large') && window.__foundry.save.settings.textSize === 'large'));
  await pageG.evaluate(() => window.__foundry.setContrast(true));
  check('high contrast applies the high-contrast body class and persists',
    await pageG.evaluate(() => document.body.classList.contains('high-contrast') && window.__foundry.save.settings.contrast === true));
  await pageG.evaluate(() => { window.__foundry.setTextSize('normal'); window.__foundry.setContrast(false); });
  await pageG.waitForFunction(() => /\d+ fps · render scale [\d.]+x/.test(document.getElementById('perf-line').textContent), null, { timeout: 30000 }).catch(() => {});
  check('perf readout names fps and render scale',
    await pageG.evaluate(() => /\d+ fps · render scale [\d.]+x/.test(document.getElementById('perf-line').textContent)),
    await pageG.evaluate(() => document.getElementById('perf-line').textContent));
  const backingBefore = await pageG.evaluate(() => {
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    window.dispatchEvent(new Event('resize'));
    return document.querySelector('#game-container canvas').width;
  });
  const capBefore = await pageG.evaluate(() => window.__foundry.dprCap);
  check('high-DPI backing store matches the current DPR cap', backingBefore === Math.round(1280 * capBefore), `canvas width=${backingBefore} cap=${capBefore}`);
  await pageG.evaluate(() => window.__foundry.triggerFpsGuard());
  check('M5: FPS guard sheds bloom first (cheapest loss)', await pageG.evaluate(() =>
    window.__foundry.fps().bloomOn === false && window.__foundry.dprCap === 2));
  await pageG.evaluate(() => { window.__foundry.triggerFpsGuard(); window.__foundry.triggerFpsGuard(); });
  check('FPS guard then drops the DPR cap to 1', await pageG.evaluate(() => window.__foundry.dprCap === 1));
  const backingAfter = await pageG.evaluate(() => document.querySelector('#game-container canvas').width);
  check('canvas backing store shrinks to 1x after the guard', backingAfter === 1280, `canvas width=${backingAfter}`);
  check('fps hook names the active FPS guard', await pageG.evaluate(() => window.__foundry.fps().guardActive === true));
  await contextG.close();

  // --- portrait framing ------------------------------------------------------------
  const contextP = await browser.newContext({ viewport: { width: 540, height: 1170 }, timezoneId: 'Asia/Bangkok' });
  const pageP = await newPage(contextP, 'portrait');
  await pageP.goto(`http://127.0.0.1:${port}/?chamber=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pageP.waitForFunction(() => window.__foundry && window.__foundry.state.phase === 'playing', null, { timeout: 30000 });
  check('portrait HUD is visible (no clipped HUD)',
    await pageP.evaluate(() => {
      const hud = document.getElementById('hud');
      const r = hud.getBoundingClientRect();
      return !hud.classList.contains('hidden') && r.width > 0 && r.top >= 0;
    }));
  const portraitSpan = await pageP.evaluate(() => window.__foundry.info().chamberSpanFrac);
  check('portrait floor fills the width (span frac 0.7-1.02)',
    portraitSpan > 0.7 && portraitSpan < 1.02, `frac=${portraitSpan}`);
  await pageP.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'portrait-gameplay.png') });
  console.log('render-check: portrait shot captured');
  await contextP.close();

  if (errors.length > 0) {
    console.error('render-check: console/page errors:');
    for (const e of errors) console.error('  ' + e);
    failures.push(`${errors.length} console/page error(s)`);
  }
} catch (err) {
  console.error('render-check: FAIL —', err.message);
  failures.push(err.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.close();
}

if (failures.length > 0) { console.error(`render-check: ${failures.length} failure(s)`); process.exit(1); }
console.log(`render-check: PASS — shots in ${SHOTS_DIR} — INSPECT BY EYE (menu, chambers, gameplay, complete, chamber 3 fail, portrait)`);
