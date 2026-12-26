/* ============================================================
   SKY — gradient, sun and clouds. The clouds are ray-marched once per
   course into a panorama, so a frame only pays for one texture lookup,
   and the water can reflect the very same sky.
   ============================================================ */
import * as THREE from 'three';
import { mulberry32 } from './noise.js';

/* Tileable fractal noise: R and G are two unrelated fields, B is fine grain. */
let _noise = null;
export function noiseTexture(){
  if (_noise) return _noise;
  const S = 256, data = new Uint8Array(S * S * 4);
  const field = (seed, f0, oct) => {
    const out = new Float32Array(S * S); let amp = 1, sum = 0;
    for (let o = 0, f = f0; o < oct; o++, f *= 2, amp *= 0.52){
      const rnd = mulberry32(seed + o * 101), lat = Float32Array.from({ length: f * f }, rnd);
      for (let j = 0; j < S; j++){
        const y = j / S * f, yi = Math.floor(y), v = y - yi, vv = v * v * v * (v * (v * 6 - 15) + 10), r0 = (yi % f) * f, r1 = ((yi + 1) % f) * f;
        for (let i = 0; i < S; i++){
          const x = i / S * f, xi = Math.floor(x), u = x - xi, uu = u * u * u * (u * (u * 6 - 15) + 10), c0 = xi % f, c1 = (xi + 1) % f;
          const a = lat[r0 + c0], b = lat[r0 + c1], c = lat[r1 + c0], d = lat[r1 + c1];
          out[j * S + i] += amp * (a + (b - a) * uu + (c - a + (a - b - c + d) * uu) * vv);
        }
      }
      sum += amp;
    }
    let lo = 1e9, hi = -1e9;
    for (let i = 0; i < out.length; i++){ out[i] /= sum; lo = Math.min(lo, out[i]); hi = Math.max(hi, out[i]); }
    return out.map(v => (v - lo) / (hi - lo));
  };
  const a = field(11, 4, 6), b = field(37, 5, 6), c = field(71, 32, 3);
  for (let i = 0; i < S * S; i++){ data[i * 4] = a[i] * 255; data[i * 4 + 1] = b[i] * 255; data[i * 4 + 2] = c[i] * 255; data[i * 4 + 3] = 255; }
  _noise = new THREE.DataTexture(data, S, S);
  _noise.wrapS = _noise.wrapT = THREE.RepeatWrapping;
  _noise.magFilter = THREE.LinearFilter; _noise.minFilter = THREE.LinearMipmapLinearFilter;
  _noise.generateMipmaps = true; _noise.anisotropy = 4; _noise.needsUpdate = true;
  _noise.userData.shared = true;
  return _noise;
}

// elevation is stored on a square-root scale, so the crowded band above the horizon keeps its detail
const PANO = `
  vec2 panoUV(vec3 d, float turn){ return vec2(atan(d.z, d.x) / 6.2831853 + turn, sqrt(clamp(asin(clamp(d.y, 0.0, 1.0)) / 1.5707963, 0.0, 1.0))); }`;

