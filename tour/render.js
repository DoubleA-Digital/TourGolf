/* ============================================================
   RENDER — the three.js world: sky, terrain, green, water, trees, flag,
   ball, tracer, previews and particles. Holds no game rules.
   ============================================================ */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BALL_R, CUP_R, CUP_DEPTH, POLE_R, POLE_H } from './config.js';
import { paintRegion, detailCanvas, macroCanvas, groundColor } from './paint.js';
import { prepareHole, surfacePPY } from './prepare.js';
import { gradAt } from './course.js';
import { mulberry32, makeNoise } from './noise.js';
import { Sky, SKY_GLSL, noiseTexture } from './sky.js';
import { Turf } from './turf.js';
import { canopyGeometry, pineGeometry, frondGeometry, rockGeometry, trunkGeometry, leafCrown, leafTexture, spruceParts, boughTexture } from './foliage.js';

/* ---------- shared shader bits ---------- */
const patchU = { value: new THREE.Vector4(1e6, 1e6, -1e6, -1e6) };   // where the fine mesh round the green is solid
const pinU = { value: new THREE.Vector3(1e6, 1e6, 0) };        // the hole itself: x, z, radius
const groundU = { uSunXZ: { value: new THREE.Vector2(1, 0) }, uTreeSh: { value: null }, uShTone: { value: new THREE.Vector3(0.5, 0.55, 0.6) } };   // sun over the ground, and the trees' shadows on it
function addDetail(mat, detailTex, strength, edge, patch = false){
  mat.customProgramCacheKey = () => 'ground' + strength + (patch ? 'p' : '');
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { detailMap: { value: detailTex }, uMin: { value: new THREE.Vector2(edge.minX, edge.minZ) }, uMax: { value: new THREE.Vector2(edge.maxX, edge.maxZ) },
      uOuter: { value: new THREE.Color(edge.color).multiplyScalar(0.92) }, macroMap: { value: edge.macro }, maskMap: { value: edge.mask }, uPin: pinU, uPatch: patchU, ...groundU });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWPos; uniform sampler2D detailMap; uniform sampler2D maskMap; uniform sampler2D macroMap; uniform vec2 uMin; uniform vec2 uMax; uniform vec3 uOuter; uniform vec3 uPin; uniform vec4 uPatch; uniform vec2 uSunXZ; uniform sampler2D uTreeSh; uniform vec3 uShTone;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        if (distance(vWPos.xz, uPin.xy) < uPin.z) discard;                       // the cup is a real hole
        ${patch ? '' : 'if (vWPos.x > uPatch.x && vWPos.z > uPatch.y && vWPos.x < uPatch.z && vWPos.z < uPatch.w) discard;   // the coarse mesh would poke through hollows'}
        float dd = length(vWPos - cameraPosition);
        vec4 gm = texture2D(maskMap, (vWPos.xz - uMin) / (uMax - uMin));
        // three sizes of grain, each fading out before it would shimmer
        vec2 g1 = texture2D(detailMap, vWPos.xz * 0.83).rg, g2 = texture2D(detailMap, mat2(0.8, 0.6, -0.6, 0.8) * vWPos.xz * 0.19).rg, g3 = texture2D(detailMap, vWPos.zx * 0.043).rg;
        float k1 = 1.0 - smoothstep(5.0, 34.0, dd), k2 = (1.0 - smoothstep(30.0, 160.0, dd)) * 0.75, k3 = 0.5, longer = min(1.0, gm.r * 2.4);
        vec3 dt = mix(vec3(g1.r, g2.r, g3.r), vec3(g1.g, g2.g, g3.g), gm.b) * 2.0 - 1.0;
        float dg = dt.x * k1 + dt.y * k2 * (0.55 + 0.6 * longer) + dt.z * k3 * (0.3 + 0.9 * longer);
        if (gm.b > 0.5){
          // sand up close: grains, the rake's furrows and a few footprints, lit from the sun's side
          vec2 sp = vWPos.xz; float px = max(length(dFdx(sp)), length(dFdy(sp)));
          float grit = texture2D(detailMap, sp * 1.9).g * 1.1 + texture2D(detailMap, sp.yx * 0.93 + 0.3).g * 0.9 - 1.0;
          diffuseColor.rgb *= 1.0 + grit * 0.62 * (1.0 - smoothstep(0.002, 0.02, px));
          float lie = abs(normalize(cross(dFdx(vWPos), dFdy(vWPos))).y), level = smoothstep(0.8, 0.93, lie);           // nobody rakes, or walks up, a wall of sand
          if (gm.b > 0.85){
            // the rake goes over in passes, each a little off the last
            float sway = sin(dot(sp, vec2(0.7, 0.4))) + sin(dot(sp, vec2(-0.5, 0.9)) + 1.3), pass = floor(dot(sp, vec2(0.6, -0.8)) / 1.1 + sway * 0.35), an = 0.64 + (fract(pass * 0.618) - 0.5) * 0.4;
            vec2 rd = vec2(cos(an), sin(an)); float ph = (dot(sp, vec2(-rd.y, rd.x)) + sway * 0.05) * 6.2832 / 0.085;
            float fine = (1.0 - smoothstep(0.006, 0.022, px)) * level, sl = cos(ph) * (0.75 + 0.5 * texture2D(detailMap, sp * 0.4).g) * fine;
            vec2 g2 = vec2(-rd.y, rd.x) * sl * 0.52;
            float dk = 0.0;
            for (int q = 0; q < 2; q++){
              vec2 cs = (sp + float(q) * vec2(3.1, 7.7)) / 1.45, ci = floor(cs), h2 = fract(sin(vec2(dot(ci, vec2(127.1, 311.7)), dot(ci, vec2(269.5, 183.3)))) * 43758.5453);
              if (h2.x < 0.3 && level > 0.5){
                float fa = h2.y * 6.2832; vec2 d2 = (fract(cs) - 0.5 - (h2 - 0.5) * vec2(0.3, 0.4)) * 1.45; d2 = mat2(cos(fa), sin(fa), -sin(fa), cos(fa)) * d2;
                float nar = mix(0.044, 0.06, smoothstep(-0.06, 0.05, d2.x)); vec2 e = d2 / vec2(0.155, nar); float r2 = dot(e, e), in2 = 1.0 - smoothstep(0.55, 1.0, r2), rim = smoothstep(0.7, 1.0, r2) * (1.0 - smoothstep(1.0, 1.7, r2));
                vec2 gd = mat2(cos(fa), -sin(fa), sin(fa), cos(fa)) * (e / vec2(0.155, nar)) * 0.05;
                g2 = mix(g2, vec2(0.0), in2) + gd * (smoothstep(0.35, 0.8, r2) * (1.0 - smoothstep(0.8, 1.05, r2)) * 1.3 - rim * 0.9); dk += in2 * 0.13;
              }
            }
            diffuseColor.rgb *= clamp(1.0 + dot(g2, uSunXZ) * 0.62 - dk, 0.45, 1.5);
          }
        }
        diffuseColor.rgb *= max(0.35, 1.0 + dg * ${strength.toFixed(2)} * (1.0 + 0.5 * longer) * mix(1.0, 0.5, gm.b));
        ${patch ? '' : `
        // past the painted course the texture is only stretched edge pixels: use mottled ground instead
        float ex = max(max(uMin.x - vWPos.x, vWPos.x - uMax.x), max(uMin.y - vWPos.z, vWPos.z - uMax.y));
        float ew = smoothstep(-16.0, 2.0, ex);
        float m1 = texture2D(macroMap, vWPos.xz * 0.0061).r, m2 = texture2D(macroMap, vWPos.xz * 0.0013 + 0.37).r, m3 = texture2D(macroMap, vWPos.zx * 0.027).r;
        vec3 oc = uOuter * (0.62 + 0.42 * m1 + 0.36 * m2) * (0.8 + 0.4 * m3) * (1.0 + dg * 0.5);
        diffuseColor.rgb = mix(diffuseColor.rgb, oc, ew);`}`)
      // trees outside the live shadow map have theirs drawn once per hole, seen from above
      .replace('#include <lights_fragment_begin>', `
        float farSh = 1.0;
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          vec2 lc = abs(vDirectionalShadowCoord[0].xy - 0.5); farSh = smoothstep(0.455, 0.5, max(lc.x, lc.y));
        #endif
        float tsh = texture2D(uTreeSh, (vWPos.xz - uMin) / (uMax - uMin)).r * farSh;
        diffuseColor.rgb *= mix(vec3(1.0), uShTone, tsh);
        #include <lights_fragment_begin>`);
  };
}

/* Leaves: soft-edged cut-outs that keep their density with distance, lit as one
   rounded crown instead of a heap of cards, and stirred by the wind. */
const windU = { uTime: { value: 0 }, uWind: { value: 0.5 }, uSunV: { value: new THREE.Vector3(0, 1, 0) }, uSunC: { value: new THREE.Color(1, 1, 1) } };
function leafy(mat, cut, sway = 1, fill = 0.28){
  mat.vertexColors = true;
  mat.side = THREE.DoubleSide;
  if (cut){ mat.alphaTest = 0; mat.transparent = false; mat.alphaToCoverage = true; }
  mat.customProgramCacheKey = () => 'leaf' + cut + sway + fill;
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, windU);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; uniform float uWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec2 ip = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
          float lean = sin(uTime * 0.9 + ip.x * 0.13 + ip.y * 0.09) * 0.6 + sin(uTime * 2.3 + ip.x) * 0.22 + sin(uTime * 4.1 + position.x * 40.0 + position.z * 31.0) * 0.1;
          transformed.xz += vec2(0.8, 0.6) * lean * uWind * ${(0.011 * sway).toFixed(4)} * position.y * position.y;
        #endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSunV; uniform vec3 uSunC;')
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;')
      .replace('#include <alphatest_fragment>', cut ? `
        #ifdef USE_MAP
          vec2 ts = vec2(textureSize(map, 0)), tx = dFdx(vMapUv * ts), ty = dFdy(vMapUv * ts);
          float ml = max(0.0, 0.5 * log2(max(dot(tx, tx), dot(ty, ty))));
          float la = diffuseColor.a * (1.0 + min(ml, 6.0) * ${fill.toFixed(2)});
          diffuseColor.a = clamp((la - ${cut.toFixed(2)}) / max(fwidth(la), 0.02) + 0.5, 0.0, 1.0);
          ${fill < 0.1 ? 'diffuseColor.a = mix(diffuseColor.a, clamp(la * 1.35, 0.0, 1.0), smoothstep(0.8, 2.2, ml));   // a tiny picture of a tree: keep its thin parts as partial cover' : ''}
          if (diffuseColor.a < 0.06) discard;
        #endif` : '')
      // light coming through the leaves when you look towards the sun
      .replace('#include <opaque_fragment>', `
        float glow = pow(max(dot(normalize(vViewPosition), -uSunV), 0.0), 3.0);
        outgoingLight += diffuseColor.rgb * uSunC * glow * 0.32 * smoothstep(0.35, 0.95, vColor.g);
        gl_FragColor = vec4(outgoingLight, ${cut ? 'diffuseColor.a' : '1.0'});`);
  };
  return mat;
}
// normals pointing out of the crown and shade gathered inside it
function crown(parts){
  const box = new THREE.Box3(), c = new THREE.Vector3(), e = new THREE.Vector3(), v = new THREE.Vector3(), n = new THREE.Vector3(), o = new THREE.Vector3();
  for (const p of parts) if (p.mat.userData.foliage){ p.geo.computeBoundingBox(); box.union(p.geo.boundingBox); }
  if (box.isEmpty()) return;
  box.getCenter(c); box.getSize(e).multiplyScalar(0.5);
  for (const p of parts){
    const P = p.geo.attributes.position, N = p.geo.attributes.normal, col = new Float32Array(P.count * 3), fol = p.mat.userData.foliage;
    for (let i = 0; i < P.count; i++){
      v.fromBufferAttribute(P, i); o.copy(v).sub(c).divide(e);
      // how far out this leaf is, at its own height (a pine is a cone, not a ball)
      const up = (o.y + 1) / 2, ring = Math.min(1, Math.hypot(o.x, o.z) / Math.max(0.12, Math.sqrt(Math.max(0.02, 1 - o.y * o.y * 0.9)))), out = Math.max(ring, Math.min(1, Math.max(0, o.y)));
      const ao = fol ? (0.5 + 0.5 * out) * (0.72 + 0.36 * up) : 0.85 - 0.25 * up;
      col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = ao;
      if (fol){
        n.fromBufferAttribute(N, i); if (n.dot(o) < 0) n.negate();
        o.y = o.y * 0.7 + 0.35; o.normalize(); n.multiplyScalar(0.3).add(o).normalize(); N.setXYZ(i, n.x, n.y, n.z);
      }
    }
    p.geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  }
}

const POINT_VS = `
  attribute float size; attribute vec4 rgba; varying vec4 vC; uniform float pr;
  void main(){ vC = rgba; vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size * pr; gl_Position = projectionMatrix * mv; }`;
const POINT_FS = `
  varying vec4 vC;
  void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d);
    float a = smoothstep(0.5, 0.36, r); if (a <= 0.0) discard;
    gl_FragColor = vec4(vC.rgb, vC.a * a); }`;

