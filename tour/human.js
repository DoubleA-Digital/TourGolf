/* ============================================================
   HUMAN: the real low-poly character from Drift Heist's sidewalks
   ("Low Poly People Free Sample Pack" by Denys Almaral, Sketchfab),
   skinned and posed bone by bone from the golfer's IK skeleton.

   golfer.js still works out where every joint should be (pelvis,
   spine turn, feet, grips, gaze); this file turns that into bone
   rotations: the pelvis and spine turn, each limb bone is aimed at its
   next joint, and two-bone IK uses this body's own limb lengths so the
   hands land on the grip and the feet stay planted.
   Local frame (as golfer.js): faces +x, the lead (left) side is -z, yards.
   ============================================================ */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

const FILE = new URL('../models/people/scene.gltf', import.meta.url).href;
const RIG = /^rig_CharRoot002$/;          // casual_Male_G: polo, slacks, trainers
const HEIGHT = 1.93;                       // yards (about 1.76 m)

let gltfP = null;
export function loadHuman(){
  if (!gltfP) gltfP = new Promise((res, rej) => new GLTFLoader().load(FILE, res, undefined, rej));
  return gltfP;
}

const BONES = {
  com: /^bip\d*_\d+$/, pelvis: /_Pelvis/, spine: /_Spine\d*_/, spine1: null, neck: /_Neck/, head: /_Head\d*_/,
  thighL: /_L_Thigh/, calfL: /_L_Calf/, footL: /_L_Foot/, toeL: /_L_Toe\d*_/,
  thighR: /_R_Thigh/, calfR: /_R_Calf/, footR: /_R_Foot/, toeR: /_R_Toe\d*_/,
  armL: /_L_UpperArm/, foreL: /_L_Forearm/, handL: /_L_Hand/,
  armR: /_R_UpperArm/, foreR: /_R_Forearm/, handR: /_R_Hand/
};

