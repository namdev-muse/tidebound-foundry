// Tidebound Foundry v0.5.0 — Three.js presentation layer (M5 PEAK pass).
// Pure sim lives in physics.js (no DOM, no Three.js). This file owns
// rendering, input, audio, game feel and the screen stack.
//
// Every input is a discrete tap (click / button / key tap), never a
// hold, so tap-only playtest tooling can genuinely play it
// (Tide/Cycle lessons). NO chain preview or outcome oracle of any
// kind — the ghost shows only where a piece will sit and which way
// it faces; the topple animation is the feedback (Orbit lesson).
//
// M5 PEAK pass: selective bloom (lamplight + bell glints only) via
// EffectComposer, layered foundry world (foreground props, furnace,
// pipes, mist, puddles), authored piece/bell/hammer detail, patina
// materials. The FPS guard sheds bloom first, then render scale,
// then shadows — the game never trades playability for glow.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  VERSION, GRID_W, GRID_D, CELL, DIRS, DIR_ORDER, rotateDir, cellKey,
  CHAMBERS, chamberById, cellAt, solveChamber,
  createSim, startChamber, piecesUsed, bellsRungCount, liveScore,
  placePiece, rotatePiece, removePiece, topple, settleTopple, resetPieces, step,
  rankFor, recordBest, isChamberUnlocked,
  defaultSave, parseSave, serializeSave,
  FEEDBACK, clamp, mulberry32, SCORE,
  ECONOMY, SPECIAL_TYPES, PIECE_NAMES, isSpecialUnlocked, salvageForClear, buyPiece,
  SPECIAL_SOLUTIONS,
} from './physics.js';

const SAVE_KEY = 'tidebound-foundry-save-v1';
const $ = (id) => document.getElementById(id);

let save;
try {
  save = parseSave(localStorage.getItem(SAVE_KEY) || '');
} catch {
  save = defaultSave();
}
function persistSave() {
  try { localStorage.setItem(SAVE_KEY, serializeSave(save)); } catch { /* private mode */ }
}
const settings = save.settings;

const params = new URLSearchParams(location.search);
const urlChamber = Number(params.get('chamber') || 0);
const urlUnlock = params.get('unlock') === '1';
const urlSeed = Number(params.get('seed') || 0);

// ------------------------------------------------------------------ state
const state = {
  phase: 'menu', // 'menu' | 'playing' | 'paused' | 'complete'
  screenStack: ['menu'],
  chamberId: 1,
  sim: null,
  demoSim: null,
  demoStep: 0,
  demoMode: 'placing', // 'placing' | 'toppling' | 'wait' | 'clear'
  demoTimer: 0,
  demoIndex: 0,
  cursor: { x: 2, z: 4 },
  ghostDir: 'E',
  selectedType: 'domino',
  removeMode: false,
  timeScale: 1,
  hitStopUntil: 0,
  trauma: 0,
  flashT: 0,
  lastDenied: null,
  autopilot: false,
  autoTimer: 0,
  autoIndex: 0,
  autoPhase: 'place', // 'place' | 'topple' | 'done'
  selectedChamber: 1,
  seedCounter: 1,
};
const fxCounts = { place: 0, rotate: 0, remove: 0, reset: 0, topple: 0, fall: 0, ring: 0, sink: 0, stop: 0, clear: 0, chainend: 0, denied: 0, budget: 0, waterplace: 0, buy: 0, salvage: 0 };

// Chain animation timeline (built from sim.lastResult.events on topple).
const anim = { active: false, t: 0, items: [], total: 0, onDone: null };

function currentChamber() {
  const sim = activeSim();
  return sim ? sim.chamber : chamberById(1);
}
function activeSim() {
  return state.phase === 'menu' ? state.demoSim : state.sim;
}
function nextSeed() {
  state.seedCounter += 1;
  return (urlSeed > 0 ? urlSeed : 1000 + state.seedCounter * 37) >>> 0;
}

// World mapping: grid x runs screen-left->right (world x mirrored),
// grid z runs near->far. wx = 5.5 - gx, wz = gz - 4.
function wx(gx) { return 5.5 - gx; }
function wz(gz) { return gz - 4; }
const WDIR = { E: { x: -1, z: 0 }, W: { x: 1, z: 0 }, N: { x: 0, z: -1 }, S: { x: 0, z: 1 } };
function dirYaw(dir) {
  const d = WDIR[dir] || WDIR.E;
  return Math.atan2(d.x, d.z);
}

// ------------------------------------------------------------------ audio
let audioCtx = null;
let masterGain = null;
let musicOn = settings.music !== false;
let musicPlaying = false;
let musicTimer = null;
let nextNoteTime = 0;
let musicStep = 0;

function ensureAudio() {
  if (audioCtx) { if (audioCtx.state === 'suspended') audioCtx.resume(); return; }
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = (settings.volume ?? 60) / 100 * 0.9;
    masterGain.connect(audioCtx.destination);
  } catch { audioCtx = null; }
}
function tone(freq, dur, type = 'sine', gain = 0.2, slideTo = null, delay = 0) {
  if (!audioCtx || settings.sfx === false || settings.muted) return;
  const t0 = audioCtx.currentTime + delay;
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(g); g.connect(masterGain);
  osc.start(t0); osc.stop(t0 + dur + 0.02);
}
function noiseBurst(dur, gain = 0.25, delay = 0, cutoff = 900) {
  if (!audioCtx || settings.sfx === false || settings.muted) return;
  const t0 = audioCtx.currentTime + delay;
  const len = Math.max(1, Math.floor(audioCtx.sampleRate * dur));
  const buffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = audioCtx.createBufferSource();
  src.buffer = buffer;
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  const filter = audioCtx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = cutoff;
  src.connect(filter); filter.connect(g); g.connect(masterGain);
  src.start(t0);
}
function playSfx(name, opt = {}) {
  if (!audioCtx) return;
  switch (name) {
    case 'place': tone(1900, 0.05, 'square', 0.07, 1200); noiseBurst(0.04, 0.08, 0, 3000); tone(420, 0.06, 'triangle', 0.05, 300); break; // brass clink + body
    case 'rotate': tone(880, 0.04, 'square', 0.06, 660); tone(1320, 0.03, 'square', 0.04, 990, 0.03); break; // ratchet tick x2
    case 'remove': tone(420, 0.09, 'triangle', 0.1, 180); noiseBurst(0.06, 0.1, 0, 1400); tone(900, 0.05, 'square', 0.05, 600, 0.02); break;
    case 'topple': noiseBurst(0.22, 0.3, 0, 700); tone(110, 0.3, 'sine', 0.32, 48); tone(55, 0.35, 'sine', 0.2, 36, 0.02); break; // hammer thump + sub
    case 'fall': { // wooden/brass knock, pitch climbs along the chain
      const p = 340 + (opt.step || 0) * 26;
      tone(p, 0.07, 'triangle', 0.16, p * 0.6); noiseBurst(0.03, 0.06, 0, 2200);
      tone(p * 2.1, 0.04, 'sine', 0.05, p * 1.4);
      break;
    }
    case 'ring': { // cast bell: fundamental + inharmonic partials, long decay; pitch steps with bell index
      const base = 1180 * Math.pow(2, ((opt.index || 0) % 3) * 2 / 12);
      tone(base, 0.9, 'sine', 0.22);
      tone(base * 2.76, 0.5, 'sine', 0.08);
      tone(base * 5.4, 0.28, 'sine', 0.045);
      tone(base * 0.5, 0.7, 'sine', 0.1);
      tone(base * 1.5, 0.4, 'sine', 0.06, null, 0.02);
      break;
    }
    case 'sink': noiseBurst(0.45, 0.26, 0, 600); tone(300, 0.4, 'sine', 0.12, 80); noiseBurst(0.18, 0.12, 0.08, 1800); tone(620, 0.18, 'sine', 0.06, 240, 0.05); break; // splash + gurgle
    case 'waterplace': noiseBurst(0.12, 0.1, 0, 900); tone(520, 0.14, 'sine', 0.07, 280); break; // soft plip warning
    case 'stop': tone(150, 0.12, 'sine', 0.12, 80); noiseBurst(0.05, 0.06, 0, 800); break;
    case 'lost': tone(240, 0.22, 'sine', 0.1, 130); tone(180, 0.2, 'sine', 0.07, 110, 0.08); break;
    case 'denied': tone(150, 0.14, 'square', 0.12, 95); tone(110, 0.1, 'square', 0.08, 80, 0.06); break;
    case 'ui': tone(560, 0.06, 'square', 0.07, 740); break;
    case 'clear': [659, 880, 1180, 1568, 1975].forEach((f, i) => tone(f, 0.4, 'sine', 0.16, null, i * 0.09)); tone(1180, 1.1, 'sine', 0.12, null, 0.45); tone(1180 * 2.76, 0.6, 'sine', 0.05, null, 0.45); break;
    case 'buy': tone(2100, 0.06, 'square', 0.08, 1500); tone(2600, 0.05, 'square', 0.06, 1900, 0.05); noiseBurst(0.05, 0.06, 0.02, 3500); tone(520, 0.09, 'triangle', 0.08, 380, 0.03); break; // cog clink x2 + cast thud
    case 'salvage': [1750, 2100, 2450].forEach((f, i) => tone(f, 0.05, 'square', 0.05, f * 0.75, i * 0.06)); noiseBurst(0.08, 0.05, 0, 2800); break; // cog rattle
    default: break;
  }
}
const SCALE = [0, 3, 5, 7, 10, 12, 15];
function musicLift() {
  const sim = activeSim();
  if (!sim) return 0;
  return Math.min(4, bellsRungCount(sim));
}
function scheduleMusic() {
  if (!audioCtx || !musicPlaying) return;
  const lift = musicLift();
  while (nextNoteTime < audioCtx.currentTime + 0.25) {
    const beat = 60 / 72; // slow foundry pulse
    const stepIdx = musicStep % 16;
    const root = 98; // G2
    if (stepIdx % 4 === 0) {
      const t0 = nextNoteTime;
      const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = lift >= 2 && stepIdx === 8 ? root * 2 : root;
      g.gain.setValueAtTime(0.09 + lift * 0.008, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + beat * 1.8);
      osc.connect(g); g.connect(masterGain);
      osc.start(t0); osc.stop(t0 + beat * 1.9);
    }
    // Foundry tick: a soft hammer tap that quickens as bells ring.
    if (lift >= 1 && stepIdx % (lift >= 3 ? 2 : 4) === 2) {
      const t0 = nextNoteTime;
      const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(1800, t0);
      osc.frequency.exponentialRampToValueAtTime(900, t0 + 0.04);
      g.gain.setValueAtTime(0.025, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.06);
      osc.connect(g); g.connect(masterGain);
      osc.start(t0); osc.stop(t0 + 0.08);
    }
    if (stepIdx === 0) {
      const padNotes = lift >= 2 ? [0, 3, 7, 10, 14] : lift >= 1 ? [0, 3, 7, 10] : [0, 3, 7];
      for (const semis of padNotes) {
        const t0 = nextNoteTime;
        const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = root * 2 * Math.pow(2, semis / 12);
        g.gain.setValueAtTime(0.03 + lift * 0.004, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + beat * 8);
        osc.connect(g); g.connect(masterGain);
        osc.start(t0); osc.stop(t0 + beat * 8.1);
      }
    }
    const density = stepIdx % Math.max(1, 5 - lift) === 0;
    if (density && stepIdx % 2 === 0) {
      const semis = SCALE[(musicStep * 3 + lift) % SCALE.length] + (lift >= 3 ? 12 : 0);
      const t0 = nextNoteTime;
      const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = root * 4 * Math.pow(2, semis / 12);
      g.gain.setValueAtTime(0.045 + lift * 0.006, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + beat * 0.9);
      osc.connect(g); g.connect(masterGain);
      osc.start(t0); osc.stop(t0 + beat);
    }
    // Bell shimmer: once any bell has rung, a faint high partial
    // echoes the rung bells — the lift you can hear, not just count.
    if (lift >= 1 && stepIdx === 12) {
      const t0 = nextNoteTime;
      for (let b = 0; b < lift; b++) {
        const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 1180 * Math.pow(2, (b % 3) * 2 / 12) * 2;
        g.gain.setValueAtTime(0.018, t0 + b * 0.12);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + b * 0.12 + beat * 1.4);
        osc.connect(g); g.connect(masterGain);
        osc.start(t0 + b * 0.12); osc.stop(t0 + b * 0.12 + beat * 1.5);
      }
    }
    nextNoteTime += beat / 2;
    musicStep += 1;
  }
}
function startMusic() {
  ensureAudio();
  if (!audioCtx || !musicOn || musicPlaying) return;
  musicPlaying = true;
  nextNoteTime = audioCtx.currentTime + 0.05;
  musicTimer = setInterval(scheduleMusic, 80);
}
function stopMusic() {
  musicPlaying = false;
  if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
}
function audioInfo() {
  return {
    hasAudio: !!audioCtx,
    musicOn,
    musicPlaying,
    lift: musicLift(),
    muted: !!settings.muted,
  };
}

// ------------------------------------------------------------------ three setup
let renderer = null;
let scene = null;
let camera = null;
let composer = null; // M5 selective bloom chain (null = direct render)
let bloomPass = null;
let bloomOn = true; // FPS guard sheds bloom first
let furnaceLight = null; // M5 flickering forge practical
let furnaceGlow = null;
let lampGlows = []; // additive halo sprites at the hanging lamps
let mistPlanes = []; // drifting foundry mist (depth layering)
let worldPropCount = 0; // backdrop props, asserted by the render check
let chamberGroup = null;
let pieceVisuals = new Map(); // key -> visual record
let bellVisuals = [];
let waterMeshes = [];
let hammerPivot = null;
let hammerT = 0; // 0 = raised, 1 = struck (animated)
let ghostGroup = null;
let ghostType = 'domino';
let workbenchGroup = null; // M4: salvage pile + stock rack (world-visible progression)
let cursorMesh = null;
let dprCap = 2;
let particleScale = 1;
let sunLight = null;
let shadowLevel = 2; // 2 = 1024 map, 1 = 512 map, 0 = shadows off (FPS guard)
const cameraTarget = new THREE.Vector3(0, 0, 0.4);
const cameraPos = new THREE.Vector3(0, 13, -10);
const camOffset = new THREE.Vector3();
let webglOk = true;
const raycaster = new THREE.Raycaster();
const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.09);

function initThree() {
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    webglOk = false;
    $('webgl-error').classList.remove('hidden');
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
  // PEAK render: ACES filmic tone mapping + soft shadows.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.32;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  $('game-container').appendChild(renderer.domElement);
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    if (state.phase === 'playing') pauseGame();
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => { onResize(); });

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0e2a33);
  // Murk fog: depth cue only, never the style.
  scene.fog = new THREE.Fog(0x0e2a33, 26, 60);
  camera = new THREE.PerspectiveCamera(50, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 120);
  camera.position.copy(cameraPos);
  camera.lookAt(cameraTarget);

  // Lamplight foundry: dim teal hemisphere, one warm shadow-casting
  // key, two hanging lamp points. Environment light via PMREM from
  // a tiny warm scene (no addon dependency).
  const hemi = new THREE.HemisphereLight(0x9fd8cc, 0x1a2e26, 0.72);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffc98a, 2.0);
  sunLight = sun;
  sun.position.set(-10, 16, -4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -12; sun.shadow.camera.right = 12;
  sun.shadow.camera.top = 10; sun.shadow.camera.bottom = -10;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 50;
  sun.shadow.bias = -0.0006;
  sun.target.position.set(0, 0, 0.5);
  scene.add(sun); scene.add(sun.target);
  const rim = new THREE.DirectionalLight(0x43b3a2, 0.4);
  rim.position.set(8, 6, 12);
  scene.add(rim);
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x1d3a40);
    const envLamp = new THREE.Mesh(new THREE.BoxGeometry(6, 6, 6), new THREE.MeshBasicMaterial({ color: 0xffc98a }));
    envLamp.position.set(-5, 8, -2);
    envScene.add(envLamp);
    scene.environment = pmrem.fromScene(envScene, 0.04).texture;
    pmrem.dispose();
  } catch { /* environment light is an enhancement, never a blocker */ }

  // M5 selective bloom: only the brightest practicals (lamp bulbs,
  // bell glints, furnace mouth) cross the threshold — the brass
  // floor itself stays crisp. Any failure falls back to a direct
  // render; bloom is an enhancement, never a blocker.
  try {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.55, // strength: a lamplight halo, not a neon wash
      0.55, // radius
      0.82, // threshold: only emissive practicals bloom
    );
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
  } catch {
    composer = null;
    bloomPass = null;
    bloomOn = false;
  }

  buildBackdrop();
  initDust();
  chamberGroup = new THREE.Group();
  scene.add(chamberGroup);
  initParticles();
  initRipples();
  window.addEventListener('resize', onResize);
  onResize();
}

