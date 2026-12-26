/* ============================================================
   FOLIAGE — procedural geometry for trees, bushes and rocks.
   Every builder is seeded, returns a non-indexed BufferGeometry with
   normals and vertex colours (baked occlusion, and snow where asked),
   and is drawn instanced, so a few variants dress a whole course.
   ============================================================ */
import * as THREE from 'three';
import { mulberry32 } from './noise.js';

const TAU = Math.PI * 2;
const sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function hash3(i, j, k, s){
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 1274126177) ^ Math.imul(s + 1, 1103515245);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// smooth lattice value noise in 3D, 0..1
export function noise3(x, y, z, s = 0){
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const f = t => t * t * (3 - 2 * t);
  const u = f(x - xi), v = f(y - yi), w = f(z - zi);
  let r = 0;
  for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++)
    r += hash3(xi + dx, yi + dy, zi + dz, s) * (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
  return r;
}

function build(pos, nor, col){
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}
const linear = (h, s, l) => new THREE.Color().setHSL(h, s, l);

/* A broadleaf crown: a central mass with lumps around it, roughened by
   noise. Normals are bent outward so it lights like a soft volume, and
   the inside and underside are darkened like a real canopy. ~unit radius. */
export function canopyGeometry(seed, o = {}){
  const { lumps = 7, seg = 10, rough = 0.3, squash = 0.86, spread = 0.52 } = o;
  const rnd = mulberry32(seed);
  const centres = [{ x: 0, y: 0.04, z: 0, r: 0.68 }];
  for (let i = 1; i < lumps; i++){
    const a = i / (lumps - 1) * TAU + rnd() * 0.9, el = -0.3 + rnd() * 0.95;
    centres.push({ x: Math.cos(a) * Math.cos(el) * spread, y: Math.sin(el) * spread * 0.8,
                   z: Math.sin(a) * Math.cos(el) * spread, r: 0.38 + rnd() * 0.24 });
  }
  const parts = [];
  for (const c of centres){
    const g = new THREE.SphereGeometry(c.r, seg, Math.max(5, seg - 3));
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++){
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const wx = c.x + x, wy = c.y + y, wz = c.z + z;
      const n = noise3(wx * 3.2, wy * 3.2, wz * 3.2, seed) * 0.62 + noise3(wx * 8, wy * 8, wz * 8, seed + 1) * 0.38;
      const k = 1 + (n - 0.5) * 2 * rough;
      p.setXYZ(i, c.x + x * k, (c.y + y * k) * squash, c.z + z * k);
    }
    g.computeVertexNormals();
    parts.push(g.toNonIndexed());
  }
  let maxR = 0, y0 = 1e9, y1 = -1e9;
  for (const g of parts){
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++){
      maxR = Math.max(maxR, Math.hypot(p.getX(i), p.getZ(i)));
      y0 = Math.min(y0, p.getY(i)); y1 = Math.max(y1, p.getY(i));
    }
  }
  const sc = 1.04 / maxR;
  const pos = [], nor = [], col = [];
  const v = new THREE.Vector3(), nv = new THREE.Vector3(), rv = new THREE.Vector3();
  for (const g of parts){
    const p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++){
      v.set(p.getX(i), p.getY(i), p.getZ(i));
      rv.set(v.x, v.y + 0.18, v.z).normalize();
      nv.set(n.getX(i), n.getY(i), n.getZ(i)).lerp(rv, 0.55).normalize();
      const yN = (v.y - y0) / (y1 - y0 || 1);
      const out = sstep(0.3, 0.98, v.length() / (maxR || 1));
      const sp = noise3(v.x * 9, v.y * 9, v.z * 9, seed + 2);
      const ao = (0.48 + 0.52 * Math.pow(yN, 0.8)) * (0.55 + 0.45 * out) * (0.84 + sp * 0.36) * 1.32;
      pos.push(v.x * sc, v.y * sc, v.z * sc);
      nor.push(nv.x, nv.y, nv.z);
      col.push(ao * (1 + (sp - 0.5) * 0.12), ao, ao * (1 - (sp - 0.5) * 0.14));
    }
  }
  return build(pos, nor, col);
}

/* A conifer: drooping, notched tiers of branches, y in [-0.5, 0.5] and
   base radius 1. With snow, the upper faces of each tier carry a white
   blanket (vertex colours are then the real colours, not just shading). */