class Dots {
  constructor(max, opts = {}){
    this.max = max;
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('rgba', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({ vertexShader: POINT_VS, fragmentShader: POINT_FS, transparent: true,
      depthWrite: false, depthTest: opts.depthTest !== false, uniforms: { pr: { value: 1 } },
      blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending });
    this.obj = new THREE.Points(this.geo, this.mat);
    this.obj.frustumCulled = false;
    this.obj.renderOrder = opts.order || 5;
    this.n = 0;
    this.geo.setDrawRange(0, 0);
  }
  clear(){ this.n = 0; this.geo.setDrawRange(0, 0); }
  push(x, y, z, r, g, b, a, s){
    if (this.n >= this.max) return;
    const i = this.n++;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.col[i * 4] = r; this.col[i * 4 + 1] = g; this.col[i * 4 + 2] = b; this.col[i * 4 + 3] = a;
    this.size[i] = s;
  }
  commit(){
    this.geo.setDrawRange(0, this.n);
    for (const k of ['position', 'rgba', 'size']) this.geo.attributes[k].needsUpdate = true;
  }
}

// height on a triangulated grid laid out like the terrain mesh (last row/column clamped to the edge)
function gridHeight(g, x, z){
  const { nx, nz, step, heights } = g;
  const fx0 = Math.max(0, Math.min(nx - 1.000001, (x - g.minX) / step));
  const fz0 = Math.max(0, Math.min(nz - 1.000001, (z - g.minZ) / step));
  const c = Math.min(nx - 2, Math.floor(fx0)), r = Math.min(nz - 2, Math.floor(fz0));
  const x0 = g.minX + c * step, z0 = g.minZ + r * step;
  const fx = Math.max(0, Math.min(1, (x - x0) / Math.max(1e-6, Math.min(g.maxX, x0 + step) - x0)));
  const fz = Math.max(0, Math.min(1, (z - z0) / Math.max(1e-6, Math.min(g.maxZ, z0 + step) - z0)));
  const a = heights[r * nx + c], b = heights[r * nx + c + 1], cc = heights[(r + 1) * nx + c], d = heights[(r + 1) * nx + c + 1];
  // the quad is split along the b-c diagonal
  return fx + fz <= 1 ? a + (b - a) * fx + (cc - a) * fz : d + (cc - d) * (1 - fx) + (b - d) * (1 - fz);
}

const SCALES = [1, 0.85, 0.72, 0.6];        // steps of render resolution
const SHADOW_R = 70;          // yards either side of the focus
const _q1 = new THREE.Quaternion(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();

/* horizon ridgelines per course: [radius, height, roughness, colours] */
const THEME_RIDGES = {
  pines: { layers: [
    { salt: 1, r: 5600, h: 760, base: 120, rough: 1, col: '#5f7f96', top: '#7f9bb0', snow: 0.8, haze: 0.4 },
    { salt: 2, r: 4300, h: 360, base: 40, rough: 0.8, col: '#2f5a45', top: '#4b7a5a', snow: 2, haze: 0.2 } ] },
  links: { layers: [
    { salt: 3, r: 5600, h: 300, base: 30, rough: 0.6, col: '#6f8288', top: '#8d9da2', snow: 2, haze: 0.42 },
    { salt: 4, r: 4300, h: 150, base: 15, rough: 0.45, col: '#55683f', top: '#768451', snow: 2, haze: 0.22 } ] },
  mesa: { layers: [
    { salt: 5, r: 5600, h: 560, base: 100, rough: 0.9, col: '#a9705a', top: '#c99a80', snow: 2, haze: 0.38, flat: 0.62 },
    { salt: 6, r: 4300, h: 320, base: 30, rough: 0.7, col: '#94492b', top: '#b8683f', snow: 2, haze: 0.16, flat: 0.55 } ] },
  maple: { layers: [
    { salt: 7, r: 5600, h: 420, base: 60, rough: 0.7, col: '#6b6f8a', top: '#8c8ea6', snow: 2, haze: 0.42 },
    { salt: 8, r: 4300, h: 240, base: 25, rough: 0.6, col: '#8a4a26', top: '#c9772e', snow: 2, haze: 0.18 } ] },
  cay: { layers: [
    { salt: 9, r: 5600, h: 220, base: -10, rough: 0.9, col: '#5d8f8a', top: '#7aa79a', snow: 2, haze: 0.5 },
    { salt: 10, r: 4300, h: 90, base: -20, rough: 0.5, col: '#2f7a46', top: '#4f9a52', snow: 2, haze: 0.25 } ] },
  frost: { layers: [
    { salt: 11, r: 5600, h: 1500, base: 200, rough: 1.25, col: '#5f6e86', top: '#7d8aa0', snow: 0.4, haze: 0.35 },
    { salt: 12, r: 4300, h: 700, base: 60, rough: 1, col: '#34503f', top: '#7c8890', snow: 0.5, haze: 0.15 } ] },
  sakura: { layers: [
    { salt: 13, r: 5600, h: 520, base: 80, rough: 0.9, col: '#6a5a8a', top: '#a07a9c', snow: 2, haze: 0.5 },
    { salt: 14, r: 4300, h: 240, base: 25, rough: 0.7, col: '#3e4f4c', top: '#b0708e', snow: 2, haze: 0.26 } ] },
  ember: { layers: [
    { salt: 15, r: 5600, h: 650, base: 80, rough: 1.1, col: '#4a4242', top: '#6c5d58', snow: 2, haze: 0.36 },
    { salt: 16, r: 4300, h: 300, base: 25, rough: 0.9, col: '#2d5532', top: '#4d7a3c', snow: 2, haze: 0.2 } ] },
  tuscan: { layers: [
    { salt: 17, r: 5600, h: 400, base: 60, rough: 0.55, col: '#8a6f92', top: '#b48ea4', snow: 2, haze: 0.46 },
    { salt: 18, r: 4300, h: 190, base: 20, rough: 0.4, col: '#76763c', top: '#b89a52', snow: 2, haze: 0.2 } ] }
};

// woods and scree on far hills, too fine for the mesh
function scree(m, amount){
  m.customProgramCacheKey = () => 'scree';
  m.onBeforeCompile = sh => {
    sh.uniforms.nT = { value: noiseTexture() }; sh.uniforms.hz = { value: amount };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vR;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvR = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vR; uniform sampler2D nT; uniform float hz;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 q = vec2(atan(vR.z, vR.x) * 26.0, vR.y * 0.0052), gx = dFdx(q), gy = dFdy(q);
        if (abs(gx.x) > 20.0) gx.x = 0.0; if (abs(gy.x) > 20.0) gy.x = 0.0;            // where the angle wraps
        float w = textureGrad(nT, q, gx, gy).b * 0.55 + textureGrad(nT, q * 3.1, gx * 3.1, gy * 3.1).b * 0.45;
        diffuseColor.rgb *= 1.0 + (w - 0.5) * hz * 2.0;`);
  };
  return m;
}
/* Rough ground on simple shapes (dunes): mottled in world space like the turf around them. */
function earthy(m){
  m.customProgramCacheKey = () => 'earth';
  m.onBeforeCompile = sh => {
    sh.uniforms.nT = { value: noiseTexture() };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vR;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvR = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vR; uniform sampler2D nT;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float a = texture2D(nT, vR.xz * 0.006).r, b = texture2D(nT, vR.zx * 0.05).g, c = texture2D(nT, vR.xz * 0.21).b;
        diffuseColor.rgb *= (0.62 + 0.5 * a + 0.28 * b) * (0.8 + 0.4 * c);`);
  };
  return m;
}

// a lone cone on the horizon: a smoking volcano, or a snow-capped peak
function bigPeak(seed, x, z, R, H, o, fogHex, sun){
  const rnd = mulberry32(seed);
  const pts = [];
  for (let i = 0; i <= 14; i++){
    const t = i / 14;
    pts.push(new THREE.Vector2(R * (0.1 + 0.9 * Math.pow(1 - t, 1.7)), t * H));
  }
  pts.push(new THREE.Vector2(R * 0.06, H * 0.95));
  const g = new THREE.LatheGeometry(pts, 64);
  const p = g.attributes.position, fog = new THREE.Color(fogHex), col = new THREE.Color(o.col), top = new THREE.Color(o.top);
  const snow = new THREE.Color(o.snowCol || '#f5f7fb'), lava = new THREE.Color('#ff6a1e');
  const ph = Array.from({ length: 4 }, () => rnd() * 6.28);
  const cols = [];
  for (let i = 0; i < p.count; i++){
    const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i), a = Math.atan2(vz, vx), t = vy / H;
    // gullies down the flanks
    const n = Math.sin(a * 9 + ph[0]) * 0.5 + Math.sin(a * 23 + ph[1]) * 0.3 + Math.sin(a * 51 + ph[2]) * 0.2;
    const k = 1 + n * 0.05 * (0.3 + t);
    p.setXYZ(i, vx * k, vy + Math.sin(a * 5 + ph[3]) * H * 0.015 * (1 - t), vz * k);
    // light the sunward flank, shade the far one
    const nl = Math.hypot(vx, vz) || 1, lit = sun ? (vx / nl * sun[0] + vz / nl * sun[2]) / (Math.hypot(sun[0], sun[2]) || 1) : 0;
    const streak = (0.9 + 0.1 * n) * (0.78 + 0.32 * lit);
    let c = col.clone().lerp(top, Math.pow(t, 1.4)).multiplyScalar(streak);
    if (o.snow){
      const line = 0.7 + n * 0.08;
      c.lerp(snow, Math.max(0, Math.min(1, (t - line) / 0.05)));
    }
    if (o.lava && t > 0.93) c.lerp(lava, 0.85);
    c.lerp(fog, (1 - t) * 0.7 * (o.haze ?? 0.5) + (o.haze ?? 0.5) * 0.15);
    cols.push(c.r, c.g, c.b);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const m = new THREE.Mesh(g, scree(new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, toneMapped: false }), 0.2));
  m.position.set(x, -60, z);
  m.renderOrder = -7;
  m.frustumCulled = false;
  return m;
}

/* A closed band of hills around the course: a real height field, lit from the
   course's sun, wooded or bare, fading into the haze towards its foot. */
function ridge(seed, cx, cz, L, T, sea){
  const nz = makeNoise(seed * 7 + 3), N = 1100, M = 14, sun = new THREE.Vector3(...T.sun).normalize();
  const fog = new THREE.Color(T.fog), col = new THREE.Color(L.col), top = new THREE.Color(L.top), snow = new THREE.Color('#f7f9fc'), foot = new THREE.Color(groundColor(T, T.outer)).lerp(fog, 0.72);
  const depth = 1100, pos = new Float32Array((N + 1) * (M + 1) * 3), cols = new Float32Array((N + 1) * (M + 1) * 3), hs = new Float32Array((N + 1) * (M + 1));
  const ringX = 9, loop = (a, f, o, q) => nz.fbm(Math.cos(a) * ringX * f + 40 + q, Math.sin(a) * ringX * f + 40 - q, o);
  for (let i = 0; i <= N; i++){
    const a = (i % N) / N * Math.PI * 2;
    let k = 0.5 + loop(a, 0.42, 3, 0) * 1.05 + loop(a, 1.5, 3, 9) * 0.32 * L.rough;
    k = Math.max(0.03, k);
    if (L.flat) k = Math.min(k, L.flat) + Math.max(0, k - L.flat) * 0.08;       // mesas: flat tops
    // no mountains over the sea
    if (sea){ const fac = Math.cos(a) * sea.x + Math.sin(a) * sea.z; k *= 1 - Math.max(0, Math.min(1, (fac - 0.1) * 2.2)); }
    for (let j = 0; j <= M; j++){
      const f = j / M, R = L.r + (f - 1) * depth * 0.5, o = i * (M + 1) + j;
      // spurs and gullies run down the face
      const g = 1 - Math.abs(loop(a + 0.05 * Math.sin(f * 5 + a * 31), 4.4, 2, 20 + f * 3.2)) * 2, g2 = 1 - Math.abs(loop(a + 0.02 * Math.sin(f * 9 + a * 57), 11, 2, 50 + f * 6.5)) * 2;
      const face = L.flat ? Math.pow(f, 0.45) : Math.pow(f, 1.12);
      const y = L.base + L.h * k * face + (g * 0.12 + g2 * 0.05) * L.h * Math.min(1, L.rough) * Math.sin(Math.PI * Math.min(1, f * 0.93)) * (L.flat ? 0.45 : 1) + g2 * L.h * 0.016 * L.rough * f;
      pos[o * 3] = cx + Math.cos(a) * R; pos[o * 3 + 1] = j ? y : -160; pos[o * 3 + 2] = cz + Math.sin(a) * R; hs[o] = y;
    }
  }
  const idx = [];
  for (let i = 0; i < N; i++) for (let j = 0; j < M; j++){ const o = i * (M + 1) + j, p = o + M + 1; idx.push(o, o + 1, p, o + 1, p + 1, p); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  const n = new THREE.Vector3(), c = new THREE.Color(), nrm = g.attributes.normal;
  for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++){
    const o = i * (M + 1) + j, f = j / M;
    n.fromBufferAttribute(nrm, o); if (n.y < 0) n.negate();
    const lit = Math.max(0, n.dot(sun)), up = (hs[o] - L.base) / L.h, a = (i % N) / N * Math.PI * 2;
    c.copy(col).lerp(top, Math.max(0, Math.min(1, up * 1.1 + loop(a, 7, 2, 80 + f) * 0.4)));
    if (L.flat) c.multiplyScalar(0.92 + 0.14 * Math.sin(hs[o] * 0.06));                       // banded rock
    if (L.snow < 1.5) c.lerp(snow, Math.max(0, Math.min(1, (up - L.snow * 0.9 + (n.y - 0.62) * 0.55) / 0.1)));
    c.multiplyScalar(0.5 + 0.72 * lit);
    c.lerp(fog, Math.min(0.92, L.haze * 0.8 + (1 - f) * (1 - f) * 0.3));
    c.lerp(foot, Math.max(0, 1 - f * 5) * 0.85);
    cols[o * 3] = c.r; cols[o * 3 + 1] = c.g; cols[o * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, toneMapped: false, side: THREE.DoubleSide });
  scree(m, (T.snow ? 0.2 : 0.34) * (1 - L.haze));
  const mesh = new THREE.Mesh(g, m);
  mesh.renderOrder = -8;
  mesh.frustumCulled = false;
  return mesh;
}

