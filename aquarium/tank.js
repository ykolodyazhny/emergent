// @ts-check
// tank.js: the living part of the aquarium. Everything here is simulated in TANK SPACE (a 30-gallon tank,
// 36 x 12 x 16 in, one px = 1/13.3 in at the front glass) and projected with a perspective camera, then drawn
// through the engine's Batch so the engine lights, hazes and depth-sorts it like the baked scene.
//
//   X right, Y down, Z away from the camera (0 = front glass, DEPTH = back wall)
//
//   fish     a body frame built from the smoothed heading (yaw, pitch, bank), a spine that carries a travelling
//            tail wave, cross-section ellipses along it, decals (stripes, bars, spots) on the camera-side flank,
//            fins as triangles that flutter. Tetras school (boids), angelfish drift, corydoras forage the gravel.
//   plants   buoyant verlet chains (engine createChain) rooted in the gravel, pushed by one slow current
//            and by every fish that swims through them.
//   extras   an air stone's bubbles, drifting motes, fish food you drop with a click.
//
// Deterministic: one seeded rng. Fixed tick.
import { makeRng, makeStyle, zToByte, createChain, chainReset, chainSetRestDir, chainVerletStep, rampFrom } from './engine/pixelcore.js';

export const W = 480, H = 216;
const CX = W / 2, VY = 0.4 * H, DEPTH = 160, PK = (1 / 0.62 - 1) / DEPTH;
const Y_TOP = 0.06 * H, Y_FLOOR = 0.985 * H;
const TAU = Math.PI * 2;
const clamp = (/** @type {number} */ v, /** @type {number} */ a, /** @type {number} */ b) => (v < a ? a : v > b ? b : v);

// ---- palettes: albedo ramps, dark to light. The engine builds each one's lit steps (buildPalette) ----------
export const R = {
  tetraBody: rampFrom([0x14283c, 0x35566f, 0x86a4b8, 0xdce8f0], 6),
  neon: rampFrom([0x0b3f8a, 0x2a9bff, 0x7aeaff, 0xe6ffff], 5),
  red: rampFrom([0x4a0c12, 0xa81f2b, 0xea4a4a, 0xffa890], 5),
  finClear: rampFrom([0x38505e, 0x8aa8b8, 0xd4e6ee], 4),
  angelBody: rampFrom([0x202a36, 0x65727f, 0xbac6cc, 0xf6faf8], 6),
  angelBar: rampFrom([0x06080c, 0x181c24, 0x343c48], 4),
  angelFin: rampFrom([0x2c3a48, 0x7c909c, 0xc4d4da, 0xeaf4f4], 5),
  angelGold: rampFrom([0x7a4a10, 0xc88a22, 0xf4d060], 4),
  coryBody: rampFrom([0x2a2216, 0x6c5a38, 0xb89c68, 0xeed8a4], 6),
  coryDark: rampFrom([0x14100a, 0x3a2e1c, 0x5c4a2c], 4),
  eye: rampFrom([0x05070a, 0x1a2230, 0xf4f8fa], 3),
  vallis: rampFrom([0x0c3a1e, 0x1f7c3c, 0x5ec45c, 0xbaf28c], 6),
  sword: rampFrom([0x0a2c1a, 0x1b5e2e, 0x3f9344, 0x92d266], 6),
  stem: rampFrom([0x1a4a20, 0x5aac38, 0xaae250, 0xeaff9c], 5),
  bubble: rampFrom([0x6fb0d0, 0xd2f2ff, 0xffffff], 3),
  mote: rampFrom([0x7aa8b4, 0xd0e6ec], 2),
  food: rampFrom([0x6a2a10, 0xc8641c, 0xf4b048], 4),
  surf: rampFrom([0x2f8aa6, 0x7fd0e0, 0xc6f2f6, 0xf2ffff], 5),
  caustic: rampFrom([0x8fb3a4, 0xd8ecd0, 0xfffbe0], 4),
};
export const RAMP_LIST = Object.values(R);

// ---- projection ---------------------------------------------------------------------------------------------
const P3 = new Float64Array(3);
/** tank point -> screen px (P3[0], P3[1]) and the perspective scale (P3[2]) */
function proj(/** @type {number} */ X, /** @type {number} */ Y, /** @type {number} */ Z) {
  const s = 1 / (1 + PK * Z);
  P3[0] = CX + (X - CX) * s; P3[1] = VY + (Y - VY) * s; P3[2] = s;
}
/** engine depth for a tank depth: front glass .31 ... back .61 (the baked planes lie behind, from .676) */
const zEng = (/** @type {number} */ Z) => 0.31 + 0.3 * clamp(Z / DEPTH, 0, 1);
const zb = (/** @type {number} */ Z, bias = 0) => clamp(zToByte(zEng(Z)) + bias, 1, 250);

/** the shared lit style: the engine shades every primitive as a round form and light reaches it */
const S_ROUND = makeStyle({ z: 0.4, shade: 'round', occ: 0, emis: 0, emisGI: null, outline: null });
const S_FLAT = makeStyle({ z: 0.4, shade: 'flat', occ: 0, emis: 0, emisGI: null, outline: null });
const S_GLOW = makeStyle({ z: 0.4, shade: 'round', occ: 0, emis: 70, emisGI: 0, outline: null });

// ---- species -------------------------------------------------------------------------------------------------
/** @typedef {{ name: string, L: number, hh: number, ww: number, n: number, cruise: number, burst: number, beat: number, amp: number, school: boolean, floor: boolean }} Species */
/** @type {Record<string, Species>} */
const SP = {
  tetra: { name: 'tetra', L: 26, hh: 4.8, ww: 0.62, n: 9, cruise: 38, burst: 96, beat: 3.2, amp: 0.16, school: true, floor: false },
  angel: { name: 'angel', L: 34, hh: 11.5, ww: 0.2, n: 13, cruise: 17, burst: 50, beat: 1.5, amp: 0.1, school: false, floor: false },
  cory: { name: 'cory', L: 19, hh: 3.9, ww: 0.9, n: 8, cruise: 13, burst: 66, beat: 4.2, amp: 0.14, school: false, floor: true },
};

