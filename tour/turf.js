/* ============================================================
   TURF — the long grass, blade by blade. A fixed set of tufts rides in
   three rings around the camera and wraps as it moves; the vertex shader
   looks up what grows under each tuft (height, thickness, colour) from
   the painted course, so blades always match the ground they stand on
   and nothing is stored per hole.
   ============================================================ */
import * as THREE from 'three';
import { mulberry32 } from './noise.js';
import { GRASS_MAX } from './paint.js';

// R: half-width of the ring in yards, n: tufts, blades and segments per tuft, w: blade width at the foot
const RINGS = [
  { R: 11, n: 24000, blades: 5, seg: 2, w: 0.017, spread: 0.13 },
  { R: 34, n: 36000, blades: 4, seg: 1, w: 0.042, spread: 0.26 },
  { R: 96, n: 52000, blades: 3, seg: 1, w: 0.14, spread: 0.55 }
];

function tuft({ blades, seg, w, spread }, seed){
  const rnd = mulberry32(seed), pos = [], side = [], bend = [], idx = [];
  for (let b = 0; b < blades; b++){
    const a = (b + rnd() * 0.7) / blades * Math.PI * 2, r = Math.sqrt(rnd()) * spread, x = Math.cos(a) * r, z = Math.sin(a) * r;
    const f = rnd() * Math.PI, cx = Math.cos(f) * w / 2, cz = Math.sin(f) * w / 2, H = 0.7 + rnd() * 0.45, L = 0.18 + rnd() * 0.4, o = pos.length / 3;
    const lx = Math.cos(f + Math.PI / 2) * L, lz = Math.sin(f + Math.PI / 2) * L;
    for (let s = 0; s < seg; s++){ const t = s / seg, k = 1 - t * 0.45; pos.push(x, t * H, z, x, t * H, z); side.push(-cx * k, -cz * k, cx * k, cz * k); bend.push(lx * t * t, lz * t * t, lx * t * t, lz * t * t); }
    pos.push(x, H, z); side.push(0, 0); bend.push(lx, lz);
    for (let s = 0; s < seg - 1; s++){ const q = o + s * 2; idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
    const q = o + (seg - 1) * 2; idx.push(q, q + 1, q + 2);
  }
  return { pos, side, bend, idx };
}

export class Turf {
  constructor(){
    this.group = new THREE.Group();
    const u = this.u = { uTime: { value: 0 }, uWind: { value: 0.5 }, uBall: { value: new THREE.Vector3(1e6, 0, 1e6) }, uMask: { value: null }, uSurf: { value: null },
      uHgt: { value: null }, uMin: { value: new THREE.Vector2() }, uMax: { value: new THREE.Vector2() }, uGrid: { value: new THREE.Vector3() }, uFine: { value: null }, uFineG: { value: new THREE.Vector3() }, uFineB: { value: new THREE.Vector4(1e6, 1e6, -1e6, -1e6) }, uFineO: { value: new THREE.Vector2() } };
    this.rings = RINGS.map((o, i) => {
      const g = new THREE.InstancedBufferGeometry(), t = tuft(o, 91 + i), rnd = mulberry32(400 + i);
      g.setAttribute('position', new THREE.Float32BufferAttribute(t.pos, 3));
      g.setAttribute('aSide', new THREE.Float32BufferAttribute(t.side, 2));
      g.setAttribute('aBend', new THREE.Float32BufferAttribute(t.bend, 2));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(t.pos.map((_, k) => k % 3 === 1 ? 1 : 0), 3));
      g.setIndex(t.idx);
      // jittered grid, shuffled so a smaller draw count thins evenly
      const m = Math.ceil(Math.sqrt(o.n)), cells = Array.from({ length: m * m }, (_, k) => k);
      for (let k = cells.length - 1; k > 0; k--){ const j = Math.floor(rnd() * (k + 1)); [cells[k], cells[j]] = [cells[j], cells[k]]; }
      const off = new Float32Array(o.n * 2), r4 = new Float32Array(o.n * 4);
      for (let k = 0; k < o.n; k++){ off[k * 2] = (cells[k] % m + rnd()) / m; off[k * 2 + 1] = (Math.floor(cells[k] / m) + rnd()) / m; for (let q = 0; q < 4; q++) r4[k * 4 + q] = rnd(); }
      g.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 2));
      g.setAttribute('aRnd', new THREE.InstancedBufferAttribute(r4, 4));
      g.instanceCount = o.n;
      const uc = { value: new THREE.Vector2() }, mat = this.material(u, uc, o.R, i, o.w);
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.renderOrder = 1;
      this.group.add(mesh);
      return { mesh, uc, R: o.R, n: o.n };
    });
    this.group.visible = false;
  }

  material(u, uc, R, i, w){
    const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
    m.customProgramCacheKey = () => 'turf' + i;
    m.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, u, { uCtr: uc });
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
          attribute vec2 aOff; attribute vec4 aRnd; attribute vec2 aBend; attribute vec2 aSide; varying vec3 vBlade;
          uniform float uTime; uniform float uWind; uniform vec3 uBall; uniform vec2 uCtr; uniform vec2 uMin; uniform vec2 uMax; uniform vec3 uGrid;
          uniform highp sampler2D uFine; uniform vec3 uFineG; uniform vec4 uFineB; uniform vec2 uFineO; uniform sampler2D uMask; uniform sampler2D uSurf; uniform highp sampler2D uHgt;`)
        .replace('#include <beginnormal_vertex>', `
          const float TR = ${R.toFixed(1)};
          vec2 tb = aOff * TR * 2.0; tb += TR * 2.0 * floor((uCtr - tb) / (TR * 2.0) + 0.5);
          vec2 tuv = (tb - uMin) / (uMax - uMin), te = abs(tb - uCtr) / TR;
          vec4 tm = texture2D(uMask, tuv);
          float ts = (1.0 - smoothstep(0.72, 1.0, max(te.x, te.y))) * step(aRnd.x, tm.g * 1.02) * step(0.0, min(tuv.x, tuv.y)) * step(max(tuv.x, tuv.y), 1.0);
          float th = tm.r * ${GRASS_MAX.toFixed(2)} * (0.62 + 0.62 * aRnd.y) * ts;
          float ball = distance(tb, uBall.xz); th *= mix(0.12, 1.0, smoothstep(0.12, 0.75, ball));
          th *= smoothstep(0.7, 2.0, distance(tb, cameraPosition.xz));                       // none right in front of the lens
          // the ground exactly as it is meshed
          vec2 gp = clamp((tb - uMin) / uGrid.z, vec2(0.0), uGrid.xy - 1.0001), gc = floor(gp), gf = gp - gc; ivec2 gi = ivec2(gc);
          vec2 ha = texelFetch(uHgt, gi, 0).rg, hb = texelFetch(uHgt, gi + ivec2(1, 0), 0).rg, hc = texelFetch(uHgt, gi + ivec2(0, 1), 0).rg, hd = texelFetch(uHgt, gi + ivec2(1, 1), 0).rg;
          vec2 hh = gf.x + gf.y <= 1.0 ? ha + (hb - ha) * gf.x + (hc - ha) * gf.y : hd + (hc - hd) * (1.0 - gf.x) + (hb - hd) * (1.0 - gf.y);
          vec3 objectNormal = normalize(vec3(ha.x - hb.x, uGrid.z, ha.x - hc.x));
          if (tb.x > uFineB.x && tb.y > uFineB.y && tb.x < uFineB.z && tb.y < uFineB.w){
            gp = (tb - uFineO) / uFineG.z; gc = floor(gp); gf = gp - gc; gi = ivec2(gc);
            float fa = texelFetch(uFine, gi, 0).r, fb = texelFetch(uFine, gi + ivec2(1, 0), 0).r, fc = texelFetch(uFine, gi + ivec2(0, 1), 0).r, fd = texelFetch(uFine, gi + ivec2(1, 1), 0).r;
            hh.x = 0.008 + (gf.x + gf.y <= 1.0 ? fa + (fb - fa) * gf.x + (fc - fa) * gf.y : fd + (fc - fd) * (1.0 - gf.x) + (fb - fd) * (1.0 - gf.y));
          }`)
        .replace('#include <begin_vertex>', `
          float tc = cos(aRnd.z * 6.2832), tn = sin(aRnd.z * 6.2832);
          // every ring reaches in to the camera, so a blade is only as wide as its distance calls for
          float wk = min(1.0, (0.009 + distance(tb, cameraPosition.xz) * 0.0023) / ${w.toFixed(3)});
          vec2 tp = (position.xz + aSide * wk) * mix(0.8, 1.25, aRnd.w) * step(0.004, th), tl = aBend * th * 1.5;
          vec2 tq = tp + tl; tq = vec2(tq.x * tc - tq.y * tn, tq.x * tn + tq.y * tc);
          float gust = sin(uTime * 1.6 + tb.x * 0.21 + tb.y * 0.17) * 0.6 + sin(uTime * 3.3 + tb.x * 0.7 - tb.y * 0.5 + aRnd.w * 3.0) * 0.25 + 0.35;
          float bow = gust * uWind * th * position.y * position.y * 0.55;
          vec3 transformed = vec3(tb.x + tq.x + bow, hh.x - 0.012 + position.y * th, tb.y + tq.y + bow * 0.5);
          vec3 tcol = texture2D(uSurf, tuv).rgb;
          vBlade = tcol * mix(0.62, 1.24, position.y) * (0.86 + 0.28 * aRnd.w) * hh.y;
          vBlade = mix(vBlade, vBlade * vec3(1.22, 1.1, 0.72), step(0.86, aRnd.y) * position.y * 0.8);    // the odd dry blade`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vBlade;')
        .replace('#include <color_fragment>', 'diffuseColor.rgb = vBlade;')
        .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
    };
    return m;
  }

  /* Point the blades at a freshly built hole. */
  setHole(terr, ao, surfTex, maskTex){
    const u = this.u, n = terr.nx * terr.nz, d = new Float32Array(n * 2);
    for (let i = 0; i < n; i++){ d[i * 2] = terr.heights[i]; d[i * 2 + 1] = ao[i]; }
    if (u.uHgt.value) u.uHgt.value.dispose();
    const t = new THREE.DataTexture(d, terr.nx, terr.nz, THREE.RGFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
    u.uHgt.value = t; u.uSurf.value = surfTex; u.uMask.value = maskTex;
    u.uMin.value.set(terr.minX, terr.minZ); u.uMax.value.set(terr.maxX, terr.maxZ); u.uGrid.value.set(terr.nx, terr.nz, terr.step);
  }

  setPatch(g, solid){
    const u = this.u;
    if (u.uFine.value) u.uFine.value.dispose();
    const t = new THREE.DataTexture(g.heights, g.nx, g.nz, THREE.RedFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
    u.uFine.value = t; u.uFineG.value.set(g.nx, g.nz, g.step); u.uFineO.value.set(g.minX, g.minZ); u.uFineB.value.copy(solid);
  }

  thin(k){ for (const r of this.rings) r.mesh.geometry.instanceCount = Math.round(r.n * k); }

  // the rings lead the camera a little, so few blades are wasted behind it
  follow(camera, dir){
    for (const r of this.rings) r.uc.value.set(camera.position.x + dir.x * r.R * 0.6, camera.position.z + dir.z * r.R * 0.6);
  }
}
