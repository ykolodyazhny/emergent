// @ts-check
// raster.js: a tiny software renderer with the same drawing calls as the engine's Batch (style, styleZ, rect,
// pixel, circle, ellipse, tri, line, polyline). It exists for machines whose GPU driver cannot compile the engine's
// big lighting shader (Chrome's Direct3D shader translator overflows its stack on it): everything the tank draws
// goes through plain JavaScript into an ImageData, depth-tested against the baked still life.
//
//   background   the engine's own lit render of the still life (water, rocks, gravel, driftwood), captured once
//   depth        its depth map, so a fish still swims in front of the driftwood and behind the foreground stones
//   shading      'round' primitives get three bands from a light above-left; far things fade toward the water
const FOG = [30, 96, 122];

/** @param {number} W @param {number} H @param {Uint8ClampedArray} bg RGBA of the lit background @param {Uint8Array} bgZ z byte per px */
export function createRaster(W, H, bg, bgZ) {
  const img = new ImageData(new Uint8ClampedArray(bg), W, H), data = img.data, zbuf = new Uint8Array(W * H);
  let zb = 100, round = true, emis = 0;

  /** one lit pixel: depth test (LEQUAL), fog by depth, shade factor, glow */
  function put(/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ c, /** @type {number} */ sh) {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = y * W + x;
    if (zb > zbuf[i]) return;
    zbuf[i] = zb;
    const f = Math.min(0.38, Math.max(0, (zb - 95) / 330)), g = sh * (1 + emis / 330), k = i * 4;
    let r = ((c >> 16) & 255) * g, gg = ((c >> 8) & 255) * g, b = (c & 255) * g;
    r += (FOG[0] - r) * f; gg += (FOG[1] - gg) * f; b += (FOG[2] - b) * f;
    data[k] = r; data[k + 1] = gg; data[k + 2] = b; data[k + 3] = 255;
  }
  /** three bands from a light above and to the left; (nx, ny) is the surface normal's screen part */
  function band(/** @type {number} */ nx, /** @type {number} */ ny) {
    if (!round || emis > 100) return 1;
    const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)), d = -0.38 * nx - 0.62 * ny + 0.69 * nz;
    return d > 0.55 ? 1.2 : d > 0.12 ? 1 : 0.74;
  }

  const api = {
    img,
    /** a new frame: the background and its depth */
    begin() { data.set(bg); zbuf.set(bgZ); },
    flush(/** @type {CanvasRenderingContext2D} */ ctx) { ctx.putImageData(img, 0, 0); },
    style(/** @type {any} */ s) { round = s.shade === 'round'; emis = s.emis || 0; if (s._zb !== undefined) zb = s._zb; return api; },
    styleZ(/** @type {any} */ s, /** @type {number} */ z) { round = s.shade === 'round'; emis = s.emis || 0; zb = z; return api; },
    rect(/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ c) {
      const x0 = Math.round(x), y0 = Math.round(y), x1 = x0 + Math.round(w), y1 = y0 + Math.round(h);
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) put(xx, yy, c, 1);
      return api;
    },
    pixel(/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ c) { put(Math.round(x), Math.round(y), c, 1); return api; },
    circle(/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ r, /** @type {number} */ c) { return api.ellipse(cx, cy, r, r, 0, c); },
    ellipse(/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ rx, /** @type {number} */ ry, /** @type {number} */ rot, /** @type {number} */ c) {
      const co = Math.cos(rot), si = Math.sin(rot), m = Math.max(rx, ry) + 1;
      for (let y = Math.floor(cy - m); y <= Math.ceil(cy + m); y++) for (let x = Math.floor(cx - m); x <= Math.ceil(cx + m); x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy, u = (dx * co + dy * si) / rx, v = (-dx * si + dy * co) / ry;
        if (u * u + v * v > 1) continue;
        put(x, y, c, band(u * co - v * si, u * si + v * co));
      }
      return api;
    },
    tri(/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ x2, /** @type {number} */ y2, /** @type {number} */ c) {
      const den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
      if (Math.abs(den) < 1e-6) return api;
      const minX = Math.floor(Math.min(x0, x1, x2)), maxX = Math.ceil(Math.max(x0, x1, x2)), minY = Math.floor(Math.min(y0, y1, y2)), maxY = Math.ceil(Math.max(y0, y1, y2));
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5, py = y + 0.5, a = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / den, b = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / den, g = 1 - a - b;
        if (a < -0.02 || b < -0.02 || g < -0.02) continue;
        put(x, y, c, 1);
      }
      return api;
    },
    /** a capsule from (x0, y0) radius r0 to (x1, y1) radius r1 */
    capsule(/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ r0, /** @type {number} */ r1, /** @type {number} */ c) {
      const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy, L = Math.sqrt(L2) || 1, m = Math.max(r0, r1) + 1;
      const thin = Math.max(r0, r1) < 0.75;
      for (let y = Math.floor(Math.min(y0, y1) - m); y <= Math.ceil(Math.max(y0, y1) + m); y++) for (let x = Math.floor(Math.min(x0, x1) - m); x <= Math.ceil(Math.max(x0, x1) + m); x++) {
        const px = x + 0.5 - x0, py = y + 0.5 - y0;
        let t = L2 > 0 ? (px * dx + py * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = px - dx * t, qy = py - dy * t, d = Math.sqrt(qx * qx + qy * qy), r = Math.max(thin ? 0.62 : 0.5, r0 + (r1 - r0) * t);
        if (d > r) continue;
        // the stroke's normal: across the segment, scaled by how far from its axis
        const s = r > 0 ? d / r : 0, side = qx * -dy + qy * dx >= 0 ? 1 : -1;
        put(x, y, c, thin ? 1 : band((-dy / L) * side * s, (dx / L) * side * s));
      }
      return api;
    },
    line(/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ w, /** @type {number} */ c) { return api.capsule(x0, y0, x1, y1, w / 2, w / 2, c); },
    polyline(/** @type {ArrayLike<number>} */ xs, /** @type {ArrayLike<number>} */ ys, /** @type {number} */ n, /** @type {number | ArrayLike<number>} */ width, /** @type {number} */ c) {
      for (let i = 0; i + 1 < n; i++) {
        const w0 = typeof width === 'number' ? width : width[i], w1 = typeof width === 'number' ? width : width[i + 1];
        api.capsule(xs[i], ys[i], xs[i + 1], ys[i + 1], w0 / 2, w1 / 2, c);
      }
      return api;
    },
  };
  return api;
}

/** decode the two captured images (data URIs) into the raster's background and depth */
export async function loadBackdrop(/** @type {string} */ bgUri, /** @type {string} */ depthUri, /** @type {number} */ W, /** @type {number} */ H) {
  const read = async (/** @type {string} */ uri) => {
    const im = new Image(); im.src = uri; await im.decode();
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d', { willReadFrequently: true })); x.drawImage(im, 0, 0);
    return x.getImageData(0, 0, W, H).data;
  };
  const bg = await read(bgUri), dp = await read(depthUri), z = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) z[i] = 255 - dp[i * 4];      // the depth view shows near as bright: z byte = 255 - grey
  return { bg, z };
}
