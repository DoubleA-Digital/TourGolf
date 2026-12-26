/* ============================================================
   HUMAN: the golfer's body. One skinned mesh (body, polo, slacks, shoes,
   glove and cap; built offline by tools/golfer from the CC0 MakeHuman base
   mesh) on a 61 bone rig whose bones all rest unrotated, so a bone's
   rotation here is simply how far it has turned from the rest pose.

   golfer.js decides where the pelvis, spine, feet and club go; this file
   turns that into bones. Arms and legs are two-bone IK. The hands are not
   guessed: they carry a stored two-handed grip and are fixed to the club,
   and each forearm turns to meet its hand, as a real one does.
   Local frame (as golfer.js): faces +x, the lead (left) side is -z, yards.
   ============================================================ */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const FILE = new URL('../models/golfer/golfer.glb', import.meta.url).href;

let filed = null;
export function loadHuman(){
  if (!filed) filed = new Promise((res, rej) => new GLTFLoader().load(FILE, g => {
    let mesh = null; const bones = [];
    g.scene.updateMatrixWorld(true);
    g.scene.traverse(o => { if (o.isSkinnedMesh) mesh = o; });
    const at = {}, par = {};
    for (const b of mesh.skeleton.bones){ bones.push(b.name); at[b.name] = new THREE.Vector3().setFromMatrixPosition(b.matrixWorld); par[b.name] = b.parent && b.parent.isBone ? b.parent.name : null; }
    res({ geo: mesh.geometry, bones, at, par, extras: g.parser.json.extras });
  }, undefined, e => { filed = null; rej(e); }));       // a failed download may be tried again
  return filed;
}

// what each part of the outfit is, as numbered by the build script
export const ZONE = { skin: 0, shirt: 1, trousers: 2, shoe: 3, sole: 4, glove: 5, hair: 6, cap: 7, leather: 8, plain: 9, trim: 10, metal: 11 };

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z), Q = () => new THREE.Quaternion();
const _m = new THREE.Matrix4(), _x = V(), _y = V(), _z = V(), _d = V(), _p = V(), _t = V(), _q = Q(), _q2 = Q();
// the rotation that carries axis pair (d0, h0) onto (d, h); h only has to be roughly square to d
function frameQ(d, h, out){
  _x.copy(d).normalize(); _z.copy(h).addScaledVector(_x, -h.dot(_x)).normalize(); _y.crossVectors(_z, _x);
  return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}
/* two-bone IK: the middle joint of a chain a -> target that bends towards `pole` */
function middle(a, target, l1, l2, pole, out){
  _d.subVectors(target, a);
  const D = _d.length() || 1e-6; _d.divideScalar(D);
  const reach = Math.min(D, (l1 + l2) * 0.9995), x = (l1 * l1 - l2 * l2 + reach * reach) / (2 * reach), h = Math.sqrt(Math.max(1e-7, l1 * l1 - x * x));
  _p.copy(pole).addScaledVector(_d, -pole.dot(_d));
  if (_p.lengthSq() < 1e-6) _p.set(1, 0, 0).addScaledVector(_d, -_d.x);
  _p.normalize();
  out.mid.copy(a).addScaledVector(_d, x).addScaledVector(_p, h);
  out.end.copy(a).addScaledVector(_d, reach);
  return out.hinge.crossVectors(_p, _d);                 // the axis the joint bends about
}
// the part of q that spins about axis n
function twistOf(q, n, out){
  const k = q.x * n.x + q.y * n.y + q.z * n.z;
  out.set(n.x * k, n.y * k, n.z * k, q.w);
  const L = Math.hypot(out.x, out.y, out.z, out.w);
  if (L < 1e-6) return out.identity();
  if (out.w < 0) out.set(-out.x, -out.y, -out.z, -out.w);
  return out.set(out.x / L, out.y / L, out.z / L, out.w / L);
}