/* recolour a swatch of the palette: every texel close to `from` becomes `to` */
function recolor(ctx, w, h, from, to){
  const hex = to.getHex(THREE.SRGBColorSpace), R = hex >> 16 & 255, G = hex >> 8 & 255, B = hex & 255;    // canvas pixels are sRGB, Color channels are linear
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4){
    if (Math.abs(d[i] - from[0]) + Math.abs(d[i + 1] - from[1]) + Math.abs(d[i + 2] - from[2]) < 18){
      d[i] = R; d[i + 1] = G; d[i + 2] = B;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/* the most used palette texel among vertices bound mostly to bones matching `re` */
function swatchOf(mesh, re){
  const g = mesh.geometry, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight, U = g.attributes.uv;
  const bones = mesh.skeleton.bones, count = new Map();
  for (let i = 0; i < SI.count; i++){
    let best = 0, bw = -1;
    for (let k = 0; k < 4; k++){ const w = SW.getComponent(i, k); if (w > bw){ bw = w; best = SI.getComponent(i, k); } }
    if (!re.test(bones[best].name)) continue;
    const key = Math.round(U.getX(i) * 64) + ',' + Math.round(U.getY(i) * 64);
    count.set(key, (count.get(key) || 0) + 1);
  }
  let top = null, n = 0;
  for (const [k, c] of count) if (c > n){ n = c; top = k; }
  return top && top.split(',').map(x => +x / 64);
}

export function makeHuman(gltf, { shirt, skin }){
  const scene = cloneSkinned(gltf.scene);
  scene.updateMatrixWorld(true);
  let rig = null;
  scene.traverse(o => { if (!rig && RIG.test(o.name)) rig = o; });
  if (!rig) throw new Error('human rig missing');
  // lift the character out of the pack, keeping its world transform (the skin was bound there)
  const wrap = new THREE.Group();
  const mw = rig.matrixWorld.clone();
  rig.removeFromParent();
  mw.decompose(rig.position, rig.quaternion, rig.scale);
  wrap.add(rig);

  const B = {};
  rig.traverse(o => {
    if (!o.isBone) return;
    for (const k in BONES) if (!B[k] && BONES[k] && BONES[k].test(o.name)) B[k] = o;
  });
  // the upper spine is the spine's first spine child
  B.spine1 = B.spine && B.spine.children.find(c => /_Spine/.test(c.name));
  let mesh = null;
  rig.traverse(o => { if (o.isSkinnedMesh && !mesh) mesh = o; });

  // ---- normalise: face +x, lead side -z, feet on y = 0, hips over the origin, HEIGHT tall ----
  const P = o => o.getWorldPosition(new THREE.Vector3());
  wrap.updateMatrixWorld(true);
  const left = P(B.thighL).sub(P(B.thighR)); left.y = 0; left.normalize();
  const fwd = new THREE.Vector3().crossVectors(left, new THREE.Vector3(0, 1, 0));
  wrap.rotation.y = Math.PI / 2 - Math.atan2(fwd.x, fwd.z);
  wrap.updateMatrixWorld(true);
  let minY = Infinity, maxY = -Infinity;
  rig.traverse(o => { if (o.isBone){ const y = P(o).y; if (y < minY) minY = y; if (y > maxY) maxY = y; } });
  const s = HEIGHT / (maxY - minY);
  wrap.scale.setScalar(s);
  wrap.updateMatrixWorld(true);
  const mid = P(B.thighL).add(P(B.thighR)).multiplyScalar(0.5);
  minY = Infinity; rig.traverse(o => { if (o.isBone) minY = Math.min(minY, P(o).y); });
  wrap.position.set(-mid.x, -minY, -mid.z);
  wrap.updateMatrixWorld(true);

  // ---- rest measurements (wrap's parent frame == the golfer's body frame, still identity here) ----
  const R = {};
  for (const k in B) R[k] = P(B[k]);
  const hipMid = R.thighL.clone().add(R.thighR).multiplyScalar(0.5);
  const shMid = R.armL.clone().add(R.armR).multiplyScalar(0.5);
  const dims = {
    THIGH: R.thighL.distanceTo(R.calfL), SHIN: R.calfL.distanceTo(R.footL),
    UPPER: R.armL.distanceTo(R.foreL), FORE: R.foreL.distanceTo(R.handL),
    hipY: hipMid.y, ankleH: R.footL.y,
    toeFwd: R.toeL.x - R.footL.x, toeY: R.toeL.y,
    spine: shMid.clone().sub(hipMid),       // hips -> shoulder line, standing
    hipHalf: Math.abs(R.thighL.z - R.thighR.z) / 2
  };

  // ---- per-golfer palette: shirt in the player's colour, their skin tone ----
  if (mesh && mesh.material.map && mesh.material.map.image){
    const im = mesh.material.map.image, cv = document.createElement('canvas');
    cv.width = im.width; cv.height = im.height;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(im, 0, 0);
    const texel = uv => { const p = cx.getImageData(Math.min(cv.width - 1, uv[0] * cv.width | 0), Math.min(cv.height - 1, uv[1] * cv.height | 0), 1, 1).data; return [p[0], p[1], p[2]]; };
    const shirtUV = swatchOf(mesh, /_Spine/), skinUV = swatchOf(mesh, /_Head|_Hand|_Finger/);
    const shirtPx = shirtUV && texel(shirtUV), skinPx = skinUV && texel(skinUV);
    if (skinPx && skin) recolor(cx, cv.width, cv.height, skinPx, new THREE.Color(skin));
    if (shirtPx && shirt) recolor(cx, cv.width, cv.height, shirtPx, new THREE.Color(shirt));
    // golf kit: slacks and white shoes. Their swatches are mixed in with the rest of the palette,
    // so the palette doubles in width and those vertices are pointed at plain swatches on the new half
    const wide = document.createElement('canvas');
    wide.width = cv.width * 2; wide.height = cv.height;
    const wx = wide.getContext('2d');
    wx.drawImage(cv, 0, 0);
    wx.fillStyle = '#2d3442'; wx.fillRect(cv.width, 0, cv.width, cv.height / 2);
    wx.fillStyle = '#f2f2f2'; wx.fillRect(cv.width, cv.height / 2, cv.width, cv.height / 2);
    const px = cx.getImageData(0, 0, cv.width, cv.height).data;
    const isDenim = (u, v) => {   // the jeans' blue where it shows round the waist
      const o = ((Math.min(cv.height - 1, v * cv.height | 0)) * cv.width + Math.min(cv.width - 1, u * cv.width | 0)) * 4;
      return px[o + 2] > px[o] * 1.35 + 20 && px[o + 2] > px[o + 1];
    };
    mesh.geometry = mesh.geometry.clone();
    const g = mesh.geometry, U = g.attributes.uv, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight, bones = mesh.skeleton.bones;
    for (let i = 0; i < U.count; i++){
      let best = 0, bw = -1;
      for (let k = 0; k < 4; k++){ const w = SW.getComponent(i, k); if (w > bw){ bw = w; best = SI.getComponent(i, k); } }
      const n = bones[best].name;
      if (/_Foot|_Toe/.test(n)) U.setXY(i, 0.75, 0.75);
      else if (/_Thigh|_Calf/.test(n)) U.setXY(i, 0.75, 0.25);
      else if (/_Pelvis|^bip\d*_\d+$|_Spine\d*_0/.test(n) && isDenim(U.getX(i), U.getY(i))) U.setXY(i, 0.75, 0.25);
      else U.setX(i, U.getX(i) * 0.5);
    }
    U.needsUpdate = true;
    // The palette is a sheet of plain swatches. Sampled as a texture, a triangle whose corners sit on two
    // swatches is striped with every colour between them, so take each corner's colour instead.
    const all = wx.getImageData(0, 0, wide.width, wide.height).data, col = new Float32Array(U.count * 3), cc = new THREE.Color();
    const tone = c => { if (!c) return null; const k = new THREE.Color(c), s = k.getHex(THREE.SRGBColorSpace); k.px = [s >> 16 & 255, s >> 8 & 255, s & 255]; return k; };
    const shirtC = tone(shirt), skinC = tone(skin), white = new THREE.Color(1, 1, 1);
    const at = i => (Math.min(wide.height - 1, Math.max(0, U.getY(i) * wide.height | 0)) * wide.width + Math.min(wide.width - 1, Math.max(0, U.getX(i) * wide.width | 0))) * 4;
    for (let i = 0; i < U.count; i++){
      const o = at(i), r = all[o], gg = all[o + 1], b = all[o + 2];
      cc.setRGB(r / 255, gg / 255, b / 255, THREE.SRGBColorSpace);
      let best = 0, bw = -1;
      for (let k = 0; k < 4; k++){ const w = SW.getComponent(i, k); if (w > bw){ bw = w; best = SI.getComponent(i, k); } }
      const n = bones[best].name, pale = r > 225 && gg > 165 && gg < 215 && b > 150 && b < 205;       // the pack's own lighter skin tone
      if (pale && skinC) cc.copy(skinC).lerp(white, 0.12);
      else if (/_Spine|_Clavicle|_UpperArm|_Neck|_Forearm/.test(n) && shirtC && U.getX(i) < 0.5){
        // a plain polo in the player's colour, with a white collar and darker cuffs, instead of the pack's layered street clothes
        const isShirt = Math.abs(r - shirtC.px[0]) + Math.abs(gg - shirtC.px[1]) + Math.abs(b - shirtC.px[2]) < 24;
        const isSkin = skinC && Math.abs(r - skinC.px[0]) + Math.abs(gg - skinC.px[1]) + Math.abs(b - skinC.px[2]) < 24;
        if (!isShirt && !isSkin){
          cc.copy(shirtC);
          if (/_Neck|_Clavicle/.test(n) && b > r + 30 && r < 130) cc.lerp(white, 0.82);
          else if (/_Forearm/.test(n)) cc.multiplyScalar(0.62);
        }
      }
      col[i * 3] = cc.r; col[i * 3 + 1] = cc.g; col[i * 3 + 2] = cc.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    // round off the facets: corners that share a point share a normal, unless the surface really turns there
    const Ps = g.attributes.position, Ns = g.attributes.normal, at3 = new Map(), nA = new THREE.Vector3(), nB = new THREE.Vector3(), sum = new THREE.Vector3(), out = new Float32Array(Ns.count * 3);
    for (let i = 0; i < Ps.count; i++){ const k = `${Ps.getX(i).toFixed(4)},${Ps.getY(i).toFixed(4)},${Ps.getZ(i).toFixed(4)}`; if (!at3.has(k)) at3.set(k, []); at3.get(k).push(i); }
    for (const list of at3.values()) for (const i of list){
      nA.fromBufferAttribute(Ns, i); sum.set(0, 0, 0);
      for (const j of list){ nB.fromBufferAttribute(Ns, j); if (nA.dot(nB) > 0.2) sum.add(nB); }
      sum.normalize(); out[i * 3] = sum.x; out[i * 3 + 1] = sum.y; out[i * 3 + 2] = sum.z;
    }
    g.setAttribute('normal', new THREE.BufferAttribute(out, 3));
    mesh.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0 });
  }
  rig.traverse(o => { if (o.isMesh){ o.castShadow = true; o.frustumCulled = false; } });

  // ---- bone helpers, all in the wrap's parent frame ----
  const rest = new Map();
  rig.traverse(o => { if (o.isBone) rest.set(o, { q: o.quaternion.clone(), p: o.position.clone() }); });
  const restQ = {};
  for (const k in B) B[k].getWorldQuaternion(restQ[k] = new THREE.Quaternion());   // wrap has no parent yet: this is body space
  const spaceQ = new THREE.Quaternion(), spaceInv = new THREE.Matrix4(), tq = new THREE.Quaternion(), tq2 = new THREE.Quaternion(), sq = new THREE.Quaternion(), sq2 = new THREE.Quaternion();
  const tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), tv3 = new THREE.Vector3();
  const m4 = new THREE.Matrix4(), dq = new THREE.Quaternion();
  let space = null;   // the golfer's body group

  function frame(){
    space = wrap.parent;
    space.updateWorldMatrix(true, false);
    spaceInv.copy(space.matrixWorld).invert();
    space.getWorldQuaternion(spaceQ);
  }
  const posOf = (b, out) => out.setFromMatrixPosition(b.matrixWorld).applyMatrix4(spaceInv);
  const quatOf = (b, out) => b.getWorldQuaternion(out).premultiply(sq2.copy(spaceQ).invert());
  function setQuat(b, q){
    // q is the bone's rotation in body space
    b.parent.getWorldQuaternion(sq).premultiply(sq2.copy(spaceQ).invert());   // parent in body space
    b.quaternion.copy(sq.invert()).multiply(q);
    b.updateMatrixWorld(true);
  }
  function setPos(b, p){
    tv.copy(p).applyMatrix4(space.matrixWorld);
    b.parent.updateWorldMatrix(true, false);
    b.position.copy(tv.applyMatrix4(m4.copy(b.parent.matrixWorld).invert()));
    b.updateMatrixWorld(true);
  }
  function aim(b, child, target){
    posOf(b, tv); posOf(child, tv2);
    tv2.sub(tv).normalize();
    tv3.copy(target).sub(tv).normalize();
    dq.setFromUnitVectors(tv2, tv3);
    setQuat(b, quatOf(b, tq2).premultiply(dq));
  }

  /* two-bone IK (same as golfer.js) */
  const solve = (a, target, l1, l2, pole, out) => {
    const d = tv3.subVectors(target, a), dist = d.length();
    d.divideScalar(dist || 1);
    if (dist >= l1 + l2 - 1e-4) return out.copy(a).addScaledVector(d, dist * l1 / (l1 + l2));
    const x = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
    const perp = pole.clone().addScaledVector(d, -pole.dot(d));
    if (perp.lengthSq() < 1e-8) perp.set(1, 0, 0);
    perp.normalize();
    return out.copy(a).addScaledVector(d, x).addScaledVector(perp, h);
  };

  const hip = new THREE.Vector3(), sh = new THREE.Vector3(), knee = new THREE.Vector3(), elb = new THREE.Vector3();
  const wrist = new THREE.Vector3(), dir = new THREE.Vector3(), comOff = R.com.clone().sub(hipMid);
  const qPel = new THREE.Quaternion(), qHalf = new THREE.Quaternion(), qI = new THREE.Quaternion(), qFace = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);
  const PALM = 0.065;

  /* J: { pelvis, qHip, qSpine, aL, aR, qFootL, qFootR, poleL, poleR, gL, gR, qHead } in body space */
  function drive(J){
    frame();
    for (const [b, r] of rest){ b.quaternion.copy(r.q); b.position.copy(r.p); }
    wrap.updateMatrixWorld(true);

    // hips: the whole body rides on the centre-of-mass bone
    tv.copy(comOff).applyQuaternion(J.qHip).add(J.pelvis); tv.y -= 0.05;   // golfer.js keeps its pelvis point just above the hip joints
    setPos(B.com, tv);
    // the pelvis tips forward with a third of the spine's bend
    qHalf.copy(qI).slerp(J.qSpine, 0.3);
    qPel.copy(J.qHip).multiply(qHalf);
    setQuat(B.pelvis, qPel.multiply(restQ.pelvis));
    // spine: half the bend and turn low, the rest up top, so the back curves
    qHalf.copy(qI).slerp(J.qSpine, 0.55);
    setQuat(B.spine, tq.copy(qHalf).multiply(restQ.spine));
    if (B.spine1) setQuat(B.spine1, tq.copy(J.qSpine).multiply(restQ.spine1));

    // legs
    for (const [th, ca, ft, a, pole, qf] of [[B.thighL, B.calfL, B.footL, J.aL, J.poleL, J.qFootL], [B.thighR, B.calfR, B.footR, J.aR, J.poleR, J.qFootR]]){
      posOf(th, hip);
      solve(hip, a, dims.THIGH, dims.SHIN, pole, knee);
      aim(th, ca, knee);
      aim(ca, ft, a);
      setQuat(ft, tq.copy(qf).multiply(th === B.thighL ? restQ.footL : restQ.footR));
    }

    // arms: the palm sits on the grip, so the wrist stops a hand short of it
    for (const [ua, fa, hd, g, side] of [[B.armL, B.foreL, B.handL, J.gL, -1], [B.armR, B.foreR, B.handR, J.gR, 1]]){
      posOf(ua, sh);
      const pole = tv2.set(-0.35, -1, side * 0.35).normalize().clone();
      solve(sh, g, dims.UPPER, dims.FORE, pole, elb);
      dir.subVectors(g, elb).normalize();
      wrist.copy(g).addScaledVector(dir, -PALM);
      solve(sh, wrist, dims.UPPER, dims.FORE, pole, elb);
      aim(ua, fa, elb);
      aim(fa, hd, wrist);
    }

    // head: a little of the look in the neck, the rest in the head
    if (J.qHead){
      tq.copy(J.qHead).multiply(qFace);
      setQuat(B.head, tq.multiply(restQ.head));
    }
  }

  return { object: wrap, dims, drive, bones: B };
}