function onResize() {
  if (!renderer || !camera) return;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (composer) composer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
  camera.updateProjectionMatrix();
  frameCamera();
}

// Frame the whole 12x9 floor: camera behind/above the near edge
// looking across the foundry floor. Portrait goes steeper.
function frameCamera() {
  if (!camera) return;
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const portrait = aspect < 1;
  const needD = 6.2 / tanHalfV; // half-depth 4.5 + margin
  const needW = 7.2 / (tanHalfV * Math.max(0.3, aspect)); // half-width 6 + margin
  const dist = Math.max(needD, needW) * 0.98;
  if (portrait) {
    cameraPos.set(0, dist * 0.88, 0.4 - dist * 0.5);
  } else {
    cameraPos.set(0, dist * 0.66, 0.4 - dist * 0.75);
  }
  cameraTarget.set(0, 0, 0.4);
  if (state.phase === 'menu' && !portrait) {
    // Panel hugs the left in landscape; aim left of centre so the
    // demo floor renders right of centre, fully visible. Screen-
    // right is -x from this camera, so a POSITIVE offset pushes
    // the demo floor right of the panel.
    cameraTarget.x = 3.4;
    cameraPos.x = 3.4;
  }
}
function chamberSpanFrac() {
  if (!camera) return 0;
  const left = worldToScreen(wx(0), 0, wz(4));
  const right = worldToScreen(wx(GRID_W - 1), 0, wz(4));
  return Math.abs(right.x - left.x) / Math.max(1, window.innerWidth);
}

// ------------------------------------------------------------------ glow sprites
// Additive radial halos that sell the lamplight bloom in stills and
// on hardware where the FPS guard has shed the bloom pass.
function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 2, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,214,150,0.85)');
  grad.addColorStop(0.35, 'rgba(255,180,107,0.32)');
  grad.addColorStop(1, 'rgba(255,180,107,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function addGlowSprite(x, y, z, scale, opacity = 0.55) {
  const mat = new THREE.SpriteMaterial({
    map: cachedTex('glow', makeGlowTexture),
    transparent: true, opacity, depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(x, y, z);
  sprite.scale.setScalar(scale);
  scene.add(sprite);
  return sprite;
}

// ------------------------------------------------------------------ backdrop
function buildBackdrop() {
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2e, roughness: 0.7, metalness: 0.6, envMapIntensity: 0.25 });
  const stoneMat = new THREE.MeshStandardMaterial({ map: cachedTex('stone', makeStoneTexture), color: 0x6b7a72, roughness: 0.95, envMapIntensity: 0.15 });
  // Foundry arches behind the floor (far side).
  for (const ax of [-7.5, 0, 7.5]) {
    const arch = new THREE.Group();
    for (const s of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.9, 7, 0.9), stoneMat);
      post.position.set(ax + s * 2.6, 3.5, 8.5);
      arch.add(post);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.9, 0.9), stoneMat);
    beam.position.set(ax, 7.2, 8.5);
    arch.add(beam);
    const curve = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.42, 8, 20, Math.PI), stoneMat);
    curve.position.set(ax, 6.4, 8.5);
    arch.add(curve);
    scene.add(arch);
  }
  // Side walls, dark and far.
  for (const s of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(1.2, 9, 26), stoneMat);
    wall.position.set(s * 12.5, 4.5, 2);
    scene.add(wall);
  }
  // Hanging chains + lamps (warm points, the foundry's practicals).
  const lampPositions = [[-5, 5.6, 3.5], [5, 5.6, 3.5], [0, 6.2, 7.5]];
  for (const [lx, ly, lz] of lampPositions) {
    const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 3.4, 6), ironMat);
    chain.position.set(lx, ly + 1.9, lz);
    scene.add(chain);
    const cage = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.4, 10, 1, true), ironMat);
    cage.position.set(lx, ly + 0.22, lz);
    scene.add(cage);
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.17, 12, 10),
      new THREE.MeshStandardMaterial({ color: 0xffc98a, emissive: 0xffb46b, emissiveIntensity: 2.4, roughness: 0.4 }),
    );
    bulb.position.set(lx, ly, lz);
    scene.add(bulb);
    const light = new THREE.PointLight(0xffb46b, 14, 16, 1.6);
    light.position.set(lx, ly, lz);
    scene.add(light);
    // M5: halo sprite so the lamp reads as a light source in stills
    // (and keeps reading if the FPS guard sheds the bloom pass).
    lampGlows.push(addGlowSprite(lx, ly, lz, 2.6, 0.5));
  }
  // Loose chains hanging by the arches.
  const chainRand = mulberry32(20261204);
  for (let i = 0; i < 5; i++) {
    const cx = -9 + i * 4.5 + chainRand() * 1.5;
    const len = 2 + chainRand() * 2.5;
    const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, len, 6), ironMat);
    chain.position.set(cx, 7.6 - len / 2, 7.6);
    scene.add(chain);
    const hook = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.05, 6, 12, Math.PI * 1.4), ironMat);
    hook.position.set(cx, 7.6 - len, 7.6);
    scene.add(hook);
  }
  // Dark foundry floor stretching to the walls.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 60),
    new THREE.MeshStandardMaterial({ map: cachedTex('stone', makeStoneTexture), color: 0x2e3a36, roughness: 1, envMapIntensity: 0.1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -0.32, 4);
  ground.receiveShadow = true;
  scene.add(ground);

  // ---- M5 layered world (foreground / midground / background) ----
  // The scorecard's world category judges layering: props must sit
  // between camera and floor, beside the floor, and behind it —
  // never in the play path.
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6e5636, roughness: 0.9, metalness: 0.05, envMapIntensity: 0.2 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xb08d57, roughness: 0.35, metalness: 0.85, envMapIntensity: 0.55 });

  // Foreground frame: crates + barrels at the near corners, a
  // hanging hook chain at each frame edge. They silhouette against
  // the lit floor without ever covering a cell.
  for (const s of [-1, 1]) {
    const crate = new THREE.Mesh(new THREE.BoxGeometry(1.15, 1.15, 1.15), woodMat);
    crate.position.set(s * 9.6, 0.28, -7.4);
    crate.rotation.y = s * 0.3;
    crate.castShadow = true; crate.receiveShadow = true;
    scene.add(crate); worldPropCount += 1;
    const crate2 = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.85), woodMat);
    crate2.position.set(s * 9.3, 1.28, -7.6);
    crate2.rotation.y = -s * 0.45;
    crate2.castShadow = true;
    scene.add(crate2); worldPropCount += 1;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.25, 14), woodMat);
    barrel.position.set(s * 10.6, 0.32, -5.8);
    barrel.castShadow = true; barrel.receiveShadow = true;
    scene.add(barrel); worldPropCount += 1;
    for (const by of [-0.35, 0.35]) {
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.57, 0.045, 6, 18), ironMat);
      hoop.rotation.x = Math.PI / 2;
      hoop.position.set(s * 10.6, 0.32 + by, -5.8);
      scene.add(hoop); worldPropCount += 1;
    }
    const fchain = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 4.6, 6), ironMat);
    fchain.position.set(s * 10.6, 5.4, -5.6);
    scene.add(fchain); worldPropCount += 1;
    const fhook = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.06, 6, 14, Math.PI * 1.4), ironMat);
    fhook.position.set(s * 10.6, 3.05, -5.6);
    fhook.rotation.z = s * 0.4;
    scene.add(fhook); worldPropCount += 1;
  }

  // Midground: the forge furnace (screen-right, balancing the
  // workbench) — a riveted iron body with an ember mouth, chimney
  // pipe and a flickering practical light. The foundry is WORKING,
  // not a museum.
  const furnace = new THREE.Group();
  furnace.position.set(-8.6, 0, 1.2);
  furnace.rotation.y = Math.PI + 0.4; // ember mouth faces the camera
  const fBody = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.6, 2.0), ironMat);
  fBody.position.y = 1.3;
  fBody.castShadow = true; fBody.receiveShadow = true;
  furnace.add(fBody);
  const fRoof = new THREE.Mesh(new THREE.ConeGeometry(1.7, 0.9, 4), ironMat);
  fRoof.position.y = 3.05;
  fRoof.rotation.y = Math.PI / 4;
  fRoof.castShadow = true;
  furnace.add(fRoof);
  const fMouth = new THREE.Mesh(
    new THREE.BoxGeometry(1.1, 0.85, 0.12),
    new THREE.MeshStandardMaterial({ color: 0xff9a4a, emissive: 0xff7a2a, emissiveIntensity: 2.6, roughness: 0.6 }),
  );
  fMouth.position.set(0, 0.85, 1.02);
  furnace.add(fMouth);
  const fDoor = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.14, 0.1), ironMat);
  fDoor.position.set(0, 1.38, 1.04);
  furnace.add(fDoor);
  const fPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 3.4, 10), ironMat);
  fPipe.position.set(-0.7, 4.4, -0.4);
  furnace.add(fPipe);
  const fCoal = new THREE.Mesh(new THREE.ConeGeometry(0.85, 0.55, 10),
    new THREE.MeshStandardMaterial({ color: 0x18181c, roughness: 1 }));
  fCoal.position.set(1.6, 0.0, 0.9);
  fCoal.castShadow = true;
  furnace.add(fCoal);
  scene.add(furnace); worldPropCount += 6;
  furnaceLight = new THREE.PointLight(0xff8a3a, 16, 15, 1.7);
  furnaceLight.position.set(-8.2, 1.2, 0.0);
  scene.add(furnaceLight);
  furnaceGlow = addGlowSprite(-8.3, 1.1, 0.1, 3.4, 0.5);

  // Midground: pipe runs along both side walls + pillars flanking
  // the floor (the foundry's plumbing and bones).
  for (const s of [-1, 1]) {
    for (const py of [3.1, 3.75]) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 22, 8), ironMat);
      pipe.rotation.x = Math.PI / 2;
      pipe.position.set(s * 11.4, py, 2);
      scene.add(pipe); worldPropCount += 1;
    }
    for (const pz of [-3.2, 4.8]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.85, 5.6, 0.85), stoneMat);
      pillar.position.set(s * 7.9, 2.5, pz);
      pillar.castShadow = true; pillar.receiveShadow = true;
      scene.add(pillar); worldPropCount += 1;
      const pCap = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.35, 1.15), stoneMat);
      pCap.position.set(s * 7.9, 5.45, pz);
      pCap.castShadow = true;
      scene.add(pCap); worldPropCount += 1;
      const pBase = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.4, 1.15), stoneMat);
      pBase.position.set(s * 7.9, 0.0, pz);
      scene.add(pBase); worldPropCount += 1;
    }
  }

  // Puddles on the ground around the floor: mirror-smooth dark
  // water catching the lamplight (env reflection does the work).
  const puddleMat = new THREE.MeshStandardMaterial({
    color: 0x0a2531, roughness: 0.05, metalness: 0.0,
    transparent: true, opacity: 0.92, envMapIntensity: 1.6,
  });
  const puddleRand = mulberry32(777);
  for (let i = 0; i < 7; i++) {
    const r = 0.9 + puddleRand() * 1.5;
    const puddle = new THREE.Mesh(new THREE.CircleGeometry(r, 22), puddleMat);
    puddle.rotation.x = -Math.PI / 2;
    const side = i % 2 === 0 ? -1 : 1;
    puddle.position.set(side * (7.4 + puddleRand() * 2.6), -0.3, -3.5 + puddleRand() * 9);
    puddle.scale.set(1, 0.55 + puddleRand() * 0.3, 1);
    puddle.receiveShadow = true;
    scene.add(puddle); worldPropCount += 1;
  }

  // Scattered loose cogs on the ground (the foundry floor is
  // littered with its own castings).
  const cogGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.07, 12);
  const cogRand = mulberry32(31337);
  for (let i = 0; i < 14; i++) {
    const cog = new THREE.Mesh(cogGeo, brassMat);
    const side = cogRand() < 0.5 ? -1 : 1;
    cog.position.set(side * (6.9 + cogRand() * 3.4), -0.27, -4 + cogRand() * 10);
    cog.rotation.set(cogRand() * 0.4, cogRand() * Math.PI, cogRand() * 0.4);
    cog.castShadow = true;
    scene.add(cog); worldPropCount += 1;
  }

  // Background: far arched windows glowing with drowned daylight
  // (teal, restrained) behind the arches — the sunken world outside.
  const winMat = new THREE.MeshStandardMaterial({
    color: 0x2a6a7a, emissive: 0x1d5a6e, emissiveIntensity: 1.1, roughness: 0.4,
  });
  for (const wxp of [-10, -5, 0, 5, 10]) {
    const win = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 4.6), winMat);
    win.position.set(wxp, 3.6, 13.5);
    scene.add(win); worldPropCount += 1;
    const archTop = new THREE.Mesh(new THREE.CircleGeometry(1.1, 18, 0, Math.PI), winMat);
    archTop.position.set(wxp, 5.9, 13.5);
    scene.add(archTop); worldPropCount += 1;
    const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.12, 4.6, 0.06), ironMat);
    mullion.position.set(wxp, 3.6, 13.42);
    scene.add(mullion); worldPropCount += 1;
  }
  const farWall = new THREE.Mesh(new THREE.BoxGeometry(30, 10, 0.8), stoneMat);
  farWall.position.set(0, 4.5, 14.2);
  scene.add(farWall); worldPropCount += 1;

  // Drifting mist sheets between the arches and the floor: depth
  // you can see moving. Very low opacity, never over the cells.
  const mistTex = canvasTexture(256, 128, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(160,205,200,0)');
    grad.addColorStop(0.5, 'rgba(160,205,200,0.55)');
    grad.addColorStop(1, 'rgba(160,205,200,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    for (let n = 0; n < 40; n++) {
      g.fillStyle = 'rgba(190,225,220,0.10)';
      g.beginPath();
      g.ellipse(Math.random() * w, Math.random() * h, 20 + Math.random() * 40, 6 + Math.random() * 10, 0, 0, Math.PI * 2);
      g.fill();
    }
  });
  for (const [mz, my, mw, mop] of [[6.2, 1.6, 22, 0.11], [8.8, 2.4, 26, 0.08], [-5.8, 1.1, 20, 0.06]]) {
    const mist = new THREE.Mesh(
      new THREE.PlaneGeometry(mw, 3.2),
      new THREE.MeshBasicMaterial({ map: mistTex, transparent: true, opacity: mop, depthWrite: false, side: THREE.DoubleSide }),
    );
    mist.position.set(0, my, mz);
    mist.userData.baseX = 0;
    mist.userData.speed = 0.12 + Math.random() * 0.1;
    mist.userData.phase = Math.random() * 6.28;
    scene.add(mist);
    mistPlanes.push(mist);
    worldPropCount += 1;
  }
}