export function pineGeometry(seed, o = {}){
  const { tiers = 6, seg = 12, snow = false } = o;
  const rnd = mulberry32(seed);
  const pos = [], nor = [], col = [];
  const green = linear(0.4, 0.38, 0.13), greenTip = linear(0.36, 0.36, 0.2), white = new THREE.Color(0.9, 0.93, 0.98);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
  const tri = (P, Q, R, cols, wantUp) => {
    a.set(...P); b.set(...Q); c.set(...R);
    fn.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).normalize();
    if ((fn.y > 0) !== wantUp){ [Q, R] = [R, Q]; [cols[1], cols[2]] = [cols[2], cols[1]]; fn.negate(); }
    for (const [k, V] of [P, Q, R].entries()){
      // bend toward the outward radial so tiers read as soft masses
      const rl = Math.hypot(V[0], V[2]) || 1;
      const nx = fn.x * 0.6 + V[0] / rl * 0.4, ny = fn.y * 0.6 + (wantUp ? 0.25 : -0.2), nz = fn.z * 0.6 + V[2] / rl * 0.4;
      const L = Math.hypot(nx, ny, nz) || 1;
      pos.push(...V); nor.push(nx / L, ny / L, nz / L); col.push(...cols[k]);
    }
  };
  const shade = (k, tip, white01) => {
    if (!snow) return [k, k, k];
    const base = tip ? greenTip : green;
    const r = base.r * k, g = base.g * k, bb = base.b * k;
    return [r + (white.r - r) * white01, g + (white.g - g) * white01, bb + (white.b - bb) * white01];
  };
  for (let t = 0; t < tiers; t++){
    const f = t / (tiers - 1);
    const yb = -0.5 + f * 0.8 + (rnd() - 0.5) * 0.02;
    const R = (1 - f * 0.84) * (0.92 + rnd() * 0.14);
    const yt = t === tiers - 1 ? 0.5 : yb + 0.24 + (1 - f) * 0.06;
    const ring = [];
    const off = rnd() * TAU;
    for (let i = 0; i < seg; i++){
      const ang = off + i / seg * TAU + (rnd() - 0.5) * 0.2;
      const tip = i % 2 === 0;
      const r = R * (tip ? 1 : 0.68) * (0.9 + rnd() * 0.2);
      ring.push({ p: [Math.cos(ang) * r, yb - (tip ? 0.05 + rnd() * 0.03 : 0), Math.sin(ang) * r], tip, snow: rnd() });
    }
    const apex = [0, yt, 0], under = [0, yb + 0.07, 0];
    const kTop = 0.78 + f * 0.32;
    for (let i = 0; i < seg; i++){
      const A = ring[i], B = ring[(i + 1) % seg];
      const sA = snow ? (A.tip ? A.snow * 0.2 : 0.3 + A.snow * 0.35) : 0, sB = snow ? (B.tip ? B.snow * 0.2 : 0.3 + B.snow * 0.35) : 0;
      tri(apex, A.p, B.p, [shade(kTop * 0.8, false, snow ? 0.7 : 0), shade(A.tip ? kTop * 1.18 : kTop * 0.9, A.tip, sA),
                           shade(B.tip ? kTop * 1.18 : kTop * 0.9, B.tip, sB)], true);
      tri(under, A.p, B.p, [shade(0.32, false, 0), shade(0.5, A.tip, 0), shade(0.5, B.tip, 0)], false);
    }
  }
  return build(pos, nor, col);
}

/* A palm frond: an arching spine with leaflets either side, along +x
   from the origin, length 1. Drawn double-sided. */
export function frondGeometry(seed){
  const rnd = mulberry32(seed);
  const pos = [], nor = [], col = [];
  const spine = s => [s, 0.22 * s - 0.62 * s * s, 0];
  const N = 16;
  for (let k = 1; k < N; k++){
    const s0 = k / N, s1 = Math.min(1, s0 + 0.075);
    const P0 = spine(s0), P1 = spine(s1);
    const L = 0.05 + 0.3 * Math.pow(Math.sin(Math.PI * s0), 0.7) * (0.85 + rnd() * 0.3);
    for (const side of [-1, 1]){
      const tip = [P0[0] + L * 0.45, P0[1] - L * (0.35 + rnd() * 0.15), side * L];
      const sh = 0.7 + s0 * 0.4;
      pos.push(...P0, ...P1, ...tip);
      for (let i = 0; i < 3; i++) nor.push(0, 1, 0);
      col.push(sh * 0.75, sh * 0.75, sh * 0.7, sh * 0.85, sh * 0.85, sh * 0.8, sh * 1.12, sh * 1.12, sh * 1.0);
    }
  }
  return build(pos, nor, col);
}