/* The sky as a function of direction, shared by the dome and the water. */
export const SKY_GLSL = `
  uniform vec3 top; uniform vec3 bottom; uniform vec3 sunDir; uniform vec3 sunCol; uniform sampler2D pano; uniform float turn; uniform sampler2D skyNoise;
  ${PANO}
  vec3 skyAt(vec3 d, float disc){
    float h = clamp(d.y, -0.2, 1.0);
    vec3 c = mix(bottom, top, pow(smoothstep(-0.02, 0.62, h), 0.62));
    c = mix(c, mix(bottom, vec3(1.0), 0.25), (1.0 - smoothstep(0.0, 0.16, abs(h - 0.01))) * 0.35);
    float s = max(dot(d, sunDir), 0.0);
    c += sunCol * (pow(s, 48.0) * 0.14 + pow(s, 6.0) * 0.1 * (1.0 - max(h, 0.0)));
    vec2 uv = panoUV(d, turn);
    // the azimuth wraps from 1 to 0: take the gradient from whichever side is continuous
    vec2 gx = dFdx(uv), gy = dFdy(uv); gx.x -= floor(gx.x + 0.5); gy.x -= floor(gy.x + 0.5);
    vec4 cl = textureGrad(pano, uv, gx, gy);
    // fine wisps along the edges, finer than the panorama can hold
    float w = textureGrad(skyNoise, uv * vec2(34.0, 13.0), gx * vec2(34.0, 13.0), gy * vec2(34.0, 13.0)).b - 0.5;
    float a = clamp(cl.a + w * 1.3 * cl.a * (1.0 - cl.a) * smoothstep(0.25, 0.6, cl.a), 0.0, 1.0);
    c += sunCol * (pow(s, 2600.0) * 6.0 + pow(s, 420.0) * 0.5) * (1.0 - a) * disc;
    return mix(c, cl.rgb * (1.0 + w * 0.05 * cl.a), a);
  }
  /* The same sky as ripples mirror it: read at a chosen blur. Screen gradients
     jump from pixel to pixel on a moving surface and would leave square blotches. */
  vec3 skyMirror(vec3 d, float lod){
    float h = clamp(d.y, 0.0, 1.0);
    vec3 c = mix(bottom, top, pow(smoothstep(-0.02, 0.62, h), 0.62));
    c = mix(c, mix(bottom, vec3(1.0), 0.25), (1.0 - smoothstep(0.0, 0.16, abs(h - 0.01))) * 0.35);
    float s = max(dot(d, sunDir), 0.0);
    c += sunCol * (pow(s, 48.0) * 0.14 + pow(s, 6.0) * 0.1 * (1.0 - h));
    vec4 cl = textureLod(pano, panoUV(d, turn), lod);
    return mix(c, cl.rgb, cl.a * 0.85);
  }`;