/** body half-height along the spine, 0 nose .. 1 tail: a rounded head, a belly, then the tail stalk */
function profile(/** @type {Species} */ sp, /** @type {number} */ u) {
  const v = Math.pow(u, 0.7);
  let h = Math.pow(Math.sin(Math.PI * Math.min(1, v * 0.93 + 0.02)), 0.75);
  if (sp.name === 'angel') h = Math.pow(Math.sin(Math.PI * clamp(u * 0.92 + 0.04, 0, 1)), 0.62) * (u > 0.82 ? 1 - (u - 0.82) * 3.6 : 1);
  if (sp.name === 'tetra') h *= u > 0.7 ? 0.62 + 0.38 * ((1 - u) / 0.3) : 1;
  if (sp.name === 'cory') h = Math.pow(Math.sin(Math.PI * clamp(u * 0.95 + 0.02, 0, 1)), 0.8) * (u > 0.7 ? 0.5 + 0.5 * ((1 - u) / 0.3) : 1);
  return Math.max(0.1, h);
}

/** @typedef {{ sp: Species, i: number, x: number, y: number, z: number, vx: number, vy: number, vz: number,
 *   fx: number, fy: number, fz: number, roll: number, ph: number, hunger: number, tx: number, ty: number, tz: number, wait: number,
 *   mode: number, modeT: number, flare: number, seed: number, turn: number, beatK: number }} Fish */