// ------------------------------------------------------------------ textures
const TEX_CACHE = {};
function cachedTex(name, maker) {
  if (!TEX_CACHE[name]) TEX_CACHE[name] = maker();
  return TEX_CACHE[name];
}
function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function makeStoneTexture() {
  return canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#5d6b63';
    g.fillRect(0, 0, w, h);
    for (let n = 0; n < 2200; n++) {
      g.fillStyle = Math.random() < 0.5 ? 'rgba(20,34,30,0.18)' : 'rgba(180,200,180,0.12)';
      g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
    }
    g.strokeStyle = 'rgba(16,28,24,0.5)';
    g.lineWidth = 2;
    for (let n = 0; n < 6; n++) {
      g.beginPath();
      let x = Math.random() * w; let y = Math.random() * h;
      g.moveTo(x, y);
      for (let s = 0; s < 5; s++) { x += (Math.random() - 0.5) * 40; y += Math.random() * 26; g.lineTo(x, y); }
      g.stroke();
    }
    // verdigris staining in the seams
    for (let n = 0; n < 16; n++) {
      g.fillStyle = 'rgba(67,179,162,0.14)';
      g.beginPath();
      g.arc(Math.random() * w, Math.random() * h, 6 + Math.random() * 18, 0, Math.PI * 2);
      g.fill();
    }
  });
}
function makeDominoTexture() {
  // Stamped brass slab: engraved border, pip pattern, worn scratches.
  return canvasTexture(128, 224, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#c9a86a');
    grad.addColorStop(0.5, '#b08d57');
    grad.addColorStop(1, '#8f6f3e');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(60,42,16,0.85)';
    g.lineWidth = 5;
    g.strokeRect(10, 10, w - 20, h - 20);
    g.strokeStyle = 'rgba(240,220,170,0.5)';
    g.lineWidth = 1.5;
    g.strokeRect(16, 16, w - 32, h - 32);
    // centre divider + pips (engraved: dark with a light lip)
    g.fillStyle = 'rgba(60,42,16,0.8)';
    g.fillRect(14, h / 2 - 2, w - 28, 4);
    const pips = [[0.3, 0.18], [0.7, 0.18], [0.5, 0.32], [0.3, 0.68], [0.7, 0.68], [0.3, 0.82], [0.7, 0.82]];
    for (const [px, py] of pips) {
      g.fillStyle = 'rgba(50,34,12,0.9)';
      g.beginPath(); g.arc(px * w, py * h, 9, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(245,225,175,0.55)';
      g.beginPath(); g.arc(px * w - 2, py * h - 2, 3.5, 0, Math.PI * 2); g.fill();
    }
    // wear
    for (let n = 0; n < 26; n++) {
      g.strokeStyle = 'rgba(230,205,150,0.2)';
      g.lineWidth = 1;
      g.beginPath();
      const x = Math.random() * w, y = Math.random() * h;
      g.moveTo(x, y);
      g.lineTo(x + (Math.random() - 0.5) * 36, y + (Math.random() - 0.5) * 10);
      g.stroke();
    }
    // M5 verdigris patina: the foundry is flooded — brass left in
    // damp air blooms green at the edges and around the pips.
    for (let n = 0; n < 14; n++) {
      g.fillStyle = 'rgba(67,179,162,0.16)';
      g.beginPath();
      const edge = Math.random();
      const px2 = edge < 0.5 ? Math.random() * 14 : w - Math.random() * 14;
      g.arc(px2, Math.random() * h, 4 + Math.random() * 9, 0, Math.PI * 2);
      g.fill();
    }
    for (const [px, py] of pips) {
      g.fillStyle = 'rgba(67,179,162,0.22)';
      g.beginPath(); g.arc(px * w, py * h, 13, 0, Math.PI * 2); g.fill();
    }
    // damp streaks running down the face
    for (let n = 0; n < 5; n++) {
      g.fillStyle = 'rgba(42,90,80,0.10)';
      const sx = Math.random() * w;
      g.fillRect(sx, 0, 3 + Math.random() * 4, h);
    }
    // foundry stamp
    g.fillStyle = 'rgba(60,42,16,0.75)';
    g.font = '900 15px "Arial Narrow", sans-serif';
    g.textAlign = 'center';
    g.fillText('TF', w / 2, h - 22);
  });
}
function makeIronTexture() {
  return canvasTexture(128, 128, (g, w, h) => {
    g.fillStyle = '#2e2e33';
    g.fillRect(0, 0, w, h);
    for (let n = 0; n < 700; n++) {
      g.fillStyle = Math.random() < 0.5 ? 'rgba(10,10,12,0.3)' : 'rgba(140,150,160,0.12)';
      g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
    }
    // M5 rust bloom: flooded iron rusts from the seams outward.
    for (let n = 0; n < 18; n++) {
      g.fillStyle = 'rgba(150,84,44,0.20)';
      g.beginPath();
      g.arc(Math.random() * w, Math.random() * h, 3 + Math.random() * 10, 0, Math.PI * 2);
      g.fill();
    }
    for (let n = 0; n < 6; n++) {
      g.fillStyle = 'rgba(120,62,32,0.16)';
      const sx = Math.random() * w;
      g.fillRect(sx, Math.random() * h * 0.4, 2 + Math.random() * 3, h * 0.6);
    }
    g.fillStyle = 'rgba(12,12,14,0.8)';
    for (const [rx, ry] of [[12, 12], [w - 12, 12], [12, h - 12], [w - 12, h - 12]]) {
      g.beginPath(); g.arc(rx, ry, 5, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(200,210,220,0.35)';
      g.beginPath(); g.arc(rx - 1.5, ry - 1.5, 1.8, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(12,12,14,0.8)';
    }
  });
}

// Ambient dust motes drifting in the lamplight.
const DUST_N = 180;
const dustPos = new Float32Array(DUST_N * 3);
let dustGeo = null;
function initDust() {
  dustGeo = new THREE.BufferGeometry();
  for (let i = 0; i < DUST_N; i++) {
    dustPos[i * 3] = (Math.random() - 0.5) * 22;
    dustPos[i * 3 + 1] = 0.3 + Math.random() * 5.5;
    dustPos[i * 3 + 2] = -5 + Math.random() * 14;
  }
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    color: 0xffd9a0, size: 0.06, transparent: true, opacity: 0.45, depthWrite: false,
  }));
  dust.frustumCulled = false;
  scene.add(dust);
}
function updateDust(dt, t) {
  if (!dustGeo) return;
  for (let i = 0; i < DUST_N; i++) {
    dustPos[i * 3] += dt * (0.22 + Math.sin(t * 0.4 + i) * 0.1);
    dustPos[i * 3 + 1] += Math.sin(t * 0.7 + i * 1.3) * dt * 0.1;
    if (dustPos[i * 3] > 12) dustPos[i * 3] = -12;
  }
  dustGeo.attributes.position.needsUpdate = true;
}

// ------------------------------------------------------------------ particles
const P_MAX = 400;
const pPos = new Float32Array(P_MAX * 3);
const pCol = new Float32Array(P_MAX * 3);
const pVel = new Float32Array(P_MAX * 3);
const pLife = new Float32Array(P_MAX);
let pGeo = null;
let pCursor = 0;
function initParticles() {
  pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  const mat = new THREE.PointsMaterial({ size: 0.15, vertexColors: true, transparent: true, opacity: 0.95 });
  const pts = new THREE.Points(pGeo, mat);
  pts.frustumCulled = false;
  scene.add(pts);
  for (let i = 0; i < P_MAX; i++) pPos[i * 3 + 1] = -100;
}
function spawnParticles(x, y, z, hex, n, spread = 1.6, up = 2.4) {
  if (!pGeo) return;
  const c = new THREE.Color(hex);
  const count = Math.max(1, Math.round(n * particleScale));
  for (let k = 0; k < count; k++) {
    const idx = pCursor; pCursor = (pCursor + 1) % P_MAX;
    pPos[idx * 3] = x; pPos[idx * 3 + 1] = y; pPos[idx * 3 + 2] = z;
    pVel[idx * 3] = (Math.random() - 0.5) * spread * 2;
    pVel[idx * 3 + 1] = Math.random() * up;
    pVel[idx * 3 + 2] = (Math.random() - 0.5) * spread * 2;
    pCol[idx * 3] = c.r; pCol[idx * 3 + 1] = c.g; pCol[idx * 3 + 2] = c.b;
    pLife[idx] = 0.5 + Math.random() * 0.6;
  }
}
function updateParticles(dt) {
  if (!pGeo) return;
  for (let i = 0; i < P_MAX; i++) {
    if (pLife[i] <= 0) continue;
    pLife[i] -= dt;
    if (pLife[i] <= 0) { pPos[i * 3 + 1] = -100; continue; }
    pVel[i * 3 + 1] -= 4.5 * dt;
    pPos[i * 3] += pVel[i * 3] * dt;
    pPos[i * 3 + 1] += pVel[i * 3 + 1] * dt;
    pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
  }
  pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}
function particlesAlive() {
  let n = 0;
  for (let i = 0; i < P_MAX; i++) if (pLife[i] > 0) n++;
  return n;
}

// Chain ripples (M3): expanding brass/teal rings that travel the
// chain — each fall, ring and sink spawns one, so the eye can
// follow the knock cell by cell even in a still screenshot.
// Pooled ring meshes, flat on the floor, scale + fade over ~0.7s.
const R_MAX = 28;
const ripples = [];
let rippleCursor = 0;
let ripplesSpawned = 0;
function initRipples() {
  const geo = new THREE.RingGeometry(0.32, 0.46, 28);
  for (let i = 0; i < R_MAX; i++) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xd9b77c, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = -100;
    mesh.visible = false;
    scene.add(mesh);
    ripples.push({ mesh, t: 1, dur: 0.7, maxScale: 2.2, baseOpacity: 0.85 });
  }
}
function spawnRipple(x, y, z, hex = 0xd9b77c, maxScale = 2.2, dur = 0.7) {
  if (!ripples.length) return;
  const r = ripples[rippleCursor];
  rippleCursor = (rippleCursor + 1) % R_MAX;
  r.mesh.position.set(x, Math.max(0.12, y), z);
  r.mesh.material.color.setHex(hex);
  r.mesh.scale.setScalar(0.35);
  r.mesh.material.opacity = r.baseOpacity;
  r.mesh.visible = true;
  r.t = 0;
  r.dur = dur;
  r.maxScale = maxScale;
  ripplesSpawned += 1;
}
function updateRipples(dt) {
  for (const r of ripples) {
    if (r.t >= 1) { r.mesh.visible = false; continue; }
    r.t = Math.min(1, r.t + dt / r.dur);
    const eased = 1 - (1 - r.t) * (1 - r.t);
    r.mesh.scale.setScalar(0.35 + eased * (r.maxScale - 0.35));
    r.mesh.material.opacity = r.baseOpacity * (1 - r.t);
    if (r.t >= 1) r.mesh.visible = false;
  }
}
function ripplesAlive() {
  return ripples.filter((r) => r.t < 1 && r.mesh.visible).length;
}

// ------------------------------------------------------------------ feel
function addTrauma(amount) { state.trauma = clamp(state.trauma + amount, 0, 1); }
function hitStop(dur) {
  if (dur <= 0) return;
  state.hitStopUntil = performance.now() + dur * 1000;
}
function flashScreen(strength) {
  if (settings.flash === false) return;
  state.flashT = Math.max(state.flashT, strength);
}
function worldToScreen(x, y, z) {
  const v = new THREE.Vector3(x, y, z);
  v.project(camera);
  return {
    x: (v.x * 0.5 + 0.5) * window.innerWidth,
    y: (-v.y * 0.5 + 0.5) * window.innerHeight,
  };
}
function cellScreen(gx, gz) {
  return worldToScreen(wx(gx), 0.35, wz(gz));
}
function scorePop(text, screenX, screenY) {
  const el = document.createElement('div');
  el.className = 'pop';
  el.textContent = text;
  el.style.left = clamp(screenX, 80, Math.max(80, window.innerWidth - 80)) + 'px';
  el.style.top = clamp(screenY, 70, Math.max(70, window.innerHeight - 70)) + 'px';
  $('pops').appendChild(el);
  setTimeout(() => el.remove(), 1250);
}
let toastTimer = null;
function toast(msg, seconds = 2.2) {
  const el = $('hud-toast');
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), seconds * 1000);
}
function hideToast() {
  $('hud-toast').classList.remove('show');
}
function feedback(event, worldPos = null, popText = null, hex = null, opt = {}) {
  const tier = FEEDBACK[event] || FEEDBACK.denied;
  fxCounts[event] = (fxCounts[event] || 0) + 1;
  playSfx(tier.sfx, opt);
  addTrauma(tier.trauma);
  hitStop(tier.hitStop);
  if (tier.flash > 0) flashScreen(tier.flash);
  if (worldPos && tier.particles > 0) {
    spawnParticles(worldPos.x, worldPos.y + 0.3, worldPos.z, hex || 0xd9b77c, tier.particles);
  }
  // Chain ripple (M3): every knock/ring/sink leaves an expanding
  // ring so the chain reads cell by cell. Colour follows the event:
  // brass for falls, lamp-gold for rings, teal for water.
  if (worldPos) {
    if (event === 'fall') spawnRipple(worldPos.x, 0.12, worldPos.z, 0xd9b77c, 1.9, 0.6);
    else if (event === 'ring') { spawnRipple(worldPos.x, 0.12, worldPos.z, 0xffb46b, 3.0, 0.85); spawnRipple(worldPos.x, 0.14, worldPos.z, 0xd9b77c, 2.0, 0.65); }
    else if (event === 'sink') { spawnRipple(worldPos.x, 0.1, worldPos.z, 0x43b3a2, 2.6, 0.9); spawnRipple(worldPos.x, 0.11, worldPos.z, 0x7ec8e3, 1.7, 0.7); }
    else if (event === 'topple') spawnRipple(worldPos.x, 0.12, worldPos.z, 0xd9b77c, 2.4, 0.7);
    else if (event === 'place') spawnRipple(worldPos.x, 0.12, worldPos.z, 0xb08d57, 1.3, 0.45);
    else if (event === 'waterplace') spawnRipple(worldPos.x, 0.1, worldPos.z, 0x43b3a2, 1.8, 0.7);
    else if (event === 'clear') spawnRipple(worldPos.x, 0.12, worldPos.z, 0xffb46b, 4.2, 1.1);
    else if (event === 'stop') spawnRipple(worldPos.x, 0.12, worldPos.z, 0xb8a888, 1.2, 0.45);
  }
  if (popText && worldPos) {
    const s = worldToScreen(worldPos.x, worldPos.y + 1.2, worldPos.z);
    scorePop(popText, s.x, s.y);
  }
}
function feelInfo() {
  const shakeSetting = (settings.shake ?? 100) / 100;
  const sim = activeSim();
  const cursorCell = sim ? cellAt(sim.chamber, state.cursor.x, state.cursor.z) : null;
  const ghostDenied = !!(sim && (
    cursorCell === CELL.IRON || cursorCell === CELL.BELL || cursorCell === CELL.HAMMER ||
    sim.pieces.has(cellKey(state.cursor.x, state.cursor.z)) ||
    sim.pieces.size >= sim.chamber.budget ||
    (SPECIAL_TYPES.includes(state.selectedType) && sim.stock && !sim.allowSpecials && (sim.stock[state.selectedType] || 0) <= 0)
  ));
  return {
    trauma: state.trauma,
    shakeSetting,
    shakeAmp: state.trauma * state.trauma * shakeSetting,
    timeScale: performance.now() < state.hitStopUntil ? 0.05 : 1,
    flashT: state.flashT,
    flashEnabled: settings.flash !== false,
    fxCounts: { ...fxCounts },
    particlesAlive: particlesAlive(),
    ripplesAlive: ripplesAlive(),
    ripplesSpawned,
    bellsVisible: bellVisuals.filter((v) => v.group.visible).length,
    bellsRungVisible: bellVisuals.filter((v) => v.rung).length,
    bellsSwinging: bellVisuals.filter((v) => v.swingT > 0).length,
    ghostVisible: !!(ghostGroup && ghostGroup.visible),
    ghostDenied,
    ghostOnWater: cursorCell === CELL.WATER,
    cursorVisible: !!(cursorMesh && cursorMesh.visible),
    waterVisible: waterMeshes.length,
    animating: anim.active,
    fallenVisible: [...pieceVisuals.values()].filter((v) => v.fallAngle > 1.2).length,
    piecesVisible: pieceVisuals.size,
    simPieces: sim ? sim.pieces.size : 0,
    salvage: save.salvage || 0,
    stock: { ...(sim && sim.stock ? sim.stock : save.stock) },
    cogCount: workbenchGroup ? (workbenchGroup.userData.cogCount || 0) : 0,
    rackCount: workbenchGroup ? (workbenchGroup.userData.rackCount || 0) : 0,
    // M5 PEAK evidence for the render check / scorecard.
    bloomOn,
    bloomAvailable: !!composer,
    worldProps: worldPropCount,
    lampGlows: lampGlows.length,
    mistPlanes: mistPlanes.length,
    furnaceLit: !!furnaceLight && furnaceLight.intensity > 0,
  };
}