// a mesa: rough-sided, slightly tapered, with banded strata and a pale cap
function mesaGeometry(){
  const g = new THREE.CylinderGeometry(1, 1.18, 1, 14, 7).translate(0, 0.5, 0);
  const p = g.attributes.position, rnd = mulberry32(31);
  const jit = Array.from({ length: 15 }, () => 0.86 + rnd() * 0.26);
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++){
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const r = Math.hypot(x, z);
    if (r > 1e-4){
      const a = Math.atan2(z, x), seg = Math.round((a + Math.PI) / (Math.PI * 2) * 14) % 14;
      const k = jit[seg] * (1 + (y < 0.95 ? Math.sin(y * 23 + seg) * 0.03 : 0));
      p.setX(i, x * k); p.setZ(i, z * k);
    }
    const band = 0.84 + 0.16 * Math.sin(y * 31) + 0.08 * Math.sin(y * 11 + 1);
    const cap = y > 0.995 && r < 1.25 ? 1.22 : 1;
    const red = y < 0.35 ? 1.06 : 1;
    col[i * 3] = band * cap * red; col[i * 3 + 1] = band * cap; col[i * 3 + 2] = band * cap * (y > 0.6 ? 1.02 : 0.96);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/* ---------- the world ---------- */
export class World {
  constructor(canvas){
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.04, 9000);
    this.quality = 'high'; this.scale = 0; this._pace = { sum: 0, n: 0, calm: 0, up: 0 };
    this.t = 0;
    this.loadModels();

    // lights
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x446633, 1);
    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.scene.add(this.hemi, this.sun, this.sun.target);
    // real shadows near the action; a wide soft map that follows the camera
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const sc = this.sun.shadow;
    sc.mapSize.set(2048, 2048);
    sc.camera.left = sc.camera.bottom = -SHADOW_R; sc.camera.right = sc.camera.top = SHADOW_R;
    sc.camera.near = 1; sc.camera.far = 900;
    sc.bias = -0.0004; sc.normalBias = 0.04;
    this.shadowFocus = new THREE.Vector3();

    this.sky = new Sky(this.renderer);
    this.scene.add(this.sky.mesh);
    this.scene.fog = new THREE.Fog(0xcccccc, 120, 3100);       // aerial haze starts early, like real distance

    this.detailTex = new THREE.CanvasTexture(detailCanvas(512));
    this.detailTex.wrapS = this.detailTex.wrapT = THREE.RepeatWrapping;
    this.detailTex.colorSpace = THREE.NoColorSpace;
    this.detailTex.anisotropy = 8;
    this.macroTex = new THREE.CanvasTexture(macroCanvas(128));
    this.macroTex.wrapS = this.macroTex.wrapT = THREE.RepeatWrapping;
    this.macroTex.colorSpace = THREE.NoColorSpace;

    this.holeGroup = new THREE.Group();
    this.scene.add(this.holeGroup);
    this.sceneryGroup = new THREE.Group();
    this.scene.add(this.sceneryGroup);

    this.buildBall();
    this.buildTracer();
    this.buildAim();
    // aiming aids skip the depth test: a raised green's bank or a crest in the fairway
    // would otherwise swallow the end of the arc, and terrain or grass would bury a ground line
    this.groundDots = new Dots(400, { depthTest: false, order: 6 }); // putt read, rollout
    this.flow = new Dots(420);                       // green-reading flow
    this.parts = new Dots(900, { order: 6 });       // particles
    this.ambN = new Dots(700, { order: 4 });        // drifting petals and pollen
    this.ambA = new Dots(500, { order: 4, additive: true });   // embers
    this.scene.add(this.groundDots.obj, this.flow.obj, this.parts.obj, this.ambN.obj, this.ambA.obj);
    this.particles = [];
    this.buildTarget();
    this.turf = new Turf();
    this.scene.add(this.turf.group);
    const peg = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.003, 0.05, 8),
      new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.5 }));
    peg.visible = false;
    this.peg = peg;
    this.scene.add(peg);
    this.others = [];
    this.golfers = [];
    this.resize();
  }

  /* Modelled trees, each file a handful of trees; every tree becomes a list of { geo, mat } parts
     standing on the origin at unit height.
     - cherry trees: "Cherry Blossom Trees" by Jagobo (CC-BY-4.0), thinned in Blender
     - palms: "Realistic Palm Tree 2 Free" by Next Spring (25 palms, near) and
       "Realistic Palm Tree Low Poly" by Free Models. (5 palms, far / low quality), both CC-BY-4.0
     - oaks: "oak trees" by DJMaesen (CC-BY-4.0)
     - pines: "Pine tree" by Andriy Shekh; birches: "Birch Trees Pack | PS1 Low Poly" by Vova Truskov (both CC-BY-4.0) */
  loadModels(){
    this.treeModels = {};
    const loader = new GLTFLoader();
    const mats = {};
    const matFor = (m, kind) => {
      const fol = kind === 'palm' ? /leaf|1212/i.test(m.name) : kind === 'sakura' ? /foliage/i.test(m.name) : kind === 'birch' || /lea[fv]/i.test(m.name);
      const key = kind + (fol ? 'f' : 'b') + (m.map ? m.map.uuid : m.color.getHexString());
      if (mats[key]) return mats[key];
      let mm;
      if (kind === 'palm'){
        mm = new THREE.MeshLambertMaterial({ map: m.map, color: m.map ? 0xffffff : m.color, side: THREE.DoubleSide });
        if (fol) leafy(mm, 0.5, 1.5);
      } else if (kind !== 'sakura'){
        // oak, pine and birch leaves are alpha-cut cards; maple leaves are real geometry
        const cut = fol && (m.alphaTest > 0 || m.transparent);
        mm = new THREE.MeshLambertMaterial({ map: m.map, color: m.map ? 0xffffff : m.color, side: THREE.DoubleSide });
        if (fol) leafy(mm, cut ? 0.4 : 0);
      } else {
        // blossom glows a little, as petals do with low sun behind them
        mm = new THREE.MeshLambertMaterial({ map: m.map, side: THREE.DoubleSide,
          emissive: fol ? new THREE.Color('#ff8fa8').multiplyScalar(0.32) : new THREE.Color(0), emissiveMap: fol ? m.map : null });
        if (fol) leafy(mm, 0.42);
      }
      if (!fol){ mm.vertexColors = true; }
      if (m.map){ m.map.anisotropy = 8; m.map.userData.shared = true; }
      mm.userData.shared = true;
      mm.userData.foliage = fol;
      return (mats[key] = mm);
    };
    // which tree a mesh belongs to: the nearest ancestor whose name `re` matches
    const one = (url, name, kind, re) => new Promise(res => loader.load(url, g => {
      const trees = new Map();
      g.scene.updateMatrixWorld(true);
      g.scene.traverse(o => {
        if (!o.isMesh || /_Lit_/.test(o.name)) return;
        let root = o; while (root && !re.test(root.name)) root = root.parent;
        if (!root) return;
        const geo = o.geometry.clone().applyMatrix4(o.matrixWorld);
        if (!trees.has(root)) trees.set(root, []);
        trees.get(root).push({ geo, mat: matFor(o.material, kind) });
      });
      // one geometry per material per tree, so a leafy tree is two draw calls, not two hundred
      const list = [...trees.values()].map(parts => {
        const byMat = new Map();
        for (const p of parts){
          const g = p.geo.index ? p.geo.toNonIndexed() : p.geo;
          for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
          if (!g.attributes.normal) g.computeVertexNormals();
          if (!byMat.has(p.mat)) byMat.set(p.mat, []);
          byMat.get(p.mat).push(g);
        }
        return [...byMat].map(([mat, gs]) => ({ mat, geo: gs.length > 1 ? (mergeGeometries(gs.filter(g => g.attributes.uv)) || gs[0]) : gs[0] }));
      });
      for (const parts of list){
        // stand the tree on the origin: the middle of its base, then unit height
        let lo = Infinity, hi = -Infinity;
        for (const p of parts){ p.geo.computeBoundingBox(); lo = Math.min(lo, p.geo.boundingBox.min.y); hi = Math.max(hi, p.geo.boundingBox.max.y); }
        let cx = 0, cz = 0, n = 0;
        for (const p of parts){
          const P = p.geo.attributes.position;
          for (let i = 0; i < P.count; i++) if (P.getY(i) < lo + (hi - lo) * 0.03){ cx += P.getX(i); cz += P.getZ(i); n++; }
        }
        const k = 1 / (hi - lo);
        for (const p of parts){
          p.geo.translate(-(n ? cx / n : 0), -lo, -(n ? cz / n : 0)).scale(k, k, k);
          p.geo.computeBoundingSphere(); p.geo.userData.shared = true;
        }
        // crown spread at unit height, so a palm can be sized by its crown
        let w = 0;
        for (const p of parts){ p.geo.computeBoundingBox(); const b = p.geo.boundingBox; w = Math.max(w, b.max.x - b.min.x, b.max.z - b.min.z); }
        parts.width = w;
        crown(parts);
        parts.far = this.impostor(parts, w);
      }
      this.treeModels[name] = list;
      res();
    }, undefined, e => { console.warn('tree model', url, e); res(); }));        // no model: the procedural tree stands in
    this.modelsReady = Promise.all([
      one('models/sakura.glb', 'sakura', 'sakura', /tree\d/), one('models/sakura_lod.glb', 'sakuraLod', 'sakura', /tree\d/),
      one('models/palms/palm.gltf', 'palm', 'palm', /^M_Palm_P2_\d+$/), one('models/palms/palm_lod.gltf', 'palmLod', 'palm', /^Palm_Tree_By_Hamza_\d+$/),
      one('models/oak.glb', 'oak', 'oak', /^tree(small|medium|large)$/i),
      one('models/pine/scene.gltf', 'pine', 'pine', /^RootNode$/), one('models/birch/scene.gltf', 'birch', 'birch', /^Tree_Birch_T\d$/),

    ]).then(() => this.growSpruces());
  }

  /* Snow-laden spruces: our own, but handled exactly like the modelled trees. */
  growSpruces(){
    if (this.treeModels.spruce) return;
    const wood = new THREE.MeshLambertMaterial({ vertexColors: true }), bough = leafy(new THREE.MeshLambertMaterial({ map: boughTexture() }), 0.4, 0.5);
    bough.userData.foliage = true; wood.userData.shared = bough.userData.shared = true;
    const grow = hi => [11, 23, 37, 53].map(s => {
      const t = spruceParts(s, hi), parts = [{ geo: t.wood, mat: wood }, { geo: t.leaves, mat: bough }];
      parts.width = t.width; for (const p of parts){ p.geo.computeBoundingSphere(); p.geo.userData.shared = true; }
      return parts;
    });
    this.treeModels.spruce = grow(true); this.treeModels.spruceLod = grow(false);
    this.treeModels.spruce.forEach((t, i) => { t.far = this.treeModels.spruceLod[i].far = this.impostor(t, t.width); });
  }

  /* A stand-in for a distant tree: its picture on three crossed cards. A few
     hundred background trees then cost less than one modelled one. */
  impostor(parts, w){
    const W = Math.max(w, 0.2) * 1.04, H = 1.02, px = 256, py = Math.round(Math.min(512, 256 * Math.max(1, H / W)));
    const rt = new THREE.WebGLRenderTarget(px, py, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, samples: 4, colorSpace: THREE.SRGBColorSpace });
    const cam = new THREE.OrthographicCamera(-W / 2, W / 2, H - 0.01, -0.01, 0.1, 10); cam.position.set(0, 0, 5);
    const sc = new THREE.Scene(), mean = new THREE.Color('#5c6b3a');
    for (const p of parts){
      const m = new THREE.MeshBasicMaterial({ map: p.mat.map, color: p.mat.color, vertexColors: true, side: THREE.DoubleSide, alphaTest: p.mat.userData.foliage && p.mat.map ? 0.35 : 0 });
      sc.add(new THREE.Mesh(p.geo, m));
    }
    const r = this.renderer, old = r.getRenderTarget(), cc = new THREE.Color(), ca = r.getClearAlpha(); r.getClearColor(cc);
    // twice: once to learn the tree's own colour, then over that colour, so its edges carry no dark fringe
    for (let k = 0; k < 2; k++){
      r.setRenderTarget(rt); r.setClearColor(mean, 0); r.clear(); r.render(sc, cam);
      if (!k){
        const b = new Uint8Array(px * py * 4); r.readRenderTargetPixels(rt, 0, 0, px, py, b);
        let R = 0, G = 0, B = 0, n = 0; for (let i = 0; i < b.length; i += 4) if (b[i + 3] > 200){ R += b[i]; G += b[i + 1]; B += b[i + 2]; n++; }
        if (n) mean.setRGB(R / n / 255, G / n / 255, B / n / 255, THREE.SRGBColorSpace);
      }
    }
    r.setRenderTarget(old); r.setClearColor(cc, ca);
    sc.children.forEach(o => o.material.dispose());
    const pos = [], uv = [], nor = [], idx = [];
    for (let q = 0; q < 3; q++){
      const a = q / 3 * Math.PI, x = Math.cos(a), z = Math.sin(a), o = q * 4;
      for (const [s, t] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]){
        pos.push(x * s * W / 2, -0.01 + t * H, z * s * W / 2); uv.push((s + 1) / 2, t);
        const n = new THREE.Vector3(x * s * 0.8, 0.25 + t * 0.7, z * s * 0.8).normalize(); nor.push(n.x, n.y, n.z);
      }
      idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(new Array(36).fill(1), 3)); geo.setIndex(idx);
    geo.computeBoundingSphere(); geo.userData.shared = true;
    const mat = leafy(new THREE.MeshLambertMaterial({ map: rt.texture }), 0.42, 1, 0.06);
    mat.userData.shared = true; mat.userData.foliage = true;
    return [{ geo, mat }];
  }

  setQuality(q){
    this.quality = q; this.scale = 0; this._pace = { sum: 0, n: 0, calm: 0, up: 0 }; this.turf.thin(1);
    this.sun.castShadow = q === 'high';
    this.resize();
  }
  /* Keep it smooth: if frames run long for a couple of seconds, draw a little
     smaller with fewer grass blades; step back up once if there is room again. */
  pace(ms){
    const p = this._pace;
    if (ms > 250 || p.off) return;                          // a tab switch or a loading hitch says nothing
    p.sum += ms; p.n++;
    if (p.sum < 2000) return;
    const avg = p.sum / p.n; p.sum = p.n = 0;
    if (avg > 21 && this.scale < SCALES.length - 1){ if (!this.scale) p.first = avg; this.scale++; p.calm = 0; if (p.up) p.up = 2; }
    else if (avg > 21 && p.first && avg > p.first * 0.9){ this.scale = 0; p.off = true; }        // no gain at all: the screen itself is capped (30 Hz, battery saver), so stay sharp
    else if (avg < 17.4 && this.scale > 0 && ++p.calm > 12 && p.up < 2){ this.scale--; p.calm = 0; p.up = 1; }
    else return;
    this.turf.thin(SCALES[this.scale]);
    this.resize();
  }
  resize(){
    const w = window.innerWidth, h = window.innerHeight;
    const pr = Math.min(window.devicePixelRatio || 1, this.quality === 'high' ? 2 : 1.25) * SCALES[this.scale];
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    for (const d of [this.groundDots, this.flow, this.parts, this.ambN, this.ambA]) if (d) d.mat.uniforms.pr.value = pr;
    this.pr = pr;
  }

  setTheme(T){
    this.T = T;
    this.sky.setTheme(T, this.quality);
    const sd = new THREE.Vector3(...T.sun).normalize();
    this.sunDir = sd;
    groundU.uSunXZ.value.set(sd.x, sd.z).normalize().multiplyScalar(1.15 - sd.y * 0.5);
    { const sk = new THREE.Color(T.hemi[0]); groundU.uShTone.value.set(0.42 * sk.r, 0.47 * sk.g, 0.56 * sk.b).addScalar(0.03); }
    this.sun.position.copy(sd).multiplyScalar(400);      // light from the theme's sun, not straight down
    this.sun.color.set(T.sunColor);
    this.sun.intensity = T.sunI * 1.12;
    windU.uSunC.value.copy(this.sun.color).multiplyScalar(T.sunI * 0.32);
    this.hemi.color.set(T.hemi[0]);
    this.hemi.groundColor.set(T.hemi[1]);
    this.hemi.intensity = T.hemi[2];
    this.scene.fog.color.set(T.fog);
    this.setAmbient(T);
  }

  /* Things drifting in the air around the camera: blossom petals, embers, pollen. */
  setAmbient(T){
    this.ambN.clear(); this.ambA.clear();
    this.ambient = null;
    const A = T.ambient;
    if (!A) return;
    const rnd = mulberry32(73), n = Math.round(A.n * (this.quality === 'high' ? 1 : 0.45));
    const P = [];
    for (let i = 0; i < n; i++){
      const c = new THREE.Color(A.colors[i % A.colors.length]);
      P.push({ x: (rnd() - 0.5) * 140, y: rnd() * 50, z: (rnd() - 0.5) * 140, ph: rnd() * 6.28, sp: 0.6 + rnd() * 0.8,
               s: 0.7 + rnd() * 0.6, r: c.r, g: c.g, b: c.b, init: false });
    }
    this.ambient = { kind: A.kind, P, dots: A.kind === 'ember' ? this.ambA : this.ambN };
  }
  stepAmbient(dt, wind){
    const A = this.ambient;
    if (!A) return;
    const cam = this.camera.position, D = A.dots, BX = 70, t = this.t;
    const base = A.kind === 'petal' ? 26 : A.kind === 'ember' ? 20 : 10;
    const wx = 0.4 + wind * 0.12;
    D.clear();
    for (const p of A.P){
      if (!p.init){ p.x += cam.x; p.z += cam.z; p.y += cam.y - 15; p.init = true; }
      if (A.kind === 'petal'){
        p.x += (wx + Math.sin(t * 1.3 * p.sp + p.ph) * 0.9) * dt;
        p.y -= (0.55 + Math.sin(t * 2.1 + p.ph) * 0.25) * p.sp * dt;
        p.z += Math.cos(t * 1.1 * p.sp + p.ph) * 0.7 * dt;
      } else if (A.kind === 'ember'){
        p.x += (wx * 0.6 + Math.sin(t * 0.9 + p.ph) * 0.5) * dt;
        p.y += 0.9 * p.sp * dt;
        p.z += Math.cos(t * 0.7 + p.ph) * 0.5 * dt;
      } else {
        p.x += (wx * 0.4 + Math.sin(t * 0.5 * p.sp + p.ph) * 0.35) * dt;
        p.y += Math.sin(t * 0.8 + p.ph) * 0.2 * dt;
        p.z += Math.cos(t * 0.6 * p.sp + p.ph) * 0.35 * dt;
      }
      // keep the swarm in a box that travels with the camera
      if (p.x - cam.x > BX) p.x -= BX * 2; else if (p.x - cam.x < -BX) p.x += BX * 2;
      if (p.z - cam.z > BX) p.z -= BX * 2; else if (p.z - cam.z < -BX) p.z += BX * 2;
      const gy = this.terr ? this.groundAt(p.x, p.z) : 0;
      if (p.y < gy + 0.05 || p.y > cam.y + 40){ p.y = A.kind === 'ember' ? gy + 0.1 : cam.y + 15 + Math.random() * 20; }
      if (p.y < gy + 0.05) p.y = gy + 0.05;
      const dx = p.x - cam.x, dy = p.y - cam.y, dz = p.z - cam.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.01;
      let a = Math.min(1, d / 2) * (1 - Math.max(0, (d - 45) / 25));
      if (a <= 0.01) continue;
      if (A.kind === 'ember') a *= 0.55 + 0.45 * Math.sin(t * 7 * p.sp + p.ph);
      else if (A.kind === 'petal') a *= 0.75 + 0.25 * Math.sin(t * 4 * p.sp + p.ph);     // petals turning over
      D.push(p.x, p.y, p.z, p.r, p.g, p.b, a * (A.kind === 'pollen' ? 0.6 : 0.95), Math.min(16, Math.max(1.2, base * p.s / d)));
    }
    D.commit();
  }

  // a soft puff for smoke columns
  puffTexture(){
    if (this._puff) return this._puff;
    const cv = document.createElement('canvas'), c = cv.getContext('2d'), rnd = mulberry32(23); cv.width = cv.height = 256;
    for (let i = 0; i < 46; i++){
      const a = rnd() * 6.28, d = Math.sqrt(rnd()) * 74, x = 128 + Math.cos(a) * d, y = 128 + Math.sin(a) * d * 0.85, r = 22 + rnd() * 34, v = Math.round(205 + rnd() * 50 - (y - 60) * 0.28);
      const g = c.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(${v},${v},${v},0.34)`); g.addColorStop(1, `rgba(${v},${v},${v},0)`);
      c.fillStyle = g; c.fillRect(0, 0, 256, 256);
    }
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.userData.shared = true;
    return (this._puff = t);
  }

  /* ================= hole ================= */
  disposeHole(){
    const kill = g => {
      g.traverse(o => {
        if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
        if (o.material){
          const ms = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of ms){ if (m.map && !m.map.userData.shared) m.map.dispose(); if (!m.userData.shared) m.dispose(); }
        }
      });
      while (g.children.length) g.remove(g.children[0]);
    };
    kill(this.holeGroup);
    kill(this.sceneryGroup);
    this.flag = null;
  }

  buildHole(h, prep){
    this.disposeHole();
    this.h = h;
    pinU.value.set(h.pin.x, h.pin.z, CUP_R);
    this.seaMesh = null;
    // links and island holes run beside the sea, off one side and square to the line of the hole
    this.seaDir = null;
    if (h.T.sea){
      const dx = h.greenC.x - h.tee.x, dz = h.greenC.z - h.tee.z, L = Math.hypot(dx, dz) || 1;
      const side = mulberry32(h.seed + 4243)() < 0.5 ? -1 : 1;
      this.seaDir = { x: -dz / L * side, z: dx / L * side };
    }
    const T = h.T;
    this.setTheme(T);
    const b = h.bounds;
    if (!prep || prep.quality !== this.quality) prep = prepareHole(h, this.quality);

    /* ---- surface texture ---- */
    const painted = paintRegion(h, b, surfacePPY(this.quality), { noShadows: true }, prep.main);
    this.surfaceCanvas = painted.canvas;
    const tex = new THREE.CanvasTexture(painted.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.anisotropy = 16;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    // what grows where: blade height, thickness, sandiness
    const mask = new THREE.DataTexture(prep.main.mask, prep.main.W, prep.main.D);
    mask.minFilter = mask.magFilter = THREE.LinearFilter; mask.needsUpdate = true;
    if (this.maskTex) this.maskTex.dispose();
    this.maskTex = mask;

    /* ---- terrain mesh with a far skirt ---- */
    const { nx, nz, step, heights } = prep.terr;
    this.terr = { nx, nz, step, heights, minX: b.minX, minZ: b.minZ, maxX: b.maxX, maxZ: b.maxZ };
    const cols = nx + 2, rows = nz + 2;
    const pos = new Float32Array(cols * rows * 3);
    const uv = new Float32Array(cols * rows * 2);
    const W = b.maxX - b.minX, D = b.maxZ - b.minZ;
    const SK = 2600;
    let k = 0, u = 0;
    for (let r = 0; r < rows; r++){
      const zi = r === 0 ? b.minZ - SK : r === rows - 1 ? b.maxZ + SK : Math.min(b.maxZ, b.minZ + (r - 1) * step);
      const ri = Math.max(0, Math.min(nz - 1, r - 1));
      for (let c = 0; c < cols; c++){
        const xi = c === 0 ? b.minX - SK : c === cols - 1 ? b.maxX + SK : Math.min(b.maxX, b.minX + (c - 1) * step);
        const skirt = r === 0 || c === 0 || r === rows - 1 || c === cols - 1;
        const ci = Math.max(0, Math.min(nx - 1, c - 1));
        pos[k++] = xi;
        // on the sea side the land falls away to a shoreline instead of running to the horizon
        const toSea = skirt && this.seaDir && ((xi - (b.minX + b.maxX) / 2) * this.seaDir.x + (zi - (b.minZ + b.maxZ) / 2) * this.seaDir.z) > 0;
        pos[k++] = heights[ri * nx + ci] - (skirt ? (toSea ? 60 : 6) : 0);
        pos[k++] = zi;
        uv[u++] = Math.max(0, Math.min(1, (xi - b.minX) / W));
        uv[u++] = Math.max(0, Math.min(1, (zi - b.minZ) / D));
      }
    }
    const idx = new Uint32Array((cols - 1) * (rows - 1) * 6);
    k = 0;
    for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++){
      const a = r * cols + c, bb = a + 1, cc = a + cols, dd = cc + 1;
      idx[k++] = a; idx[k++] = cc; idx[k++] = bb;
      idx[k++] = bb; idx[k++] = cc; idx[k++] = dd;
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    tg.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    tg.setAttribute('color', new THREE.BufferAttribute(this.terrainShade(h, prep.terr, cols, rows), 3));
    tg.setIndex(new THREE.BufferAttribute(idx, 1));
    tg.computeVertexNormals();
    const tm = new THREE.MeshLambertMaterial({ map: tex, vertexColors: true });
    const outer = groundColor(T, T.outer);
    const edge = { minX: b.minX, minZ: b.minZ, maxX: b.maxX, maxZ: b.maxZ, color: outer, macro: this.macroTex, mask };
    addDetail(tm, this.detailTex, 0.4, edge);
    if (this.quality === 'high') this.turf.setHole(this.terr, this.ao, tex, mask);
    this.terrain = new THREE.Mesh(tg, tm);
    this.terrain.receiveShadow = true;
    this.holeGroup.add(this.terrain);

    /* ---- high-res green patch ---- */
    const gReg = prep.gReg, gr = gReg.r;
    const gp = paintRegion(h, gReg, 14, { edgeFade: 3, salt: 3, noShadows: true }, prep.green);
    const gtex = new THREE.CanvasTexture(gp.canvas);
    gtex.colorSpace = THREE.SRGBColorSpace; gtex.flipY = false; gtex.anisotropy = 16;
    const { gn, gs } = prep.gpatch, gH = prep.gpatch.heights;
    this.gpatch = { nx: gn, nz: gn, step: gs, heights: gH, minX: gReg.minX, minZ: gReg.minZ,
                    maxX: gReg.minX + gr * 2, maxZ: gReg.minZ + gr * 2, lift: 0.008 };
    patchU.value.set(gReg.minX + 3.1, gReg.minZ + 3.1, this.gpatch.maxX - 3.1, this.gpatch.maxZ - 3.1);
    if (this.quality === 'high') this.turf.setPatch(this.gpatch, patchU.value);
    const gpos = new Float32Array(gn * gn * 3), guv = new Float32Array(gn * gn * 2);
    k = 0; u = 0;
    for (let r = 0; r < gn; r++){
      const z = gReg.minZ + Math.min(gr * 2, r * gs);
      for (let c = 0; c < gn; c++){
        const x = gReg.minX + Math.min(gr * 2, c * gs);
        gpos[k++] = x; gpos[k++] = gH[r * gn + c] + 0.008; gpos[k++] = z;
        guv[u++] = (x - gReg.minX) / (gr * 2); guv[u++] = (z - gReg.minZ) / (gr * 2);
      }
    }
    const gidx = new Uint32Array((gn - 1) * (gn - 1) * 6);
    k = 0;
    for (let r = 0; r < gn - 1; r++) for (let c = 0; c < gn - 1; c++){
      const a = r * gn + c, bb = a + 1, cc = a + gn, dd = cc + 1;
      gidx[k++] = a; gidx[k++] = cc; gidx[k++] = bb; gidx[k++] = bb; gidx[k++] = cc; gidx[k++] = dd;
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.BufferAttribute(gpos, 3));
    gg.setAttribute('uv', new THREE.BufferAttribute(guv, 2));
    gg.setIndex(new THREE.BufferAttribute(gidx, 1));
    gg.computeVertexNormals();
    const gm = new THREE.MeshLambertMaterial({ map: gtex, transparent: true, polygonOffset: true,
                                               polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    addDetail(gm, this.detailTex, 0.24, edge, true);
    const greenMesh = new THREE.Mesh(gg, gm);
    greenMesh.receiveShadow = true;
    greenMesh.renderOrder = 1;
    this.holeGroup.add(greenMesh);
    this.gReg = gReg;
    this.gridPts = prep.grid;

    /* ---- water ---- */
    this.water = [];
    for (const p of h.ponds){
      // quads covering the pond plus a margin; the banks hide the rough edge
      const R = p.bound.r - 18, cell = 1;
      const verts = [];
      for (let z = -R; z < R; z += cell) for (let x = -R; x < R; x += cell){
        if (h.blobSD(p.circles, p.bound.x + x + cell / 2, p.bound.z + z + cell / 2) > 2.2) continue;
        verts.push(x, 0, z, x, 0, z + cell, x + cell, 0, z, x + cell, 0, z, x, 0, z + cell, x + cell, 0, z + cell);
      }
      const wg = new THREE.BufferGeometry();
      wg.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      const uvs = [];
      for (let i = 0; i < verts.length; i += 3) uvs.push(verts[i] / 40, verts[i + 2] / 40);
      wg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      // water depth at every vertex, against the ground as drawn
      const dep = new Float32Array(verts.length / 3);
      for (let i = 0; i < dep.length; i++) dep[i] = p.level - this.groundAt(p.bound.x + verts[i * 3], p.bound.z + verts[i * 3 + 2]);
      wg.setAttribute('aDepth', new THREE.BufferAttribute(dep, 1));
      wg.computeVertexNormals();
      const wm = this.waterMaterial(T);
      const w = new THREE.Mesh(wg, wm);
      w.position.set(p.bound.x, p.level, p.bound.z);
      w.renderOrder = 2;
      this.holeGroup.add(w);
      this.water.push(w);
    }

    /* ---- flag, cup, tee markers, stakes ---- */
    this.buildFlag(h);
    this.buildMarkers(h);

    /* ---- trees ---- */
    this.buildTrees(h.trees, this.holeGroup, T, 1, true);
    this.castTrees(h);
    this.buildScenery(h);

    /* ---- green grid for reading putts ---- */
    this.buildGreenGrid(h);
    this.flowSeed = mulberry32(h.seed + 99);
    this.flowP = [];
  }

  /* Baked ambient light for the terrain grid: hollows, bunker bowls and
     the ground under canopies sit in shade, crests catch a little more
     sky. Returned as vertex colours for the grid plus its skirt ring. */
  terrainShade(h, terr, cols, rows){
    const { nx, nz, step, heights } = terr;
    const out = new Float32Array(cols * rows * 3).fill(1);
    const ao = new Float32Array(nx * nz).fill(1);
    const H = (r, c) => heights[Math.max(0, Math.min(nz - 1, r)) * nx + Math.max(0, Math.min(nx - 1, c))];
    const n1 = Math.max(2, Math.round(4 / step)), n2 = Math.max(4, Math.round(12 / step));
    for (let r = 0; r < nz; r++) for (let c = 0; c < nx; c++){
      const y = heights[r * nx + c];
      const l1 = (H(r - n1, c) + H(r + n1, c) + H(r, c - n1) + H(r, c + n1)) / 4 - y;
      const l2 = (H(r - n2, c - n2) + H(r - n2, c + n2) + H(r + n2, c - n2) + H(r + n2, c + n2) +
                  H(r - n2, c) + H(r + n2, c) + H(r, c - n2) + H(r, c + n2)) / 8 - y;
      ao[r * nx + c] = Math.max(0.7, Math.min(1.06, 1 - l1 * 0.13 - l2 * 0.035));
    }
    // contact shade under trees: darkest at the trunk, fading past the drip line
    const b = h.bounds;
    for (const t of h.trees){
      if (t.kind === 'rock' || t.kind === 'cactus') continue;
      const R = t.r * (t.kind === 'palm' ? 1.1 : t.kind === 'gorse' ? 1.3 : 1.55), dark = t.kind === 'gorse' ? 0.25 : t.kind === 'palm' ? 0.22 : 0.38;
      const c0 = Math.floor((t.x - R - b.minX) / step), c1 = Math.ceil((t.x + R - b.minX) / step);
      const r0 = Math.floor((t.z - R - b.minZ) / step), r1 = Math.ceil((t.z + R - b.minZ) / step);
      for (let r = Math.max(0, r0); r <= Math.min(nz - 1, r1); r++) for (let c = Math.max(0, c0); c <= Math.min(nx - 1, c1); c++){
        const d = Math.hypot(b.minX + c * step - t.x, b.minZ + r * step - t.z) / R;
        if (d < 1) ao[r * nx + c] *= 1 - dark * (1 - d * d) * (1 - d * d);
      }
    }
    this.ao = ao;
    for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++){
      const v = ao[Math.min(nz - 1, r - 1) * nx + Math.min(nx - 1, c - 1)], o = (r * cols + c) * 3;
      out[o] = out[o + 1] = out[o + 2] = v;
    }
    return out;
  }

  /* Height of the terrain as it is drawn (the triangulated grid, not the
     analytic surface), so things resting on it never sink in or float. */
  groundAt(x, z){
    if (!this.terr) return this.h ? this.h.heightAt(x, z) : 0;
    const g = this.gpatch, q = patchU.value;
    if (g && x > q.x && x < q.z && z > q.y && z < q.w) return gridHeight(g, x, z) + g.lift;
    let y = gridHeight(this.terr, x, z);
    if (g && x > g.minX && x < g.maxX && z > g.minZ && z < g.maxZ) y = Math.max(y, gridHeight(g, x, z) + g.lift);
    return y;
  }

  // upload textures and compile shaders now, while the screen is faded out
  warm(){
    const hidden = [];
    this.scene.traverse(o => { if (!o.visible && o !== this.scene){ hidden.push(o); o.visible = true; } });
    try{ this.renderer.compile(this.scene, this.camera); this.render(); }catch(e){}
    for (const o of hidden) o.visible = false;
    this.scene.traverse(o => {
      const m = o.material;
      if (m && m.map && m.map.isTexture && this.renderer.initTexture) this.renderer.initTexture(m.map);
    });
  }

  /* Water that reads its own depth: pale and see-through in the shallows,
     dark in the middle, a broken foam line at the bank, and the real sky
     mirrored in moving ripples. Needs an aDepth attribute (yards). */
  waterMaterial(T, foam = true){
    const m = new THREE.MeshPhongMaterial({ color: '#ffffff', specular: 0x111111, shininess: 60, transparent: true });
    const u = { uDeep: { value: new THREE.Color(T.water).lerp(new THREE.Color(T.deep), T.clear ? 0 : 0.3).multiplyScalar(0.36) }, uShallow: { value: new THREE.Color(T.waterTop).lerp(new THREE.Color(T.clear ? T.sand : '#6b6244'), T.clear ? 0.15 : 0.6).multiplyScalar(T.clear ? 0.8 : 0.42) },
                uBank: { value: new THREE.Color(T.deep).multiplyScalar(0.35) }, uTime: windU.uTime, uWind: windU.uWind };
    m.customProgramCacheKey = () => 'water' + foam;
    m.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, u, this.sky.u);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aDepth; varying float vDepth; varying vec3 vWW;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDepth = aDepth; vWW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          varying float vDepth; varying vec3 vWW; uniform vec3 uDeep; uniform vec3 uShallow; uniform vec3 uBank; uniform float uTime; uniform float uWind; ${SKY_GLSL}
          vec3 ripple(vec2 p, float d){
            float s = ${foam ? '1.0' : '0.28'}, t = uTime;
            // a few real wave trains, so the slope is smooth however close you stand, with noise only to break their rhythm
            vec2 j = (texture2D(skyNoise, p * 0.011 * s + t * 0.004).rg - 0.5) * 5.0, w = vec2(0.0);
            float f = 1.1 * s, amp = 1.0;
            for (int i = 0; i < 6; i++){
              float an = 0.6 + float(i) * 2.17; vec2 dir = vec2(cos(an), sin(an));
              float ph = dot(p + j, dir) * f + t * sqrt(9.0 * f) * 0.55;
              w += dir * cos(ph) * amp / (1.0 + d * d * f * f * 0.00006);          // waves too fine for the screen fade out
              f *= 1.63; amp *= 0.86;
            }
            w *= (0.006 + 0.013 * uWind) * (0.55 + 0.9 * texture2D(skyNoise, p * 0.006 * s - t * 0.002).r) / (1.0 + d * ${foam ? '0.004' : '0.0012'});
            return normalize(vec3(w.x, 1.0, w.y));
          }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          float wd = distance(vWW, cameraPosition);
          vec3 wn = ripple(vWW.xz, wd), wv = normalize(vWW - cameraPosition), wr = reflect(wv, wn); wr.y = abs(wr.y);
          diffuseColor.rgb = mix(uShallow, uDeep, smoothstep(0.0, 1.3, vDepth));
          diffuseColor.a = mix(0.45, 0.95, smoothstep(0.0, 0.8, vDepth));`)
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);')
        .replace('#include <opaque_fragment>', `
          float fr = 0.03 + 0.97 * pow(1.0 - clamp(dot(-wv, wn), 0.0, 1.0), 5.0);
          vec3 mir = skyMirror(wr, 1.5 + min(3.0, wd * 0.02));
          ${foam ? 'mir = mix(uBank, mir, 0.35 + 0.65 * smoothstep(-0.02, 0.24, wr.y));' : ''}
          float gl = pow(max(dot(wr, sunDir), 0.0), 420.0);
          outgoingLight = mix(outgoingLight, mir, min(0.9, fr * 1.15)) + sunCol * gl * 2.4;
          diffuseColor.a = max(diffuseColor.a, min(0.96, fr * 1.4 + gl)) * smoothstep(-0.03, 0.02, vDepth);
          ${foam ? `float rip = texture2D(skyNoise, vWW.xz * 0.21 + uTime * 0.012).r, fo = (1.0 - smoothstep(0.01, 0.03 + rip * 0.07, vDepth)) * smoothstep(-0.02, 0.01, vDepth);
          outgoingLight = mix(outgoingLight, vec3(0.62, 0.68, 0.68), fo * 0.28); diffuseColor.a = max(diffuseColor.a, fo * 0.4);` : ''}
          #include <opaque_fragment>`);
    };
    return m;
  }

  buildFlag(h){
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(POLE_R, POLE_R * 1.25, POLE_H + CUP_DEPTH, 10),
      new THREE.MeshStandardMaterial({ color: '#f7f5ec', roughness: 0.35 }));
    pole.position.y = (POLE_H - CUP_DEPTH) / 2;
    const knob = new THREE.Mesh(new THREE.SphereGeometry(POLE_R * 1.9, 10, 8), pole.material);
    knob.position.y = POLE_H;
    // two bands of the flag's colour, as on a tour stick
    const bandM = new THREE.MeshStandardMaterial({ color: h.T.flag || '#ffd21f', roughness: 0.45 }), bandG = new THREE.CylinderGeometry(POLE_R * 1.12, POLE_R * 1.12, 0.26, 10);
    const bands = [0.62, 1.2].map(y => { const m = new THREE.Mesh(bandG, bandM); m.position.y = y; return m; });
    const fg = new THREE.PlaneGeometry(0.62, 0.42, 22, 8);
    fg.translate(0.31, 0, 0);
    const flagColor = h.T.flag || '#ffd21f';
    const fm = new THREE.MeshLambertMaterial({ color: flagColor, side: THREE.DoubleSide,
      emissive: new THREE.Color(flagColor), emissiveIntensity: 0.22 });
    const flag = new THREE.Mesh(fg, fm);
    flag.position.y = 2.33 - 0.22;
    const swing = new THREE.Group();
    swing.add(flag);
    g.add(pole, knob, ...bands, swing);
    pole.castShadow = flag.castShadow = true;
    g.position.set(h.pin.x, h.pin.y, h.pin.z);
    swing.rotation.y = Math.PI / 2 - h.wind.dir;
    this.flagBase = Float32Array.from(fg.attributes.position.array);
    this.flag = { group: g, mesh: flag, swing, geo: fg };
    this.holeGroup.add(g);

    // cup and liner, tilted to the green
    const n = gradAt(h, h.pin.x, h.pin.z);
    const normal = new THREE.Vector3(-n.x, 1, -n.z).normalize();
    const lip = 0.028, wall = new THREE.MeshLambertMaterial({ color: '#f4f6f2', side: THREE.BackSide }), soil = new THREE.MeshLambertMaterial({ color: '#4a3a28', side: THREE.BackSide });
    const cyl = (r, y0, y1, m) => { const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, y0 - y1, 40, 1, true), m); c.position.y = (y0 + y1) / 2; c.receiveShadow = true; return c; };
    const cupG = new THREE.Group();
    // a ring of cut soil under the turf, then the white liner down to its base
    const base = new THREE.Mesh(new THREE.CircleGeometry(CUP_R, 32).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#cfd3cc' }));
    base.position.y = -CUP_DEPTH - 0.004; base.receiveShadow = true;
    const rim = new THREE.Mesh(new THREE.RingGeometry(CUP_R * 0.985, CUP_R * 1.05, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#dfe8d8', transparent: true, opacity: 0.55, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    rim.position.y = 0.012; rim.renderOrder = 3;
    cupG.add(cyl(CUP_R * 1.004, 0.02, -lip, soil), cyl(CUP_R, -lip, -CUP_DEPTH - 0.004, wall), base, rim);
    cupG.position.set(h.pin.x, h.pin.y, h.pin.z);
    cupG.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
    this.holeGroup.add(cupG);
    this.cup = cupG;
  }
  // the stick quivers when a ball hits it
  shakePin(speed){ this.pinShake = Math.min(0.09, 0.012 + speed * 0.004); this.pinT = 0; }

  buildMarkers(h){
    const col = h.T.marker || '#1d5c2c';
    const mm = new THREE.MeshStandardMaterial({ color: col, roughness: 0.38 }), wm = new THREE.MeshStandardMaterial({ color: '#efe9da', roughness: 0.5 });
    // a turned wooden marker: foot, waist and a rounded head, with a pale ring
    const geo = new THREE.LatheGeometry([[0, 0], [0.1, 0], [0.108, 0.008], [0.108, 0.034], [0.1, 0.044], [0.1, 0.07], [0.096, 0.098], [0.084, 0.126], [0.062, 0.148], [0.034, 0.16], [0, 0.164]].map(p => new THREE.Vector2(...p)), 28);
    const ringG = new THREE.CylinderGeometry(0.1018, 0.1018, 0.013, 28).translate(0, 0.057, 0);
    const tb = h.teeBox;
    for (const side of [-1, 1]){
      const m = new THREE.Group(); m.add(new THREE.Mesh(geo, mm), new THREE.Mesh(ringG, wm)); m.children.forEach(o => { o.castShadow = o.receiveShadow = true; });
      const lx = side * 3.55, lz = -tb.hl * 0.86;            // ahead of the ball and clear of the controls
      const c = Math.cos(-tb.rot), s = Math.sin(-tb.rot);
      const x = tb.x + lx * c - lz * s, z = tb.z + lx * s + lz * c;
      m.position.set(x, this.groundAt(x, z) - 0.004, z);
      this.holeGroup.add(m);
    }
    // white out-of-bounds stakes
    const sm = new THREE.MeshLambertMaterial({ color: '#ffffff' });
    const sg = new THREE.CylinderGeometry(0.05, 0.05, 1, 5);
    const inst = new THREE.InstancedMesh(sg, sm, h.stakes.length);
    const M = new THREE.Matrix4();
    h.stakes.forEach((s, i) => { M.makeTranslation(s.x, s.y + 0.5, s.z); inst.setMatrixAt(i, M); });
    this.holeGroup.add(inst);
  }

  /* ---- trees: one InstancedMesh per part ---- */
  treeGeos(q = this.quality){
    this._tg = this._tg || {};
    if (this._tg[q]) return this._tg[q];
    const hi = q === 'high';
    const mk = g => { g.userData.shared = true; return g; };
    const many = (n, f) => Array.from({ length: n }, (_, i) => mk(f(i)));
    const cs = hi ? 9 : 7, lumps = hi ? 6 : 5;
    this._tg[q] = {
      trunk: mk(trunkGeometry('bark', 3, hi)), birch: mk(trunkGeometry('birch', 5, hi)), palmTrunk: mk(trunkGeometry('palm', 7, hi)),
      canopy: many(4, i => canopyGeometry(101 + i * 17, { lumps, seg: cs })),
      tall: many(2, i => canopyGeometry(211 + i * 13, { lumps: lumps - 1, seg: cs, squash: 1.25, spread: 0.42 })),
      bush: many(3, i => canopyGeometry(307 + i * 11, { lumps: 5, seg: hi ? 8 : 6, squash: 0.62, rough: 0.36 })),
      flat: many(2, i => canopyGeometry(401 + i * 7, { lumps: 6, seg: cs - 2, squash: 0.5, spread: 0.6 })),
      pine: many(3, i => pineGeometry(503 + i * 19, { tiers: hi ? 7 : 5, seg: hi ? 14 : 10 })),
      snowPine: many(3, i => pineGeometry(601 + i * 23, { tiers: hi ? 7 : 5, seg: hi ? 14 : 10, snow: true })),
      crown: many(4, i => leafCrown(911 + i * 17, { cards: hi ? 130 : 60, size: hi ? 0.5 : 0.68 })),
      pad: many(3, i => leafCrown(951 + i * 17, { cards: hi ? 96 : 48, flat: 0.8, size: hi ? 0.56 : 0.72 })),
      flame: many(3, i => leafCrown(991 + i * 17, { cards: hi ? 170 : 80, tall: 1, size: hi ? 0.9 : 1.2 })),
      frond: mk(frondGeometry(9)),
      rock: many(4, i => rockGeometry(701 + i * 29)),
      nut: mk(new THREE.SphereGeometry(0.16, 6, 5)),
      cactus: mk(new THREE.CapsuleGeometry(0.3, 1, 3, 10).translate(0, 0.5, 0)),
      arm: mk(new THREE.CapsuleGeometry(0.2, 1, 3, 8).translate(0, 0.5, 0)),
      mesa: mk(mesaGeometry()),
      dune: mk(new THREE.SphereGeometry(1, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2)),
      blossom: many(3, i => canopyGeometry(811 + i * 13, { lumps: lumps + 1, seg: cs, rough: 0.3 })),
      post: mk(new THREE.CylinderGeometry(0.12, 0.17, 1, 6).translate(0, 0.5, 0)),
      box: mk(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)),
      roof: mk(new THREE.ConeGeometry(0.72, 1, 4).rotateY(Math.PI / 4).translate(0, 0.5, 0)),
      flower: mk(new THREE.IcosahedronGeometry(0.4, 0))
    };
    return this._tg[q];
  }
  buildTrees(list, parent, T, scaleAll, shadows, detail, isFar){
    const G = this.treeGeos(detail);
    const parts = {};                 // key -> [{m, color}]
    const add = (key, geo, mat, m, color) => {
      key += '|' + geo.uuid;          // one InstancedMesh per geometry, or cones and blobs would share a shape
      (parts[key] = parts[key] || { geo, mat, items: [] }).items.push({ m, color });
    };
    const lam = (c, flat, side) => new THREE.MeshLambertMaterial({ color: c, flatShading: !!flat, vertexColors: true, side: side || THREE.FrontSide });
    const mats = this._tm || (this._tm = {
      trunk: lam('#6b4a32'), birchTrunk: lam('#ece8de'), palmTrunk: lam('#9a7d5a'), leaf: lam('#ffffff'),
      frond: lam('#ffffff', false, THREE.DoubleSide), cactus: lam('#ffffff', true), rock: lam('#ffffff', true),
      mesa: lam('#ffffff', true), dune: earthy(new THREE.MeshLambertMaterial({ color: '#ffffff' })), plain: new THREE.MeshLambertMaterial({ color: '#ffffff' }),
      solid: new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true }),
      glow: new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }),
      spray: leafy(new THREE.MeshLambertMaterial({ map: leafTexture(false) }), 0.42, 0.25), needle: leafy(new THREE.MeshLambertMaterial({ map: leafTexture(true) }), 0.4, 0.25)
    });
    mats.cactus.vertexColors = false;          // capsules carry no colour attribute
    for (const m of Object.values(mats)) m.userData.shared = true;
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P = new THREE.Vector3();
    const E = new THREE.Euler();
    const comp = (x, y, z, sx, sy, sz, ry = 0, rx = 0, rz = 0) => {
      E.set(rx, ry, rz); Q.setFromEuler(E); S.set(sx, sy, sz); P.set(x, y, z);
      return new THREE.Matrix4().compose(P, Q, S);
    };
    const hsl = (h, s, l) => new THREE.Color().setHSL(h, s, l);
    const pick = (arr, v) => arr[Math.floor(v * 997) % arr.length];
    for (const t of list){
      const sc = (t.scale || 1) * scaleAll;
      const v = t.tint;
      if ((t.kind === 'oak' || t.kind === 'maple' || t.kind === 'pine' || t.kind === 'birch' || t.kind === 'spruce') && this.treeModels && this.treeModels[t.kind]){
        // the modelled tree, sized by its crown like the palms
        const M = this.treeModels, lod = M[t.kind + 'Lod'];
        const set = (detail === 'low' || this.quality !== 'high') && lod ? lod : M[t.kind];
        let parts = set[Math.floor(v * 997) % set.length]; const wide = parts.width;
        if (parts.far && isFar && isFar(t)) parts = parts.far;
        const H = (t.kind === 'pine' ? t.trunk + t.r * 2.75 : t.kind === 'spruce' ? t.trunk + t.r * 3.1 : t.kind === 'birch' ? t.h + t.r * 0.6 : t.h + t.r * 0.8) * sc;
        const Wd = t.r * (t.kind === 'pine' || t.kind === 'spruce' ? 2 : 2.1) * sc;
        const sx = Math.min(H * 1.3, Math.max(H * 0.75, Wd / (wide || 1)));
        const m = comp(t.x, t.y - 0.1, t.z, sx, H, sx, t.rot);
        // the leaf texture is tinted per tree (colours above 1 brighten it): maples go red, orange or gold
        const b = 0.92 + ((v * 7.3) % 1) * 0.16;
        const leaf = t.kind === 'birch' || t.kind === 'spruce' ? new THREE.Color(b, b, b) : t.kind === 'pine' ? new THREE.Color(1.75 * b, 2.9 * b, 6 * b)
          : t.kind === 'oak' ? new THREE.Color(1.1 * b, 1.5 * b, 0.85 * b)
          : v < 0.4 ? new THREE.Color(1.7 * b, 0.72 * b, 0.55 * b) : v < 0.78 ? new THREE.Color(1.65 * b, 1.1 * b, 0.6 * b) : new THREE.Color(1.55 * b, 1.4 * b, 0.6 * b);
        for (const p of parts) add(p.mat.userData.foliage ? t.kind + 'Leaf' : t.kind + 'Bark', p.geo, p.mat, m, p.mat.userData.foliage ? leaf : null);
      } else if (t.kind === 'oak' || t.kind === 'maple'){
        let col, col2;
        if (t.kind === 'oak'){ col = hsl(0.26 + v * 0.05, 0.42, 0.24 + v * 0.06); col2 = hsl(0.25 + v * 0.05, 0.42, 0.28 + v * 0.05); }
        else {
          // fall colour: mostly reds and oranges, some gold, the odd one still green
          const hue = v < 0.38 ? 0.01 + v * 0.05 : v < 0.72 ? 0.06 + (v - 0.38) * 0.08 : v < 0.92 ? 0.11 + (v - 0.72) * 0.1 : 0.2;
          const lit = v < 0.38 ? 0.34 : 0.4;
          col = hsl(hue, 0.72, lit); col2 = hsl(hue + 0.015, 0.75, lit + 0.05);
        }
        add('trunk', G.trunk, mats.trunk, comp(t.x, t.y, t.z, sc, t.trunk * sc + t.r * 0.45, sc, t.rot));
        add('leaf', pick(G.canopy, v), mats.leaf, comp(t.x, t.y + t.h * sc, t.z, t.r * sc, t.r * 0.9 * sc, t.r * sc, t.rot), col);
        add('leaf', pick(G.canopy, v + 0.37), mats.leaf, comp(t.x + Math.cos(t.rot) * t.r * 0.42 * sc, t.y + (t.h + t.r * 0.3) * sc,
            t.z - Math.sin(t.rot) * t.r * 0.42 * sc, t.r * 0.6 * sc, t.r * 0.55 * sc, t.r * 0.6 * sc, t.rot * 2), col2);
      } else if (t.kind === 'pine' || t.kind === 'spruce'){
        const snow = t.kind === 'spruce';
        add('trunk', G.trunk, mats.trunk, comp(t.x, t.y, t.z, sc * 0.75, (t.trunk + t.r) * sc, sc * 0.75, t.rot));
        const col = snow ? new THREE.Color(1, 1, 1).multiplyScalar(0.92 + v * 0.1) : hsl(0.37 + v * 0.04, 0.42, 0.2 + v * 0.06);
        const hgt = (snow ? 3.1 : 2.75) * t.r;
        add('leaf', pick(snow ? G.snowPine : G.pine, v), mats.leaf,
            comp(t.x, t.y + (t.trunk * sc + hgt * sc * 0.5), t.z, t.r * sc, hgt * sc, t.r * sc, t.rot), col);
      } else if (t.kind === 'birch'){
        add('birch', G.birch, mats.birchTrunk, comp(t.x, t.y, t.z, sc * 0.65, (t.trunk + t.r * 0.6) * sc, sc * 0.65, t.rot));
        add('leaf', pick(G.tall, v), mats.leaf, comp(t.x, t.y + t.h * sc, t.z, t.r * 0.8 * sc, t.r * 0.95 * sc, t.r * 0.8 * sc, t.rot),
            hsl(0.21 + v * 0.05, 0.5, 0.34 + v * 0.06));
      } else if (t.kind === 'gorse'){
        add('leaf', pick(G.crown, v), mats.spray, comp(t.x, t.y + t.r * 0.3, t.z, t.r * sc, t.r * 0.62 * sc, t.r * sc, t.rot),
            v > 0.6 ? hsl(0.135, 0.72, 0.5) : hsl(0.24 + v * 0.04, 0.36, 0.32 + v * 0.06));
      } else if (t.kind === 'cactus'){
        const col = hsl(0.3, 0.35, 0.3 + v * 0.06);
        add('cactus', G.cactus, mats.cactus, comp(t.x, t.y, t.z, sc, t.trunk * sc * 0.8, sc), col);
        if (v > 0.25){
          const a = t.rot;
          const ox = Math.cos(a) * 0.5 * sc, oz = Math.sin(a) * 0.5 * sc;
          add('cactus', G.arm, mats.cactus, comp(t.x + ox, t.y + t.trunk * 0.38 * sc, t.z + oz, sc, t.trunk * 0.35 * sc, sc), col);
          add('cactus', G.arm, mats.cactus, comp(t.x + ox * 0.5, t.y + t.trunk * 0.38 * sc, t.z + oz * 0.5, sc * 0.9, 0.5 * sc, sc * 0.9, 0, 0, Math.PI / 2 * (Math.cos(a) > 0 ? 1 : -1)), col);
        }
      } else if (t.kind === 'rock'){
        const rk = T.rock || [0.05, 0.45, 0.42];
        add('rock', pick(G.rock, v), mats.rock, comp(t.x, t.y + t.r * 0.12, t.z, t.r * sc, t.r * 0.66 * sc, t.r * 0.88 * sc, t.rot, v * 0.3, v * 0.2),
            hsl(rk[0] + v * 0.03, rk[1], rk[2] + v * 0.1));
      } else if (t.kind === 'palm' && this.treeModels && (this.treeModels.palm || this.treeModels.palmLod)){
        // the modelled palm: near ones from the detailed set at high quality, everything else the light one
        const M = this.treeModels;
        const away = isFar && isFar(t);                                       // pictures are taken of the detailed palm: the light one's texture is far darker
        const set = (!away && (detail === 'low' || this.quality !== 'high') ? M.palmLod : M.palm) || M.palm || M.palmLod;
        let parts = set[Math.floor(v * 997) % set.length]; const wide = parts.width;
        if (parts.far && away) parts = parts.far;
        // height from the course's trunk, spread from its crown radius; a palm is only stretched so far
        const H = (t.trunk + t.r * 0.7) * sc, Wd = t.r * 2.1 * sc;
        const sx = Math.min(H * 1.3, Math.max(H * 0.75, Wd / (wide || 1)));
        const m = comp(t.x, t.y - 0.1, t.z, sx, H, sx, t.rot);
        const frond = new THREE.Color().setHSL(0.16 + v * 0.06, 0.3, 0.86 + v * 0.12);
        if (set === M.palmLod) frond.multiplyScalar(2.3); else if (away) frond.multiplyScalar(1.5);
        for (const p of parts) add(p.mat.userData.foliage ? 'palmLeaf' : 'palmBark', p.geo, p.mat, m, p.mat.userData.foliage ? frond : null);
      } else if (t.kind === 'palm'){
        // a curved trunk leaning away from the crown's base, then drooping fronds
        const segs = 4, lean = 0.12 + v * 0.3, seg = t.trunk * sc / segs;
        const dx = Math.cos(t.rot), dz = -Math.sin(t.rot);
        let reach = 0;
        for (let k = 0; k < segs; k++) reach += Math.sin(lean * (k + 0.5) / segs * 1.6) * seg;
        let px = t.x - dx * reach, py = t.y, pz = t.z - dz * reach;
        for (let k = 0; k < segs; k++){
          const a = lean * (k + 0.5) / segs * 1.6;
          add('trunk', G.palmTrunk, mats.palmTrunk, comp(px, py, pz, sc * (0.95 - k * 0.12), seg * 1.08, sc * (0.95 - k * 0.12), t.rot, 0, -a));
          px += dx * Math.sin(a) * seg; py += Math.cos(a) * seg; pz += dz * Math.sin(a) * seg;
        }
        const col = hsl(0.27 + v * 0.04, 0.55, 0.27 + v * 0.06), old = hsl(0.15, 0.45, 0.33);
        const n = 11;
        for (let k = 0; k < n; k++){
          const yaw = t.rot + k / n * Math.PI * 2 + v * 3, lift = -0.35 + ((k * 0.61 + v) % 1) * 0.6;
          const L = t.r * sc * (1.25 + ((k * 0.37) % 1) * 0.35);
          add('frond', G.frond, mats.frond, comp(px, py + 0.1, pz, L, L, L * (k % 4 === 0 ? 0.8 : 1), yaw, 0, lift), k % 5 === 2 ? old : col);
        }
        for (let k = 0; k < 3; k++)
          add('nut', G.nut, mats.plain, comp(px + Math.cos(k * 2.1) * 0.22, py - 0.15, pz + Math.sin(k * 2.1) * 0.22, sc, sc, sc), hsl(0.08, 0.5, 0.22));
      } else if (t.kind === 'mesa'){
        add('mesa', G.mesa, mats.mesa, comp(t.x, t.y, t.z, t.r, t.h, t.r * (0.8 + v * 0.4), t.rot),
            hsl(0.04 + v * 0.03, 0.5, 0.45 + v * 0.1));
      } else if (t.kind === 'dune'){
        add('dune', G.dune, mats.dune, comp(t.x, t.y - 2, t.z, t.r, t.h * 0.8, t.r * 0.7, t.rot),
            new THREE.Color(groundColor(T, T.outer)).multiplyScalar(0.9 + v * 0.2));
      } else if (t.kind === 'sakura' && this.treeModels && (detail === 'low' ? this.quality === 'high' && this.treeModels.sakuraLod : this.treeModels.sakura)){
        // the modelled tree: near trees get the full one unless quality is low, distant ones the light one
        const set = detail === 'low' || this.quality !== 'high' ? (this.treeModels.sakuraLod || this.treeModels.sakura) : this.treeModels.sakura;
        let parts = set[Math.floor(v * 997) % set.length]; const wide = parts.width;
        if (parts.far && isFar && isFar(t)) parts = parts.far;
        const H = (t.h + t.r * 0.55) * sc;
        const m = comp(t.x, t.y - 0.1, t.z, H, H, H, t.rot);
        const bloom = new THREE.Color().setHSL(0.96 + v * 0.03, 0.35, 0.9 + v * 0.1).multiplyScalar(1.75);
        for (const p of parts) add(p.mat.userData.foliage ? 'bloom' : 'bark', p.geo, p.mat, m, p.mat.userData.foliage ? bloom : null);
      } else if (t.kind === 'sakura'){
        // a dark, spreading trunk under three big clouds of blossom
        const col = hsl(0.94 + v * 0.025, 0.82, 0.72 + v * 0.06), col2 = hsl(0.955 + v * 0.02, 0.78, 0.8);
        add('trunk', G.trunk, mats.trunk, comp(t.x, t.y, t.z, sc * 0.85, t.trunk * sc + t.r * 0.35, sc * 0.85, t.rot), hsl(0.03, 0.25, 0.22));
        const dx = Math.cos(t.rot) * t.r * 0.45 * sc, dz = -Math.sin(t.rot) * t.r * 0.45 * sc;
        add('leaf', pick(G.blossom, v), mats.leaf, comp(t.x, t.y + t.h * sc, t.z, t.r * 1.05 * sc, t.r * 0.62 * sc, t.r * sc, t.rot), col);
        add('leaf', pick(G.blossom, v + 0.3), mats.leaf, comp(t.x + dx, t.y + (t.h - t.r * 0.15) * sc, t.z + dz, t.r * 0.62 * sc, t.r * 0.45 * sc, t.r * 0.62 * sc, t.rot * 2), col2);
        add('leaf', pick(G.blossom, v + 0.6), mats.leaf, comp(t.x - dx * 0.8, t.y + (t.h + t.r * 0.12) * sc, t.z - dz * 0.8, t.r * 0.55 * sc, t.r * 0.42 * sc, t.r * 0.55 * sc, t.rot * 3), col);
      } else if (t.kind === 'jpine'){
        // a leaning trunk with flat, layered pads of needles
        const lean = 0.25 + v * 0.2, dx = Math.cos(t.rot), dz = -Math.sin(t.rot);
        add('trunk', G.trunk, mats.trunk, comp(t.x, t.y, t.z, sc * 0.7, (t.trunk + t.r * 0.5) * sc, sc * 0.7, t.rot, 0, -lean), hsl(0.06, 0.2, 0.26));
        const col = hsl(0.33 + v * 0.03, 0.34, 0.34 + v * 0.06);
        for (let k = 0; k < 3; k++){
          const up = t.trunk * sc * (0.75 + k * 0.32), out = up * Math.sin(lean) + (k - 1) * t.r * 0.35 * sc;
          const rr = t.r * sc * (1 - k * 0.22);
          add('leaf', pick(G.pad, v + k * 0.3), mats.needle, comp(t.x + dx * out, t.y + up + t.r * 0.25 * sc, t.z + dz * out, rr, rr * 0.42, rr * 0.85, t.rot + k), col);
        }
      } else if (t.kind === 'lantern'){
        const stone = hsl(0.1, 0.05, 0.55 + v * 0.1);
        add('solid', G.post, mats.solid, comp(t.x, t.y, t.z, 1.4, 0.55, 1.4, t.rot), stone);
        add('solid', G.box, mats.solid, comp(t.x, t.y + 0.5, t.z, 0.5, 0.06, 0.5, t.rot), stone);
        add('glow', G.box, mats.glow, comp(t.x, t.y + 0.56, t.z, 0.3, 0.26, 0.3, t.rot), new THREE.Color(1.6, 1.1, 0.55));
        add('solid', G.roof, mats.solid, comp(t.x, t.y + 0.82, t.z, 0.75, 0.32, 0.75, t.rot), stone);
      } else if (t.kind === 'fern'){
        // tree fern: a straight furry stem and a crown of arching fronds
        add('trunk', G.palmTrunk, mats.palmTrunk, comp(t.x, t.y, t.z, sc * 0.9, t.trunk * sc, sc * 0.9, t.rot), hsl(0.07, 0.35, 0.28));
        const col = hsl(0.27 + v * 0.03, 0.6, 0.3 + v * 0.05), py = t.y + t.trunk * sc;
        for (let k = 0; k < 10; k++){
          const L = t.r * sc * (0.95 + ((k * 0.37) % 1) * 0.3);
          add('frond', G.frond, mats.frond, comp(t.x, py, t.z, L, L, L * 1.25, t.rot + k / 10 * Math.PI * 2, 0, 0.15 + ((k * 0.61 + v) % 1) * 0.35), col);
        }
      } else if (t.kind === 'ohia'){
        add('trunk', G.trunk, mats.trunk, comp(t.x, t.y, t.z, sc * 0.75, t.trunk * sc + t.r * 0.4, sc * 0.75, t.rot), hsl(0.05, 0.15, 0.25));
        add('leaf', pick(G.crown, v), mats.spray, comp(t.x, t.y + t.h * sc, t.z, t.r * sc, t.r * 0.75 * sc, t.r * sc, t.rot), hsl(0.27, 0.32, 0.36 + v * 0.06));
        // red lehua blossoms scattered over the crown
        for (let k = 0; k < 9; k++){
          const a = t.rot + k * 2.4, e = 0.3 + ((k * 0.43) % 1) * 0.9;
          add('flower', G.flower, mats.plain, comp(t.x + Math.cos(a) * Math.cos(e) * t.r * 0.92 * sc, t.y + t.h * sc + Math.sin(e) * t.r * 0.62 * sc,
              t.z + Math.sin(a) * Math.cos(e) * t.r * 0.92 * sc, sc, sc, sc, a), hsl(0.99, 0.85, 0.45));
        }
      } else if (t.kind === 'cypress'){
        // a tall dark flame: a pine cone squeezed thin
        add('trunk', G.trunk, mats.trunk, comp(t.x, t.y, t.z, sc * 0.45, t.trunk * sc + t.r, sc * 0.45, t.rot));
        const hgt = t.r * 3.6 * sc;
        add('leaf', pick(G.flame, v), mats.needle, comp(t.x, t.y + t.trunk * sc * 0.45 + hgt * 0.5, t.z, t.r * 0.72 * sc, hgt * 0.5, t.r * 0.72 * sc, t.rot),
            hsl(0.3 + v * 0.03, 0.34, 0.3 + v * 0.06));
      } else if (t.kind === 'olive'){
        // a gnarled leaning trunk under silvery grey-green pads
        add('trunk', G.trunk, mats.trunk, comp(t.x, t.y, t.z, sc * 0.95, t.trunk * sc + t.r * 0.3, sc * 0.95, t.rot, 0.15, 0.2), hsl(0.08, 0.18, 0.34));
        const col = hsl(0.2 + v * 0.03, 0.2, 0.47 + v * 0.06);
        add('leaf', pick(G.crown, v), mats.spray, comp(t.x, t.y + t.h * sc, t.z, t.r * sc, t.r * 0.7 * sc, t.r * 0.9 * sc, t.rot), col);
        add('leaf', pick(G.crown, v + 0.4), mats.spray, comp(t.x + Math.cos(t.rot) * t.r * 0.4 * sc, t.y + (t.h + t.r * 0.25) * sc,
            t.z - Math.sin(t.rot) * t.r * 0.4 * sc, t.r * 0.55 * sc, t.r * 0.42 * sc, t.r * 0.55 * sc, t.rot * 2), col.clone().offsetHSL(0, 0, 0.04));
      } else if (t.kind === 'vine'){
        add('leaf', pick(G.crown, v), mats.spray, comp(t.x, t.y + 0.5, t.z, t.r, 0.8, 0.6, t.rot), hsl(0.24 + v * 0.04, 0.42, 0.38 + v * 0.06));
      } else if (t.kind === 'villa'){
        const wall = hsl(0.09 + v * 0.02, 0.38, 0.78), roofC = hsl(0.035, 0.55, 0.42);
        add('solid', G.box, mats.solid, comp(t.x, t.y, t.z, t.r, t.h, t.r * 0.7, t.rot), wall);
        add('solid', G.roof, mats.solid, comp(t.x, t.y + t.h, t.z, t.r * 0.98, t.h * 0.35, t.r * 0.7, t.rot), roofC);
        if (v > 0.45){    // a little bell tower
          add('solid', G.box, mats.solid, comp(t.x + Math.cos(t.rot) * t.r * 0.35, t.y, t.z - Math.sin(t.rot) * t.r * 0.35, t.r * 0.28, t.h * 1.7, t.r * 0.28, t.rot), wall);
          add('solid', G.roof, mats.solid, comp(t.x + Math.cos(t.rot) * t.r * 0.35, t.y + t.h * 1.7, t.z - Math.sin(t.rot) * t.r * 0.35, t.r * 0.3, t.h * 0.3, t.r * 0.3, t.rot), roofC);
        }
      } else {     // palo verde
        add('trunk', G.trunk, mats.trunk, comp(t.x, t.y, t.z, sc * 0.6, (t.trunk + 0.4) * sc, sc * 0.6, t.rot));
        add('leaf', pick(G.flat, v), mats.leaf, comp(t.x, t.y + t.h * sc, t.z, t.r * sc, t.r * 0.7 * sc, t.r * sc, t.rot),
            hsl(0.2 + v * 0.04, 0.42, 0.36));
      }
    }
    for (const key in parts){
      const p = parts[key];
      const inst = new THREE.InstancedMesh(p.geo, p.mat, p.items.length);
      p.items.forEach((it, i) => {
        inst.setMatrixAt(i, it.m);
        if (it.color) inst.setColorAt(i, it.color);
        else inst.setColorAt(i, new THREE.Color(1, 1, 1));
      });
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingSphere();
      if (shadows){ inst.castShadow = true; inst.receiveShadow = true; }
      parent.add(inst);
    }
  }

  /* Every tree's shadow as it falls on the drawn ground, looked down on: one picture per hole. The
     live shadow map only covers what is near; this carries on where it stops, and is all that the
     low setting needs. */
  castTrees(h){
    const b = h.bounds, W = b.maxX - b.minX, D = b.maxZ - b.minZ, k = Math.min(this.quality === 'high' ? 4 : 2.5, 4096 / Math.max(W, D));
    if (this.treeSh) this.treeSh.dispose();
    const rt = this.treeSh = new THREE.WebGLRenderTarget(Math.round(W * k), Math.round(D * k), { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    const g = this.terr, tex = new THREE.DataTexture(g.heights, g.nx, g.nz, THREE.RedFormat, THREE.FloatType); tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
    const s = this.sunDir, slope = Math.min(4.5, 1 / Math.max(0.2, s.y)), run = new THREE.Vector2(-s.x * slope, -s.z * slope), made = [], sc = new THREE.Scene();
    for (const o of this.holeGroup.children) if (o.isInstancedMesh && o.castShadow){
      const m = new THREE.ShaderMaterial({ side: THREE.DoubleSide, depthTest: false, depthWrite: false, defines: o.material.map ? { CUT: 1 } : {},
        uniforms: { map: { value: o.material.map }, hgt: { value: tex }, run: { value: run }, lo: { value: new THREE.Vector2(b.minX, b.minZ) }, size: { value: new THREE.Vector2(W, D) }, grid: { value: new THREE.Vector3(g.nx, g.nz, g.step) } },
        vertexShader: `uniform highp sampler2D hgt; uniform vec2 run; uniform vec2 lo; uniform vec2 size; uniform vec3 grid; varying vec2 vU;
          float at(vec2 p){ return texelFetch(hgt, ivec2(clamp((p - lo) / grid.z + 0.5, vec2(0.0), grid.xy - 1.0)), 0).r; }
          void main(){ vU = uv; vec3 p = (instanceMatrix * vec4(position, 1.0)).xyz; vec2 q = p.xz;
            for (int i = 0; i < 4; i++) q = mix(q, p.xz + run * max(0.0, p.y - at(q)), i < 1 ? 1.0 : 0.7);          // walk down the sun's ray to the ground
            vec2 c = (q - lo) / size; gl_Position = vec4(c * 2.0 - 1.0, 0.0, 1.0); }`,
        fragmentShader: `uniform sampler2D map; varying vec2 vU; void main(){
          #ifdef CUT
            if (texture2D(map, vU).a < 0.4) discard;
          #endif
          gl_FragColor = vec4(1.0); }` });
      const c = new THREE.InstancedMesh(o.geometry, m, o.count); c.instanceMatrix = o.instanceMatrix; c.frustumCulled = false; sc.add(c); made.push(m);
    }
    const r = this.renderer, old = r.getRenderTarget(), cc = new THREE.Color(), ca = r.getClearAlpha(), sm = r.shadowMap.enabled; r.getClearColor(cc);
    r.shadowMap.enabled = false; r.setRenderTarget(rt); r.setClearColor(0x000000, 1); r.clear(); r.render(sc, new THREE.Camera()); r.setRenderTarget(old); r.setClearColor(cc, ca); r.shadowMap.enabled = sm;
    for (const m of made) m.dispose(); tex.dispose();
    groundU.uTreeSh.value = rt.texture;
  }

  /* ---- scenery outside the hole ---- */
  buildScenery(h){
    const rnd = mulberry32(h.seed + 4242);
    const b = h.bounds, T = h.T;
    const list = [];
    const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
    const hw = (b.maxX - b.minX) / 2, hd = (b.maxZ - b.minZ) / 2;
    const ringPoint = (near, far) => {
      // a point outside the playing area, roughly uniform around it
      const a = rnd() * Math.PI * 2;
      const d = near + rnd() * (far - near);
      const ex = Math.cos(a), ez = Math.sin(a);
      const k = 1 / Math.max(Math.abs(ex) / hw, Math.abs(ez) / hd);
      return { x: cx + ex * (k + d), z: cz + ez * (k + d) };
    };
    const inside = p => p.x > b.minX && p.x < b.maxX && p.z > b.minZ && p.z < b.maxZ;
    const hAt = (x, z) => h.heightAt(Math.max(b.minX, Math.min(b.maxX, x)), Math.max(b.minZ, Math.min(b.maxZ, z))) - 6;
    // links: the sea lies off one side of the hole, square to its line
    const sea = this.seaDir;
    const offSea = p => !sea || (p.x - cx) * sea.x + (p.z - cz) * sea.z < Math.abs(sea.x) * hw + Math.abs(sea.z) * hd + 40;
    if (h.theme === 'pines'){
      for (let i = 0; i < 520; i++){
        const p = ringPoint(-12, 420);
        const kind = rnd() < 0.6 ? 'pine' : 'oak';
        const r = kind === 'pine' ? 3.5 + rnd() * 2.5 : 5 + rnd() * 3;
        const trunk = kind === 'pine' ? 2 + rnd() : 3 + rnd();
        list.push({ x: p.x, z: p.z, y: p.x > b.minX && p.x < b.maxX && p.z > b.minZ && p.z < b.maxZ ? h.heightAt(p.x, p.z) : hAt(p.x, p.z),
                    kind, r, trunk, h: kind === 'pine' ? trunk + r * 1.5 : trunk + r * 0.75, rot: rnd() * 6, tint: rnd(),
                    scale: 1 + rnd() * 0.6 });
      }
    } else if (h.theme === 'links'){
      for (let i = 0; i < 90; i++){
        const p = ringPoint(30, 700);
        if (!offSea(p)) continue;
        list.push({ x: p.x, z: p.z, y: hAt(p.x, p.z), kind: 'dune', r: 30 + rnd() * 60, h: 6 + rnd() * 14, rot: rnd() * 6, tint: rnd() });
      }
      for (let i = 0; i < 160; i++){
        const p = ringPoint(-10, 200);
        if (!offSea(p)) continue;
        list.push({ x: p.x, z: p.z, y: hAt(p.x, p.z) + 5.5, kind: 'gorse', r: 1.5 + rnd() * 2, h: 1, rot: rnd() * 6, tint: rnd() });
      }
    } else if (h.theme === 'maple'){
      for (let i = 0; i < 480; i++){
        const p = ringPoint(-12, 420);
        const kind = rnd() < 0.72 ? 'maple' : 'pine';
        const r = kind === 'pine' ? 3.5 + rnd() * 2.5 : 4.5 + rnd() * 3;
        const trunk = kind === 'pine' ? 2 + rnd() : 2.6 + rnd();
        list.push({ x: p.x, z: p.z, y: inside(p) ? h.heightAt(p.x, p.z) : hAt(p.x, p.z),
                    kind, r, trunk, h: kind === 'pine' ? trunk + r * 1.5 : trunk + r * 0.75, rot: rnd() * 6, tint: rnd(),
                    scale: 1 + rnd() * 0.5 });
      }
    } else if (h.theme === 'cay'){
      for (let i = 0; i < 70; i++){
        const p = ringPoint(30, 600);
        if (!offSea(p)) continue;
        list.push({ x: p.x, z: p.z, y: hAt(p.x, p.z), kind: 'dune', r: 25 + rnd() * 50, h: 4 + rnd() * 9, rot: rnd() * 6, tint: rnd() });
      }
      for (let i = 0; i < 240; i++){
        const p = ringPoint(-10, 260);
        if (!offSea(p)) continue;
        const palm = rnd() < 0.75;
        list.push({ x: p.x, z: p.z, y: inside(p) ? h.heightAt(p.x, p.z) : hAt(p.x, p.z), kind: palm ? 'palm' : 'rock',
                    r: palm ? 2.8 + rnd() : 1.5 + rnd() * 2, trunk: 6 + rnd() * 4, h: 1, rot: rnd() * 6, tint: rnd(), scale: 1 + rnd() * 0.3 });
      }
    } else if (h.theme === 'frost'){
      for (let i = 0; i < 420; i++){
        const p = ringPoint(-12, 420);
        const kind = rnd() < 0.85 ? 'spruce' : 'rock';
        const r = kind === 'rock' ? 2 + rnd() * 5 : 3 + rnd() * 2;
        const trunk = 1.2 + rnd();
        list.push({ x: p.x, z: p.z, y: inside(p) ? h.heightAt(p.x, p.z) : hAt(p.x, p.z),
                    kind, r, trunk, h: trunk + r * 1.7, rot: rnd() * 6, tint: rnd(), scale: 1 + rnd() * 0.6 });
      }
    } else if (h.theme === 'sakura'){
      for (let i = 0; i < 460; i++){
        const p = ringPoint(-12, 420);
        const u = rnd(), kind = u < 0.62 ? 'sakura' : u < 0.97 ? 'jpine' : 'lantern';
        const r = kind === 'lantern' ? 0.55 : kind === 'jpine' ? 3 + rnd() * 1.5 : 4.5 + rnd() * 2.5;
        const trunk = kind === 'lantern' ? 0 : 2.2 + rnd();
        list.push({ x: p.x, z: p.z, y: inside(p) ? h.heightAt(p.x, p.z) : hAt(p.x, p.z), kind, r, trunk,
                    h: kind === 'jpine' ? trunk + r * 0.45 : trunk + r * 0.62, rot: rnd() * 6, tint: rnd(), scale: kind === 'lantern' ? 1 : 1 + rnd() * 0.5 });
      }
    } else if (h.theme === 'ember'){
      for (let i = 0; i < 80; i++){
        const p = ringPoint(30, 650);
        if (!offSea(p)) continue;
        list.push({ x: p.x, z: p.z, y: hAt(p.x, p.z), kind: 'dune', r: 30 + rnd() * 60, h: 5 + rnd() * 14, rot: rnd() * 6, tint: rnd() });
      }
      for (let i = 0; i < 300; i++){
        const p = ringPoint(-10, 300);
        if (!offSea(p)) continue;
        const u = rnd(), kind = u < 0.3 ? 'palm' : u < 0.55 ? 'fern' : u < 0.75 ? 'ohia' : 'rock';
        const r = kind === 'rock' ? 1.5 + rnd() * 4 : kind === 'ohia' ? 3.5 + rnd() * 1.5 : 2.4 + rnd();
        const trunk = kind === 'palm' ? 6 + rnd() * 4 : 2.2 + rnd() * 1.4;
        list.push({ x: p.x, z: p.z, y: inside(p) ? h.heightAt(p.x, p.z) : hAt(p.x, p.z), kind, r, trunk,
                    h: kind === 'ohia' ? trunk + r * 0.55 : trunk, rot: rnd() * 6, tint: rnd(), scale: 1 + rnd() * 0.3 });
      }
    } else if (h.theme === 'tuscan'){
      // vineyards in long rows on the slopes, avenues of cypress, olive groves and a farmhouse or two
      for (let blk = 0; blk < 7; blk++){
        const c = ringPoint(40, 380), rot = rnd() * Math.PI, rows = 6 + Math.floor(rnd() * 5);
        const ux = Math.cos(rot), uz = -Math.sin(rot);
        for (let r = 0; r < rows; r++) for (let k = 0; k < 9; k++){
          const along = (k - 4) * 5.5, across = (r - rows / 2) * 3.2;
          const p = { x: c.x + ux * along - uz * across, z: c.z + uz * along + ux * across };
          if (inside(p)) continue;
          list.push({ x: p.x, z: p.z, y: hAt(p.x, p.z) + 6, kind: 'vine', r: 2.6, h: 1, rot: rot, tint: rnd() });
        }
      }
      for (let i = 0; i < 300; i++){
        const p = ringPoint(-12, 420);
        const kind = rnd() < 0.45 ? 'cypress' : 'olive';
        const r = kind === 'cypress' ? 1.3 + rnd() * 0.6 : 3 + rnd() * 1.4, trunk = kind === 'cypress' ? 1.2 : 1.6 + rnd() * 0.6;
        list.push({ x: p.x, z: p.z, y: inside(p) ? h.heightAt(p.x, p.z) : hAt(p.x, p.z), kind, r, trunk,
                    h: kind === 'cypress' ? trunk + r * 2.7 : trunk + r * 0.55, rot: rnd() * 6, tint: rnd(), scale: 1 + rnd() * 0.5 });
      }
      for (let i = 0; i < 5; i++){
        const p = ringPoint(160, 700);
        list.push({ x: p.x, z: p.z, y: hAt(p.x, p.z) + 4, kind: 'villa', r: 14 + rnd() * 10, h: 7 + rnd() * 4, rot: rnd() * 6, tint: rnd() });
      }
    } else {
      for (let i = 0; i < 22; i++){
        const p = ringPoint(250, 1500);
        list.push({ x: p.x, z: p.z, y: hAt(p.x, p.z), kind: 'mesa', r: 50 + rnd() * 110, h: 35 + rnd() * 90, rot: rnd() * 6, tint: rnd() });
      }
      for (let i = 0; i < 260; i++){
        const p = ringPoint(-10, 380);
        const kind = rnd() < 0.55 ? 'cactus' : 'rock';
        list.push({ x: p.x, z: p.z, y: hAt(p.x, p.z) + 6, kind, r: kind === 'rock' ? 1.5 + rnd() * 4 : 0.42,
                    trunk: 2.5 + rnd() * 2.5, h: 1, rot: rnd() * 6, tint: rnd() });
      }
    }
    // background trees: lighter variants, and only pictures of trees well outside the course
    const reach = this.quality === 'high' ? 45 : 8;
    // a thinning belt of woodland between the course and the hills, so it never sits on a bare plain
    const woods = { pines: ['pine', 'oak'], maple: ['maple', 'pine'], frost: ['spruce', 'spruce'], sakura: ['sakura', 'pine'], tuscan: ['oak', 'cypress'], links: null }[h.theme];
    if (woods){
      const r2 = mulberry32(h.seed + 9191), many = this.quality === 'high' ? 900 : 260;
      for (let i = 0; i < many; i++){
        const a = r2() * Math.PI * 2, d = 380 + Math.pow(r2(), 1.4) * 1300, clump = Math.sin(a * 9 + h.seed) + Math.sin(a * 23 + d * 0.01);
        if (clump < -0.5 && r2() < 0.8) continue;
        const x = cx + Math.cos(a) * (d + hw * 0.6), z = cz + Math.sin(a) * (d + hd * 0.8);
        if (inside({ x, z })) continue;
        const kind = r2() < 0.62 ? woods[0] : woods[1], tall = kind === 'pine' || kind === 'spruce' || kind === 'cypress', r = tall ? (kind === 'cypress' ? 1.8 : 4 + r2() * 2) : 6 + r2() * 4, trunk = tall ? 1.6 : 3;
        list.push({ x, z, y: hAt(x, z), kind, r, trunk, h: tall ? trunk + r * 1.5 : trunk + r * 0.75, rot: r2() * 6, tint: r2(), scale: 1 + r2() * 0.6 });
      }
    }
    this.buildTrees(list, this.sceneryGroup, T, 1, false, 'low', t => t.x < b.minX - reach || t.x > b.maxX + reach || t.z < b.minZ - reach || t.z > b.maxZ + reach);

    // horizon: two ridgelines, the far one paler with distance
    const R = THEME_RIDGES[h.theme] || THEME_RIDGES.pines;
    for (const layer of R.layers) this.sceneryGroup.add(ridge(h.seed + layer.salt, cx, cz, layer, T, sea));
    if (sea) this.sceneryGroup.add(this.buildSea(h, sea));
    // a landmark on the skyline, standing beyond the green
    this.plume = null;
    if (T.volcano || T.peak){
      const dx = h.greenC.x - h.tee.x, dz = h.greenC.z - h.tee.z, L = Math.hypot(dx, dz) || 1;
      const a = Math.atan2(dz / L, dx / L) + (rnd() - 0.5) * 0.9;
      const px = cx + Math.cos(a) * 4000, pz = cz + Math.sin(a) * 4000;
      if (T.volcano){
        this.sceneryGroup.add(bigPeak(h.seed + 31, px, pz, 1300, 820, { col: '#3a3330', top: '#5a4c46', lava: true, haze: 0.45 }, T.fog, T.sun));
        // a column of smoke drifting off the summit, lit warm from beneath
        const map = this.puffTexture();
        this.plume = new THREE.Group();
        for (let i = 0; i < 9; i++){
          const f = i / 8;
          const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map, color: new THREE.Color('#ff9a5a').lerp(new THREE.Color('#8a817c'), Math.min(1, f * 2.5)),
            transparent: true, depthWrite: false, fog: false, opacity: 0.75 - f * 0.4 }));
          sp.material.userData.shared = false;
          const s = 200 + f * 700;
          sp.position.set(f * f * 700, 760 + f * 1000, f * 200);
          sp.scale.set(s, s * 0.6, 1);
          sp.renderOrder = -6;
          sp.userData.base = sp.position.clone();
          this.plume.add(sp);
        }
        this.plume.position.set(px, -60, pz);
        this.sceneryGroup.add(this.plume);
      } else {
        const pk = T.peak;
        this.sceneryGroup.add(bigPeak(h.seed + 37, px, pz, 1500, 900, { col: pk.col, top: pk.top, snow: pk.snow, snowCol: pk.snowCol, haze: 0.45 }, T.fog, T.sun));
      }
    }
  }

  // links holes run beside the sea: a big plane past one side of the course
  buildSea(h, sea){
    const b = h.bounds;
    const lvl = Math.min(h.heightAt(b.minX, b.minZ), h.heightAt(b.maxX, b.maxZ), h.heightAt(b.minX, b.maxZ), h.heightAt(b.maxX, b.minZ)) - 1.2;
    const m = this.waterMaterial({ ...h.T, water: h.T.seaColor || '#3f7486', waterTop: h.T.seaColor || '#3f7486' }, false);
    const g = new THREE.PlaneGeometry(9000, 9000);
    g.rotateX(-Math.PI / 2);
    g.setAttribute('aDepth', new THREE.BufferAttribute(new Float32Array(4).fill(20), 1));
    const w = new THREE.Mesh(g, m);
    const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
    const reach = Math.abs(sea.x) * (b.maxX - b.minX) / 2 + Math.abs(sea.z) * (b.maxZ - b.minZ) / 2;
    w.position.set(cx + sea.x * (reach + 4500 + 60), lvl, cz + sea.z * (reach + 4500 + 60));
    this.seaMesh = w;
    return w;
  }

  /* ---- green grid & slope flow ---- */
  buildGreenGrid(h){
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.gridPts, 3));
    const m = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.0, depthWrite: false });
    this.grid = new THREE.LineSegments(g, m);
    this.grid.renderOrder = 4;
    this.holeGroup.add(this.grid);
    this.gridOn = 0;
  }
  setGreenRead(on){ this.gridTarget = on ? 1 : 0; }

  stepFlow(dt){
    const h = this.h;
    if (!h) return;
    const target = this.gridTarget || 0;
    this.gridOn += (target - this.gridOn) * Math.min(1, dt * 5);
    this.grid.material.opacity = this.gridOn * 0.34;
    this.grid.visible = this.gridOn > 0.02;
    this.flow.clear();
    if (this.gridOn < 0.02){ this.flow.commit(); return; }
    const r = this.gReg, rnd = this.flowSeed;
    while (this.flowP.length < 380){
      this.flowP.push({ x: r.minX + rnd() * (r.maxX - r.minX), z: r.minZ + rnd() * (r.maxZ - r.minZ),
                        life: rnd() * 2.5, max: 2.5 });
    }
    for (const p of this.flowP){
      p.life += dt;
      const s = h.surfaceAt(p.x, p.z);
      if (p.life > p.max || (s !== 'green' && s !== 'fringe')){
        p.x = r.minX + rnd() * (r.maxX - r.minX); p.z = r.minZ + rnd() * (r.maxZ - r.minZ); p.life = 0;
        continue;
      }
      const g = gradAt(h, p.x, p.z, 0.2);
      const m = Math.hypot(g.x, g.z);
      const sp = 0.35 + m * 55;
      p.x -= g.x / (m || 1) * sp * dt; p.z -= g.z / (m || 1) * sp * dt;
      const a = Math.sin(Math.PI * p.life / p.max) * this.gridOn;
      // colour by steepness: white (flat) -> cyan -> magenta (fast)
      const st = Math.min(1, m / 0.035);
      this.flow.push(p.x, h.heightAt(p.x, p.z) + 0.03, p.z, 0.75 + st * 0.25, 1 - st * 0.55, 1, a, 5.5);
    }
    this.flow.commit();
  }

  /* ================= ball, tracer, target ================= */
  buildBall(){
    const bm = new THREE.MeshPhysicalMaterial({ map: this.ballTexture(), bumpMap: this.ballBump, bumpScale: 1.6, roughness: 0.34, metalness: 0, clearcoat: 0.5, clearcoatRoughness: 0.25 });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 40, 28), bm);
    this.ball.castShadow = true;
    this.ball.renderOrder = 7;
    this.scene.add(this.ball);
    const sm = new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.35, depthWrite: false,
                                             polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    this.ballShadow = new THREE.Mesh(new THREE.CircleGeometry(BALL_R * 1.15, 16), sm);
    this.ballShadow.rotation.x = -Math.PI / 2;
    this.ballShadow.renderOrder = 3;
    this.scene.add(this.ballShadow);
    // a glow sprite keeps a distant ball findable
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const c = cv.getContext('2d');
    const grd = c.createRadialGradient(32, 32, 2, 32, 32, 30);
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = grd; c.fillRect(0, 0, 64, 64);
    const st = new THREE.CanvasTexture(cv);
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: st, transparent: true, depthWrite: false,
      depthTest: false, sizeAttenuation: false, opacity: 0.0 }));
    this.glow.scale.set(0.03, 0.03, 1);
    this.glow.renderOrder = 9;
    this.scene.add(this.glow);
  }
  // dimples in a golden-spiral pattern, and a stamp so you can see it turn
  ballTexture(){
    const W = 1024, H = 512, bump = document.createElement('canvas'), skin = document.createElement('canvas');
    bump.width = skin.width = W; bump.height = skin.height = H;
    const b = bump.getContext('2d'), c = skin.getContext('2d'), N = 332;
    b.fillStyle = '#fff'; b.fillRect(0, 0, W, H); c.fillStyle = '#fcfcfa'; c.fillRect(0, 0, W, H);
    for (let i = 0; i < N; i++){
      const y = 1 - (i + 0.5) / N * 2, lat = Math.acos(y), lon = (i * 2.399963) % 6.283185, r = 0.093, sx = 1 / Math.max(0.12, Math.sin(lat));
      for (const o of [-W, 0, W]) for (const [g, dark] of [[b, true], [c, false]]){
        g.save(); g.translate(lon / 6.283185 * W + o, lat / Math.PI * H); g.scale(sx, 1);
        const R = r / Math.PI * H, gr = g.createRadialGradient(0, 0, 0, 0, 0, R);
        if (dark){ gr.addColorStop(0, '#333'); gr.addColorStop(0.72, '#777'); gr.addColorStop(1, 'rgba(255,255,255,0)'); }
        else { gr.addColorStop(0, 'rgba(150,158,166,0.42)'); gr.addColorStop(0.8, 'rgba(170,176,182,0.3)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); }
        g.fillStyle = gr; g.beginPath(); g.arc(0, 0, R, 0, 7); g.fill(); g.restore();
      }
    }
    c.fillStyle = '#1b2a22'; c.font = '800 34px sans-serif'; c.textAlign = 'center';
    for (const x of [W * 0.25, W * 0.75]){ c.fillText('TOUR', x, H / 2 + 12); c.fillStyle = '#c62f2f'; c.fillRect(x - 74, H / 2 + 24, 148, 5); c.fillStyle = '#1b2a22'; }
    this.ballBump = new THREE.CanvasTexture(bump);
    const t = new THREE.CanvasTexture(skin); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = this.ballBump.anisotropy = 8;
    return t;
  }
  // physics runs on the analytic surface; near the ground, draw on the mesh
  visualY(p){
    if (!this.h) return p.y;
    const ga = this.h.heightAt(p.x, p.z), hgt = p.y - ga;
    if (hgt > 1.5) return p.y;
    return p.y + (this.groundAt(p.x, p.z) - ga) * (1 - Math.max(0, hgt) / 1.5);
  }
  placeBall(p, air = 0){
    const cam = this.camera.position;
    const y = this.visualY(p);
    const d = Math.hypot(cam.x - p.x, cam.y - y, cam.z - p.z);
    let s = Math.max(1, Math.min(14, d / 11));
    // the ball is drawn larger from afar, but it has to fit the hole it drops into
    const under = this.h ? this.h.heightAt(p.x, p.z) + BALL_R - p.y : 0, toPin = this.h ? Math.hypot(p.x - this.h.pin.x, p.z - this.h.pin.z) : 9;
    const fit = Math.max(Math.min(1, Math.max(0, under / 0.03)), 1 - Math.min(1, toPin / 0.5));
    s += (Math.min(s, 1.45) - s) * fit;
    // it turns as far as it travels: rolling forward on the ground, spinning back in the air
    const L = this._ballAt || (this._ballAt = { x: p.x, z: p.z }), dx = p.x - L.x, dz = p.z - L.z, m = Math.hypot(dx, dz);
    if (m > 1e-5 && m < 6){
      const air = under < -0.15, turn = air ? -Math.min(0.9, m * 1.4) : Math.min(1.2, m / (BALL_R * s));
      this.ball.quaternion.premultiply(_q1.setFromAxisAngle(_v1.set(dz / m, 0, -dx / m), turn));
    }
    L.x = p.x; L.z = p.z;
    this.ball.position.set(p.x, y + BALL_R * (s - 1) * (1 - fit), p.z);
    this.ball.scale.setScalar(s);
    if (this.h){
      const gy = this.groundAt(p.x, p.z);
      this.ballShadow.position.set(p.x, gy + 0.006, p.z);
      const hgt = Math.max(0, p.y - gy);
      this.ballShadow.scale.setScalar(s * (1 + hgt * 0.02));
      this.ballShadow.material.opacity = under > 0.02 ? 0 : 0.42 * Math.max(0.1, 1 - hgt / 30);
    }
    this.glow.position.set(p.x, y, p.z);
    this.turf.u.uBall.value.set(p.x, y, p.z);
    this.glow.material.opacity = Math.min(0.9, Math.max(0, (d - 14) / 80)) * (this.glowBoost || 1);
  }

  buildTracer(){
    const max = 2400;
    this.trMax = max;
    const g = new THREE.BufferGeometry();
    this.trPos = new Float32Array(max * 2 * 3);
    this.trA = new Float32Array(max * 2);
    g.setAttribute('position', new THREE.BufferAttribute(this.trPos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.trA, 1).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let i = 0; i < max - 1; i++){ const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    g.setIndex(idx);
    this.trColor = { value: new THREE.Color('#ffffff') };
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { col: this.trColor },
      vertexShader: `attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 col; varying float vA; void main(){ gl_FragColor = vec4(col * vA, vA); }`
    });
    this.tracer = new THREE.Mesh(g, m);
    this.tracer.frustumCulled = false;
    this.tracer.renderOrder = 8;
    g.setDrawRange(0, 0);
    this.scene.add(this.tracer);
    this.trFade = 1;
  }
  // draw the shot's path up to sample index `upto` as a camera-facing ribbon
  setTracer(shot, upto, color, fade = 1){
    const g = this.tracer.geometry;
    if (!shot){ g.setDrawRange(0, 0); return; }
    const s = shot.samples, last = s.length / 3 - 1;
    upto = Math.max(0, Math.min(last, upto));
    const whole = Math.floor(upto), fr = upto - whole, stride = Math.max(1, Math.ceil((whole + 2) / this.trMax));
    const n = Math.min(this.trMax, Math.floor(whole / stride) + 2);
    if (color) this.trColor.value.set(color);
    const cam = this.camera.position, P = this._trP || (this._trP = new Float32Array(this.trMax * 3));
    for (let i = 0; i < n - 1; i++) for (let k = 0; k < 3; k++) P[i * 3 + k] = s[i * stride * 3 + k];
    // the last point is exactly where the ball is drawn
    const w1 = Math.min(last, whole + 1);
    for (let k = 0; k < 3; k++) P[(n - 1) * 3 + k] = s[whole * 3 + k] + (s[w1 * 3 + k] - s[whole * 3 + k]) * fr;
    const secs = stride / 120;
    let pi = 0, ai = 0;
    for (let i = 0; i < n; i++){
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      const j = Math.min(n - 1, i + 1), h = Math.max(0, i - 1);
      const tx = P[j * 3] - P[h * 3], ty = P[j * 3 + 1] - P[h * 3 + 1], tz = P[j * 3 + 2] - P[h * 3 + 2];
      const vx = cam.x - x, vy = cam.y - y, vz = cam.z - z;
      let ox = ty * vz - tz * vy, oy = tz * vx - tx * vz, oz = tx * vy - ty * vx;
      const oL = Math.hypot(ox, oy, oz) || 1;
      const dist = Math.hypot(vx, vy, vz);
      const w = Math.max(0.012, Math.min(1.3, dist * 0.0026));
      ox = ox / oL * w; oy = oy / oL * w; oz = oz / oL * w;
      this.trPos[pi++] = x + ox; this.trPos[pi++] = y + oy; this.trPos[pi++] = z + oz;
      this.trPos[pi++] = x - ox; this.trPos[pi++] = y - oy; this.trPos[pi++] = z - oz;
      const age = (n - 1 - i) * secs, near = Math.min(1, Math.max(0, (dist - 2) / 10));
      const a = (0.25 + 0.75 * Math.min(1, i * secs / 0.1)) * (age < 0.05 ? 1 : Math.max(0.35, 1 - age / 15)) * fade * near;
      this.trA[ai++] = a; this.trA[ai++] = a;
    }
    g.setDrawRange(0, Math.max(0, (n - 1) * 6));
    g.attributes.position.needsUpdate = true;
    g.attributes.alpha.needsUpdate = true;
  }

  /* The planned shot, as one soft line: firm where it leaves and lands, and nearly gone where it
     would otherwise be drawn across the sky. */
  buildAim(){
    const max = this.aimMax = 64, g = new THREE.BufferGeometry(), idx = [];
    this.aimPos = new Float32Array(max * 6); this.aimA = new Float32Array(max * 4); this.aim = null;
    g.setAttribute('position', new THREE.BufferAttribute(this.aimPos, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('edge', new THREE.BufferAttribute(this.aimA, 2).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i < max - 1; i++){ const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    g.setIndex(idx); g.setDrawRange(0, 0);
    this.aimMesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
      vertexShader: 'attribute vec2 edge; varying vec2 vE; void main(){ vE = edge; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying vec2 vE; void main(){ float e = 1.0 - abs(vE.x); gl_FragColor = vec4(vec3(1.0), vE.y * smoothstep(0.0, 0.7, e)); }' }));
    this.aimMesh.frustumCulled = false; this.aimMesh.renderOrder = 5; this.scene.add(this.aimMesh);
  }
  // samples: x, y, z triples; n: how many of them to draw
  setAim(samples, n, strength = 1){
    if (!samples || n < 3){ this.aim = null; return; }
    const m = Math.min(this.aimMax, n), P = new Float32Array(m * 3); let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < m; i++){ const f = i / (m - 1) * (n - 1), a = Math.floor(f), b = Math.min(n - 1, a + 1); for (let k = 0; k < 3; k++) P[i * 3 + k] = samples[a * 3 + k] + (samples[b * 3 + k] - samples[a * 3 + k]) * (f - a); lo = Math.min(lo, P[i * 3 + 1]); hi = Math.max(hi, P[i * 3 + 1]); }
    this.aim = { P, m, lo, hi, strength };
  }
  drawAim(){
    const g = this.aimMesh.geometry, A = this.aim;
    if (!A){ g.setDrawRange(0, 0); return; }
    const { P, m } = A, c = this.camera.position, w = Math.tan(this.camera.fov * Math.PI / 360) / window.innerHeight * 2 * 2.2;      // a constant width in pixels
    for (let i = 0; i < m; i++){
      const j = Math.min(m - 1, i + 1) * 3, h = Math.max(0, i - 1) * 3, o = i * 3, vx = c.x - P[o], vy = c.y - P[o + 1], vz = c.z - P[o + 2], d = Math.hypot(vx, vy, vz);
      const tx = P[j] - P[h], ty = P[j + 1] - P[h + 1], tz = P[j + 2] - P[h + 2]; let ox = ty * vz - tz * vy, oy = tz * vx - tx * vz, oz = tx * vy - ty * vx; const L = (Math.hypot(ox, oy, oz) || 1) / (d * w);
      ox /= L; oy /= L; oz /= L; const q = i * 6, e = i * 4;
      this.aimPos[q] = P[o] + ox; this.aimPos[q + 1] = P[o + 1] + oy; this.aimPos[q + 2] = P[o + 2] + oz; this.aimPos[q + 3] = P[o] - ox; this.aimPos[q + 4] = P[o + 1] - oy; this.aimPos[q + 5] = P[o + 2] - oz;
      const up = -vy / (d || 1), sky = Math.min(1, Math.max(0, up / 0.09)), t = i / (m - 1), a = A.strength * (0.92 - 0.6 * sky) * Math.min(1, i / 3) * (t > 0.8 ? 1 : 0.8);
      this.aimA[e] = -1; this.aimA[e + 2] = 1; this.aimA[e + 1] = this.aimA[e + 3] = a;
    }
    g.setDrawRange(0, (m - 1) * 6); g.attributes.position.needsUpdate = g.attributes.edge.needsUpdate = true;
  }

  buildTarget(){
    const segs = 56;
    const g = new THREE.BufferGeometry();
    this.tgPos = new Float32Array((segs + 1) * 2 * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.tgPos, 3).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let i = 0; i < segs; i++){ const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    g.setIndex(idx);
    this.tgSegs = segs;
    this.target = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9,
      depthWrite: false, depthTest: false, side: THREE.DoubleSide, fog: false }));
    this.target.frustumCulled = false;
    this.target.renderOrder = 6;
    this.target.visible = false;
    this.scene.add(this.target);
    // the ghost landing marker for chips uses a second ring
    this.ghost = this.target.clone();
    this.ghost.geometry = g.clone();
    this.ghost.material = this.target.material.clone();
    this.ghost.visible = false;
    this.scene.add(this.ghost);
  }
  setRing(mesh, p, radius, width, color, opacity = 0.9){
    if (!p){ mesh.visible = false; return; }
    mesh.visible = true;
    mesh.material.color.set(color);
    mesh.material.opacity = opacity;
    const arr = mesh.geometry.attributes.position.array;
    const segs = this.tgSegs, h = this.h;
    let k = 0;
    for (let i = 0; i <= segs; i++){
      const a = i / segs * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      for (const r of [radius - width / 2, radius + width / 2]){
        const x = p.x + c * r, z = p.z + s * r;
        arr[k++] = x; arr[k++] = this.groundAt(x, z) + 0.05 + radius * 0.004; arr[k++] = z;
      }
    }
    mesh.geometry.attributes.position.needsUpdate = true;
  }

  /* ================= particles ================= */
  burst(p, n, color, opts = {}){
    const c = new THREE.Color(color);
    for (let i = 0; i < n; i++){
      const a = Math.random() * Math.PI * 2;
      const up = opts.up ?? 4, sp = (opts.speed ?? 3) * (0.4 + Math.random() * 0.8);
      const dir = opts.dir;
      this.particles.push({
        x: p.x, y: p.y + 0.02, z: p.z,
        vx: Math.cos(a) * sp + (dir ? dir.x * (opts.push || 0) : 0),
        vy: up * (0.5 + Math.random() * 0.8),
        vz: Math.sin(a) * sp + (dir ? dir.z * (opts.push || 0) : 0),
        life: 0, max: (opts.life ?? 0.9) * (0.6 + Math.random() * 0.7),
        r: c.r * (0.85 + Math.random() * 0.3), g: c.g * (0.85 + Math.random() * 0.3), b: c.b * (0.85 + Math.random() * 0.3),
        s: (opts.size ?? 4) * (0.6 + Math.random() * 0.8), grav: opts.grav ?? 9, drag: opts.drag ?? 1.5,
        multi: opts.multi
      });
    }
  }
  confetti(p, n = 160){
    const cols = ['#ff5a4f', '#ffd23d', '#3d8bff', '#43d17a', '#ff8ad1', '#ffffff'];
    for (let i = 0; i < n; i++){
      this.burst(p, 1, cols[i % cols.length], { up: 9, speed: 5, life: 2.6, size: 6, grav: 4, drag: 1.2 });
    }
  }
  stepParticles(dt){
    const P = this.particles;
    this.parts.clear();
    for (let i = P.length - 1; i >= 0; i--){
      const p = P[i];
      p.life += dt;
      if (p.life > p.max){ P[i] = P[P.length - 1]; P.pop(); continue; }
      p.vy -= p.grav * dt;
      const k = Math.exp(-p.drag * dt);
      p.vx *= k; p.vy *= k; p.vz *= k;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (this.h){
        const gy = this.h.heightAt(p.x, p.z);
        if (p.y < gy){ p.y = gy; p.vy *= -0.2; p.vx *= 0.5; p.vz *= 0.5; }
      }
      const a = 1 - p.life / p.max;
      this.parts.push(p.x, p.y, p.z, p.r, p.g, p.b, Math.min(1, a * 1.6), p.s);
    }
    this.parts.commit();
  }

  /* ================= frame ================= */
  update(dt, windStrength){
    this.t += dt;
    // flag ripple
    if (this.flag){
      const arr = this.flag.geo.attributes.position.array, base = this.flagBase;
      const w = Math.min(1, windStrength / 14);
      const t = this.t;
      for (let i = 0; i < arr.length; i += 3){
        const x = base[i], y = base[i + 1];
        const f = x / 0.62;
        arr[i] = x * (0.35 + 0.65 * Math.max(0.15, w));
        arr[i + 2] = Math.sin(x * 9 - t * (4 + w * 8)) * 0.045 * f * (0.3 + w) + Math.sin(y * 7 + t * 3) * 0.01 * f;
        arr[i + 1] = y - (1 - w) * f * 0.22 * (1 - Math.max(0.15, w));
      }
      this.flag.geo.attributes.position.needsUpdate = true;
      this.flag.geo.computeVertexNormals();
      // scale the flag up with distance so it reads from the tee
      const d = this.camera.position.distanceTo(this.flag.group.position);
      this.flag.group.scale.setScalar(Math.max(1, Math.min(4.5, d / 110)));
    }
    windU.uTime.value = this.t; windU.uWind.value = this.turf.u.uWind.value = Math.min(1.5, 0.25 + windStrength / 14); this.turf.u.uTime.value = this.t;
    windU.uSunV.value.copy(this.sunDir || _v1.set(0, 1, 0)).transformDirection(this.camera.matrixWorldInverse);
    this.sky.u.turn.value = (this.sky.u.turn.value + dt * 0.00016) % 1;
    if (this.pinShake && this.flag){
      this.pinT += dt; const k = this.pinShake * Math.exp(-this.pinT * 3.2);
      this.flag.group.rotation.set(Math.sin(this.pinT * 46) * k, 0, Math.cos(this.pinT * 39) * k * 0.6);
      if (k < 0.0004){ this.pinShake = 0; this.flag.group.rotation.set(0, 0, 0); }
    }
    this.turf.group.visible = this.quality === 'high' && !!this.terr;
    if (this.turf.group.visible) this.turf.follow(this.camera, this.camera.getWorldDirection(_v1));
    this.sky.mesh.position.copy(this.camera.position);
    if (this.sun.castShadow && this.sunDir) this.followShadow();
    this.stepParticles(dt);
    this.stepFlow(dt);
    this.stepAmbient(dt, windStrength);
    if (this.plume) this.plume.children.forEach((sp, i) => {
      const b = sp.userData.base;
      sp.position.set(b.x + Math.sin(this.t * 0.05 + i) * 40, b.y + Math.sin(this.t * 0.04 + i * 1.7) * 25, b.z);
    });
  }
  render(){ this.drawAim(); this.renderer.render(this.scene, this.camera); }

  // centre the shadow map a little ahead of the camera, snapped to its texels so edges don't crawl
  followShadow(){
    const c = this.camera, f = this.shadowFocus;
    const dir = c.getWorldDirection(_v1); dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
    dir.normalize();
    f.copy(c.position).addScaledVector(dir, SHADOW_R * 0.45);
    if (this.h) f.y = this.groundAt(f.x, f.z);
    const d = this.sunDir;
    const right = _v2.set(0, 1, 0).cross(d).normalize(), up = _v3.copy(d).cross(right).normalize();
    const texel = SHADOW_R * 2 / this.sun.shadow.mapSize.x;
    const u = Math.round(f.dot(right) / texel) * texel, v = Math.round(f.dot(up) / texel) * texel, w = f.dot(d);
    f.copy(right).multiplyScalar(u).addScaledVector(up, v).addScaledVector(d, w);
    this.sun.target.position.copy(f);
    this.sun.position.copy(f).addScaledVector(d, 420);
    this.sun.target.updateMatrixWorld();
  }

  project(p){
    const v = new THREE.Vector3(p.x, p.y, p.z).project(this.camera);
    return { x: (v.x + 1) / 2 * window.innerWidth, y: (1 - v.y) / 2 * window.innerHeight, behind: v.z > 1 };
  }
}
