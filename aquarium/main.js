// @ts-check
// A 30-gallon aquarium that lives in a browser tab. plan.json is the still life (water, rocks, driftwood, gravel,
// painted through the engine's surface primitives); tank.js is everything alive in it (fish, plants, bubbles, food).
//   click   drop fish food          ?seed=N  a different tank          ?hour=H  force the time of day (0-24)
import plan from './plan.json' with { type: 'json' };
import { createApp, setFrame, withUrlEnv, bakeScene, blockoutScene, buildPalette, registerPalette, STEP,
  shapeOf, formOf, materialOf, paintSurface } from './engine/pixelcore.js';
import { createTank, RAMP_LIST } from './tank.js';
import { createRaster, loadBackdrop } from './raster.js';
import { BG, DEPTH } from './backdrop.js';

const [W, H] = plan.size;
setFrame(W, H);
const B = blockoutScene(plan, { view: [W, H], paint: { shapeOf, formOf, materialOf, paintSurface } });
registerPalette('plan', buildPalette({ colors: B.colors, ramps: RAMP_LIST }));
// the hood's light enters from above: long soft shafts through the water, frozen in the far planes' own px
const SHAFTS = { mode: 'parallel', dir: [0.12, 1], color: [0.42, 0.78, 0.9], intensity: 0.2, levels: 2, zNear: 0.5, streak: { scale: 30, contrast: 0.4 } };
const params0 = new URLSearchParams(globalThis.location?.search ?? '');
const SAFE = params0.has('safe');   // ?safe: no day/night grade.  ?rays=1 turns the (heavy) god-rays on
const ENV = withUrlEnv(B.stack.apply({ ...B.env, palette: 'plan', ...(SAFE || !params0.has('rays') ? {} : { shafts: SHAFTS }), bloom: { halo: 0 }, lights: { dither: 0.02 } }));

const params = new URLSearchParams(globalThis.location?.search ?? '');
const SEED = Number(params.get('seed') ?? B.seed ?? 7);
const KEY = 'emergent.aquarium.v1';

/** 0 (night) .. 1 (day) from the clock on your wall: up 6:30-8:30, down 20:00-22:00. ?hour=H forces an hour; ?cycle=M runs a whole day in M minutes. */
function daylightAt(/** @type {number} */ ms) {
  const hf = params.get('hour'), cyc = Number(params.get('cycle') ?? 0);
  const d = new Date(ms), h = hf !== null ? Number(hf) : cyc > 0 ? ((ms / 60000 / cyc) * 24) % 24 : d.getHours() + d.getMinutes() / 60;
  const sm = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  return sm(6.5, 8.5, h) * (1 - sm(20, 22, h));
}
/** the hood's light dims to a blue moonlight; the baked scene and the palette stay as they are */
function applyDaylight(/** @type {number} */ k) {
  if (SAFE) return;
  const g = ENV.grade || (ENV.grade = {});
  g.exposure = 0.38 + 0.62 * k; g.tint = [0.72 + 0.28 * k, 0.86 + 0.14 * k, 1];
  g.saturation = 0.8 + 0.2 * k;
}

/** the autosave: restore on start, save every 10 s and when the tab hides @param {ReturnType<typeof createTank>} tank */
function persist(tank) {
  try { tank.load(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { /* a first visit, or storage is off */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(tank.save())); } catch { /* ignore */ } };
  setInterval(save, 10000);
  addEventListener('pagehide', save); addEventListener('visibilitychange', () => { if (document.hidden) save(); });
}
/** a click or tap on the frame (drawn at the largest whole-number scale that fits, centred) drops food @param {HTMLCanvasElement} canvas @param {ReturnType<typeof createTank>} tank */
function feedOnClick(canvas, tank) {
  canvas.addEventListener('pointerdown', (e) => {
    const r = canvas.getBoundingClientRect(), dpr = canvas.width / r.width, k = Math.max(1, Math.floor(Math.min(canvas.width / W, canvas.height / H)));
    const px = (e.clientX - r.left) * dpr, py = (e.clientY - r.top) * dpr, ox = (canvas.width - W * k) / 2, oy = (canvas.height - H * k) / 2;
    tank.feed((px - ox) / k, (py - oy) / k);
  });
}

// ---- 1. the GPU path: the engine's deferred lighting ------------------------------------------------------------
/** @param {any} app */
const scene = (app) => {
  let tank = createTank(SEED);
  return {
    camera: { x: B.first[0], y: B.first[1] },
    enter() {
      const baked = bakeScene({ layers: B.stack.layers, stages: B.stages, view: [W, H], size: B.size, seed: B.seed });
      app.renderer.setEnvironment(ENV);
      app.renderer.preloadPalette('plan');
      app.setLayers(baked);
      persist(tank);
      feedOnClick(/** @type {HTMLCanvasElement} */ (document.getElementById('view')), tank);
    },
    update() {
      tank.step(STEP);
      if ((tank.tick & 31) === 0) { const k = daylightAt(Date.now()); tank.setDaylight(k); applyDaylight(k); }   // twice a second is plenty
    },
    /** @param {number} t */
    time(t) { tank = createTank(SEED); for (let i = 0, n = Math.round(t / STEP); i < n; i++) tank.step(STEP); },
    /** @param {any} r */
    render(r) { if (!params0.has('bg')) tank.draw(r.batch); },
    inspect: () => ({ warnings: B.warnings, ...tank.inspect() }),
    boxes: () => tank.boxes(),
  };
};