// ------------------------------------------------------------------ chamber scene
function disposeGroup(group) {
  group.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material.dispose();
    }
  });
  group.clear();
}

function buildChamberScene(chamber) {
  if (!chamberGroup) return;
  disposeGroup(chamberGroup);
  pieceVisuals = new Map();
  bellVisuals = [];
  waterMeshes = [];
  hammerPivot = null;
  hammerT = 0;
  anim.active = false;

  const stoneTex = cachedTex('stone', makeStoneTexture);
  const ironTex = cachedTex('iron', makeIronTexture);

  // Base slab under the grid.
  const base = new THREE.Mesh(
    new THREE.BoxGeometry(GRID_W + 0.7, 0.3, GRID_D + 0.7),
    new THREE.MeshStandardMaterial({ map: stoneTex, color: 0x4a5850, roughness: 0.95, envMapIntensity: 0.15 }),
  );
  base.position.set(0, -0.16, 0);
  base.receiveShadow = true;
  chamberGroup.add(base);

  // Stone cells (instanced, per-instance tint variation).
  const stoneCells = [];
  for (let gz = 0; gz < GRID_D; gz++) {
    for (let gx = 0; gx < GRID_W; gx++) {
      const c = cellAt(chamber, gx, gz);
      if (c === CELL.DRY || c === CELL.BELL || c === CELL.HAMMER) stoneCells.push({ gx, gz });
    }
  }
  const cellGeo = new THREE.BoxGeometry(0.96, 0.18, 0.96);
  const cellMat = new THREE.MeshStandardMaterial({ map: stoneTex, roughness: 0.9, metalness: 0.05, envMapIntensity: 0.2 });
  const cells = new THREE.InstancedMesh(cellGeo, cellMat, Math.max(1, stoneCells.length));
  cells.receiveShadow = true;
  cells.castShadow = false;
  const m4 = new THREE.Matrix4();
  const col = new THREE.Color();
  stoneCells.forEach((c, i) => {
    m4.makeTranslation(wx(c.gx), 0, wz(c.gz));
    cells.setMatrixAt(i, m4);
    const hash = (c.gx * 31 + c.gz * 17) % 10;
    col.setHex(0x8fa398).multiplyScalar(0.82 + hash * 0.03);
    cells.setColorAt(i, col);
  });
  cells.instanceMatrix.needsUpdate = true;
  if (cells.instanceColor) cells.instanceColor.needsUpdate = true;
  chamberGroup.add(cells);

  // Water cells: sunken stone + animated teal surface.
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x14586e, roughness: 0.12, metalness: 0.1,
    transparent: true, opacity: 0.82, envMapIntensity: 1.15,
    emissive: 0x0e2a33, emissiveIntensity: 0.5,
  });
  const wetStoneMat = new THREE.MeshStandardMaterial({ map: stoneTex, color: 0x3d4f4a, roughness: 0.7, envMapIntensity: 0.3 });
  for (let gz = 0; gz < GRID_D; gz++) {
    for (let gx = 0; gx < GRID_W; gx++) {
      if (cellAt(chamber, gx, gz) !== CELL.WATER) continue;
      const pit = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.1, 0.96), wetStoneMat);
      pit.position.set(wx(gx), -0.06, wz(gz));
      pit.receiveShadow = true;
      chamberGroup.add(pit);
      const water = new THREE.Mesh(new THREE.PlaneGeometry(0.94, 0.94, 6, 6), waterMat.clone());
      water.rotation.x = -Math.PI / 2;
      water.position.set(wx(gx), 0.045, wz(gz));
      water.userData.baseY = 0.045;
      water.userData.phase = (gx * 1.7 + gz * 2.3) % 6.28;
      chamberGroup.add(water);
      waterMeshes.push(water);
    }
  }

  // Iron blocks: riveted blackened cubes with a cap plate.
  const ironMat = new THREE.MeshStandardMaterial({ map: ironTex, roughness: 0.55, metalness: 0.7, envMapIntensity: 0.35 });
  for (let gz = 0; gz < GRID_D; gz++) {
    for (let gx = 0; gx < GRID_W; gx++) {
      if (cellAt(chamber, gx, gz) !== CELL.IRON) continue;
      const block = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.92, 0.92), ironMat);
      block.position.set(wx(gx), 0.55, wz(gz));
      block.castShadow = true; block.receiveShadow = true;
      chamberGroup.add(block);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.14, 0.7), ironMat);
      cap.position.set(wx(gx), 1.08, wz(gz));
      cap.castShadow = true;
      chamberGroup.add(cap);
    }
  }

  // Bells: cast-bronze lathe bells on iron frames.
  const bronzeMat = new THREE.MeshStandardMaterial({ color: 0xa9834f, roughness: 0.32, metalness: 0.85, envMapIntensity: 0.6 });
  const frameMat = new THREE.MeshStandardMaterial({ map: ironTex, roughness: 0.6, metalness: 0.65, envMapIntensity: 0.3 });
  const bellProfile = [];
  const profilePts = [[0.02, 0.62], [0.16, 0.6], [0.22, 0.5], [0.26, 0.36], [0.3, 0.2], [0.38, 0.08], [0.42, 0.02], [0.4, -0.03]];
  for (const [px, py] of profilePts) bellProfile.push(new THREE.Vector2(px, py));
  for (const b of chamber.bells) {
    const group = new THREE.Group();
    group.position.set(wx(b.x), 0.09, wz(b.z));
    for (const s of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.35, 0.09), frameMat);
      post.position.set(s * 0.42, 0.67, 0);
      post.castShadow = true;
      group.add(post);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.07, 0.24), frameMat);
      foot.position.set(s * 0.42, 0.035, 0);
      group.add(foot);
    }
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.09, 0.09), frameMat);
    bar.position.y = 1.38;
    bar.castShadow = true;
    group.add(bar);
    const pivot = new THREE.Group();
    pivot.position.y = 1.34;
    const bellMat = bronzeMat.clone();
    bellMat.emissive = new THREE.Color(0xffb46b);
    bellMat.emissiveIntensity = 0;
    const bell = new THREE.Mesh(new THREE.LatheGeometry(bellProfile, 20), bellMat);
    bell.position.y = -0.66;
    bell.castShadow = true;
    pivot.add(bell);
    // M5 cast detail: crown loop the hanger passes through, a
    // patina band around the shoulder, and a thickened sound bow —
    // a bell that reads as cast bronze, not a lathe demo.
    const crown = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.028, 6, 12), bellMat);
    crown.position.y = -0.02;
    pivot.add(crown);
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.245, 0.022, 6, 22),
      new THREE.MeshStandardMaterial({ color: 0x2a7a6e, roughness: 0.55, metalness: 0.5, envMapIntensity: 0.35 }));
    band.rotation.x = Math.PI / 2;
    band.position.y = -0.2;
    pivot.add(band);
    const bow = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.045, 8, 24), bellMat);
    bow.rotation.x = Math.PI / 2;
    bow.position.y = -0.64;
    bow.castShadow = true;
    pivot.add(bow);
    const clapper = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), frameMat);
    clapper.position.y = -0.62;
    pivot.add(clapper);
    const hanger = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.14, 6), frameMat);
    hanger.position.y = -0.05;
    pivot.add(hanger);
    group.add(pivot);
    chamberGroup.add(group);
    bellVisuals.push({ group, pivot, bell, index: b.index, swingT: 0, swingAxis: 'z', rung: false });
  }

  // Starter hammer: riveted base + swinging arm with a hammer head.
  const h = chamber.hammer;
  const hammerGroup = new THREE.Group();
  hammerGroup.position.set(wx(h.x), 0.09, wz(h.z));
  hammerGroup.rotation.y = dirYaw(h.dir);
  const hBase = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.22, 0.8), ironMat);
  hBase.position.y = 0.11;
  hBase.castShadow = true; hBase.receiveShadow = true;
  hammerGroup.add(hBase);
  for (const s of [-1, 1]) {
    const cheek = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.62, 0.5), ironMat);
    cheek.position.set(s * 0.3, 0.5, -0.1);
    cheek.castShadow = true;
    hammerGroup.add(cheek);
  }
  hammerPivot = new THREE.Group();
  hammerPivot.position.set(0, 0.72, -0.1);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.12, 1.05), new THREE.MeshStandardMaterial({ color: 0x6e5636, roughness: 0.8, metalness: 0.1 }));
  arm.position.z = 0.42;
  arm.castShadow = true;
  hammerPivot.add(arm);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.34, 0.34),
    new THREE.MeshStandardMaterial({ color: 0xb08d57, roughness: 0.35, metalness: 0.85, envMapIntensity: 0.5 }));
  head.position.z = 0.92;
  head.castShadow = true;
  hammerPivot.add(head);
  // M5 hammer detail: striking face plate, brass collar rings on
  // the arm, and rivets through the head — the starter is a built
  // machine, not a stick with a box.
  const face = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.38, 0.06),
    new THREE.MeshStandardMaterial({ color: 0xd9b77c, roughness: 0.28, metalness: 0.9, envMapIntensity: 0.65 }));
  face.position.z = 1.12;
  face.castShadow = true;
  hammerPivot.add(face);
  const collarMat = new THREE.MeshStandardMaterial({ color: 0x7a5f36, roughness: 0.4, metalness: 0.8 });
  for (const cz of [0.15, 0.62]) {
    const collar = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.18, 0.08), collarMat);
    collar.position.z = cz;
    hammerPivot.add(collar);
  }
  const hRivetGeo = new THREE.SphereGeometry(0.032, 8, 6);
  for (const [rx, ry] of [[-0.14, 0.1], [0.14, 0.1], [-0.14, -0.1], [0.14, -0.1]]) {
    const rivet = new THREE.Mesh(hRivetGeo, collarMat);
    rivet.position.set(rx, ry, 1.16);
    hammerPivot.add(rivet);
  }
  const counter = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.26, 0.3), ironMat);
  counter.position.z = -0.28;
  hammerPivot.add(counter);
  hammerPivot.rotation.x = -0.85; // raised, ready
  hammerGroup.add(hammerPivot);
  chamberGroup.add(hammerGroup);

  // Workbench corner (M4 world-visible progression): a brass bench
  // west of the floor holding the salvage cog pile (grows with the
  // balance) and a rack of owned special pieces. Rebuilt by
  // updateWorkbenchProps() whenever salvage/stock changes.
  workbenchGroup = new THREE.Group();
  chamberGroup.add(workbenchGroup);
  updateWorkbenchProps();

  // Ghost piece + cursor frame (placement feedback only).
  ghostGroup = makePieceMesh(state.selectedType, true);
  ghostType = state.selectedType;
  ghostGroup.visible = false;
  chamberGroup.add(ghostGroup);
  const cursorGeo = new THREE.BoxGeometry(1.0, 0.04, 1.0);
  cursorMesh = new THREE.Mesh(cursorGeo, new THREE.MeshBasicMaterial({ color: 0xd9b77c, transparent: true, opacity: 0.35 }));
  cursorMesh.visible = false;
  chamberGroup.add(cursorMesh);

  frameCamera();
}

// One domino visual: stamped brass slab on a base-edge pivot so it
// can tip forward, plus a flat brass chevron at its base pointing
// in the facing direction (facing must read at a glance — rotation
// is the skill). Ghost variant is translucent.
const slabGeo = new THREE.BoxGeometry(0.74, 1.0, 0.24);
const capGeo = new THREE.BoxGeometry(0.78, 0.07, 0.28);
const chevronShape = new THREE.Shape();
// Tip at -Y: after rotation.x=-PI/2 the tip lands at +Z (facing)
// with the front face pointing up.
chevronShape.moveTo(0, -0.22);
chevronShape.lineTo(0.17, 0.12);
chevronShape.lineTo(-0.17, 0.12);
chevronShape.closePath();
const chevronGeo = new THREE.ShapeGeometry(chevronShape);
function makePieceMesh(type, ghost = false) {
  const group = new THREE.Group();
  const pivot = new THREE.Group();
  pivot.position.set(0, 0, 0.12);
  const slabMat = ghost
    ? new THREE.MeshStandardMaterial({ map: cachedTex('domino', makeDominoTexture), transparent: true, opacity: 0.55, roughness: 0.4, metalness: 0.6 })
    : new THREE.MeshStandardMaterial({ map: cachedTex('domino', makeDominoTexture), roughness: 0.38, metalness: 0.75, envMapIntensity: 0.55 });
  const slab = new THREE.Mesh(slabGeo, slabMat);
  slab.position.set(0, 0.5, -0.12);
  slab.castShadow = !ghost;
  slab.receiveShadow = true;
  pivot.add(slab);
  const cap = new THREE.Mesh(capGeo, ghost ? slabMat : new THREE.MeshStandardMaterial({ color: 0x7a5f36, roughness: 0.4, metalness: 0.8 }));
  cap.position.set(0, 1.03, -0.12);
  cap.castShadow = !ghost;
  pivot.add(cap);
  // M5 authored detail: a cast base plinth the slab stands in,
  // edge trim rails, and corner rivets — a stamped foundry casting,
  // not a bare box. Silhouette reads at 1280x720 and in portrait.
  const trimMat = ghost ? slabMat : new THREE.MeshStandardMaterial({ color: 0x8f6f3e, roughness: 0.42, metalness: 0.8, envMapIntensity: 0.45 });
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.09, 0.36), trimMat);
  plinth.position.set(0, 0.045, -0.12);
  plinth.castShadow = !ghost;
  plinth.receiveShadow = true;
  pivot.add(plinth);
  for (const s of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.92, 0.28), trimMat);
    rail.position.set(s * 0.37, 0.52, -0.12);
    rail.castShadow = !ghost;
    pivot.add(rail);
  }
  const rivetGeo = new THREE.SphereGeometry(0.035, 8, 6);
  for (const [rx, ry] of [[-0.3, 0.92], [0.3, 0.92], [-0.3, 0.14], [0.3, 0.14]]) {
    const rivet = new THREE.Mesh(rivetGeo, trimMat);
    rivet.position.set(rx, ry, 0.01);
    pivot.add(rivet);
  }
  group.add(pivot);
  const chevron = new THREE.Mesh(chevronGeo, new THREE.MeshBasicMaterial({
    color: 0xd9b77c, transparent: true, opacity: ghost ? 0.5 : 0.85,
  }));
  chevron.rotation.x = -Math.PI / 2;
  chevron.position.set(0, 0.015, 0.3);
  group.add(chevron);
  // M5 contact grounding: a soft blob shadow under every piece so
  // castings sit IN the floor even after the FPS guard sheds the
  // shadow map. Group-level so it stays flat while the slab tips.
  if (!ghost) {
    const blob = new THREE.Mesh(
      new THREE.CircleGeometry(0.52, 18),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.34, depthWrite: false }),
    );
    blob.rotation.x = -Math.PI / 2;
    blob.position.set(0, 0.012, -0.05);
    blob.scale.set(1, 0.72, 1);
    group.add(blob);
  }
  group.userData.pivot = pivot;
  group.userData.slab = slab;
  group.userData.pieceType = type;
  // M4 authored silhouettes per special (readable in a still frame):
  // splitter = forked fins + three chevrons, heavy = thick slab in
  // an iron band, floater = slab riding a lashed timber raft.
  if (type === 'splitter') {
    slab.material = slabMat.clone();
    slab.material.color = new THREE.Color(0x9fd8cc);
    const finMat = new THREE.MeshStandardMaterial({ color: 0x2a7a6e, roughness: 0.45, metalness: 0.6 });
    for (const s of [-1, 1]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.62, 0.5), finMat);
      fin.position.set(s * 0.42, 0.34, -0.12);
      fin.rotation.y = s * 0.5;
      fin.castShadow = !ghost;
      pivot.add(fin);
      const side = new THREE.Mesh(chevronGeo, new THREE.MeshBasicMaterial({ color: 0x43b3a2, transparent: true, opacity: ghost ? 0.5 : 0.85 }));
      side.rotation.x = -Math.PI / 2;
      side.rotation.z = s * Math.PI / 2;
      side.position.set(s * 0.32, 0.015, -0.05);
      group.add(side);
    }
  } else if (type === 'heavy') {
    slab.material = slabMat.clone();
    slab.material.color = new THREE.Color(0x9a9aa4);
    slab.scale.set(1.12, 1, 1.9);
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.22, 0.52),
      new THREE.MeshStandardMaterial({ color: 0x2a2a2e, roughness: 0.5, metalness: 0.75 }));
    band.position.set(0, 0.52, -0.12);
    band.castShadow = !ghost;
    pivot.add(band);
    chevron.scale.set(1.5, 1.5, 1);
    chevron.position.z = 0.42;
  } else if (type === 'floater') {
    slab.material = slabMat.clone();
    slab.material.color = new THREE.Color(0x7ec8e3);
    const raftMat = new THREE.MeshStandardMaterial({ color: 0x6e5636, roughness: 0.9, metalness: 0.05 });
    const raft = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.1, 0.62), raftMat);
    raft.position.set(0, 0.02, -0.05);
    raft.castShadow = !ghost;
    group.add(raft);
    for (const s of [-1, 1]) {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.56, 10), raftMat);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(s * 0.4, 0.06, -0.05);
      barrel.castShadow = !ghost;
      group.add(barrel);
    }
    chevron.material.color.setHex(0x7ec8e3);
  }
  return group;
}

