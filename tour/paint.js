/* ============================================================
   PAINT — bake the course surface into a canvas, pixel by pixel, from
   the same surfaceAt() the physics uses. Stripes, grain, bunker lips and
   tree shadows are all painted here so the GPU only has to sample it.
   ============================================================ */
import { makeNoise, smooth, clamp } from './noise.js';

const LEAF = [[196, 72, 34], [222, 120, 40], [214, 160, 52], [160, 52, 30]];
const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

// Turf as it photographs: a little less saturated and warmer than the flat palette colours.
const turf = c => { const l = c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11, s = 0.8;
  return [(l + (c[0] - l) * s) * 1.06 + 5, (l + (c[1] - l) * s) * 0.985, (l + (c[2] - l) * s) * 0.94]; };
export const groundColor = (T, h) => T.snow || T.waste ? h : '#' + turf(hex(h)).map(v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
const mix3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
// a mown stripe: a square wave with soft shoulders, -1..1
const stripe = (v, w) => clamp(Math.sin(v * Math.PI / w) * 5, -1, 1);
export const GRASS_MAX = 0.6;                    // yards of blade a full mask value stands for

/* The per-pixel pass. Pure, so it can run in a worker. Returns the colour, and
   (with opts.mask) what grows there: R blade height, G how thick, B how sandy. */
export function paintPixels(h, region, ppy, opts = {}){
  const T = h.T;
  const W = Math.max(8, Math.round((region.maxX - region.minX) * ppy));
  const D = Math.max(8, Math.round((region.maxZ - region.minZ) * ppy));
  const px = new Uint8ClampedArray(W * D * 4);
  const mask = opts.mask ? new Uint8Array(W * D * 4) : null;
  const kind = new Uint8Array(W * D);            // surface of each pixel, to soften edges afterwards
  const nz = makeNoise(h.seed * 13 + 5);
  const G = opts.grass || {};

  const C = {
    fairway: turf(hex(T.fairway)), fairway2: turf(hex(T.fairway2)), green: turf(hex(T.green)), green2: turf(hex(T.green2)),
    fringe: turf(hex(T.fringe)), rough: turf(hex(T.rough)), deep: T.snow ? hex(T.deep) : turf(hex(T.deep)),
    outer: T.snow || T.waste ? hex(T.outer) : turf(hex(T.outer)),
    sand: hex(T.sand), water: hex(T.water), tee: turf(hex(T.tee)), waste: T.waste ? hex(T.waste) : null
  };
  // long grass is never one colour: straw where it is dry, darker where it is lush
  const dry = mix3(C.rough, [176, 160, 84], 0.42), lush = mix3(C.rough, [38, 74, 34], 0.42);
  const deepDry = mix3(C.deep, [186, 168, 96], 0.4), deepLush = mix3(C.deep, [36, 66, 32], 0.4);
  const fDry = mix3(C.fairway, [168, 172, 88], 0.2);
  const gRot = Math.atan2(h.approach.z, h.approach.x);
  const gc = Math.cos(gRot), gs = Math.sin(gRot);
  const edgeFade = opts.edgeFade || 0;          // alpha fade at the border (green patch)
  const sun2 = Math.hypot(T.sun[0], T.sun[2]) || 1, sunX = T.sun[0] / sun2, sunZ = T.sun[2] / sun2;
  const low = 1 - Math.min(1, T.sun[1] / Math.hypot(...T.sun));       // a low sun throws longer lip shadows
  const near = (x, z) => { let sd = 1e9, bk = null; for (const b of h.bunkers){ const d = h.blobSD(b.circles, x, z); if (d < sd){ sd = d; bk = b; } } return [sd, bk]; };

  /* Most of a hole is the middle of something. Everything that varies slowly is worked out once a
     yard and interpolated, and the exact surface is only asked for where two of them meet. */
  const cw = Math.ceil(region.maxX - region.minX) + 4, cd = Math.ceil(region.maxZ - region.minZ) + 4, cn = cw * cd;
  const cSurf = new Uint8Array(cn), cSame = new Uint8Array(cn), cB = new Float32Array(cn), cU = new Float32Array(cn), cS = new Float32Array(cn),
        cM1 = new Float32Array(cn), cM2 = new Float32Array(cn);
  const ids = {}, names = [];
  for (let r = 0, q = 0; r < cd; r++) for (let c = 0; c < cw; c++, q++){
    const x = region.minX + c - 1, z = region.minZ + r - 1, su = h.surfaceAt(x, z), cl = h.closest(x, z);
    cSurf[q] = ids[su] ?? (names.push(su), ids[su] = names.length - 1);
    cB[q] = Math.min(50, near(x, z)[0]); cU[q] = cl.d * cl.side; cS[q] = cl.s;
    // two turned layers and a little warp: one straight grid of noise shows as squares, most of all on the map
    const wx = nz.n2(x / 11 + 40, z / 11) * 3.5, wz = nz.n2(x / 11, z / 11 + 40) * 3.5, ax = x + wx, az = z + wz;
    cM1[q] = nz.n2((ax * 0.86 + az * 0.51) / 9, (az * 0.86 - ax * 0.51) / 9) * 0.78 + nz.n2((ax * 0.42 - az * 0.91) / 4.6, (az * 0.42 + ax * 0.91) / 4.6) * 0.42;
    cM2[q] = nz.n2((ax * 0.72 - az * 0.69) / 25, (az * 0.72 + ax * 0.69) / 25);
  }
  for (let r = 1; r < cd - 2; r++) for (let c = 1; c < cw - 2; c++){
    const q = r * cw + c, v = cSurf[q]; let same = 1;
    for (let a = -1; a < 3 && same; a++) for (let b = -1; b < 3; b++) if (cSurf[q + a * cw + b] !== v){ same = 0; break; }
    cSame[q] = same;
  }
  let Q = 0, fx = 0, fz = 0;
  const at = f => { const a = f[Q], b = f[Q + 1], c = f[Q + cw], d = f[Q + cw + 1]; return a + (b - a) * fx + (c + (d - c) * fx - a - (b - a) * fx) * fz; };

  let o = 0, n = 0;
  for (let j = 0; j < D; j++){
    const z = region.minZ + (j + 0.5) / ppy, cz = z - region.minZ + 1, rr = Math.floor(cz); fz = cz - rr;
    for (let i = 0; i < W; i++, o += 4, n++){
      const x = region.minX + (i + 0.5) / ppy;
      const cx = x - region.minX + 1, cc = Math.floor(cx); fx = cx - cc; Q = rr * cw + cc;
      const plain = cSame[Q] === 1;
      let surf = plain ? names[cSurf[Q]] : h.surfaceAt(x, z);
      const wild = surf === 'rough' || surf === 'deep' || surf === 'waste' || surf === 'ob';
      if (wild && !plain){
        // edges nobody mows wander about
        const s2 = h.surfaceAt(x + nz.n2(x * 0.9, z * 0.9 + 50) * 0.9, z + nz.n2(x * 0.9 + 90, z * 0.9) * 0.9);
        if (s2 === 'rough' || s2 === 'deep' || s2 === 'waste' || s2 === 'ob') surf = s2;
      }
      const grain = (hash(i * 7 + (opts.salt || 0), j * 13) - 0.5);
      const m1 = at(cM1), m2 = at(cM2), mott = m1 * 0.5 + m2 * 0.5;
      let base, k = 1, bh = 0, bd = 0, sandy = 0, code = 1;
      switch (surf){
        case 'green': {
          const u = (x - h.greenC.x) * gc + (z - h.greenC.z) * gs, w = -(x - h.greenC.x) * gs + (z - h.greenC.z) * gc;
          base = mix3(C.green, C.green2, 0.5 + 0.5 * stripe(u, 1.1));
          k = 1 + mott * 0.035 + grain * 0.025 + stripe(w, 1.1) * 0.012;
          // collar shading just inside the edge
          k *= 1 - 0.07 * (1 - smooth(-0.9, 0, -Math.abs(h.greenSD(x, z))));
          code = 2; break;
        }
        case 'fringe': base = C.fringe; k = 0.97 + mott * 0.05 + grain * 0.05; code = 3; break;
        case 'fairway': case 'tee': {
          const U = at(cU), sAt = at(cS);
          if (surf === 'tee'){
            base = mix3(C.tee, fDry, 0.12 + 0.16 * m1);
            k = 1 + mott * 0.05 + grain * 0.045 + stripe(U, 1.6) * 0.035;
            k *= 1 - 0.1 * smooth(-0.7, 0, h.teeSD(x, z));
            // divots and wear behind the markers
            const w = nz.n2(x * 2.3, z * 2.3) - 0.62; if (w > 0) base = mix3(base, [150, 134, 84], Math.min(0.5, w * 2.2));
            code = 4;
          } else {
            const along = stripe(U + 100, 4.4), across = stripe(sAt, 9.5);
            base = mix3(mix3(C.fairway, C.fairway2, 0.5 + 0.5 * along), fDry, clamp(0.3 + m2 * 0.55, 0, 1));
            k = 1 + mott * 0.055 + grain * 0.04 + along * 0.042 + across * 0.016;
            // the first cut: a darker, slightly longer band at the edge
            const fw = h.fairW(sAt);
            k *= 1 - 0.1 * smooth(fw - 1.8, fw - 0.6, Math.abs(U));
            code = 5;
          }
          break;
        }
        case 'rough': case 'deep': {
          const dp = surf === 'deep', sp = G[surf];
          const t = clamp(0.5 + m1 * 0.55 + m2 * 0.5 + nz.n2(x * 0.7, z * 0.7) * 0.25, 0, 1);
          base = T.snow && dp ? C.deep : t > 0.5 ? mix3(dp ? C.deep : C.rough, dp ? deepDry : dry, (t - 0.5) * 1.5) : mix3(dp ? C.deep : C.rough, dp ? deepLush : lush, (0.5 - t) * 1.5);
          k = T.snow && dp ? 1 + mott * 0.04 + grain * 0.03 : 1 + mott * 0.06 + grain * 0.12;
          if (sp){ bh = sp.h * (0.75 + t * 0.4); bd = sp.p; }
          code = dp ? 7 : 6; break;
        }
        case 'waste': {
          base = C.waste; k = 1 + mott * 0.13 + grain * 0.14 + (hash(i, j * 3) > 0.985 ? -0.22 : 0) + nz.n2(x * 1.4, z * 1.4) * 0.05;
          if (G.waste){ bh = G.waste.h; bd = G.waste.p * (m1 > 0.1 ? 1.8 : 0.5); }
          sandy = 0.7; code = 8; break;
        }
        case 'bunker': {
          const [sd, bk] = near(x, z);
          base = C.sand;
          k = 1 + grain * 0.06 + mott * 0.05;
          // which way is out of the bunker here (blended between its lobes), and does the sun come over that lip?
          let gx = 0, gz = 0, gw = 0;
          for (const c of bk.circles){ const dx = x - c.x, dz = z - c.z, L = Math.hypot(dx, dz) || 1, w = Math.exp(-(L - c.r - sd) * 1.6); gx += dx / L * w; gz += dz / L * w; gw += w; }
          const over = (gx * sunX + gz * sunZ) / gw;
          k *= 1 - (0.12 + 0.34 * Math.max(0, over)) * smooth(-0.35 - (0.5 + 1.6 * low) * Math.max(0, over), 0.05, sd);
          k *= 1 + 0.05 * Math.max(0, -over) * smooth(-2.2, -0.4, sd);
          // raked in rings that follow the edge
          k *= 1 + 0.03 * Math.sin((x * 0.8 + z * 0.6 + m2 * 3) * 13) * smooth(-0.3, -1, sd);
          sandy = 1; code = 9; break;
        }
        case 'water': base = C.water; k = 1 + mott * 0.05; code = 10; break;
        default: {                                                 // ob / scenery
          const far = smooth(0, 60, Math.abs(at(cU)) - (h.widths.w0 + h.widths.r1 + h.widths.r2 + h.widths.obExtra));
          base = mix3(T.waste ? C.waste : C.deep, C.outer, far);
          if (!T.waste && !T.snow) base = mix3(base, m1 + m2 > 0 ? deepDry : deepLush, Math.min(0.6, Math.abs(m1 + m2) * 0.6));
          k = 1 + mott * 0.12 + grain * 0.1;
          const sp = T.waste ? G.waste : G.deep;
          if (sp){ bh = sp.h; bd = sp.p * 0.9; }
          sandy = T.waste ? 0.7 : 0; code = 11;
        }
      }
      // the turf round a bunker is left longer and hangs over the lip
      if (code !== 9 && code !== 10 && code !== 2 && cB[Q] < 3){
        const [sd] = near(x, z);
        if (sd < 0.75){
          const w = 1 - smooth(0.1, 0.75, sd);
          base = mix3(base, sandy ? base : C.rough, w * 0.7); k *= 1 + 0.04 * w;
          if (!sandy){ bh = Math.max(bh, 0.12 * w); bd = Math.max(bd, 0.95); }
        }
      }
      // fallen leaves in the long grass
      if (T.leaves && (code === 6 || code === 7 || code === 11)){
        const li = Math.floor(x * 4.2), lj = Math.floor(z * 4.2), lf = hash(li * 3 + 1, lj * 5 + 2), petals = Array.isArray(T.leaves);
        if (lf > (petals ? (code === 7 ? 0.93 : 0.97) : code === 7 ? 0.87 : 0.94)){
          const LP = petals ? T.leaves : LEAF;
          base = mix3(base, LP[Math.floor(hash(li, lj) * LP.length)], petals ? 0.55 : 0.7);
          k = 0.9 + lf * 0.12;
        }
      }
      px[o] = base[0] * k; px[o + 1] = base[1] * k; px[o + 2] = base[2] * k; px[o + 3] = 255;
      kind[n] = code;
      if (mask){ mask[o] = Math.min(255, bh / GRASS_MAX * 255); mask[o + 1] = Math.min(255, bd * 255); mask[o + 2] = sandy * 255; mask[o + 3] = 255; }
    }
  }
  // soften the seams between surfaces: only pixels with a different neighbour are averaged
  const src = px.slice();
  for (let j = 1; j < D - 1; j++) for (let i = 1; i < W - 1; i++){
    const p = j * W + i, c = kind[p];
    if (kind[p - 1] === c && kind[p + 1] === c && kind[p - W] === c && kind[p + W] === c && kind[p - W - 1] === c && kind[p + W + 1] === c && kind[p - W + 1] === c && kind[p + W - 1] === c) continue;
    for (let q = 0; q < 3; q++){
      const at = d => src[(p + d) * 4 + q];
      px[p * 4 + q] = (at(0) * 4 + (at(-1) + at(1) + at(-W) + at(W)) * 2 + at(-W - 1) + at(-W + 1) + at(W - 1) + at(W + 1)) / 16;
    }
  }
  if (edgeFade){
    o = 0;
    for (let j = 0; j < D; j++) for (let i = 0; i < W; i++, o += 4){
      const e = Math.min(i, j, W - 1 - i, D - 1 - j) / (edgeFade * ppy);
      px[o + 3] = Math.round(255 * clamp(e, 0, 1));
    }
  }
  return { W, D, data: px, mask };
}

/* Put painted pixels on a canvas and add the soft tree shadows. */
export function paintRegion(h, region, ppy, opts = {}, pre){
  const T = h.T;
  const p = pre || paintPixels(h, region, ppy, opts);
  const { W, D } = p;
  const cv = Object.assign(document.createElement('canvas'), { width: W, height: D });
  const ctx = cv.getContext('2d');
  ctx.putImageData(new ImageData(p.data, W, D), 0, 0);

  // baked tree shadows (soft, offset away from the sun)
  if (!opts.noShadows){
    const sun = T.sun;
    const sl = Math.hypot(sun[0], sun[2]) / Math.max(0.25, sun[1]);
    const sx = -sun[0] / Math.hypot(sun[0], sun[2]) * sl, sz = -sun[2] / Math.hypot(sun[0], sun[2]) * sl;
    ctx.globalCompositeOperation = 'multiply';
    for (const t of h.trees){
      const off = t.h * 0.9;
      const cx = (t.x + sx * off - region.minX) * ppy, cz = (t.z + sz * off - region.minZ) * ppy;
      const rad = (t.kind === 'cactus' ? 0.8 : t.r * 1.05) * ppy;
      if (cx < -rad * 3 || cz < -rad * 3 || cx > W + rad * 3 || cz > D + rad * 3) continue;
      const grd = ctx.createRadialGradient(cx, cz, rad * 0.15, cx, cz, rad * 1.35);
      grd.addColorStop(0, T.shadow || 'rgba(40,60,40,0.42)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grd;
      ctx.beginPath();
      ctx.ellipse(cx, cz, rad * 1.35, rad * 1.35, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }
  return { canvas: cv, W, D };
}

function hash(x, y){
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/* Soft, direction-free tileable noise for broad ground variation far away:
   waves with whole-number frequencies in many directions, so it wraps seamlessly. */
export function macroCanvas(size = 128){
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(size, size);
  let seed = 9;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const waves = [];
  for (let i = 0; i < 28; i++){
    const f = 1 + Math.floor(rnd() * (i < 10 ? 3 : 7)), a = rnd() * Math.PI * 2;
    waves.push({ kx: Math.round(Math.cos(a) * f), ky: Math.round(Math.sin(a) * f), p: rnd() * 6.283, w: 1 / (1 + f * 0.6) });
  }
  const tw = waves.reduce((s, w) => s + w.w, 0);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++){
    let n = 0;
    for (const w of waves) n += Math.sin((w.kx * i + w.ky * j) / size * Math.PI * 2 + w.p) * w.w;
    const v = 128 + n / tw * 260;
    const o = (j * size + i) * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = clamp(v, 0, 255);
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

/* Two tileable close-up layers in one texture: R mown turf, drawn blade by
   blade, and G raked sand. Both average mid-grey, so they only add detail. */
export function detailCanvas(size = 512){
  let seed = 4711;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const layer = () => { const cv = document.createElement('canvas'); cv.width = cv.height = size; const c = cv.getContext('2d', { willReadFrequently: true });
    c.fillStyle = '#7c7c7c'; c.fillRect(0, 0, size, size); c.lineCap = 'round'; return c; };
  const turf = layer(), sand = layer();
  const wrap = (x, y, r, f) => { for (const dx of x < r ? [0, size] : x > size - r ? [0, -size] : [0]) for (const dy of y < r ? [0, size] : y > size - r ? [0, -size] : [0]) f(x + dx, y + dy); };
  for (let i = 0; i < 15000; i++){
    const x = rnd() * size, y = rnd() * size, a = rnd() * Math.PI * 2, L = size * (0.012 + rnd() * 0.022), k = i / 15000;
    const v = Math.round(52 + k * 95 + (rnd() - 0.5) * 80);
    turf.strokeStyle = `rgb(${v},${v},${v})`; turf.lineWidth = 1.1 + rnd() * 1.5;
    wrap(x, y, L + 3, (px, py) => { turf.beginPath(); turf.moveTo(px, py); turf.quadraticCurveTo(px + Math.cos(a) * L * 0.6, py + Math.sin(a) * L * 0.6, px + Math.cos(a + 0.5) * L, py + Math.sin(a + 0.5) * L); turf.stroke(); });
  }
  for (let i = 0; i < 26000; i++){
    const x = rnd() * size, y = rnd() * size, r = 0.5 + rnd() * rnd() * 1.6, v = Math.round(124 + (rnd() - 0.5) * 150);
    sand.fillStyle = `rgba(${v},${v},${v},0.55)`;
    wrap(x, y, 4, (px, py) => { sand.beginPath(); sand.arc(px, py, r, 0, 7); sand.fill(); });
  }
  const A = turf.getImageData(0, 0, size, size), B = sand.getImageData(0, 0, size, size).data;
  let ma = 0, mb = 0;
  for (let i = 0; i < B.length; i += 4){ ma += A.data[i]; mb += B[i]; }
  ma = 128 / (ma / (B.length / 4)); mb = 128 / (mb / (B.length / 4));
  for (let i = 0; i < B.length; i += 4){ A.data[i] = A.data[i] * ma; A.data[i + 1] = B[i] * mb; A.data[i + 2] = 128; }
  turf.putImageData(A, 0, 0);
  return turf.canvas;
}