export function makeHuman(file, { shirt, skin }){
  const { at, par, extras } = file, B = {}, root = new THREE.Group();
  for (const n of file.bones){ const b = new THREE.Bone(); b.name = n; B[n] = b; }
  for (const n of file.bones){
    const p = par[n];
    B[n].position.copy(at[n]); if (p){ B[n].position.sub(at[p]); B[p].add(B[n]); } else root.add(B[n]);
  }
  const inv = file.bones.map(n => new THREE.Matrix4().makeTranslation(-at[n].x, -at[n].y, -at[n].z));
  const mesh = new THREE.SkinnedMesh(file.geo, kitMaterial(shirt, skin));
  mesh.bind(new THREE.Skeleton(file.bones.map(n => B[n]), inv), new THREE.Matrix4());
  mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false;
  root.add(mesh);
  // the stored grip: finger bones never move after this
  const grip = {};
  for (const s of 'LR'){
    const G = extras.grip[s];
    for (const k in G.fingers) B[k].quaternion.fromArray(G.fingers[k]);
    grip[s] = { q: Q().fromArray(G.hand), p: V().fromArray(G.wrist) };
  }

  // rest measurements
  const dist = (a, b) => at[a].distanceTo(at[b]), dims = {
    upper: dist('armAL', 'foreAL'), fore: dist('foreAL', 'handL'), thigh: dist('thighAL', 'calfAL'), shin: dist('calfAL', 'footL'),
    hipY: at.thighAL.y, hipZ: Math.abs(at.thighAL.z), ankleY: at.footL.y, ball: at.toeL.clone().sub(at.footL), spine: (at.armAL.y - at.pelvis.y), at };
  // each limb's own axes at rest: along the bone, and the hinge of its elbow or knee
  const rest = {};
  for (const s of 'LR') for (const [k, a, b, c] of [['arm', 'armA', 'foreA', 'hand'], ['leg', 'thighA', 'calfA', 'foot']]){
    const u = at[b + s].clone().sub(at[a + s]).normalize(), f = at[c + s].clone().sub(at[b + s]).normalize();
    const h = V().crossVectors(u, f).normalize();                                 // same sense as `hinge` above
    rest[k + s] = { u, f, qu: frameQ(u, h, Q()).invert(), qf: frameQ(f, h, Q()).invert() };
  }

  const W = {}, PQ = {};                                   // world (body space) rotation and position of each bone as posed
  for (const n of file.bones){ W[n] = Q(); PQ[n] = V(); }
  const setQ = (n, q) => { W[n].copy(q); const p = par[n]; B[n].quaternion.copy(p ? _q.copy(W[p]).invert() : _q.identity()).multiply(q); };
  const place = n => { const p = par[n]; return p ? PQ[n].copy(at[n]).sub(at[p]).applyQuaternion(W[p]).add(PQ[p]) : PQ[n].copy(B[n].position); };
  const ik = { mid: V(), end: V(), hinge: V() }, qa = Q(), qb = Q(), qh = Q(), tw = Q(), I = Q(), w = V(), n0 = V(), dir = V();

  /* J: { pelvis, qPelvis, qChest, qHead, club: {p, q}, ankle: {L, R}, qFoot: {L, R}, toe: {L, R}, knee: {L, R}, elbow: {L, R}, shrug: {L, R} }
     everything in body space; angles in radians */
  function torso(J){
    B.pelvis.position.copy(J.pelvis); place('pelvis'); setQ('pelvis', J.qPelvis);
    // the spine shares out the turn between hips and chest, low back to high
    place('spineA'); setQ('spineA', qa.copy(J.qPelvis).slerp(J.qChest, 0.3));
    place('spineB'); setQ('spineB', qa.copy(J.qPelvis).slerp(J.qChest, 0.62));
    place('spineC'); setQ('spineC', J.qChest);
  }
  // where a shoulder ends up when its hand is at `hand`: it reaches a little towards it
  function shoulder(J, s, hand){
    place('clav' + s);
    n0.subVectors(at['armA' + s], at['clav' + s]).applyQuaternion(J.qChest);
    dir.subVectors(hand, PQ['clav' + s]).normalize().multiplyScalar(n0.length() * J.shrug[s]).add(n0).normalize();
    setQ('clav' + s, qa.setFromUnitVectors(n0.normalize(), dir).multiply(J.qChest));
    return place('armA' + s);
  }
  function drive(J){
    torso(J);
    place('neckA'); setQ('neckA', qa.copy(J.qChest).slerp(J.qHead, 0.3));
    place('neckB'); setQ('neckB', qa.copy(J.qChest).slerp(J.qHead, 0.62));
    place('head'); setQ('head', J.qHead);

    for (const s of 'LR'){
      // ---- leg ----
      place('thighA' + s);
      let r = rest['leg' + s];
      middle(PQ['thighA' + s], J.ankle[s], dims.thigh, dims.shin, J.knee[s], ik);
      dir.subVectors(ik.mid, PQ['thighA' + s]).normalize();
      frameQ(dir, ik.hinge, qa).multiply(r.qu);
      // the top of the thigh keeps more of the hip's own turn, so the slacks twist along their length
      qb.setFromUnitVectors(n0.copy(r.u).applyQuaternion(J.qPelvis), dir).multiply(J.qPelvis);
      setQ('thighA' + s, qh.copy(qb).slerp(qa, 0.5));
      place('thighB' + s); setQ('thighB' + s, qa);
      place('calfA' + s);
      dir.subVectors(ik.end, ik.mid).normalize();
      frameQ(dir, ik.hinge, qa).multiply(r.qf); setQ('calfA' + s, qa);
      twistOf(qb.copy(J.qFoot[s]).multiply(_q2.copy(qa).invert()), dir, tw);
      place('calfB' + s); setQ('calfB' + s, qb.copy(I).slerp(tw, 0.5).multiply(qa));
      place('foot' + s); setQ('foot' + s, J.qFoot[s]);
      place('toe' + s); setQ('toe' + s, J.toe[s]);

      // ---- arm: the hand is wherever the club puts it ----
      const G = grip[s];
      qh.copy(J.club.q).multiply(G.q);
      w.copy(G.p).applyQuaternion(J.club.q).add(J.club.p);
      shoulder(J, s, w);
      r = rest['arm' + s];
      middle(PQ['armA' + s], w, dims.upper, dims.fore, J.elbow[s], ik);
      dir.subVectors(ik.mid, PQ['armA' + s]).normalize();
      frameQ(dir, ik.hinge, qa).multiply(r.qu);
      qb.setFromUnitVectors(n0.copy(r.u).applyQuaternion(W['clav' + s]), dir).multiply(W['clav' + s]);
      setQ('armA' + s, _q2.copy(qb).slerp(qa, 0.45));
      place('armB' + s); setQ('armB' + s, qa);
      place('foreA' + s);
      dir.subVectors(ik.end, ik.mid).normalize();
      frameQ(dir, ik.hinge, qa).multiply(r.qf);
      twistOf(qb.copy(qh).multiply(_q2.copy(qa).invert()), dir, tw);                 // how far the hand is rolled from the elbow
      setQ('foreA' + s, qb.copy(I).slerp(tw, 0.22).multiply(qa));
      place('foreB' + s); setQ('foreB' + s, qb.copy(I).slerp(tw, 0.72).multiply(qa));
      place('hand' + s); setQ('hand' + s, qh);
    }
  }
  // where a hand's wrist is, relative to the club's own origin
  const gripAt = (s, qClub, out) => out.copy(grip[s].p).applyQuaternion(qClub);
  return { object: root, mesh, dims, drive, torso, shoulder, gripAt, bones: B, W, P: PQ };
}