// Rebuild the workbench props from the live save: cog pile height
// tracks salvage, rack pieces track stock. A HUD number alone is
// not progression (itch.io rule) — the bench shows it in the world.
function updateWorkbenchProps() {
  if (!workbenchGroup) return;
  disposeGroup(workbenchGroup);
  const benchMat = new THREE.MeshStandardMaterial({ color: 0x4a3820, roughness: 0.85, metalness: 0.15 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xb08d57, roughness: 0.35, metalness: 0.85, envMapIntensity: 0.55 });
  const ironTopMat = new THREE.MeshStandardMaterial({ map: cachedTex('iron', makeIronTexture), color: 0x8a8a92, roughness: 0.6, metalness: 0.6, envMapIntensity: 0.25 });
  const bx = 7.1; // just west of the floor (hammer side)
  const bz = 0.4;
  const bench = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 3.4), benchMat);
  bench.position.set(bx, 0.28, bz);
  bench.castShadow = true; bench.receiveShadow = true;
  workbenchGroup.add(bench);
  const top = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.1, 3.6), ironTopMat);
  top.position.set(bx, 0.6, bz);
  top.castShadow = true;
  workbenchGroup.add(top);
  const trim = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.05, 3.64), brassMat);
  trim.position.set(bx, 0.54, bz);
  workbenchGroup.add(trim);
  // Salvage pile: brass cogs, one per ~60 salvage (cap 18), stacked
  // in a loose pyramid at the bench's near end.
  const cogGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.07, 12);
  const cogCount = Math.min(18, Math.floor((save.salvage || 0) / 60));
  const cogRand = mulberry32(4242);
  for (let i = 0; i < cogCount; i++) {
    const cog = new THREE.Mesh(cogGeo, brassMat);
    const layer = Math.floor(i / 6);
    cog.position.set(bx + (cogRand() - 0.5) * 0.7, 0.7 + layer * 0.09, bz - 1.15 + (cogRand() - 0.5) * 0.7);
    cog.rotation.set(cogRand() * 0.6, cogRand() * Math.PI, cogRand() * 0.6);
    cog.castShadow = true;
    workbenchGroup.add(cog);
  }
  // Rack: one mini piece per stocked special (cap 4 shown per type),
  // standing along the bench so owned pieces are visible at a glance.
  let slot = 0;
  for (const t of SPECIAL_TYPES) {
    const n = Math.min(4, save.stock[t] || 0);
    for (let i = 0; i < n; i++) {
      const mini = makePieceMesh(t, false);
      mini.scale.setScalar(0.55);
      mini.position.set(bx, 0.65, bz - 0.5 + slot * 0.42);
      mini.rotation.y = dirYaw('E');
      workbenchGroup.add(mini);
      slot += 1;
    }
  }
  workbenchGroup.userData.cogCount = cogCount;
  workbenchGroup.userData.rackCount = slot;
}

// Sync piece meshes to the sim: create/remove/rotate/stand/fall.
function syncPieces(sim, dt) {
  if (!chamberGroup || !sim) return;
  const seen = new Set();
  for (const [key, p] of sim.pieces) {
    seen.add(key);
    let v = pieceVisuals.get(key);
    if (!v) {
      const group = makePieceMesh(p.type);
      group.position.set(wx(p.x), 0.09, wz(p.z));
      chamberGroup.add(group);
      v = { group, pivot: group.userData.pivot, fallAngle: 0, sunkY: 0, popT: 0.18, dir: p.dir };
      pieceVisuals.set(key, v);
    }
    v.group.rotation.y = dirYaw(p.dir);
    // Fall/sink targets come from the sim flags; the chain anim
    // drives them event by event (anim sets v.animFall), otherwise
    // ease toward the flag state (reset stands pieces back up).
    const targetFall = v.animFall !== undefined ? v.animFall : (p.fallen ? 1.42 : 0);
    const targetSink = v.animSink !== undefined ? v.animSink : (p.sunk ? 0.62 : 0);
    const speed = targetFall > v.fallAngle ? 5.5 : 6;
    v.fallAngle += clamp(targetFall - v.fallAngle, -speed * dt, speed * dt);
    v.sunkY += clamp(targetSink - v.sunkY, -2.2 * dt, 2.2 * dt);
    v.pivot.rotation.x = v.fallAngle;
    v.group.position.y = 0.09 - v.sunkY;
    if (v.popT > 0) {
      v.popT = Math.max(0, v.popT - dt);
      const s = 1 + Math.sin((v.popT / 0.18) * Math.PI) * 0.08;
      v.group.scale.setScalar(s);
    } else {
      v.group.scale.setScalar(1);
    }
  }
  for (const [key, v] of [...pieceVisuals]) {
    if (!seen.has(key)) {
      chamberGroup.remove(v.group);
      v.group.traverse((o) => { if (o.material) o.material.dispose(); });
      pieceVisuals.delete(key);
    }
  }
  // Bells: rung state + swing decay. (Emissive colour is set once
  // at build; only the intensity changes per frame.) M3: the swing
  // also pulses the emissive and pops the bell scale, so a ring
  // reads in a still frame, not only in motion.
  for (const bv of bellVisuals) {
    bv.rung = sim.bellsRung.has(bv.index);
    const swinging = bv.swingT > 0;
    const pulse = swinging ? Math.abs(Math.sin(bv.swingT * 14)) * 0.9 * (bv.swingT / 1.4) : 0;
    bv.bell.material.emissiveIntensity = (bv.rung ? 0.55 : 0.0) + pulse;
    const pop = swinging ? 1 + Math.sin((bv.swingT / 1.4) * Math.PI) * 0.12 : 1;
    bv.bell.scale.setScalar(pop);
    if (bv.swingT > 0) {
      bv.swingT = Math.max(0, bv.swingT - dt);
      const amp = Math.sin(bv.swingT * 14) * 0.5 * (bv.swingT / 1.4);
      if (bv.swingAxis === 'x') { bv.pivot.rotation.x = amp; bv.pivot.rotation.z = 0; }
      else { bv.pivot.rotation.z = amp; bv.pivot.rotation.x = 0; }
    } else {
      bv.pivot.rotation.x = 0;
      bv.pivot.rotation.z = 0;
    }
  }
  // Hammer arm: anim drives hammerT; otherwise rests raised.
  if (hammerPivot) {
    const target = anim.active ? hammerT : 0;
    const cur = -hammerPivot.rotation.x / 0.85; // 1 = raised... invert below
    void cur;
    hammerPivot.rotation.x = -0.85 + target * 1.15;
  }
  // Ghost + cursor (placing only, never during a topple).
  // M3 (M2 nit): the ghost must not invite a click it will deny.
  // On iron/bell/hammer/occupied/budget-spent cells the ghost hides
  // and the cursor turns danger-red; on water the ghost tints teal
  // (placement allowed, sink warning — rules feedback, not oracle).
  const cursorCell = cellAt(sim.chamber, state.cursor.x, state.cursor.z);
  const occupied = sim.pieces.has(cellKey(state.cursor.x, state.cursor.z));
  const budgetSpent = sim.pieces.size >= sim.chamber.budget;
  const outOfStock = SPECIAL_TYPES.includes(state.selectedType) && sim.stock && !sim.allowSpecials && (sim.stock[state.selectedType] || 0) <= 0;
  const ghostDenied = cursorCell === CELL.IRON || cursorCell === CELL.BELL || cursorCell === CELL.HAMMER || occupied || budgetSpent || outOfStock;
  const ghostWater = cursorCell === CELL.WATER && !occupied;
  const showGhost = state.phase === 'playing' && sim.phase === 'placing' && !state.removeMode;
  // Ghost follows the selected piece type (M4 tray).
  if (ghostGroup && ghostType !== state.selectedType) {
    chamberGroup.remove(ghostGroup);
    ghostGroup.traverse((o) => { if (o.material) o.material.dispose(); });
    ghostGroup = makePieceMesh(state.selectedType, true);
    ghostType = state.selectedType;
    chamberGroup.add(ghostGroup);
  }
  if (ghostGroup) {
    ghostGroup.visible = showGhost && !ghostDenied;
    if (showGhost) {
      ghostGroup.position.set(wx(state.cursor.x), 0.09, wz(state.cursor.z));
      ghostGroup.rotation.y = dirYaw(state.ghostDir);
      const slab = ghostGroup.userData.slab;
      if (slab && slab.material) {
        // Water warning tint only for pieces that actually sink
        // (domino/splitter); floaters and heavies work on water.
        const sinksOnWater = state.selectedType === 'domino' || state.selectedType === 'splitter';
        if (ghostWater && sinksOnWater) {
          slab.material.color.setHex(0x7ec8e3);
          slab.material.opacity = 0.62;
        } else if (state.selectedType === 'domino') {
          slab.material.color.setHex(0xffffff);
          slab.material.opacity = 0.55;
        } else {
          slab.material.opacity = 0.55;
        }
      }
    }
  }
  if (cursorMesh) {
    cursorMesh.visible = state.phase === 'playing' && sim.phase === 'placing';
    cursorMesh.position.set(wx(state.cursor.x), 0.11, wz(state.cursor.z));
    if (state.removeMode) cursorMesh.material.color.setHex(0xe0684a);
    else if (ghostDenied) cursorMesh.material.color.setHex(0xe0684a);
    else if (ghostWater) cursorMesh.material.color.setHex(0x43b3a2);
    else cursorMesh.material.color.setHex(0xd9b77c);
    cursorMesh.material.opacity = ghostDenied ? 0.5 : 0.35;
  }
}

function updateWater(t) {
  for (const w of waterMeshes) {
    const pos = w.geometry.attributes.position;
    const phase = w.userData.phase;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      pos.setZ(i, Math.sin(t * 2.2 + phase + px * 4 + py * 3) * 0.022);
    }
    pos.needsUpdate = true;
    w.position.y = w.userData.baseY + Math.sin(t * 1.6 + phase) * 0.008;
  }
}

// ------------------------------------------------------------------ chain animation
// Build a timeline from the sim's chain events. Falls knock in
// sequence; rings swing + pause a beat; sinks splash. When the
// timeline ends the renderer settles the topple.
const ANIM_DUR = { hammer: 0.38, fall: 0.17, ring: 0.34, pass: 0.06, sink: 0.5, stop: 0.3 };
function startChainAnim(sim, onDone) {
  const events = sim.lastResult ? sim.lastResult.events : [];
  anim.items = [];
  anim.t = 0;
  anim.active = true;
  anim.onDone = onDone || null;
  let at = 0;
  let fallStep = 0;
  for (const e of events) {
    const dur = ANIM_DUR[e.type] ?? 0.12;
    anim.items.push({ e, at, dur, fallStep: e.type === 'fall' ? fallStep++ : 0, fired: false });
    at += dur;
  }
  anim.total = at + 0.35;
  // Reset per-piece anim targets; the timeline sets them as it fires.
  for (const v of pieceVisuals.values()) { v.animFall = 0; v.animSink = 0; }
  hammerT = 0;
}
function updateChainAnim(sim, dt) {
  if (!anim.active) return;
  anim.t += dt;
  for (const item of anim.items) {
    const { e } = item;
    const local = anim.t - item.at;
    if (e.type === 'hammer') {
      hammerT = clamp(local / item.dur, 0, 1);
      if (!item.fired && local >= 0) {
        item.fired = true;
        feedback('topple', { x: wx(e.x), y: 0.4, z: wz(e.z) }, null, 0xd9b77c);
        spawnParticles(wx(e.x), 0.5, wz(e.z), 0xb8a888, 10, 1.0, 1.4); // dust burst off the hammer base
      }
    } else if (e.type === 'fall') {
      const v = pieceVisuals.get(cellKey(e.x, e.z));
      if (v) v.animFall = clamp(local / 0.26, 0, 1) * 1.42;
      if (!item.fired && local >= 0.1) {
        item.fired = true;
        feedback('fall', { x: wx(e.x), y: 0.3, z: wz(e.z) }, null, 0xd9b77c, { step: item.fallStep });
      }
    } else if (e.type === 'ring') {
      if (!item.fired && local >= 0) {
        item.fired = true;
        const bv = bellVisuals[e.index];
        if (bv) {
          bv.swingT = 1.4;
          bv.swingAxis = (e.dir === 'E' || e.dir === 'W') ? 'z' : 'x';
        }
        feedback('ring', { x: wx(e.x), y: 1.0, z: wz(e.z) }, '+500', 0xffb46b, { index: e.index });
        spawnParticles(wx(e.x), 1.1, wz(e.z), 0xffd9a0, 12, 0.9, 1.8); // bell glint spray
        if (state.phase === 'playing') toast(`Bell rung! ${sim.bellsRung.size}/${sim.chamber.bells.length}`, 1.6);
      }
    } else if (e.type === 'pass') {
      if (!item.fired && local >= 0) {
        item.fired = true;
        spawnRipple(wx(e.x), 0.12, wz(e.z), 0xffb46b, 1.6, 0.5); // chain passing a rung bell still ripples
      }
    } else if (e.type === 'sink') {
      const v = pieceVisuals.get(cellKey(e.x, e.z));
      if (v) v.animSink = clamp(local / item.dur, 0, 1) * 0.62;
      if (!item.fired && local >= 0) {
        item.fired = true;
        feedback('sink', { x: wx(e.x), y: 0.15, z: wz(e.z) }, 'SANK!', 0x43b3a2);
        // M3 water splash: tall droplet column + wide spray + foam.
        spawnParticles(wx(e.x), 0.2, wz(e.z), 0x7ec8e3, 22, 1.2, 3.4);
        spawnParticles(wx(e.x), 0.15, wz(e.z), 0x43b3a2, 14, 2.0, 1.6);
        spawnParticles(wx(e.x), 0.3, wz(e.z), 0xd9f2ec, 8, 0.6, 2.2);
        if (state.phase === 'playing') toast('Sank! A domino struck on water sinks — route around it.', 2.2);
      }
    } else if (e.type === 'stop') {
      if (!item.fired && local >= 0) {
        item.fired = true;
        const sx = Math.min(GRID_W - 1, Math.max(0, e.x));
        const sz = Math.min(GRID_D - 1, Math.max(0, e.z));
        feedback('stop', { x: wx(sx), y: 0.2, z: wz(sz) }, null, 0xb8a888);
        // Name WHY the chain died (post-action cue, never an oracle):
        // the stop reason comes from the sim, shown after the fact.
        if (state.phase === 'playing' && e.reason === 'water') {
          spawnParticles(wx(sx), 0.15, wz(sz), 0x7ec8e3, 10, 1.4, 2.0);
          toast('Chain died at the water — no piece to knock.', 1.8);
        } else if (state.phase === 'playing' && e.reason === 'iron') {
          toast('Chain stopped by iron.', 1.6);
        }
      }
    }
  }
  if (anim.t >= anim.total) {
    anim.active = false;
    hammerT = 0;
    for (const v of pieceVisuals.values()) { delete v.animFall; delete v.animSink; }
    if (anim.onDone) { const cb = anim.onDone; anim.onDone = null; cb(); }
  }
}