export class Sky {
  constructor(renderer){
    this.renderer = renderer;
    this.u = { top: { value: new THREE.Color() }, bottom: { value: new THREE.Color() }, sunDir: { value: new THREE.Vector3(0, 1, 0) },
               sunCol: { value: new THREE.Color() }, pano: { value: null }, turn: { value: 0 }, skyNoise: { value: noiseTexture() } };
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(7000, 32, 16), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false, uniforms: this.u,
      vertexShader: `varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec3 vD; ${SKY_GLSL}
        float grain(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main(){ gl_FragColor = vec4(skyAt(normalize(vD), 1.0), 1.0);
          #include <colorspace_fragment>
          gl_FragColor.rgb += (grain(gl_FragCoord.xy) - 0.5) / 255.0;      // no banding in a clear sky
        }`
    }));
    this.mesh.renderOrder = -10;
    this.key = '';
  }

  setTheme(T, quality){
    const u = this.u;
    u.top.value.set(T.sky[0]); u.bottom.value.set(T.sky[1]); u.sunCol.value.set(T.sunColor);
    u.sunDir.value.set(...T.sun).normalize();
    const key = T.sky + T.sun + (T.cloud || '') + quality;
    if (key !== this.key){ this.key = key; this.bake(T, quality); }
  }

  /* March the cloud layer into the panorama. */
  bake(T, quality){
    const W = quality === 'high' ? 4096 : 1024, H = quality === 'high' ? 640 : 256;
    if (this.rt) this.rt.dispose();
    const rt = this.rt = new THREE.WebGLRenderTarget(W, H, { depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, type: THREE.HalfFloatType });
    const cloud = new THREE.Color(T.cloud || '#ffffff'), top = new THREE.Color(T.sky[0]), low = new THREE.Color(T.sky[1]), sun = new THREE.Color(T.sunColor);
    const m = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, defines: { STEPS: quality === 'high' ? 44 : 16 },
      uniforms: { n: { value: noiseTexture() }, sd: { value: new THREE.Vector3(...T.sun).normalize() },
        lit: { value: cloud.clone().lerp(sun, 0.35).multiplyScalar(1.06) }, dark: { value: top.clone().lerp(low, 0.55).lerp(cloud, 0.2).multiplyScalar(0.72) },
        far: { value: low.clone().lerp(new THREE.Color('#ffffff'), 0.15) }, cover: { value: T.cover ?? 0.5 } },
      vertexShader: `varying vec2 vU; void main(){ vU = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: `varying vec2 vU; uniform sampler2D n; uniform vec3 sd, lit, dark, far; uniform float cover;
        const float H0 = 1.0, H1 = 1.55;
        float dens(vec3 p, float lod){
          float hf = (p.y - H0) / (H1 - H0);
          if (hf < 0.0 || hf > 1.0) return 0.0;
          float big = textureLod(n, p.xz * 0.055, lod).g;                                  // where the clouds gather
          float s = textureLod(n, p.xz * 0.17 + 0.31, lod).r * 0.62 + textureLod(n, p.xz * 0.52 + p.y * 0.16, lod).g * 0.26
                  + textureLod(n, p.xz * 1.6 + vec2(p.y, -p.y) * 0.62, lod).r * 0.12;
          float thr = mix(0.7, 0.43, cover) - (big - 0.5) * 0.42 + hf * hf * 0.3 + hf * 0.06;   // flat below, domed on top
          return smoothstep(thr, thr + 0.075, s) * smoothstep(0.0, 0.07, hf);
        }
        void main(){
          float el = vU.y * vU.y * 1.5707963, az = vU.x * 6.2831853;
          vec3 d = vec3(cos(az) * cos(el), sin(el), sin(az) * cos(el));
          if (d.y < 0.012){ gl_FragColor = vec4(far, 0.0); return; }
          float t0 = H0 / d.y, t1 = min(H1 / d.y, t0 + 5.0), dt = (t1 - t0) / float(STEPS), lod = clamp(log2(t0 * 0.16), 0.0, 5.0);
          float T = 1.0; vec3 C = vec3(0.0);
          for (int i = 0; i < STEPS; i++){
            vec3 p = d * (t0 + (float(i) + 0.5) * dt);
            float q = dens(p, lod);
            if (q > 0.01){
              float sh = dens(p + sd * 0.07, lod) + dens(p + sd * 0.17, lod) + dens(p + sd * 0.34, lod) * 1.4;
              float hf = (p.y - H0) / (H1 - H0), l = exp(-sh * 0.8);
              vec3 col = mix(dark, lit, clamp(l * 0.8 + 0.12 + hf * 0.42, 0.0, 1.0));
              float g = pow(max(dot(d, sd), 0.0), 8.0);
              col += lit * g * 0.3 * exp(-sh * 1.6);                                   // silver lining towards the sun
              float a = 1.0 - exp(-q * dt * 15.0 / max(1.0, dt * 3.0));
              C += T * a * col; T *= 1.0 - a;
              if (T < 0.02) break;
            }
          }
          float A = 1.0 - T; vec3 col = A > 0.001 ? C / A : lit;
          // a thin high veil behind the cumulus
          vec2 q2 = d.xz / d.y; float v = textureLod(n, q2 * vec2(0.03, 0.1) + 0.6, lod * 0.6).g * 0.6 + textureLod(n, q2 * vec2(0.09, 0.31), lod * 0.6).r * 0.4;
          float veil = smoothstep(0.52, 0.85, v) * 0.42;
          col = mix(lit, col, A / max(1e-3, A + veil * (1.0 - A))); A = A + veil * (1.0 - A);
          float hz = exp(-t0 * 0.055);                                                // distance swallows the furthest ones
          gl_FragColor = vec4(mix(far, col, hz), A * smoothstep(0.012, 0.07, d.y));
        }` });
    const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m); q.frustumCulled = false;
    const sc = new THREE.Scene(); sc.add(q);
    const r = this.renderer, old = r.getRenderTarget(), sm = r.shadowMap.enabled, ac = r.autoClear;
    r.shadowMap.enabled = false;
    r.setRenderTarget(rt); r.render(sc, new THREE.Camera()); r.setRenderTarget(old);
    r.shadowMap.enabled = sm; r.autoClear = ac;
    q.geometry.dispose(); m.dispose();
    this.u.pano.value = rt.texture;
  }
}