/* One material for the whole outfit. Vertex colours carry shading and pattern; the zone says
   what the surface is, so skin, cotton, leather and rubber each take the light their own way. */
function kitMaterial(shirt, skin){
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });
  const tint = Array.from({ length: 12 }, () => new THREE.Color(1, 1, 1));
  tint[ZONE.skin].set(skin); tint[ZONE.shirt].set(shirt); tint[ZONE.trousers].set('#2d3442'); tint[ZONE.trim].set(shirt); tint[ZONE.sole].set('#3a3d42'); tint[ZONE.hair].set(tint[ZONE.skin].getHSL({}).l > 0.5 ? '#6b4a30' : '#3a2a20'); tint[ZONE.leather].set('#2a1a10'); tint[ZONE.shoe].set('#f1f0ec'); tint[ZONE.cap].set('#f4f3ef'); tint[ZONE.glove].set('#f2f1ec'); tint[ZONE.metal].set('#c9ced6');
  //            skin  shirt trous shoe  sole  glove hair  cap   leath plain trim  metal
  const rough = [0.58, 0.86, 0.9, 0.42, 0.7, 0.62, 0.75, 0.82, 0.38, 0.6, 0.7, 0.25];
  m.userData.tint = tint;
  m.customProgramCacheKey = () => 'kit';
  m.onBeforeCompile = sh => {
    sh.uniforms.uTint = { value: tint }; sh.uniforms.uRough = { value: rough };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 _zone; varying float vZone; varying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvZone = _zone.x; vRest = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vZone; varying vec3 vRest; uniform vec3 uTint[12]; uniform float uRough[12];')
      .replace('#include <color_fragment>', '#include <color_fragment>\nint zn = int(vZone + 0.5); diffuseColor.rgb *= uTint[zn] * 1.25;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = uRough[zn];');
  };
  return m;
}