// ------------------------------------------------------------------ screens (stack)
const SCREENS = ['menu', 'chambers', 'howto', 'settings', 'complete', 'pause', 'workbench'];
function showScreen(id) {
  for (const s of SCREENS) $(s).classList.toggle('hidden', s !== id);
  const playing = id === null;
  $('hud').classList.toggle('hidden', !playing);
  $('controls').classList.toggle('hidden', !playing);
}
function pushScreen(id, focusId) {
  state.screenStack.push(id);
  showScreen(id);
  if (focusId && $(focusId)) $(focusId).focus();
}
function popScreen(focusId) {
  state.screenStack.pop();
  const top = state.screenStack[state.screenStack.length - 1] || null;
  showScreen(top);
  if (focusId && $(focusId)) $(focusId).focus();
  return top;
}
function resetScreens(top) {
  state.screenStack = top ? [top] : [];
  showScreen(top);
}

// ------------------------------------------------------------------ HUD
function fmtTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}
let lastHudBells = -1;
let lastHudPieces = -1;
let lastHudScore = -1;
let lastHudTime = '';
function pulseEl(el) {
  el.classList.remove('pulse');
  void el.offsetWidth;
  el.classList.add('pulse');
}
function updateHud() {
  const sim = state.sim;
  if (!sim) return;
  const chamber = sim.chamber;
  $('hud-chamber').textContent = `Chamber ${chamber.id} — ${chamber.name}`;
  const timeText = fmtTime(sim.time);
  if (timeText !== lastHudTime) { lastHudTime = timeText; $('hud-time').textContent = timeText; }
  const scoreEl = $('hud-score');
  const scoreNow = liveScore(sim);
  scoreEl.textContent = 'Score ' + scoreNow;
  if (scoreNow > lastHudScore && lastHudScore >= 0) pulseEl(scoreEl);
  lastHudScore = scoreNow;
  const rung = bellsRungCount(sim);
  const bellsEl = $('hud-bells');
  bellsEl.textContent = `Bells ${rung}/${chamber.bells.length}`;
  bellsEl.classList.toggle('all-rung', rung === chamber.bells.length && rung > 0);
  if (rung > lastHudBells && lastHudBells >= 0) pulseEl(bellsEl);
  lastHudBells = rung;
  const used = piecesUsed(sim);
  const piecesWrap = $('hud-pieces');
  piecesWrap.classList.toggle('budget-low', chamber.budget - used <= 2 && chamber.budget - used > 0);
  piecesWrap.classList.toggle('budget-spent', used >= chamber.budget);
  if (used !== lastHudPieces) {
    const spent = lastHudPieces >= 0 && used > lastHudPieces;
    lastHudPieces = used;
    const pips = $('hud-pieces-pips');
    pips.innerHTML = '';
    for (let i = 0; i < chamber.budget; i++) {
      const pip = document.createElement('span');
      pip.className = 'piece-pip' + (i < used ? ' spent' : '');
      pips.appendChild(pip);
    }
    $('hud-pieces-count').textContent = `${used}/${chamber.budget}`;
    if (spent) {
      const wrap = $('hud-pieces');
      wrap.classList.remove('charge-lost');
      void wrap.offsetWidth;
      wrap.classList.add('charge-lost');
      if (sim.phase === 'placing' && used === chamber.budget) {
        toast('Piece budget spent — TOPPLE, or take a piece back.', 2.2);
      }
    }
  }
  $('btn-topple').disabled = sim.phase !== 'placing';
  $('btn-topple').classList.toggle('ready', sim.phase === 'placing' && used > 0);
  $('btn-reset').disabled = sim.phase !== 'placing';
  $('btn-rotate').disabled = sim.phase !== 'placing';
  $('btn-remove').classList.toggle('active', state.removeMode);
  $('hud-salvage').textContent = `⚙ ${save.salvage || 0}`;
  renderTray();
}

// M4 piece tray: domino always available; specials show their name
// + live stock once unlocked (clear the gating chamber), else a
// '?' silhouette naming the unlock. Out-of-stock stays selectable
// so the denial can name itself — never silence.
const TRAY_ORDER = ['domino', 'floater', 'heavy', 'splitter'];
// M5 hand-drawn tray icons (engraved line marks, one per casting).
const PIECE_ICONS = {
  domino: '<svg class="piece-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="10" height="15" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><line x1="7" y1="10.5" x2="17" y2="10.5" stroke="currentColor" stroke-width="1.4"/><circle cx="10.5" cy="6.8" r="1.3" fill="currentColor"/><circle cx="13.5" cy="14.2" r="1.3" fill="currentColor"/><path d="M12 21.5 L15.5 18.5 L8.5 18.5 Z" fill="currentColor"/></svg>',
  floater: '<svg class="piece-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="2" width="8" height="11" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.8"/><line x1="4" y1="15" x2="20" y2="15" stroke="currentColor" stroke-width="2"/><path d="M3 19 q3 -2.4 6 0 t6 0 t6 0" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 22.5 L14.8 20 L9.2 20 Z" fill="currentColor"/></svg>',
  heavy: '<svg class="piece-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="2.5" width="12" height="15" rx="1.2" fill="none" stroke="currentColor" stroke-width="2.4"/><rect x="6" y="8.5" width="12" height="3.4" fill="currentColor"/><path d="M12 22 L16.5 18 L7.5 18 Z" fill="currentColor"/></svg>',
  splitter: '<svg class="piece-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="2" width="7" height="11" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 20.5 L15 17 L9 17 Z" fill="currentColor"/><path d="M3.5 12 L7 14.5 L3.5 17 Z" fill="currentColor"/><path d="M20.5 12 L17 14.5 L20.5 17 Z" fill="currentColor"/></svg>',
};
function renderTray() {
  for (const t of TRAY_ORDER) {
    const btn = $('btn-piece-' + t);
    if (!btn) continue;
    btn.classList.toggle('selected', state.selectedType === t);
    if (t === 'domino') {
      // renderTray runs per-frame via updateHud — only touch the
      // DOM when the markup actually changes.
      if (btn.dataset.markup !== 'domino') {
        btn.innerHTML = `${PIECE_ICONS.domino}DOMINO`;
        btn.dataset.markup = 'domino';
      }
      continue;
    }
    const unlocked = isSpecialUnlocked(save, t);
    const stock = state.sim && state.sim.stock ? (state.sim.stock[t] || 0) : (save.stock[t] || 0);
    btn.disabled = false;
    if (!unlocked) {
      btn.classList.add('locked');
      btn.classList.remove('special', 'out-of-stock');
      if (btn.dataset.markup !== 'locked') {
        btn.innerHTML = '?';
        btn.dataset.markup = 'locked';
      }
      btn.setAttribute('aria-label', `${PIECE_NAMES[t]} — clear chamber ${ECONOMY.unlockAfter[t]} to cast`);
    } else {
      btn.classList.remove('locked');
      btn.classList.add('special');
      btn.classList.toggle('out-of-stock', stock <= 0);
      const markup = `${PIECE_ICONS[t]}${PIECE_NAMES[t].toUpperCase()}<span class="stock-count">${stock}</span>`;
      if (btn.dataset.markup !== markup) {
        btn.innerHTML = markup;
        btn.dataset.markup = markup;
      }
      btn.setAttribute('aria-label', `Select ${PIECE_NAMES[t]} piece (${stock} in stock)`);
    }
  }
}
function selectPieceType(t) {
  if (!isSpecialUnlocked(save, t) && t !== 'domino') {
    toast(`${PIECE_NAMES[t]} is not cast yet — clear chamber ${ECONOMY.unlockAfter[t]} first.`, 2.2);
    feedback('denied', { x: wx(state.cursor.x), y: 0.3, z: wz(state.cursor.z) });
    state.lastDenied = 'locked';
    return 'locked';
  }
  state.selectedType = t;
  state.removeMode = false;
  renderTray();
  return 'ok';
}

// Workbench screen (M4 economy): buy specials with salvage. Every
// refusal names its reason (locked / poor) — never silence.
const WORKBENCH_DESC = {
  floater: 'Stands on water and falls like a domino. Crosses flooded cells that sink everything else.',
  heavy: 'Jumps two cells when struck and knocks through water. Mind the bell it might jump OVER.',
  splitter: 'Falls three ways at once: forward and both sides. Forks one chain into two lanes. Sinks on water.',
};
function renderWorkbench() {
  $('workbench-salvage').textContent = `⚙ ${save.salvage || 0} salvage`;
  const list = $('workbench-list');
  list.innerHTML = '';
  for (const t of ['floater', 'heavy', 'splitter']) {
    const unlocked = isSpecialUnlocked(save, t);
    const item = document.createElement('div');
    item.className = 'workbench-item' + (unlocked ? '' : ' locked-item');
    const price = ECONOMY.price[t];
    item.innerHTML =
      `<span class="wb-name">${unlocked ? PIECE_NAMES[t] : '? — not cast yet'}</span>` +
      `<span class="wb-desc">${unlocked ? WORKBENCH_DESC[t] : `Clear chamber ${ECONOMY.unlockAfter[t]} to unlock this casting.`}</span>` +
      `<span class="wb-stock">Stock: ${save.stock[t] || 0}</span>`;
    const buy = document.createElement('button');
    buy.type = 'button';
    buy.className = 'btn';
    buy.id = 'btn-buy-' + t;
    buy.textContent = unlocked ? `Cast — ⚙ ${price}` : 'Locked';
    buy.disabled = !unlocked;
    buy.addEventListener('click', () => doBuy(t));
    item.appendChild(buy);
    list.appendChild(item);
  }
}
function doBuy(t) {
  ensureAudio();
  const out = buyPiece(save, t);
  if (out !== 'ok') {
    state.lastDenied = out;
    toast(out === 'poor'
      ? `Not enough salvage — a ${PIECE_NAMES[t]} costs ⚙ ${ECONOMY.price[t]}. Ring more bells.`
      : `${PIECE_NAMES[t]} is not cast yet — clear chamber ${ECONOMY.unlockAfter[t]} first.`, 2.4);
    feedback('denied', { x: 7.1, y: 0.8, z: 0.4 });
    return out;
  }
  persistSave();
  if (state.sim && state.sim.stock) state.sim.stock[t] = save.stock[t];
  feedback('buy', { x: 7.1, y: 0.8, z: 0.4 }, `${PIECE_NAMES[t].toUpperCase()} CAST`, 0xffb46b);
  toast(`${PIECE_NAMES[t]} cast — ${save.stock[t]} in stock.`, 1.8);
  renderWorkbench();
  renderTray();
  updateWorkbenchProps();
  updateMenuLines();
  return 'ok';
}
function openWorkbench() {
  renderWorkbench();
  pushScreen('workbench', 'btn-workbench-close');
}

// ------------------------------------------------------------------ flow
const solutionCache = new Map();
function solutionFor(chamber) {
  if (!solutionCache.has(chamber.id)) {
    // M4-gated chambers (8–12) solve with specials; the rest use
    // the domino solver. (Autopilot/demo only — never shown to the
    // player as a hint.)
    solutionCache.set(chamber.id, SPECIAL_SOLUTIONS[chamber.id] || solveChamber(chamber).placements);
  }
  return solutionCache.get(chamber.id);
}
function syncStockFromSim() {
  const sim = state.sim;
  if (sim && sim.stock) {
    save.stock = { ...sim.stock };
    persistSave();
    renderTray();
    updateWorkbenchProps();
  }
}

function startChamberById(id) {
  const chamber = chamberById(id);
  if (!chamber) return;
  state.chamberId = id;
  state.selectedChamber = id;
  lastHudBells = -1;
  lastHudPieces = -1;
  lastHudScore = -1;
  // M4: the sim carries a live copy of the special-piece stock;
  // placing consumes, removing refunds, synced back to the save.
  state.sim = startChamber(id, nextSeed(), { stock: { ...save.stock } });
  state.lastDenied = null;
  state.cursor = { x: Math.min(GRID_W - 1, chamber.hammer.x + DIRS[chamber.hammer.dir].x), z: chamber.hammer.z };
  state.ghostDir = chamber.hammer.dir;
  state.removeMode = false;
  state.phase = 'playing';
  state.autopilot = false;
  resetScreens(null);
  buildChamberScene(chamber);
  updateHud();
  ensureAudio();
  startMusic();
  toast(chamber.hint, 3.4);
  frameCamera();
}
function restartCurrent() {
  startChamberById(state.chamberId);
}
function startDemo() {
  state.demoSim = startChamber(1, 7);
  state.demoStep = 0;
  state.demoMode = 'placing';
  state.demoTimer = 0.6;
  state.demoIndex = 0;
  buildChamberScene(chamberById(1));
}
function quitToMenu() {
  hideToast();
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  state.phase = 'menu';
  state.autopilot = false;
  state.selectedChamber = nextUnclearedId();
  resetScreens('menu');
  renderChamberCards();
  updateMenuLines();
  startDemo();
  $('btn-play').focus();
  frameCamera();
}
function pauseGame() {
  if (state.phase !== 'playing') return;
  state.phase = 'paused';
  pushScreen('pause', 'btn-resume');
}
function resumeGame() {
  if (state.phase !== 'paused') return;
  state.phase = 'playing';
  popScreen();
  showScreen(null);
}
function onRunEnd() {
  hideToast();
  const sim = state.sim;
  const chamber = sim.chamber;
  const firstClear = !(save.best[chamber.id] && save.best[chamber.id].rank);
  const rank = rankFor(sim);
  const earned = salvageForClear(chamber, rank, firstClear);
  recordBest(save, chamber.id, { won: true, score: sim.score, time: sim.time, rank });
  save.salvage = (save.salvage || 0) + earned;
  persistSave();
  feedback('salvage', { x: wx(chamber.hammer.x), y: 1, z: wz(chamber.hammer.z) }, `+${earned} SALVAGE`, 0xffb46b);
  updateWorkbenchProps();
  state.phase = 'complete';
  const last = chamber.id >= CHAMBERS.length;
  $('complete-title').textContent = last ? 'All Chambers Clear' : 'Chamber Cleared';
  $('complete-score').textContent = 'Score ' + sim.score;
  const p = sim.scoreParts || { play: sim.score, clear: 0, pieces: 0, time: 0 };
  $('complete-parts').textContent = `Bells ${p.play} + Clear ${p.clear} + Pieces ${p.pieces} + Time ${p.time} = ${sim.score}`;
  $('complete-detail').textContent = `${chamber.name} cleared in ${fmtTime(sim.time)} with ${piecesUsed(sim)} piece${piecesUsed(sim) === 1 ? '' : 's'} (par ${chamber.par}).`;
  const best = save.best[chamber.id];
  $('complete-best').textContent = best ? `Best on this chamber: ${best.score}` : '';
  const rankEl = $('complete-rank');
  rankEl.textContent = rank ? `RANK ${rank}` : '';
  rankEl.className = 'complete-best complete-rank-badge' + (rank ? ` rank-${rank}` : '');
  $('complete-rank-hint').textContent = rank === 'S'
    ? ''
    : `Rank S: clear in ${chamber.par} pieces with score ${chamber.parScore} or more.`;
  $('complete-salvage').textContent = `Salvage earned: ⚙ ${earned} (balance ⚙ ${save.salvage}) — cast special pieces at the Workbench.`;
  $('btn-next').classList.toggle('hidden', last);
  pushScreen('complete', last ? 'btn-replay' : 'btn-next');
}