/* A weathered boulder: displaced, flat-bottomed, darker underneath. */
export function rockGeometry(seed){
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++){
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = noise3(x * 1.6 + 5, y * 1.6, z * 1.6, seed) * 0.7 + noise3(x * 4.5, y * 4.5, z * 4.5, seed + 3) * 0.3;
    const k = 0.72 + n * 0.62;
    x *= k; y *= k; z *= k;
    if (y < -0.25) y = -0.25 + (y + 0.25) * 0.15;
    p.setXYZ(i, x, y, z);
    const ao = (0.55 + 0.45 * sstep(-0.3, 0.7, y)) * (0.85 + noise3(x * 7, y * 7, z * 7, seed + 9) * 0.3) * 1.08;
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = ao;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/* Trunks with baked bark colour: 'bark' (darker at the foot), 'birch'
   (white with dark marks) or 'palm' (ringed). Base at y=0, height 1. */
export function trunkGeometry(kind, seed = 1, hi = true){
  const g = new THREE.CylinderGeometry(kind === 'palm' ? 0.2 : 0.15, kind === 'palm' ? 0.25 : 0.27, 1, hi ? 8 : 5, hi ? 6 : 2).translate(0, 0.5, 0);
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++){
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const a = Math.atan2(z, x);
    // a slight wander so trunks are not ruler-straight
    if (kind !== 'palm') p.setX(i, x + (noise3(0, y * 2.5, 0, seed) - 0.5) * 0.12);
    let k = 0.8 + 0.3 * sstep(0, 0.6, y) + (noise3(Math.cos(a) * 3, y * 6, Math.sin(a) * 3, seed) - 0.5) * 0.25;
    let r = k, gg = k, b = k;
    if (kind === 'birch'){
      const mark = noise3(Math.cos(a) * 4, y * 14, Math.sin(a) * 4, seed + 4) > 0.68;
      r = gg = b = mark ? 0.18 : 1.0 + (k - 0.95) * 0.3;
    } else if (kind === 'palm'){
      const ring = 0.82 + 0.18 * Math.abs(Math.sin(y * 30));
      r = gg = b = k * ring;
    }
    col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}


/* A crown of leaf cards over a set of lumps: soft, broken edges instead of a
   smooth blob. Unit radius; `flat` squashes it, `tall` draws it up into a flame. */
export function leafCrown(seed, { cards = 90, lumps = 6, flat = 1, tall = 0, size = 0.5 } = {}){
  const rnd = mulberry32(seed), cs = [[0, 0, 0, 0.62]];
  for (let i = 1; i < lumps; i++){ const a = i / (lumps - 1) * TAU + rnd(), r = 0.42 + rnd() * 0.14; cs.push([Math.cos(a) * r, (rnd() - 0.35) * 0.5, Math.sin(a) * r, 0.34 + rnd() * 0.16]); }
  const pos = [], nor = [], col = [], uv = [], n = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3(), q = new THREE.Vector3();
  for (let i = 0; i < cards; i++){
    let x, y, z, k;
    if (tall){
      const t = (i + rnd()) / cards, r = Math.pow(Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.92)), 0.75) * (1 - t * 0.35) * 0.82, a = i * 2.39996;
      x = Math.cos(a) * r; z = Math.sin(a) * r; y = (t - 0.5) * 2; n.set(x, 0.25, z).normalize(); k = 0.62 + 0.45 * t;
    } else {
      const c = cs[i % cs.length], h = 1 - 2 * ((i * 0.618034 + rnd() * 0.3) % 1), a = i * 2.39996 + rnd(), s = Math.sqrt(Math.max(0, 1 - h * h));
      x = c[0] + Math.cos(a) * s * c[3]; y = c[1] + h * c[3]; z = c[2] + Math.sin(a) * s * c[3]; n.set(x, y * 0.8 + 0.3, z).normalize(); k = 0.5 + 0.36 * (y + 0.7) + 0.2 * Math.min(1, Math.hypot(x, z));
      y *= flat;
    }
    // each card half faces out, half any way it likes
    q.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize().multiplyScalar(0.8).add(n).normalize();
    u.set(-q.z, 0, q.x); if (u.lengthSq() < 0.01) u.set(1, 0, 0); u.normalize(); v.crossVectors(q, u);
    const a = tall ? (rnd() - 0.5) * 0.7 : rnd() * TAU, c = Math.cos(a), s = Math.sin(a), w = size * (0.75 + rnd() * 0.5) * (tall ? 0.8 : 1), hh = tall ? w * 0.34 : w * (0.45 + 0.55 * flat);
    const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i1, j1]) => { const i2 = i1 * c - j1 * s, j2 = i1 * s + j1 * c;
      return [x + (u.x * i2 + v.x * j2) * w * 0.5, y + (u.y * i2 + v.y * j2) * hh * 0.5, z + (u.z * i2 + v.z * j2) * w * 0.5, (i1 + 1) / 2, (j1 + 1) / 2]; });
    k = Math.max(0.4, Math.min(1.15, k)) * (0.88 + rnd() * 0.24);
    for (const j of [0, 1, 2, 0, 2, 3]){ pos.push(P[j][0], P[j][1], P[j][2]); uv.push(P[j][3], P[j][4]); nor.push(n.x, n.y, n.z); col.push(k, k, k); }
  }
  const g = build(pos, nor, col);
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