/** @param {number} seed */
export function createTank(seed) {
  let rng = makeRng(seed);
  let tick = 0, t = 0;
  /** @type {Fish[]} */ const fish = [];
  /** @type {{ x: number, y: number, z: number, vy: number, ph: number, age: number, eaten: boolean, rest: number }[]} */ const food = [];
  /** @type {{ x: number, y: number, z: number, r: number, ph: number, v: number }[]} */ const bubbles = [];
  const motes = Array.from({ length: 26 }, () => ({ x: rng() * W, y: Y_TOP + rng() * (Y_FLOOR - Y_TOP), z: rng() * DEPTH, ph: rng() * TAU, v: 0.5 + rng() }));
  const AIR = { x: W * 0.9, z: 105 };
  let bubbleClock = 0, daylight = 1;

  function addFish(/** @type {Species} */ sp, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) {
    const a = rng() * TAU;
    fish.push({ sp, i: fish.length, x, y, z, vx: Math.cos(a) * sp.cruise, vy: 0, vz: Math.sin(a) * sp.cruise * 0.5, fx: Math.cos(a), fy: 0, fz: Math.sin(a) * 0.5, roll: 0,
      ph: rng() * TAU, hunger: rng() * 0.5, tx: x, ty: y, tz: z, wait: 0, mode: 0, modeT: sp.floor ? 30 + rng() * 70 : 2 + rng() * 6, flare: 0, seed: rng() * 1000, turn: 0, beatK: 1 });
  }
  const cx = W * 0.5;
  for (let i = 0; i < 9; i++) addFish(SP.tetra, cx - 60 + rng() * 120, 60 + rng() * 60, 40 + rng() * 60);
  addFish(SP.angel, 150, 85, 70); addFish(SP.angel, 330, 105, 95);
  for (let i = 0; i < 3; i++) addFish(SP.cory, 90 + i * 130 + rng() * 40, Y_FLOOR - 4, 22 + rng() * 40);

  // ---- plants: verlet chains rooted on the gravel ------------------------------------------------------------
  /** @typedef {{ c: ReturnType<typeof createChain>, x: number, z: number, y: number, n: number, w0: number, w1: number, kind: number, tone: number, lean: number, len: number, phase: number }} Leaf */
  /** @type {Leaf[]} */ const leaves = [];
  /** @param {number} kind 0 ribbon, 1 sword leaf, 2 stem */
  function addLeaf(kind, x, z, len, w0, w1, tone, lean) {
    const n = kind === 2 ? 9 : 8;
    const c = createChain(n, len / (n - 1), { gravity: -150, drag: kind === 2 ? 5 : 3.6, wind: 2.2, iterations: 3, maxStretch: 1.03, pose: kind === 1 ? 11 : 6.5, poseTip: kind === 2 ? 0.45 : 0.2 });
    const y = Y_FLOOR - 1;
    chainReset(c, x, y, lean, -1); chainSetRestDir(c, lean, -1);
    leaves.push({ c, x, z, y, n, w0, w1, kind, tone, lean, len, phase: rng() * TAU });
  }
  for (const [x0, z0, cnt] of [[36, 150, 10], [452, 140, 11], [250, 152, 6]]) {   // vallisneria stands: long ribbons
    for (let i = 0; i < cnt; i++) addLeaf(0, x0 + (rng() - 0.5) * 36, z0 + (rng() - 0.5) * 14, 90 + rng() * 55, 2.7, 0.6, rng(), (rng() - 0.5) * 0.5);
  }
  for (const [x0, z0] of [[112, 78], [388, 70]]) {                                   // amazon swords: broad leaves
    for (let i = 0; i < 8; i++) addLeaf(1, x0 + (rng() - 0.5) * 22, z0 + (rng() - 0.5) * 10, 48 + rng() * 26, 6.2, 1.2, rng(), (i - 3.5) * 0.28 + (rng() - 0.5) * 0.2);
  }
  for (let i = 0; i < 6; i++) addLeaf(2, 405 + i * 7 + rng() * 6, 24 + rng() * 14, 52 + rng() * 32, 1.5, 0.8, rng(), (rng() - 0.5) * 0.4);   // bushy stems, front right

  // the one slow current: it breathes, it never stops
  function current(/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z, /** @type {Float32Array} */ out) {
    const a = Math.sin(t * 0.55 + x * 0.011 + z * 0.02) * 5.5 + Math.sin(t * 1.35 + y * 0.03 + x * 0.02) * 2.5;
    out[0] = a + 1.6; out[1] = Math.sin(t * 0.8 + x * 0.02) * 1.3;
    // the air stone lifts the water above it
    const dx = x - AIR.x, dz = z - AIR.z;
    if (Math.abs(dx) < 26 && Math.abs(dz) < 40) { out[0] += dx * 0.7; out[1] -= 6; }
    // a fish pushes the water aside: stronger when it is fast and close
    for (let k = 0; k < fish.length; k++) {
      const f = fish[k]; if (Math.abs(f.z - z) > 28) continue;
      const ddx = x - f.x, ddy = y - f.y, d2 = ddx * ddx + ddy * ddy, R2 = 22 * 22;
      if (d2 < R2) { const k2 = (1 - d2 / R2) * 0.6; out[0] += f.vx * k2 * 0.9 + ddx * k2 * 2; out[1] += f.vy * k2 * 0.4; }
    }
  }
  const WIND = new Float32Array(2);
  const windFn = (/** @type {number} */ x, /** @type {number} */ y, /** @type {Float32Array} */ out) => { current(x, y, curZ, out); };
  let curZ = 0;

  // ---- steering ------------------------------------------------------------------------------------------------
  const MARGIN = 14;
  /** soft walls: push back toward the water volume */
  function walls(/** @type {Fish} */ f, /** @type {number[]} */ a) {
    const yLo = Y_TOP + 8, yHi = f.sp.floor ? Y_FLOOR : Y_FLOOR - 16;
    const k = 140;
    if (f.x < MARGIN + 6) a[0] += (MARGIN + 6 - f.x) * k / 14; else if (f.x > W - MARGIN - 6) a[0] -= (f.x - (W - MARGIN - 6)) * k / 14;
    if (f.y < yLo + 10) a[1] += (yLo + 10 - f.y) * k / 14; else if (f.y > yHi - 10) a[1] -= (f.y - (yHi - 10)) * k / 14;
    if (f.z < 8) a[2] += (8 - f.z) * k / 8; else if (f.z > DEPTH - 12) a[2] -= (f.z - (DEPTH - 12)) * k / 12;
  }

  /** the school's slow goal point */
  const goal = { x: W * 0.5, y: 80, z: 70, t: 0 };

  /** @param {number} dt */
  function stepFish(dt) {
    goal.t -= dt;
    if (goal.t <= 0) { goal.t = 7 + rng() * 9; goal.x = 50 + rng() * (W - 100); goal.y = 40 + rng() * 100; goal.z = 25 + rng() * 105; }
    // nearest food for each fish (cheap: <= 12 flakes)
    const A = [0, 0, 0];
    for (let i = 0; i < fish.length; i++) {
      const f = fish[i], sp = f.sp;
      A[0] = 0; A[1] = 0; A[2] = 0;
      f.hunger = Math.min(1, f.hunger + dt / 160);
      f.modeT -= dt;
      let maxSp = sp.cruise * (0.4 + 0.8 * daylight), want = sp.cruise * (0.45 + 0.55 * daylight);

      // 1. food: a hungry fish goes for the nearest flake it can see
      let bf = -1, bd = 1e9;
      if (f.hunger > 0.28 && !sp.floor || sp.floor && f.hunger > 0.5) {
        for (let k = 0; k < food.length; k++) {
          const q = food[k]; if (q.eaten) continue;
          const dx = q.x - f.x, dy = q.y - f.y, dz = q.z - f.z, d = dx * dx + dy * dy + dz * dz;
          if (d < bd && d < 170 * 170) { bd = d; bf = k; }
        }
      }
      if (bf >= 0) {
        const q = food[bf], dx = q.x - f.x, dy = q.y - f.y, dz = q.z - f.z, d = Math.sqrt(bd) || 1;
        a(A, dx / d, dy / d, dz / d, 220);
        want = sp.burst * 0.8; maxSp = sp.burst;
        if (d < 5) { q.eaten = true; f.hunger = Math.max(0, f.hunger - 0.45); f.flare = 1; }
      } else if (sp.school) {
        // 2. boids: separation, alignment, cohesion, the goal
        let cxs = 0, cys = 0, czs = 0, avx = 0, avy = 0, avz = 0, nn = 0;
        for (let j = 0; j < fish.length; j++) {
          if (j === i) continue; const g = fish[j];
          const dx = g.x - f.x, dy = g.y - f.y, dz = g.z - f.z, d2 = dx * dx + dy * dy + dz * dz;
          if (g.sp === sp) {
            if (d2 < 95 * 95) { cxs += g.x; cys += g.y; czs += g.z; avx += g.vx; avy += g.vy; avz += g.vz; nn++; }
            if (d2 < 24 * 24) { const d = Math.sqrt(d2) || 1; a(A, -dx / d, -dy / d, -dz / d, 300 * (1 - d / 24)); }
          } else if (d2 < 36 * 36) { const d = Math.sqrt(d2) || 1; a(A, -dx / d, -dy / d, -dz / d, 150 * (1 - d / 36)); }   // give the big fish room
        }
        if (nn) {
          cxs /= nn; cys /= nn; czs /= nn;
          a(A, cxs - f.x, cys - f.y, czs - f.z, 0.55);
          A[0] += (avx / nn - f.vx) * 1.5; A[1] += (avy / nn - f.vy) * 1.5; A[2] += (avz / nn - f.vz) * 1.5;
        }
        a(A, goal.x - f.x, goal.y - f.y, goal.z - f.z, 0.42);
        // a private wander so no two swim alike
        A[0] += Math.sin(t * 0.9 + f.seed) * 12; A[1] += Math.sin(t * 0.7 + f.seed * 2) * 9; A[2] += Math.cos(t * 0.8 + f.seed * 3) * 12;
        if (f.modeT < 0) { f.modeT = 3 + rng() * 5; want = sp.cruise * (0.6 + rng() * 0.9); f.beatK = want / sp.cruise; }
        want = sp.cruise * f.beatK;
      } else if (sp.floor) {
        // 3. corydoras: nose down, snuffle along the gravel, sometimes dash to the surface for a gulp of air
        if (f.mode === 0) {                         // forage
          if (f.wait > 0) { f.wait -= dt; want = 0; } else if (Math.hypot(f.tx - f.x, f.tz - f.z) < 8) { f.wait = 1 + rng() * 3; f.tx = 30 + rng() * (W - 60); f.tz = 12 + rng() * 80; }
          a(A, f.tx - f.x, 0, f.tz - f.z, 0.9);
          A[1] += (Y_FLOOR - sp.hh * 0.6 - f.y) * 30;
          want = sp.cruise;
          if (f.modeT < 0) { f.modeT = 40 + rng() * 90; f.mode = 1; }
        } else if (f.mode === 1) {                  // dash up
          A[1] -= 160; a(A, 0, 0, 0, 0); want = sp.burst * 0.7; maxSp = sp.burst;
          if (f.y < Y_TOP + 18) { f.mode = 2; f.modeT = 1.6; }
        } else {                                    // dive back
          A[1] += 130; want = sp.burst * 0.5; maxSp = sp.burst;
          if (f.y > Y_FLOOR - 14) { f.mode = 0; f.modeT = 30 + rng() * 60; f.wait = 0.5; }
        }
        // each cory shuffles apart from the others
        for (let j = 0; j < fish.length; j++) if (j !== i && fish[j].sp === sp) { const g = fish[j], dx = f.x - g.x, dz = f.z - g.z, d = Math.hypot(dx, dz) || 1; if (d < 26) a(A, dx / d, 0, dz / d, 80); }
      } else {
        // 4. angelfish: a slow patrol through the middle water, an unhurried turn every few seconds
        if (f.modeT < 0 || Math.hypot(f.tx - f.x, f.ty - f.y, (f.tz - f.z) * 1.5) < 14) { f.modeT = 6 + rng() * 9; f.tx = 50 + rng() * (W - 100); f.ty = 45 + rng() * 95; f.tz = 20 + rng() * 110; }
        a(A, f.tx - f.x, f.ty - f.y, f.tz - f.z, 0.8);
        for (let j = 0; j < fish.length; j++) if (j !== i && fish[j].sp !== SP.tetra) { const g = fish[j], dx = f.x - g.x, dy = f.y - g.y, dz = f.z - g.z, d = Math.hypot(dx, dy, dz) || 1; if (d < 60) a(A, dx / d, dy / d, dz / d, 40); }
        want = sp.cruise * (0.7 + 0.5 * Math.sin(t * 0.3 + f.seed));
      }
      walls(f, A);
      // the water that carries everything also carries a fish, a little
      curZ = f.z; current(f.x, f.y, f.z, WIND);
      A[0] += WIND[0] * 0.5;
      // integrate: accelerate, hold a speed, damp
      f.vx += A[0] * dt; f.vy += A[1] * dt; f.vz += A[2] * dt;
      let sp3 = Math.hypot(f.vx, f.vy * 1.4, f.vz);
      const tgt = clamp(want * (0.4 + 0.6 * daylight), 0, maxSp);
      if (sp3 > 1e-3) {
        const k = 1 - Math.exp(-(sp3 > tgt ? 2.4 : 1.1) * dt), nsp = sp3 + (tgt - sp3) * k;   // drag back to the cruise speed
        const m = nsp / sp3; f.vx *= m; f.vy *= m; f.vz *= m; sp3 = nsp;
      }
      f.vy *= sp.school || sp.floor ? 0.992 : 0.985;
      f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
      f.x = clamp(f.x, 6, W - 6); f.y = clamp(f.y, Y_TOP + 3, Y_FLOOR - 2); f.z = clamp(f.z, 3, DEPTH - 4);
      // the heading follows the velocity with a body's reluctance; a standing fish keeps its heading
      if (sp3 > 3) {
        const l = Math.hypot(f.vx, f.vy * 0.9, f.vz) || 1, tx = f.vx / l, ty = (f.vy * 0.9) / l, tz = f.vz / l;
        const turnK = 1 - Math.exp(-(sp.floor ? 4 : sp.school ? 5.5 : 2.6) * dt);
        const ox = f.fx, oz = f.fz;
        f.fx += (tx - f.fx) * turnK; f.fy += (clamp(ty, -0.55, 0.55) - f.fy) * turnK; f.fz += (tz - f.fz) * turnK;
        const h = Math.hypot(f.fx, f.fy, f.fz) || 1; f.fx /= h; f.fy /= h; f.fz /= h;
        const dyaw = Math.atan2(f.fz, f.fx) - Math.atan2(oz, ox);
        const dw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw)) / dt;
        f.turn += (dw - f.turn) * 0.12;
      }
      // bank into a turn, level out after
      f.roll += (clamp(-f.turn * 0.3, -0.5, 0.5) - f.roll) * (1 - Math.exp(-4 * dt));
      // the tail beats with the speed (Strouhal-ish); a gliding fish barely flicks
      f.ph += TAU * (sp.beat * (0.35 + sp3 / sp.cruise * 0.75) + f.flare * 3) * dt;
      f.flare = Math.max(0, f.flare - dt * 2);
    }
    // food sinks, drifts, is eaten or fades
    for (let k = food.length - 1; k >= 0; k--) {
      const q = food[k]; q.age += dt;
      if (q.y < Y_FLOOR - 2) { q.y += q.vy * dt; q.x += Math.sin(q.age * 1.6 + q.ph) * 6 * dt; q.vy = Math.max(7, q.vy * 0.998); } else q.rest += dt;
      if (q.eaten || q.rest > 26) food.splice(k, 1);
    }
  }
  /** add a scaled direction into the acceleration vector */
  function a(/** @type {number[]} */ A, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z, /** @type {number} */ k) { A[0] += x * k; A[1] += y * k; A[2] += z * k; }

  function stepPlants(/** @type {number} */ dt) {
    for (let i = 0; i < leaves.length; i++) {
      const L = leaves[i], c = L.c;
      curZ = L.z;
      c.ax = L.x; c.ay = L.y; c.dt = dt;
      chainVerletStep(c, windFn);
    }
  }

  function stepAmbient(/** @type {number} */ dt) {
    bubbleClock -= dt;
    if (bubbleClock <= 0) { bubbleClock = 0.12 + rng() * 0.5; bubbles.push({ x: AIR.x + (rng() - 0.5) * 6, y: Y_FLOOR - 2, z: AIR.z + (rng() - 0.5) * 6, r: 0.7 + rng() * rng() * 1.8, ph: rng() * TAU, v: 0 }); }
    for (let k = bubbles.length - 1; k >= 0; k--) {
      const q = bubbles[k]; q.v = 18 + q.r * 16;
      q.y -= q.v * dt; q.x += Math.sin(q.y * 0.12 + q.ph) * 7 * dt;
      if (q.y < Y_TOP + 1) bubbles.splice(k, 1);
    }
    for (const m of motes) {
      m.ph += dt * 0.4 * m.v; m.x += Math.sin(m.ph * 1.3 + m.z) * 2.2 * dt + 1.2 * dt; m.y += Math.cos(m.ph) * 1.6 * dt - 0.3 * dt;
      if (m.x > W + 4) m.x = -4; if (m.y < Y_TOP) m.y = Y_FLOOR - 4; if (m.y > Y_FLOOR) m.y = Y_TOP + 4;
    }
  }

  // ---- drawing -------------------------------------------------------------------------------------------------
  const O = new Float64Array(3), Q = new Float64Array(3);
  const PX = new Float32Array(32), PY = new Float32Array(32), PW = new Float32Array(32);
  const SX = new Float64Array(24), SY = new Float64Array(24), SS = new Float64Array(24), SZ = new Float64Array(24);   // the spine, projected
  const col = (/** @type {number[]} */ ramp, /** @type {number} */ i) => ramp[clamp(i, 0, ramp.length - 1) | 0];

  /** @param {any} b batch @param {Fish} f */
  function drawFish(b, f) {
    const sp = f.sp, N = sp.n, Ls = sp.L;
    // body frame: forward, lateral (the flank's normal), up
    let fx = f.fx, fy = f.fy, fz = f.fz;
    let lx = -fz, ly = 0, lz = fx; const ll = Math.hypot(lx, lz) || 1; lx /= ll; lz /= ll;
    let ux = fy * lz - fz * ly, uy = fz * lx - fx * lz, uz = fx * ly - fy * lx;
    const cr = Math.cos(f.roll), sr = Math.sin(f.roll);                                  // bank
    const nlx = lx * cr + ux * sr, nly = ly * cr + uy * sr, nlz = lz * cr + uz * sr;
    const nux = ux * cr - lx * sr, nuy = uy * cr - ly * sr, nuz = uz * cr - lz * sr;
    lx = nlx; ly = nly; lz = nlz; ux = nux; uy = nuy; uz = nuz;
    const ph = f.ph, amp = sp.amp * Ls * (0.6 + 0.4 * Math.min(1.5, Math.hypot(f.vx, f.vy, f.vz) / sp.cruise));
    const hunch = sp.floor ? 0 : 0;
    // spine: nose to tail, with the tail wave growing toward the tail and travelling toward it
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1), xb = Ls * (0.5 - u), env = 0.08 + 0.92 * u * u, zl = amp * env * Math.sin(ph - 4.6 * u) + hunch;
      const X = f.x + fx * xb + lx * zl, Y = f.y + fy * xb + ly * zl, Z = f.z + fz * xb + lz * zl;
      proj(X, Y, Z); SX[i] = P3[0]; SY[i] = P3[1]; SS[i] = P3[2]; SZ[i] = Z;
    }
    const near = lz > 0 ? -1 : 1;                 // which flank (sign of lateral) faces the camera: lateral toward -Z is toward the viewer
    const flankOpen = Math.abs(lz) < 0.3;         // head-on or tail-on: both flanks show at the edges
    const sc = SS[(N / 2) | 0];
    const bodyRamp = sp.name === 'tetra' ? R.tetraBody : sp.name === 'angel' ? R.angelBody : R.coryBody;
    // 1. cross-section ellipses nose -> tail
    b.style(S_ROUND);
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1), s = SS[i], seg = (Ls / (N - 1)) * 0.85;
      const ry = Math.max(1, sp.hh * profile(sp, u) * s), rz = Math.max(0.8, ry * sp.ww * 1.5 * (sp.name === 'angel' ? 0.7 : 1));
      // screen direction of the spine here, for the ellipse's rotation
      const j0 = Math.max(0, i - 1), j1 = Math.min(N - 1, i + 1);
      const dx = SX[j0] - SX[j1], dy = SY[j0] - SY[j1], dl = Math.hypot(dx, dy);
      const rot = dl > 0.8 ? Math.atan2(dy, dx) : 0;
      const along = dl > 0.8 ? Math.min(1, dl / (2 * seg * s)) : 0;
      const rx = Math.max(1, seg * s * along + rz * Math.abs(lx) * 1.0 + 0.3), ryy = Math.max(1, ry * (Math.abs(uy) * 0.9 + 0.1) + rz * Math.abs(ly));
      let rampc = bodyRamp, tone = 2;
      if (sp.name === 'angel') { const d = Math.min(Math.abs(u - 0.2), Math.abs(u - 0.5), Math.abs(u - 0.78)); if (d < 0.05) { rampc = R.angelBar; tone = 1; } }
      if (sp.name === 'cory') tone = (Math.sin(u * 17 + f.seed) > 0.7 || u > 0.66 && u < 0.78) ? 1 : 2;
      if (sp.name === 'tetra') tone = 3;
      b.styleZ(S_ROUND, zb(SZ[i], 1));
      b.ellipse(SX[i], SY[i] + (sp.name === 'cory' ? -ry * 0.18 : 0), rx, ryy, rot, col(rampc, tone));
    }
    // 2. decals on the camera-side flank(s)
    for (let side = -1; side <= 1; side += 2) {
      if (!(flankOpen || side === near)) continue;
      const bias = flankOpen ? 1 : -1;
      if (sp.name === 'tetra') {
        decal(b, f, SX, SY, SS, SZ, side, lx, ly, lz, ux, uy, uz, 0.13, 0.86, 0.22, 0.95, 1.5, col(R.neon, 2), bias, true);       // the neon stripe
        decal(b, f, SX, SY, SS, SZ, side, lx, ly, lz, ux, uy, uz, 0.5, 0.82, -0.4, 0.9, 2.6, col(R.red, 2), bias, false);          // the red belly of the rear half
        decal(b, f, SX, SY, SS, SZ, side, lx, ly, lz, ux, uy, uz, 0.1, 0.9, 0.78, 0.55, 1.3, col(R.tetraBody, 0), bias, false);   // a dark back, so the silhouette holds against the water
      } else if (sp.name === 'cory') {
        decal(b, f, SX, SY, SS, SZ, side, lx, ly, lz, ux, uy, uz, 0.2, 0.7, -0.55, 0.8, 2, col(R.coryBody, 3), bias, false);      // pale belly line
      } else if (sp.name === 'angel') {
        decal(b, f, SX, SY, SS, SZ, side, lx, ly, lz, ux, uy, uz, 0.05, 0.22, 0.45, 0.8, 2, col(R.angelGold, 2), bias, false);    // a touch of gold on the head
      }
    }
    // 3. eyes
    b.style(S_FLAT);
    for (let side = -1; side <= 1; side += 2) {
      if (!(flankOpen || side === near)) continue;
      const u = sp.name === 'cory' ? 0.1 : 0.09, i = Math.round(u * (N - 1)), s = SS[i];
      const ex = SX[i] + lx * side * (sp.hh * sp.ww * 1.2 * s) * 0.9 + ux * sp.hh * 0.28 * s, ey = SY[i] + ly * side * 0 + uy * sp.hh * 0.28 * s;
      const er = Math.max(1, sp.name === 'angel' ? 1.7 * s : 1.3 * s);
      b.styleZ(S_FLAT, zb(SZ[i], -3));
      b.circle(ex, ey, er + (er > 1.4 ? 0.6 : 0.3), col(R.angelBody, 3));
      b.styleZ(S_FLAT, zb(SZ[i], -4));
      b.circle(ex + (near > 0 ? 0 : 0), ey, Math.max(0.7, er - 0.3), col(R.eye, 0));
    }
    // 4. fins
    fins(b, f, near, flankOpen, lx, ly, lz, ux, uy, uz);
  }

  /** a painted line along the flank: points on the body surface at lateral side*w, up*yo */
  function decal(b, f, SX, SY, SS, SZ, side, lx, ly, lz, ux, uy, uz, u0, u1, yo, wk, width, color, bias, glow) {
    const sp = f.sp, N = sp.n; let n = 0;
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1); if (u < u0 - 0.05 || u > u1 + 0.05) continue;
      const h = sp.hh * profile(sp, u) * SS[i], w = h * sp.ww * 1.5 * wk * (sp.name === 'angel' ? 0.7 : 1);
      PX[n] = SX[i] + lx * side * w + ux * yo * h; PY[n] = SY[i] + ly * side * w + uy * yo * h; PW[n] = Math.max(1, width * SS[i]); n++;
    }
    if (n < 2) return;
    const m = (SZ[(N / 2) | 0]);
    b.style(glow ? S_GLOW : S_ROUND);
    b.styleZ(glow ? S_GLOW : S_ROUND, zb(m, bias < 0 ? -2 : 3));
    b.polyline(PX, PY, n, PW, color);
  }

  const T0 = new Float64Array(3), T1 = new Float64Array(3), T2 = new Float64Array(3);
  /** a fin point in body terms: u along the spine (can pass 1 for the tail), yo up, zo across (px, rest) */
  function bp(/** @type {Float64Array} */ o, /** @type {Fish} */ f, /** @type {number} */ u, /** @type {number} */ yo, /** @type {number} */ zo, lx, ly, lz, ux, uy, uz) {
    const sp = f.sp, Ls = sp.L, amp = sp.amp * Ls * (0.6 + 0.4 * Math.min(1.5, Math.hypot(f.vx, f.vy, f.vz) / sp.cruise));
    const xb = Ls * (0.5 - u), env = 0.08 + 0.92 * u * u, zl = amp * env * Math.sin(f.ph - 4.6 * u) + zo;
    const X = f.x + f.fx * xb + lx * zl + ux * yo, Y = f.y + f.fy * xb + ly * zl + uy * yo, Z = f.z + f.fz * xb + lz * zl + uz * yo;
    proj(X, Y, Z); o[0] = P3[0]; o[1] = P3[1]; o[2] = Z;
  }
  function tri(b, a1, a2, a3, color, bias = 0) {
    b.styleZ(S_ROUND, zb((a1[2] + a2[2] + a3[2]) / 3, bias));
    b.tri(a1[0], a1[1], a2[0], a2[1], a3[0], a3[1], color);
  }
  const U1 = new Float64Array(3), U2 = new Float64Array(3), U3 = new Float64Array(3), U4 = new Float64Array(3);
  function fins(b, f, near, open, lx, ly, lz, ux, uy, uz) {
    const sp = f.sp, Ls = sp.L, hh = sp.hh, fl = Math.sin(f.ph * 0.5);
    b.style(S_ROUND);
    if (sp.name === 'tetra') {
      const ramp = R.finClear;
      // caudal: a forked tail, its lobes swept by the same wave
      bp(T0, f, 1.0, 0, 0, lx, ly, lz, ux, uy, uz);
      bp(U1, f, 1.2, hh * 0.9, 0, lx, ly, lz, ux, uy, uz); bp(U2, f, 1.2, -hh * 0.9, 0, lx, ly, lz, ux, uy, uz); bp(U3, f, 1.12, 0, 0, lx, ly, lz, ux, uy, uz);
      bp(U4, f, 0.96, hh * 0.45, 0, lx, ly, lz, ux, uy, uz);
      tri(b, T0, U1, U3, col(ramp, 2)); tri(b, T0, U2, U3, col(ramp, 1));
      bp(U4, f, 0.93, -hh * 0.35, 0, lx, ly, lz, ux, uy, uz); tri(b, T0, U4, U3, col(ramp, 1));
      // dorsal and anal
      bp(T0, f, 0.38, hh * 0.9, 0, lx, ly, lz, ux, uy, uz); bp(T1, f, 0.55, hh * 0.85, 0, lx, ly, lz, ux, uy, uz); bp(T2, f, 0.55, hh * 1.7, fl * 0.5, lx, ly, lz, ux, uy, uz);
      tri(b, T0, T1, T2, col(ramp, 2), -1);
      bp(T0, f, 0.55, -hh * 0.8, 0, lx, ly, lz, ux, uy, uz); bp(T1, f, 0.78, -hh * 0.55, 0, lx, ly, lz, ux, uy, uz); bp(T2, f, 0.78, -hh * 1.3, -fl * 0.5, lx, ly, lz, ux, uy, uz);
      tri(b, T0, T1, T2, col(R.red, 1), -1);
      // pectorals paddle on the near flank
      for (let side = -1; side <= 1; side += 2) {
        if (!(open || side === near)) continue;
        const w = hh * sp.ww * 1.2, sw = Math.sin(f.ph * 0.7 + (side > 0 ? 0 : 1.2)) * 2.2;
        bp(T0, f, 0.24, -hh * 0.35, side * w, lx, ly, lz, ux, uy, uz); bp(T1, f, 0.3, -hh * 0.45, side * (w + 0.5), lx, ly, lz, ux, uy, uz); bp(T2, f, 0.4, -hh * 0.8, side * (w + 2 + sw), lx, ly, lz, ux, uy, uz);
        tri(b, T0, T1, T2, col(ramp, 2), -3);
      }
    } else if (sp.name === 'angel') {
      const ramp = R.angelFin;
      // a tall dorsal sail and anal fin trailing behind with a lag, and a fanned tail
      const sway = Math.sin(f.ph * 0.5 - 1) * 1.4;
      bp(T0, f, 0.28, hh * 0.85, 0, lx, ly, lz, ux, uy, uz); bp(T1, f, 0.62, hh * 0.78, 0, lx, ly, lz, ux, uy, uz); bp(T2, f, 0.5, hh * 2.4, sway, lx, ly, lz, ux, uy, uz);
      tri(b, T0, T1, T2, col(ramp, 2), -1);
      bp(U1, f, 0.7, hh * 1.6, sway * 1.5, lx, ly, lz, ux, uy, uz); tri(b, T1, T2, U1, col(ramp, 1), -1);
      bp(T0, f, 0.3, -hh * 0.8, 0, lx, ly, lz, ux, uy, uz); bp(T1, f, 0.64, -hh * 0.72, 0, lx, ly, lz, ux, uy, uz); bp(T2, f, 0.5, -hh * 2.3, -sway, lx, ly, lz, ux, uy, uz);
      tri(b, T0, T1, T2, col(ramp, 2), -1);
      bp(U1, f, 0.72, -hh * 1.5, -sway * 1.5, lx, ly, lz, ux, uy, uz); tri(b, T1, T2, U1, col(ramp, 1), -1);
      bp(T0, f, 0.98, hh * 0.2, 0, lx, ly, lz, ux, uy, uz); bp(T1, f, 0.98, -hh * 0.2, 0, lx, ly, lz, ux, uy, uz);
      bp(T2, f, 1.3, hh * 0.8, 0, lx, ly, lz, ux, uy, uz); bp(U1, f, 1.3, -hh * 0.8, 0, lx, ly, lz, ux, uy, uz); bp(U2, f, 1.18, 0, 0, lx, ly, lz, ux, uy, uz);
      tri(b, T0, T2, U2, col(ramp, 1)); tri(b, T1, U1, U2, col(ramp, 1)); tri(b, T0, T1, U2, col(ramp, 2));
      // two trailing pelvic filaments
      for (let k = 0; k < 2; k++) {
        for (let q = 0; q < 5; q++) { const g = q / 4; bp(O, f, 0.3 + g * 0.18, -hh * (0.7 + 1.8 * g), (k ? -1 : 1) * 0.6 + Math.sin(f.ph * 0.5 - g * 2 + k) * 1.8 * g, lx, ly, lz, ux, uy, uz); PX[q] = O[0]; PY[q] = O[1]; PW[q] = Math.max(1, 1.4 * (1 - g * 0.6)); Q[2] = O[2]; }
        b.styleZ(S_ROUND, zb(Q[2], -1)); b.polyline(PX, PY, 5, PW, col(ramp, 3));
      }
    } else {
      const ramp = R.coryBody;
      bp(T0, f, 1.0, hh * 0.3, 0, lx, ly, lz, ux, uy, uz); bp(T1, f, 1.0, -hh * 0.3, 0, lx, ly, lz, ux, uy, uz); bp(T2, f, 1.3, 0, 0, lx, ly, lz, ux, uy, uz);
      bp(U1, f, 1.22, hh * 0.8, 0, lx, ly, lz, ux, uy, uz); bp(U2, f, 1.22, -hh * 0.8, 0, lx, ly, lz, ux, uy, uz);
      tri(b, T0, U1, T2, col(ramp, 1)); tri(b, T1, U2, T2, col(ramp, 1));
      bp(T0, f, 0.3, hh * 0.85, 0, lx, ly, lz, ux, uy, uz); bp(T1, f, 0.5, hh * 0.85, 0, lx, ly, lz, ux, uy, uz); bp(T2, f, 0.44, hh * 1.9, 0, lx, ly, lz, ux, uy, uz);
      tri(b, T0, T1, T2, col(ramp, 1), -1);                                                      // the dorsal spine
      for (let side = -1; side <= 1; side += 2) {
        if (!(open || side === near)) continue;
        const w = hh * sp.ww * 1.2, sw = Math.sin(f.ph * 0.6) * 1.2;
        bp(T0, f, 0.26, -hh * 0.55, side * w, lx, ly, lz, ux, uy, uz); bp(T1, f, 0.3, -hh * 0.7, side * w, lx, ly, lz, ux, uy, uz); bp(T2, f, 0.42, -hh * 1.0, side * (w + 1.2 + sw), lx, ly, lz, ux, uy, uz);
        tri(b, T0, T1, T2, col(ramp, 2), -3);
      }
      // barbels: two feelers that twitch
      for (let side = -1; side <= 1; side += 2) {
        bp(T0, f, 0.04, -hh * 0.4, side * hh * 0.5, lx, ly, lz, ux, uy, uz); bp(T1, f, -0.08, -hh * 0.9, side * hh * 0.7 + Math.sin(f.ph * 1.1) * 0.8, lx, ly, lz, ux, uy, uz);
        PX[0] = T0[0]; PY[0] = T0[1]; PX[1] = T1[0]; PY[1] = T1[1]; PW[0] = 1; PW[1] = 1; b.styleZ(S_ROUND, zb(T0[2], -2)); b.polyline(PX, PY, 2, PW, col(ramp, 3));
      }
    }
  }

  /** @param {any} b */
  function drawPlants(b) {
    for (let i = 0; i < leaves.length; i++) {
      const L = leaves[i], c = L.c, n = L.n;
      proj(0, 0, L.z); const s = P3[2];
      for (let k = 0; k < n; k++) {
        proj(c.x[k], c.y[k], L.z); PX[k] = P3[0]; PY[k] = P3[1];
        const g = k / (n - 1);
        // a ribbon swells from the base, a sword leaf is widest at its middle, a stem stays thin
        const prof = L.kind === 1 ? Math.sin(Math.PI * Math.min(1, g * 0.9 + 0.08)) : 1 - g * (1 - L.w1 / L.w0);
        PW[k] = Math.max(1, (L.kind === 1 ? L.w0 * prof : L.w0 * prof) * s);
      }
      const ramp = L.kind === 0 ? R.vallis : L.kind === 1 ? R.sword : R.stem;
      const tone = 2 + (L.tone > 0.66 ? 1 : 0) - (L.tone < 0.25 ? 1 : 0);
      b.style(S_ROUND); b.styleZ(S_ROUND, zb(L.z, 0));
      b.polyline(PX, PY, n, PW, col(ramp, tone));
      if (L.kind === 1) {                                   // midrib
        for (let k = 0; k < n; k++) PW[k] = 1;
        b.styleZ(S_ROUND, zb(L.z, -1)); b.polyline(PX, PY, n, PW, col(ramp, tone + 1));
      } else if (L.kind === 2) {                            // side leaves on the stem, in pairs
        b.style(S_ROUND);
        for (let k = 1; k < n; k += 2) {
          const sd = k % 4 === 1 ? 1 : -1, ln = (3.6 - k * 0.25) * s;
          b.styleZ(S_ROUND, zb(L.z, -1));
          b.line(PX[k], PY[k], PX[k] + sd * ln * 1.3, PY[k] - ln * 0.5, 1, col(ramp, tone + 1));
        }
      }
    }
  }

  /** @param {any} b */
  function drawAmbient(b) {
    b.style(S_GLOW);
    for (const q of bubbles) {
      proj(q.x, q.y, q.z); const s = P3[2], r = Math.max(0.6, q.r * s);
      b.styleZ(S_GLOW, zb(q.z, -2));
      if (r < 1.1) b.pixel(Math.round(P3[0]), Math.round(P3[1]), col(R.bubble, 1));
      else { b.circle(P3[0], P3[1], r, col(R.bubble, 0)); b.styleZ(S_GLOW, zb(q.z, -3)); b.pixel(Math.round(P3[0] - r * 0.4), Math.round(P3[1] - r * 0.4), col(R.bubble, 2)); }
    }
    b.style(S_FLAT);
    for (const m of motes) {
      proj(m.x, m.y, m.z);
      b.styleZ(S_FLAT, zb(m.z, 0));
      b.pixel(Math.round(P3[0]), Math.round(P3[1]), col(R.mote, m.z < 70 ? 1 : 0));
    }
    for (const q of food) {
      proj(q.x, q.y, q.z); b.styleZ(S_ROUND, zb(q.z, -1)); b.style(S_ROUND);
      b.rect(Math.round(P3[0]), Math.round(P3[1]), 2, 1, col(R.food, q.rest > 0 ? 1 : 2));
    }
  }

  // ---- the water surface under the hood, and caustics on the gravel -----------------------------------------------
  const S_SURF = makeStyle({ z: 0.9, shade: 'flat', occ: 0, emis: 120, emisGI: 0, outline: null });
  const S_CAUS = makeStyle({ z: 0.47, shade: 'flat', occ: 0, emis: 46, emisGI: 0, outline: null });
  /** @param {any} b */
  function drawLight(b) {
    // the surface: a bright band whose lower edge ripples in whole px, held on twos
    const tt = Math.floor(t * 7) / 7;
    b.style(S_SURF);
    for (let x = 0; x < W; x += 2) {
      const e = 5 + Math.round(1.3 * Math.sin(x * 0.07 + tt * 1.6) + 1.1 * Math.sin(x * 0.19 - tt * 2.3) + 0.7 * Math.sin(x * 0.41 + tt * 3.1));
      b.rect(x, 0, 2, e, col(R.surf, 2));
      b.rect(x, e, 2, 1, col(R.surf, 1));
      if (((x >> 1) + Math.floor(tt * 3)) % 7 === 0) b.rect(x, 0, 2, Math.max(1, e - 3), col(R.surf, 3));
    }
    // caustics: a drifting net of pale dashes on the gravel, each held a moment then moved
    b.style(S_CAUS);
    for (let k = 0; k < 70; k++) {
      const ph = tt * 0.55 + k * 1.7, gx = (k * 47.3 + Math.sin(ph) * 9) % W, fy = 0.5 + 0.5 * ((k * 0.6180339) % 1), gy = H * 0.77 + fy * (H * 0.2);
      const len = 3 + ((k * 7) % 5) * (0.5 + fy);
      b.rect(Math.round(gx), Math.round(gy + Math.sin(ph * 1.3) * 1.5), Math.round(len), 1, col(R.caustic, 1 + (k & 1)));
    }
  }

  return {
    fish, leaves, food,
    /** one fixed tick @param {number} dt */
    step(dt) { tick++; t += dt; stepFish(dt); stepPlants(dt); stepAmbient(dt); },
    /** @param {any} b the batch */
    draw(b) {
      drawLight(b);
      drawPlants(b);
      // far fish first is not needed (the depth buffer sorts), but one style set per fish is
      for (let i = 0; i < fish.length; i++) drawFish(b, fish[i]);
      drawAmbient(b);
    },
    /** drop food at a screen px (the click), spread over a few flakes */
    feed(/** @type {number} */ sx, /** @type {number} */ sy) {
      const Z = 25 + rng() * 55, s = 1 / (1 + PK * Z), X = CX + (sx - CX) / s;
      for (let i = 0; i < 7; i++) food.push({ x: X + (rng() - 0.5) * 14, y: Y_TOP + 4 + rng() * 6, z: Z + (rng() - 0.5) * 20, vy: 7 + rng() * 5, ph: rng() * TAU, age: 0, eaten: false, rest: 0 });
    },
    /** the tank's whole state as plain JSON: fish, food, the clock. Plants settle again by themselves. */
    save() {
      const F = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'fx', 'fy', 'fz', 'roll', 'ph', 'hunger', 'tx', 'ty', 'tz', 'wait', 'mode', 'modeT', 'flare', 'turn', 'beatK'];
      return { v: 1, seed, tick, t, goal: { ...goal }, fish: fish.map((f) => F.map((k) => +(/** @type {any} */ (f)[k]).toFixed(3))), food: food.map((q) => [q.x, q.y, q.z, q.vy, q.ph, q.age, q.rest].map((v) => +v.toFixed(2))) };
    },
    load(/** @type {any} */ d) {
      if (!d || d.v !== 1 || d.seed !== seed || !Array.isArray(d.fish) || d.fish.length !== fish.length) return false;
      const F = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'fx', 'fy', 'fz', 'roll', 'ph', 'hunger', 'tx', 'ty', 'tz', 'wait', 'mode', 'modeT', 'flare', 'turn', 'beatK'];
      d.fish.forEach((row, i) => { if (row.every(Number.isFinite)) F.forEach((k, j) => { /** @type {any} */ (fish[i])[k] = row[j]; }); });
      food.length = 0; for (const r of d.food ?? []) food.push({ x: r[0], y: r[1], z: r[2], vy: r[3], ph: r[4], age: r[5], rest: r[6], eaten: false });
      tick = d.tick | 0; t = +d.t || 0; if (d.goal) Object.assign(goal, d.goal);
      rng = makeRng((seed + tick) >>> 0);                     // a fresh stream from here: the tank carries on, it does not replay
      return true;
    },
    setDaylight(/** @type {number} */ d) { daylight = d; },
    get tick() { return tick; },
    /** projected bounding boxes of the fish, for the checks and for crops */
    boxes: () => fish.map((f, i) => { proj(f.x, f.y, f.z); const r = f.sp.L * P3[2] * 0.62 + 3, h = f.sp.hh * P3[2] * 1.9 + 4; return { name: `${f.sp.name}${i}`, x: Math.round(P3[0] - r), y: Math.round(P3[1] - h), w: Math.round(r * 2), h: Math.round(h * 2) }; }),
    inspect: () => ({ fish: fish.length, leaves: leaves.length, food: food.length, bubbles: bubbles.length, tick, hunger: fish.map((f) => +f.hunger.toFixed(2)) }),
  };
}