// ------------------------------------------------------------------ chamber cards / menu lines
function chamberCard(chamber) {
  const unlocked = urlUnlock || isChamberUnlocked(save, chamber.id);
  const best = save.best[chamber.id];
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'track-card' + (chamber.id === state.selectedChamber ? ' selected' : '');
  btn.disabled = !unlocked;
  const rankBadge = best && best.rank ? `<span class="tc-rank rank-${best.rank}">RANK ${best.rank}</span>` : '';
  btn.innerHTML = unlocked
    ? `<span class="tc-name">${chamber.id}. ${chamber.name}${rankBadge}</span>` +
      `<span class="tc-meta">${chamber.bells.length} bell${chamber.bells.length === 1 ? '' : 's'} · ${chamber.budget} pieces · par ${chamber.par}</span>` +
      `<span class="tc-best">${best ? 'Best ' + best.score : 'Not cleared yet'}</span>`
    : `<span class="tc-name">${chamber.id}. ${chamber.name}</span><span class="tc-meta">Locked — clear chamber ${chamber.id - 1} first</span>`;
  btn.addEventListener('click', () => {
    if (!unlocked) return;
    state.selectedChamber = chamber.id;
    renderChamberCards();
    updatePlayLabel();
    $('chamber-hint').textContent = chamber.hint;
    $('chambers-hint').textContent = chamber.hint;
    playSfx('ui');
  });
  btn.addEventListener('dblclick', () => { if (unlocked) startChamberById(chamber.id); });
  return btn;
}
function renderChamberCards() {
  const strip = $('chamber-select');
  const grid = $('chamber-grid');
  strip.innerHTML = '';
  grid.innerHTML = '';
  for (const c of CHAMBERS) {
    strip.appendChild(chamberCard(c));
    grid.appendChild(chamberCard(c));
  }
  const sel = chamberById(state.selectedChamber);
  if (sel) {
    $('chamber-hint').textContent = sel.hint;
    $('chambers-hint').textContent = sel.hint;
  }
}
function nextUnclearedId() {
  const next = CHAMBERS.find((c) => !(save.best[c.id] && save.best[c.id].rank));
  return next ? next.id : CHAMBERS.length;
}
function updatePlayLabel() {
  const sel = chamberById(state.selectedChamber);
  $('btn-play').textContent = sel ? `Play — Chamber ${sel.id}` : 'Play';
}
function updateMenuLines() {
  const cleared = CHAMBERS.filter((c) => save.best[c.id] && save.best[c.id].rank).length;
  const ranks = { S: 0, A: 0, B: 0 };
  for (const c of CHAMBERS) {
    const rk = save.best[c.id] && save.best[c.id].rank;
    if (rk) ranks[rk] += 1;
  }
  $('menu-best').textContent = cleared > 0
    ? `${cleared} of ${CHAMBERS.length} chambers cleared · Ranks S×${ranks.S} A×${ranks.A} B×${ranks.B}`
    : '';
  const next = CHAMBERS.find((c) => !(save.best[c.id] && save.best[c.id].rank));
  $('menu-hint').textContent = next ? `Next up: Chamber ${next.id} — ${next.name}` : 'Every chamber cleared. Chase the S ranks!';
  const stockLine = SPECIAL_TYPES.filter((t) => isSpecialUnlocked(save, t))
    .map((t) => `${PIECE_NAMES[t]} ×${save.stock[t] || 0}`).join(' · ');
  $('menu-salvage').textContent = `⚙ ${save.salvage || 0} salvage${stockLine ? ' · ' + stockLine : ''}`;
  updatePlayLabel();
}

// ------------------------------------------------------------------ input
const DENIED_TEXT = {
  occupied: 'That cell already holds a piece.',
  iron: 'Iron block — nothing can stand there.',
  bell: 'That is a bell — pieces cannot share its cell.',
  hammer: 'That is the starter hammer.',
  oob: 'Outside the foundry floor.',
  budget: 'Piece budget spent — take a piece back first.',
  empty: 'No piece there to change.',
  locked: 'That piece has not been cast yet.',
  nostock: 'Out of stock — cast more at the Workbench.',
  poor: 'Not enough salvage.',
  badtype: 'That piece does not exist.',
  baddir: 'That facing does not exist.',
  toppling: 'The chain is running — wait for it to settle.',
  over: 'Chamber cleared — play again or move on.',
};
function deniedFeedback(sim, reason, gx, gz) {
  state.lastDenied = reason;
  toast(DENIED_TEXT[reason] || 'That move is not allowed.', 1.8);
  const w = { x: wx(clamp(gx, 0, GRID_W - 1)), y: 0.3, z: wz(clamp(gz, 0, GRID_D - 1)) };
  if (reason === 'budget') {
    // Budget fail gets its own heavier bundle + HUD shake + pop,
    // so spending the last piece reads differently from a misclick.
    feedback('budget', w, 'BUDGET SPENT', 0xe0684a);
    const wrap = $('hud-pieces');
    wrap.classList.remove('budget-shake');
    void wrap.offsetWidth;
    wrap.classList.add('budget-shake');
  } else {
    feedback('denied', w);
  }
  sim.events.length = 0;
}
function doPlace(gx, gz) {
  const sim = state.sim;
  if (!sim || state.phase !== 'playing') return 'over';
  const out = placePiece(sim, gx, gz, state.selectedType, state.ghostDir);
  if (out !== 'ok') deniedFeedback(sim, out, gx, gz);
  else { drainEvents(sim); syncStockFromSim(); }
  updateHud();
  return out;
}
function doRotateAt(gx, gz) {
  const sim = state.sim;
  if (!sim || state.phase !== 'playing') return 'over';
  if (!sim.pieces.has(cellKey(gx, gz))) {
    // Empty cell: rotate the ghost (placement feedback, not a denial).
    state.ghostDir = rotateDir(state.ghostDir, 1);
    feedback('rotate', { x: wx(gx), y: 0.3, z: wz(gz) });
    return 'ghost';
  }
  const out = rotatePiece(sim, gx, gz);
  if (out !== 'ok') deniedFeedback(sim, out, gx, gz);
  else drainEvents(sim);
  updateHud();
  return out;
}
function doRemoveAt(gx, gz) {
  const sim = state.sim;
  if (!sim || state.phase !== 'playing') return 'over';
  const out = removePiece(sim, gx, gz);
  if (out !== 'ok') deniedFeedback(sim, out, gx, gz);
  else { drainEvents(sim); syncStockFromSim(); }
  updateHud();
  return out;
}
function doReset() {
  const sim = state.sim;
  if (!sim || state.phase !== 'playing') return 'over';
  const out = resetPieces(sim);
  if (out !== 'ok') deniedFeedback(sim, out, sim.chamber.hammer.x, sim.chamber.hammer.z);
  else {
    drainEvents(sim);
    toast('Pieces stood back up — placements kept.', 1.6);
  }
  updateHud();
  return out;
}
function doTopple() {
  const sim = state.sim;
  if (!sim || state.phase !== 'playing') return 'over';
  const out = topple(sim);
  if (out !== 'toppled') {
    deniedFeedback(sim, out, sim.chamber.hammer.x, sim.chamber.hammer.z);
    updateHud();
    return out;
  }
  sim.events.length = 0; // chain events are consumed by the animation
  startChainAnim(sim, () => {
    const settled = settleTopple(sim);
    sim.events.length = 0;
    updateHud();
    if (settled === 'won') {
      feedback('clear', { x: wx(sim.chamber.hammer.x), y: 1, z: wz(sim.chamber.hammer.z) }, 'CHAMBER CLEAR', 0xd9b77c);
      for (const b of sim.chamber.bells) {
        spawnParticles(wx(b.x), 1.2, wz(b.z), 0xffb46b, 18);
        spawnParticles(wx(b.x), 1.0, wz(b.z), 0xd9b77c, 10, 1.2, 2.0);
        spawnRipple(wx(b.x), 0.12, wz(b.z), 0xffb46b, 3.2, 1.0);
      }
      onRunEnd();
    } else {
      feedback('chainend', { x: wx(sim.chamber.hammer.x), y: 0.5, z: wz(sim.chamber.hammer.z) });
      toast(`Bells rung ${bellsRungCount(sim)}/${sim.chamber.bells.length} — edit the line and topple again.`, 2.4);
    }
  });
  updateHud();
  return out;
}
function drainEvents(sim) {
  if (!sim) return;
  const pending = sim.events.splice(0, sim.events.length);
  for (const e of pending) {
    try {
      const w = { x: wx(clamp(e.x ?? 0, 0, GRID_W - 1)), y: 0.3, z: wz(clamp(e.z ?? 0, 0, GRID_D - 1)) };
      switch (e.type) {
        case 'place': feedback('place', w, null, 0xd9b77c); break;
        case 'waterplace':
          // Rules feedback, not an oracle: the piece IS placed, but
          // the player is told the water rule at the moment it
          // matters (M2 nit: water placement gave no warning).
          // Floaters stand and heavies knock through — only sinking
          // pieces (domino/splitter) get the warning.
          if (e.piece === 'floater') {
            feedback('waterplace', w, 'FLOATS', 0x7ec8e3);
          } else if (e.piece === 'heavy') {
            feedback('waterplace', w, 'KNOCKS THROUGH', 0xb8a888);
          } else {
            feedback('waterplace', w, 'ON WATER', 0x43b3a2);
            toast('Placed on water — it will sink when struck. Route around it.', 2.2);
          }
          break;
        case 'rotate': feedback('rotate', w, null, 0xd9b77c); break;
        case 'remove': feedback('remove', w, null, 0xb8a888); break;
        case 'reset': feedback('reset', w, null, 0x43b3a2); break;
        case 'denied':
          state.lastDenied = e.reason;
          if (e.reason === 'budget') feedback('budget', w, 'BUDGET SPENT', 0xe0684a);
          else feedback('denied', w);
          break;
        default: break;
      }
    } catch (err) { /* one bad event must never wedge the loop */ }
  }
}

