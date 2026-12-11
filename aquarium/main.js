// @ts-check
// A 30-gallon aquarium that lives in a browser tab. plan.json is the still life (water, rocks, driftwood, gravel,
// painted through the engine's surface primitives); tank.js is everything alive in it (fish, plants, bubbles, food).
//   click   drop fish food          ?seed=N  a different tank          ?hour=H  force the time of day (0-24)
import plan from './plan.json' with { type: 'json' };
import { createApp, setFrame, withUrlEnv, bakeScene, blockoutScene, buildPalette, registerPalette, STEP,
  shapeOf, formOf, materialOf, paintSurface } from './engine/pixelcore.js';
import { createTank, RAMP_LIST } from './tank.js';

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
      try { tank.load(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { /* a first visit, or storage is off */ }
      const save = () => { try { localStorage.setItem(KEY, JSON.stringify(tank.save())); } catch { /* ignore */ } };
      setInterval(save, 10000);
      addEventListener('pagehide', save); addEventListener('visibilitychange', () => { if (document.hidden) save(); });
      const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('view'));
      canvas.addEventListener('pointerdown', (e) => {
        // the frame is drawn at the largest whole-number scale that fits, centred
        const r = canvas.getBoundingClientRect(), k = Math.max(1, Math.floor(Math.min(canvas.width / W, canvas.height / H)));
        const dpr = canvas.width / r.width, px = (e.clientX - r.left) * dpr, py = (e.clientY - r.top) * dpr;
        const ox = (canvas.width - W * k) / 2, oy = (canvas.height - H * k) / 2;
        tank.feed((px - ox) / k, (py - oy) / k);
      });
    },
    update() {
      tank.step(STEP);
      if ((tank.tick & 31) === 0) { const k = daylightAt(Date.now()); tank.setDaylight(k); applyDaylight(k); }   // twice a second is plenty
    },
    /** @param {number} t */
    time(t) { tank = createTank(SEED); for (let i = 0, n = Math.round(t / STEP); i < n; i++) tank.step(STEP); },
    /** @param {any} r */
    render(r) { tank.draw(r.batch); },
    inspect: () => ({ warnings: B.warnings, ...tank.inspect() }),
    boxes: () => tank.boxes(),
  };
};

const app = await createApp({ canvas: /** @type {HTMLCanvasElement} */ (document.getElementById('view')), width: W, height: H,
  seed: B.seed, rendererOptions: { depth: B.stack.depth, quality: params0.get('q') && params0.get('q') !== 'auto' ? params0.get('q') : 'med' }, scenes: { main: scene }, initial: 'main' });
// a GPU reset (driver timeout, sleep/wake) loses the context; if the engine cannot rebuild it, start over from the autosave
{
  const c = /** @type {HTMLCanvasElement} */ (document.getElementById('view'));
  c.addEventListener('webglcontextrestored', () => {
    const n = Number(sessionStorage.getItem('aq.reloads') || 0);
    if (n < 3) { sessionStorage.setItem('aq.reloads', String(n + 1)); setTimeout(() => location.reload(), 1200); }
  });
  setTimeout(() => sessionStorage.removeItem('aq.reloads'), 60000);   // a minute of calm forgives earlier resets
}
if (params0.get('q') !== 'low' && app.renderer?.setAutoQuality) app.renderer.setAutoQuality(true);
app.start();