/* A spray of leaves (or of needles) on a clear ground, light grey so each tree can tint it. */
export function leafTexture(needles){
  const S = 256, cv = document.createElement('canvas'), c = cv.getContext('2d'), rnd = mulberry32(needles ? 77 : 41); cv.width = cv.height = S;
  c.fillStyle = 'rgba(150,150,150,0.004)'; c.fillRect(0, 0, S, S);
  const N = needles ? 520 : 150;
  for (let i = 0; i < N; i++){
    const a = rnd() * TAU, r = Math.sqrt(rnd()) * S * 0.4, x = S / 2 + Math.cos(a) * r, y = S / 2 + Math.sin(a) * r, v = Math.round(120 + (i / N) * 95 + rnd() * 40);
    c.save(); c.translate(x, y); c.rotate(a + (rnd() - 0.5) * (needles ? 1.4 : 2.6)); c.fillStyle = `rgb(${v},${v},${Math.round(v * 0.93)})`;
    c.beginPath();
    if (needles) c.ellipse(0, 0, 15 + rnd() * 9, 1.7, 0, 0, TAU); else c.ellipse(0, 0, 12 + rnd() * 6, 4.6 + rnd() * 2.4, 0, 0, TAU);
    c.fill(); c.restore();
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.userData.shared = true;
  return t;
}

/* A spruce built of boughs: whorls of drooping branch cards up a trunk, each with its own load of
   snow. Unit height, standing on the origin; `w` is its spread. Two parts: wood and boughs. */
export function spruceParts(seed, hi = true){
  const rnd = mulberry32(seed), pos = [], nor = [], col = [], uv = [], W = 0.46 + rnd() * 0.08, tiers = hi ? 21 : 11;
  const quad = (P, T, N, C) => { for (const i of [0, 1, 2, 0, 2, 3]){ pos.push(...P[i]); uv.push(...T[i]); nor.push(...N[i]); col.push(C[i], C[i], C[i]); } };
  for (let t = 0; t < tiers; t++){
    const f = t / (tiers - 1), y = 0.1 + 0.86 * Math.pow(f, 0.95), R = W / 2 * Math.pow(1 - f, 0.82) * (0.9 + rnd() * 0.2) + 0.012, n = Math.max(3, Math.round((hi ? 10 : 8) * (1 - f * 0.6))), off = rnd() * TAU;
    const droop = 0.62 - f * 0.7;                                             // low boughs hang under their snow, the top ones still reach up
    for (let k = 0; k < n; k++){
      const a = off + (k + (rnd() - 0.5) * 0.5) / n * TAU, L = R * (0.82 + rnd() * 0.36), dr = droop + (rnd() - 0.5) * 0.22, wd = Math.min(0.12, L * 0.6 + 0.014), ca = Math.cos(a), sa = Math.sin(a), y0 = y + (rnd() - 0.5) * 0.02;
      const mid = [ca * L * 0.55, y0 - L * 0.55 * dr * 0.8, sa * L * 0.55], tip = [ca * L, y0 - L * dr * 0.95, sa * L], root = [ca * 0.004, y0 + 0.004, sa * 0.004];
      const v = rnd() < 0.5 ? 0 : 0.5, sg = [0.42, 0.82, 1.08];                      // two different boughs on the sheet; dark at the trunk, bright at the tips
      const N = s => { const q = [ca * 0.55 - sa * s * 0.35, 0.8, sa * 0.55 + ca * s * 0.35], m = Math.hypot(...q); return q.map(x => x / m); };
      // each bough is folded along its stem like a shallow roof
      for (const s of [-1, 1]){
        const e = (P, w, dn) => [P[0] - sa * s * w, P[1] - dn, P[2] + ca * s * w], ev = v + (s < 0 ? 0 : 0.5), cv = v + 0.25;
        quad([root, mid, e(mid, wd, wd * 0.85), e(root, wd * 0.55, wd * 0.4)], [[0, cv], [0.55, cv], [0.55, ev], [0, ev]], [N(0), N(0), N(s), N(s)], [sg[0], sg[1], sg[1], sg[0]]);
        quad([mid, tip, e(tip, wd * 0.55, wd * 0.5), e(mid, wd, wd * 0.85)], [[0.55, cv], [1, cv], [1, ev], [0.55, ev]], [N(0), N(0), N(s), N(s)], [sg[1], sg[2], sg[2], sg[1]]);
      }
    }
  }
  const leaves = build(pos, nor, col); leaves.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  // the trunk, and the dark heart of the tree: without it the sky shows through between the boughs
  const wp = [], wn = [], wc = [], add = (geo, c) => { geo = geo.toNonIndexed(); const P = geo.attributes.position, N = geo.attributes.normal; for (let i = 0; i < P.count; i++){ wp.push(P.getX(i), P.getY(i), P.getZ(i)); wn.push(N.getX(i), N.getY(i), N.getZ(i)); const k = 0.75 + 0.5 * noise3(P.getX(i) * 30, P.getY(i) * 22, P.getZ(i) * 30, seed); wc.push(c[0] * k, c[1] * k, c[2] * k); } };
  add(new THREE.CylinderGeometry(0.003, 0.017, 0.97, 7, 3).translate(0, 0.485, 0), [0.1, 0.065, 0.045]);
  const heart = new THREE.ConeGeometry(W * 0.3, 0.8, 9, 12).translate(0, 0.52, 0), hp = heart.attributes.position;
  for (let i = 0; i < hp.count; i++){ const k = 0.75 + 0.5 * noise3(hp.getX(i) * 40, hp.getY(i) * 40, hp.getZ(i) * 40, seed + 5); hp.setX(i, hp.getX(i) * k); hp.setZ(i, hp.getZ(i) * k); }
  heart.computeVertexNormals(); add(heart, [0.03, 0.05, 0.04]);
  const g = build(wp, wn, wc);
  return { wood: g, leaves, width: W };
}
/* Two spruce boughs seen from above, snow lying along the stems: real colours, not a tint. */
export function boughTexture(){
  const W = 512, H = 512, cv = document.createElement('canvas'), c = cv.getContext('2d'), rnd = mulberry32(61); cv.width = W; cv.height = H;
  c.fillStyle = 'rgba(52,74,60,0.004)'; c.fillRect(0, 0, W, H); c.lineCap = 'round';
  for (const y0 of [H * 0.25, H * 0.75]){
    const needles = (x0, y, x1, y1, len, snow, reach = 0.8) => {
      const n = Math.round(Math.hypot(x1 - x0, y1 - y) / 2.1), a = Math.atan2(y1 - y, x1 - x0);
      c.strokeStyle = '#3a2f26'; c.lineWidth = 2; c.beginPath(); c.moveTo(x0, y); c.lineTo(x1, y1); c.stroke();
      for (let i = 0; i < n; i++) for (const s of [-1, 1]){
        const t = i / n, px = x0 + (x1 - x0) * t, py = y + (y1 - y) * t, b = a + s * (0.75 + rnd() * 0.5), L = len * (0.7 + rnd() * 0.5) * (1 - t * 0.35), g = 0.7 + rnd() * 0.6;
        c.strokeStyle = `rgb(${Math.round(66 * g)},${Math.round(100 * g)},${Math.round(80 * g)})`; c.lineWidth = 1.5 + rnd(); c.beginPath(); c.moveTo(px, py); c.lineTo(px + Math.cos(b) * L, py + Math.sin(b) * L); c.stroke();
      }
      // snow settles on the stem and thins towards the needles' ends
      if (snow) for (let i = 0; i < n * 1.7; i++){ const t = Math.pow(rnd(), 1.3) * reach, r = (3 + rnd() * 7) * (1 - t * 0.45), v = 222 + rnd() * 33; c.fillStyle = `rgba(${v - 8},${v - 3},${v},${0.55 + rnd() * 0.45})`; c.beginPath(); c.ellipse(x0 + (x1 - x0) * t + (rnd() - 0.5) * 7, y + (y1 - y) * t + (rnd() - 0.5) * 9, r * 1.35, r, a, 0, TAU); c.fill(); }
    };
    for (let i = 0; i < 9; i++) for (const s of [-1, 1]){ const x = 14 + i / 9 * W * 0.86, L = (H * 0.21) * Math.pow(Math.sin(Math.PI * Math.min(1, 0.2 + i / 11.5)), 0.7) * (0.85 + rnd() * 0.3); needles(x, y0, x + L * 0.72, y0 + s * L, 21, rnd() < 0.5, 0.45); }
    needles(0, y0, W * 0.985, y0, 20, true);
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.userData.shared = true; return t;
}