// Pointer -> cell (raycast to the floor plane).
function pointerCell(ev) {
  if (!renderer || !camera) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((ev.clientX - rect.left) / rect.width) * 2 - 1,
    -((ev.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(floorPlane, hit)) return null;
  const gx = Math.round(5.5 - hit.x);
  const gz = Math.round(hit.z + 4);
  if (gx < 0 || gx >= GRID_W || gz < 0 || gz >= GRID_D) return null;
  return { x: gx, z: gz };
}
function wirePointer() {
  const el = renderer.domElement;
  el.addEventListener('pointermove', (ev) => {
    if (state.phase !== 'playing') return;
    const cell = pointerCell(ev);
    if (cell) state.cursor = cell;
  });
  el.addEventListener('pointerdown', (ev) => {
    ensureAudio();
    if (state.phase !== 'playing') return;
    const cell = pointerCell(ev);
    if (!cell) return;
    state.cursor = cell;
    if (ev.button === 2 || state.removeMode) doRemoveAt(cell.x, cell.z);
    else if (ev.button === 0) doPlace(cell.x, cell.z);
  });
  el.addEventListener('contextmenu', (ev) => ev.preventDefault());
}

// ------------------------------------------------------------------ settings wiring
function applySettings() {
  document.body.classList.toggle('text-large', settings.textSize === 'large');
  document.body.classList.toggle('text-xlarge', settings.textSize === 'xlarge');
  document.body.classList.toggle('high-contrast', !!settings.contrast);
  document.body.classList.toggle('reduce-flashing', settings.flash === false);
  $('volume-range').value = settings.volume ?? 60;
  $('volume-value').textContent = (settings.volume ?? 60) + '%';
  $('shake-range').value = settings.shake ?? 100;
  $('shake-value').textContent = (settings.shake ?? 100) + '%';
  $('shake-range-pause').value = settings.shake ?? 100;
  $('shake-value-pause').textContent = (settings.shake ?? 100) + '%';
  $('music-toggle').checked = settings.music !== false;
  $('sfx-toggle').checked = settings.sfx !== false;
  $('reduce-flashing').checked = settings.flash === false;
  $('text-size-select').value = settings.textSize || 'normal';
  $('high-contrast-toggle').checked = !!settings.contrast;
  const muteLabel = settings.muted ? 'Sound: Off' : 'Sound: On';
  $('btn-mute-menu').textContent = muteLabel;
  $('btn-mute-hud').textContent = muteLabel;
  $('btn-mute-pause').textContent = muteLabel;
  if (masterGain) masterGain.gain.value = (settings.volume ?? 60) / 100 * 0.9;
}
function setMuted(muted) {
  settings.muted = muted;
  persistSave();
  applySettings();
}
function wireSettings() {
  $('volume-range').addEventListener('input', (e) => {
    settings.volume = Number(e.target.value);
    persistSave();
    applySettings();
  });
  const shakeHandler = (e) => {
    settings.shake = Number(e.target.value);
    persistSave();
    applySettings();
  };
  $('shake-range').addEventListener('input', shakeHandler);
  $('shake-range-pause').addEventListener('input', shakeHandler);
  $('music-toggle').addEventListener('change', (e) => {
    settings.music = e.target.checked;
    musicOn = settings.music;
    persistSave();
    if (musicOn) startMusic(); else stopMusic();
  });
  $('sfx-toggle').addEventListener('change', (e) => {
    settings.sfx = e.target.checked;
    persistSave();
  });
  $('reduce-flashing').addEventListener('change', (e) => {
    settings.flash = !e.target.checked;
    persistSave();
    applySettings();
  });
  $('text-size-select').addEventListener('change', (e) => {
    settings.textSize = e.target.value;
    persistSave();
    applySettings();
  });
  $('high-contrast-toggle').addEventListener('change', (e) => {
    settings.contrast = e.target.checked;
    persistSave();
    applySettings();
  });
  const muteHandler = () => { ensureAudio(); setMuted(!settings.muted); };
  $('btn-mute-menu').addEventListener('click', muteHandler);
  $('btn-mute-hud').addEventListener('click', muteHandler);
  $('btn-mute-pause').addEventListener('click', muteHandler);
}

// ------------------------------------------------------------------ fps guard
let fpsValue = 60;
let lowFpsStreak = 0;
let fpsFrames = 0;
let fpsTime = 0;
let lastGuardAt = -10000; // ms; guard cooldown so shader recompiles can settle
function triggerFpsGuard() {
  lastGuardAt = performance.now();
  // M5: shed the bloom pass first — glow is the cheapest thing to
  // lose and the lamp halos keep the look readable without it.
  if (bloomOn && composer) {
    bloomOn = false;
  } else if (dprCap > 1) {
    dprCap = Math.max(1, dprCap - 0.5);
    particleScale = Math.max(0.35, particleScale - 0.3);
    onResize();
  } else if (shadowLevel === 2 && sunLight) {
    shadowLevel = 1;
    sunLight.shadow.mapSize.set(512, 512);
    if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
  } else if (shadowLevel === 1 && renderer) {
    shadowLevel = 0;
    renderer.shadowMap.enabled = false;
    if (scene) scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
  }
  updatePerfLine();
}
function fpsInfo() {
  return { fps: Math.round(fpsValue), dprCap, guardActive: !bloomOn || dprCap < 2 || shadowLevel < 2, particleScale, shadowLevel, bloomOn, bloomAvailable: !!composer };
}
function updatePerfLine() {
  $('perf-line').textContent = `Performance: ${Math.round(fpsValue)} fps · render scale ${dprCap.toFixed(2).replace(/\.?0+$/, '')}x`;
}

// ------------------------------------------------------------------ demo + autopilot
function demoTick(dt, animDt) {
  const sim = state.demoSim;
  if (!sim) return;
  state.demoStep += 1;
  state.demoTimer -= animDt;
  if (state.demoMode === 'placing') {
    if (state.demoTimer <= 0) {
      const sol = solutionFor(sim.chamber);
      if (state.demoIndex < sol.length) {
        const p = sol[state.demoIndex++];
        placePiece(sim, p.x, p.z, 'domino', p.dir);
        sim.events.length = 0;
        spawnParticles(wx(p.x), 0.4, wz(p.z), 0xd9b77c, 4);
        state.demoTimer = 0.45;
      } else {
        state.demoMode = 'toppling';
        topple(sim);
        sim.events.length = 0;
        startChainAnim(sim, () => {
          settleTopple(sim);
          sim.events.length = 0;
          state.demoMode = 'wait';
          state.demoTimer = 1.6;
        });
      }
    }
  } else if (state.demoMode === 'wait') {
    if (state.demoTimer <= 0) {
      // clear the floor and rebuild the demo
      for (const key of [...sim.pieces.keys()]) {
        const [x, z] = key.split(',').map(Number);
        removePiece(sim, x, z);
      }
      resetPieces(sim);
      sim.events.length = 0;
      state.demoIndex = 0;
      state.demoMode = 'placing';
      state.demoTimer = 0.7;
    }
  }
  step(sim, dt);
  updateChainAnim(sim, animDt);
  syncPieces(sim, animDt);
}

function autopilotTick(dt) {
  const sim = state.sim;
  if (!sim || sim.phase !== 'placing') return;
  state.autoTimer -= dt;
  if (state.autoTimer > 0) return;
  const sol = solutionFor(sim.chamber);
  if (state.autoPhase === 'place') {
    if (state.autoIndex < sol.length) {
      const p = sol[state.autoIndex++];
      state.cursor = { x: p.x, z: p.z };
      state.ghostDir = p.dir;
      // Test path only: autopilot tops up the sim stock so M4-gated
      // chambers can be driven for screenshots/render checks. The
      // player economy is untouched (save.stock not modified).
      if (p.type && p.type !== 'domino' && sim.stock) sim.stock[p.type] = (sim.stock[p.type] || 0) + 1;
      state.selectedType = p.type || 'domino';
      doPlace(p.x, p.z);
      state.autoTimer = 0.14;
    } else {
      state.autoPhase = 'topple';
      state.autoTimer = 0.3;
    }
  } else if (state.autoPhase === 'topple') {
    state.autoPhase = 'done';
    doTopple();
  }
}

// ------------------------------------------------------------------ main loop
let lastFrame = performance.now();
let elapsed = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const frameDt = (now - lastFrame) / 1000;
  const rawDt = Math.min(0.05, frameDt);
  lastFrame = now;
  fpsFrames += 1;
  fpsTime += frameDt;
  if (fpsTime >= 0.5) {
    fpsValue = fpsFrames / fpsTime;
    fpsFrames = 0;
    fpsTime = 0;
    // Warmup grace + cooldown: the first seconds include shader
    // compiles (slow on software renderers), and every guard step
    // recompiles materials — firing back-to-back would cascade.
    // Require a sustained low streak well after boot, at most one
    // guard step per 4s.
    if (fpsValue < 28 && elapsed > 4) {
      lowFpsStreak += 1;
      if (lowFpsStreak >= 4 && now - lastGuardAt > 4000) { triggerFpsGuard(); lowFpsStreak = 0; }
    } else {
      lowFpsStreak = 0;
    }
    updatePerfLine();
  }
  const inHitStop = now < state.hitStopUntil;
  const dt = inHitStop ? rawDt * 0.05 : rawDt;
  // Animation clock: real-time based (frameDt clamped at 0.25s) so
  // the chain animation takes the same wall-clock time even when
  // the frame rate craters on low-end/software renderers. Hit-stop
  // still slows it. The sim clock keeps the tight 0.05 clamp.
  const animDt = inHitStop ? rawDt * 0.05 : Math.min(frameDt, 0.25);
  elapsed += dt;
  state.trauma = Math.max(0, state.trauma - rawDt * 1.6);
  if (state.flashT > 0) {
    state.flashT = Math.max(0, state.flashT - rawDt * 2.2);
    $('hit-flash').style.opacity = String(state.flashT);
  }

  if (state.phase === 'menu' && state.demoSim) {
    demoTick(dt, animDt);
  } else if (state.phase === 'playing' && state.sim) {
    const sim = state.sim;
    if (state.autopilot) autopilotTick(animDt);
    step(sim, dt);
    updateChainAnim(sim, animDt);
    syncPieces(sim, animDt);
    updateHud();
  } else if (state.sim) {
    syncPieces(state.sim, animDt);
  }

  updateWater(elapsed);
  updateParticles(dt);
  updateRipples(animDt);
  updateDust(dt, elapsed);
  // M5 atmosphere: furnace flicker (ember light breathes), lamp
  // halos breathe with it, mist sheets drift across the depth.
  if (furnaceLight) {
    const flicker = 0.82 + 0.18 * Math.sin(elapsed * 9.3) * Math.sin(elapsed * 3.7 + 1.3) + 0.08 * Math.sin(elapsed * 23.1);
    furnaceLight.intensity = 16 * flicker;
    if (furnaceGlow) furnaceGlow.material.opacity = 0.38 + 0.16 * flicker;
  }
  for (let i = 0; i < lampGlows.length; i++) {
    lampGlows[i].material.opacity = 0.46 + 0.07 * Math.sin(elapsed * 2.1 + i * 2.2);
  }
  for (const mist of mistPlanes) {
    mist.position.x = mist.userData.baseX + Math.sin(elapsed * mist.userData.speed + mist.userData.phase) * 1.6;
  }
  if (camera) {
    const shakeSetting = (settings.shake ?? 100) / 100;
    const amp = state.trauma * state.trauma * shakeSetting * 0.5;
    camOffset.set((Math.random() - 0.5) * amp, (Math.random() - 0.5) * amp, 0);
    camera.position.copy(cameraPos).add(camOffset);
    camera.lookAt(cameraTarget);
  }
  if (renderer && scene && camera) {
    if (composer && bloomOn) composer.render();
    else renderer.render(scene, camera);
  }
}

// ------------------------------------------------------------------ wiring
function press(id, fn) {
  $(id).addEventListener('click', () => { ensureAudio(); playSfx('ui'); fn(); });
}
function ctlPress(id, fn) {
  const btn = $(id);
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    ensureAudio();
    btn.classList.add('flash');
    setTimeout(() => btn.classList.remove('flash'), 120);
    fn();
  });
}
function wireUi() {
  press('btn-play', () => startChamberById(state.selectedChamber));
  press('btn-chambers', () => { renderChamberCards(); pushScreen('chambers', 'btn-chambers-back'); });
  press('btn-chambers-back', () => popScreen('btn-play'));
  press('btn-howto', () => pushScreen('howto', 'btn-howto-close'));
  press('btn-howto-close', () => popScreen('btn-play'));
  press('btn-settings', () => pushScreen('settings', 'btn-settings-close'));
  press('btn-settings-close', () => popScreen('btn-play'));
  press('btn-pause', () => pauseGame());
  press('btn-resume', () => resumeGame());
  press('btn-restart', () => { resumeGame(); restartCurrent(); });
  press('btn-quit', () => quitToMenu());
  press('btn-next', () => startChamberById(Math.min(CHAMBERS.length, state.chamberId + 1)));
  press('btn-replay', () => startChamberById(state.chamberId));
  press('btn-menu-complete', () => quitToMenu());
  press('btn-workbench', () => openWorkbench());
  press('btn-workbench-complete', () => openWorkbench());
  press('btn-workbench-close', () => popScreen('btn-play'));

  ctlPress('btn-rotate', () => doRotateAt(state.cursor.x, state.cursor.z));
  ctlPress('btn-remove', () => {
    state.removeMode = !state.removeMode;
    toast(state.removeMode ? 'Remove mode — click a piece to take it back.' : 'Place mode.', 1.6);
    updateHud();
  });
  ctlPress('btn-reset', () => doReset());
  ctlPress('btn-topple', () => doTopple());
  ctlPress('btn-piece-domino', () => selectPieceType('domino'));
  ctlPress('btn-piece-floater', () => selectPieceType('floater'));
  ctlPress('btn-piece-heavy', () => selectPieceType('heavy'));
  ctlPress('btn-piece-splitter', () => selectPieceType('splitter'));

  document.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    if (key === 'escape') {
      if (state.phase === 'paused') { resumeGame(); return; }
      if (state.screenStack.length > 1) { popScreen('btn-play'); return; }
      if (state.phase === 'playing') { pauseGame(); return; }
      return;
    }
    if (state.phase === 'paused' && key === 'enter') { resumeGame(); return; }
    if (state.phase !== 'playing') return;
    const cur = state.cursor;
    if (key === 'arrowleft' || key === 'a') { e.preventDefault(); cur.x = clamp(cur.x - 1, 0, GRID_W - 1); }
    else if (key === 'arrowright' || key === 'd') { e.preventDefault(); cur.x = clamp(cur.x + 1, 0, GRID_W - 1); }
    else if (key === 'arrowup' || key === 'w') { e.preventDefault(); cur.z = clamp(cur.z + 1, 0, GRID_D - 1); }
    else if (key === 'arrowdown' || key === 's') { e.preventDefault(); cur.z = clamp(cur.z - 1, 0, GRID_D - 1); }
    else if (key === ' ' || key === 'spacebar' || key === 'enter') { e.preventDefault(); ensureAudio(); if (state.removeMode) doRemoveAt(cur.x, cur.z); else doPlace(cur.x, cur.z); }
    else if (key === 'r') { ensureAudio(); doRotateAt(cur.x, cur.z); }
    else if (key === 'x') { ensureAudio(); doRemoveAt(cur.x, cur.z); }
    else if (key === 't') { ensureAudio(); doTopple(); }
    else if (key === 'p') { pauseGame(); }
    else if (key === 'm') { setMuted(!settings.muted); }
    else if (key === '1') { ensureAudio(); selectPieceType('domino'); }
    else if (key === '2') { ensureAudio(); selectPieceType('floater'); }
    else if (key === '3') { ensureAudio(); selectPieceType('heavy'); }
    else if (key === '4') { ensureAudio(); selectPieceType('splitter'); }
  });
  document.addEventListener('pointerdown', () => ensureAudio(), { once: true });
}

// ------------------------------------------------------------------ test hooks
function info() {
  const sim = activeSim();
  return {
    version: VERSION,
    phase: state.phase,
    chamberId: sim ? sim.chamber.id : state.chamberId,
    runPhase: sim ? sim.phase : null,
    pieces: sim ? piecesUsed(sim) : 0,
    budget: sim ? sim.chamber.budget : 0,
    bellsRung: sim ? bellsRungCount(sim) : 0,
    bellsTotal: sim ? sim.chamber.bells.length : 0,
    score: sim ? liveScore(sim) : 0,
    time: sim ? sim.time : 0,
    cursor: { ...state.cursor },
    ghostDir: state.ghostDir,
    selectedType: state.selectedType,
    salvage: save.salvage || 0,
    stock: { ...(sim && sim.stock ? sim.stock : save.stock) },
    removeMode: state.removeMode,
    lastDenied: state.lastDenied,
    demoStep: state.demoStep,
    chamberSpanFrac: chamberSpanFrac(),
    autopilot: state.autopilot,
    animating: anim.active,
    pieceList: sim ? [...sim.pieces.values()].map((p) => ({ x: p.x, z: p.z, type: p.type, dir: p.dir, fallen: p.fallen, sunk: p.sunk })) : [],
  };
}

window.__foundry = {
  version: VERSION,
  chambers: () => CHAMBERS.map((c) => ({
    id: c.id, name: c.name, bells: c.bells.length,
    budget: c.budget, par: c.par, parScore: c.parScore, parTime: c.parTime,
    needs: c.needs || null,
    accent: c.accent, grid: [...c.grid], hammer: { ...c.hammer },
    bellsList: c.bells.map((b) => ({ ...b })),
  })),
  solution: (n) => {
    const c = chamberById(n);
    return c ? solveChamber(c).placements : [];
  },
  get state() { return { phase: state.phase, chamberId: state.chamberId, sim: state.sim, screenStack: [...state.screenStack] }; },
  get save() { return save; },
  get dprCap() { return dprCap; },
  info,
  getState: info,
  startChamber: (n) => startChamberById(n),
  placeAt: (x, z) => { state.cursor = { x, z }; return doPlace(x, z); },
  rotateAt: (x, z) => doRotateAt(x, z),
  removeAt: (x, z) => doRemoveAt(x, z),
  topple: () => doTopple(),
  reset: () => doReset(),
  setCursor: (x, z) => { state.cursor = { x, z }; },
  setGhostDir: (d) => { if (DIR_ORDER.includes(d)) state.ghostDir = d; },
  selectPiece: (t) => { state.selectedType = t; renderTray(); updateHud(); },
  buy: (t) => doBuy(t),
  openWorkbench: () => openWorkbench(),
  economy: () => ({ salvage: save.salvage || 0, stock: { ...save.stock }, price: { ...ECONOMY.price }, unlockAfter: { ...ECONOMY.unlockAfter } }),
  setRemoveMode: (on) => { state.removeMode = !!on; updateHud(); },
  cellScreen,
  autopilot: (on) => {
    state.autopilot = !!on;
    if (on) { state.autoIndex = 0; state.autoPhase = 'place'; state.autoTimer = 0.2; }
  },
  pause: () => pauseGame(),
  resume: () => resumeGame(),
  quitToMenu: () => quitToMenu(),
  feel: feelInfo,
  audio: audioInfo,
  fps: fpsInfo,
  triggerFpsGuard,
  setShake: (v) => { settings.shake = Math.round(v * 100); persistSave(); applySettings(); },
  setFlash: (on) => { settings.flash = !!on; persistSave(); applySettings(); },
  setMusic: (on) => { settings.music = !!on; musicOn = !!on; persistSave(); if (on) startMusic(); else stopMusic(); },
  setTextSize: (v) => { settings.textSize = v; persistSave(); applySettings(); },
  setContrast: (on) => { settings.contrast = !!on; persistSave(); applySettings(); },
};

// ------------------------------------------------------------------ boot
initThree();
applySettings();
wireSettings();
wireUi();
if (renderer) wirePointer();
state.selectedChamber = nextUnclearedId();
renderChamberCards();
renderTray();
updateMenuLines();
if (urlChamber >= 1 && urlChamber <= CHAMBERS.length) {
  startChamberById(urlChamber);
} else {
  resetScreens('menu');
  startDemo();
}
requestAnimationFrame(loop);