// ---- 2. the software path: the same tank, drawn by raster.js on a plain 2D canvas ---------------------------------
let canvasMode = false;
async function startCanvasMode(/** @type {string} */ why) {
  if (canvasMode) return; canvasMode = true;
  console.info('aquarium: software renderer (' + why + ')');
  try { localStorage.setItem(MODE, 'canvas'); } catch { /* ignore */ }
  const old = /** @type {HTMLCanvasElement} */ (document.getElementById('view')); old.style.display = 'none';
  const c = document.createElement('canvas'); c.width = W; c.height = H; c.id = 'view2d';
  c.style.cssText = 'position:fixed;left:50%;top:50%;image-rendering:pixelated;image-rendering:crisp-edges;transform:translate(-50%,-50%)';
  document.body.appendChild(c);
  const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  const fit = () => { const dpr = devicePixelRatio || 1, k = Math.max(1, Math.floor(Math.min(innerWidth * dpr / W, innerHeight * dpr / H))); c.style.width = (W * k) / dpr + 'px'; c.style.height = (H * k) / dpr + 'px'; };
  fit(); addEventListener('resize', fit);
  const veil = document.createElement('div');       // moonlight: a blue wash over the frame
  veil.style.cssText = 'position:fixed;inset:0;pointer-events:none;background:#1c3c9a;opacity:0;mix-blend-mode:multiply';
  document.body.appendChild(veil);
  const { bg, z } = await loadBackdrop(BG, DEPTH, W, H);
  const R = createRaster(W, H, bg, z), tank = createTank(SEED);
  persist(tank);
  c.addEventListener('pointerdown', (e) => { const r = c.getBoundingClientRect(); tank.feed(((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H); });
  let last = performance.now(), acc = 0;
  const frame = (/** @type {number} */ now) => {
    acc = Math.min(0.25, acc + (now - last) / 1000); last = now;
    while (acc >= STEP) { tank.step(STEP); acc -= STEP; }
    if ((tank.tick & 31) === 0) {
      const k = SAFE ? 1 : daylightAt(Date.now()); tank.setDaylight(k);
      c.style.filter = `brightness(${(0.55 + 0.45 * k).toFixed(3)}) saturate(${(0.8 + 0.2 * k).toFixed(3)})`; veil.style.opacity = String(((1 - k) * 0.3).toFixed(3));
    }
    R.begin(); if (!params0.has('bg')) tank.draw(R); R.flush(ctx);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  /** @type {any} */ (globalThis).__aquarium = { tank, mode: 'canvas' };
}

// ---- which path ---------------------------------------------------------------------------------------------------
const MODE = 'emergent.aquarium.mode';
let remembered = null; try { remembered = localStorage.getItem(MODE); } catch { /* ignore */ }
if (params0.has('canvas') || (remembered === 'canvas' && !params0.has('gl'))) {
  await startCanvasMode(params0.has('canvas') ? '?canvas' : 'remembered: the GPU path failed here before; add ?gl=1 to try it again');
} else {
  /** @type {any} */ let app = null;
  const bail = (/** @type {any} */ e) => {
    const msg = String(e?.message ?? e?.reason?.message ?? e?.reason ?? e);
    if (/link failed|\[gl\]|\[renderer\]|WebGL|shader/i.test(msg)) { try { app?.stop(); } catch { /* ignore */ } startCanvasMode('the GPU path failed: ' + msg.slice(0, 120)); }
  };
  addEventListener('error', bail); addEventListener('unhandledrejection', bail);
  try {
    app = await createApp({ canvas: /** @type {HTMLCanvasElement} */ (document.getElementById('view')), width: W, height: H,
      seed: B.seed, rendererOptions: { depth: B.stack.depth, quality: params0.get('q') && params0.get('q') !== 'auto' ? params0.get('q') : 'med' }, scenes: { main: scene }, initial: 'main' });
    // a GPU reset (driver timeout, sleep/wake) loses the context; if the engine cannot rebuild it, switch to software
    /** @type {HTMLCanvasElement} */ (document.getElementById('view')).addEventListener('webglcontextrestored', () => setTimeout(() => { if (!app?.renderer) startCanvasMode('GPU context lost'); }, 800));
    if (params0.get('q') !== 'low' && app.renderer?.setAutoQuality) app.renderer.setAutoQuality(true);
    app.start();
  } catch (e) { bail(e); if (!canvasMode) throw e; }
}
