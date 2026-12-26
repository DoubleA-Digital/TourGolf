/* ============================================================
   GOLFER — a player whose swing is driven by a single number:
     s < 0  backswing (s = -1 is the top)
     s > 0  follow-through (s = 1 is the finish)
   Local frame: the ball is at the origin, the target is down -z and a
   right-handed golfer stands on the -x side facing +x.

   The order of things is a real swing's: the chest turns, the lead arm
   stays long and sets the hands' path, the wrists hinge the club; coming
   down the hips lead, the hinge holds and the weight moves to the lead
   foot. human.js then fits the body to that plan.
   ============================================================ */
import * as THREE from 'three';
import { loadHuman, makeHuman } from './human.js';

// L: hands to sole, lie: shaft angle as held, arms: how far the arms swing, hinge: wrist set, turn: chest turn,
// hang: how far the arms reach out from hanging, bend: elbow slack at address, stance: half the gap between the ankles
const CLUB_SPECS = {
  driver: { L: 1.2,  lie: 47, head: 'wood',   arms: 146, hinge: 96, turn: 92, hang: 17, bend: 0.985, stance: 0.27 },
  wood:   { L: 1.13, lie: 50, head: 'wood',   arms: 143, hinge: 95, turn: 88, hang: 14, bend: 0.985, stance: 0.25 },
  iron:   { L: 1.0,  lie: 55, head: 'iron',   arms: 138, hinge: 93, turn: 84, hang: 10, bend: 0.98,  stance: 0.22 },
  wedge:  { L: 0.94, lie: 58, head: 'wedge',  arms: 130, hinge: 90, turn: 78, hang: 8,  bend: 0.975, stance: 0.19 },
  putter: { L: 0.92, lie: 67, head: 'putter', arms: 0,   hinge: 0,  turn: 0,  hang: 4,  bend: 0.9,   stance: 0.17 }
};

export function clubKind(id){
  if (id === 'D') return 'driver';
  if (id === '3W' || id === '5W' || id === '4H') return 'wood';
  if (id === 'P') return 'putter';
  if (['PW', 'GW', 'SW', 'LW'].includes(id)) return 'wedge';
  return 'iron';
}

let shadowTex = null;
function blobTexture(){
  if (shadowTex) return shadowTex;
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const c = cv.getContext('2d');
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.45, 'rgba(0,0,0,0.6)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  shadowTex = new THREE.CanvasTexture(cv);
  return shadowTex;
}

const ease = x => x * x * (3 - 2 * x);
const clamp01 = x => x < 0 ? 0 : x > 1 ? 1 : x;
const span = (a, b, x) => ease(clamp01((x - a) / (b - a)));
const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0), XAXIS = new THREE.Vector3(1, 0, 0), ZAXIS = new THREE.Vector3(0, 0, 1);

/* Club heads to scale, in yards. Built sole-down: +x runs out to the toe and the
   face looks down -z at the target; the hosel meets the shaft at the origin. */
function makeHeads(){
  const std = (c, r, m) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m });
  const steel = std('#c4cad2', 0.32, 0.7), dark = std('#6d757f', 0.4, 0.65), gloss = std('#14171c', 0.18, 0.25), line = std('#f4f4f0', 0.5, 0), groove = std('#4b5058', 0.6, 0.3);
  const blade = (pts, depth, m) => {
    const sh = new THREE.Shape(); sh.moveTo(...pts[0]);
    for (let i = 1; i < pts.length; i++) pts[i].length === 2 ? sh.lineTo(...pts[i]) : sh.quadraticCurveTo(...pts[i]);
    const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelSize: 0.0022, bevelThickness: 0.0022, bevelSegments: 2, curveSegments: 8 });
    return new THREE.Mesh(g, m);
  };
  const iron = (k, loft) => {
    const g = new THREE.Group(), tilt = new THREE.Group();
    const face = blade([[-0.018, 0.004], [0.05 * k, 0], [0.071 * k, 0.002, 0.071 * k, 0.026 * k], [0.071 * k, 0.062 * k, 0.05 * k, 0.06 * k], [-0.006, 0.032 * k], [-0.02, 0.026, -0.018, 0.004]], 0.004, steel);
    const muscle = blade([[-0.012, 0.004], [0.05 * k, 0.001], [0.064 * k, 0.004, 0.063 * k, 0.018 * k], [0.02, 0.019 * k], [-0.012, 0.018 * k]], 0.009, dark);
    muscle.position.z = 0.004;
    tilt.add(face, muscle);
    for (let i = 0; i < 6; i++){ const m = new THREE.Mesh(new THREE.BoxGeometry(0.044 * k, 0.0011, 0.0008), groove); m.position.set(0.024 * k, 0.007 + i * 0.0056 * k, -0.0025); tilt.add(m); }
    tilt.rotation.x = loft * DEG;               // loft: the top of the face leans away from the target
    // a neck of metal running from the heel of the blade up to the shaft
    const neck = new THREE.Mesh(new THREE.SphereGeometry(0.0118, 16, 12), steel); neck.scale.set(1.15, 1.5, 0.82); neck.position.set(-0.007, 0.019, 0.002);
    g.add(tilt, neck); return g;
  };
  const wood = new THREE.Group();
  {
    const g = new THREE.SphereGeometry(1, 36, 24), p = g.attributes.position;
    for (let i = 0; i < p.count; i++){
      let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      if (y < 0) y = -Math.pow(-y, 0.6) * 0.62;                                  // flat sole
      z = Math.max(z, -0.62 - 0.05 * (1 - x * x));                                // the face, with a little bulge
      const back = Math.max(0, z); y *= 1 - back * back * 0.38; x *= 1 - back * back * 0.2;
      p.setXYZ(i, x * 0.063 + 0.03, y * 0.036 + 0.0235, z * 0.06 + 0.012);
    }
    g.computeVertexNormals();
    const face = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), steel); face.scale.set(0.043, 0.024, 0.0035); face.position.set(0.03, 0.025, -0.0268); face.rotation.x = 0.17;
    const mark = new THREE.Mesh(new THREE.BoxGeometry(0.002, 0.001, 0.016), line); mark.position.set(0.03, 0.0578, -0.004);
    wood.add(new THREE.Mesh(g, gloss), face, mark);
  }
  const putter = new THREE.Group();
  {
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.118, 0.026, 0.011), steel), fl = new THREE.Mesh(new THREE.BoxGeometry(0.108, 0.01, 0.034), steel), al = new THREE.Mesh(new THREE.BoxGeometry(0.0024, 0.0012, 0.03), line);
    face.position.set(0.022, 0.0145, 0); fl.position.set(0.022, 0.0065, 0.021); al.position.set(0.022, 0.0122, 0.022);
    putter.add(face, fl, al);
  }
  return { wood, iron: iron(1, 30), wedge: iron(1.08, 52), putter };
}

export function createGolfer(color, skin){
  const root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  let human = null;

  /* ---- club: the group pivots at the hands and points down to the head ---- */
  const metal = new THREE.MeshStandardMaterial({ color: '#c9ced6', roughness: 0.28, metalness: 0.85 });
  const clubG = new THREE.Group();
  body.add(clubG);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.0075, 0.0048, 1, 14), metal);
  // the grip tapers towards the shaft and ends in a rounded cap
  const gripG = new THREE.LatheGeometry([[0, 0.0205], [0.008, 0.0202], [0.0132, 0.017], [0.0142, 0.012], [0.0138, -0.02], [0.0122, -0.14], [0.0098, -0.262], [0.0088, -0.266], [0, -0.266]].reverse().map(p => new THREE.Vector2(...p)), 20);
  const grip = new THREE.Mesh(gripG, new THREE.MeshStandardMaterial({ color: '#191b1f', roughness: 0.82, metalness: 0 }));
  clubG.add(shaft, grip);
  // the hosel sits on the shaft's own line, so it meets the head cleanly at any lie
  const hosel = new THREE.Mesh(new THREE.CylinderGeometry(0.0062, 0.0092, 0.062, 18).translate(0, 0.036, 0), metal);
  const ferrule = new THREE.Mesh(new THREE.CylinderGeometry(0.0056, 0.0068, 0.018, 18).translate(0, 0.075, 0), new THREE.MeshStandardMaterial({ color: '#15171a', roughness: 0.4 }));
  clubG.add(hosel, ferrule);
  const heads = makeHeads();
  for (const k in heads){ heads[k].visible = false; clubG.add(heads[k]); }

  /* ---- a soft shadow that follows the ground ---- */
  const shGeo = new THREE.PlaneGeometry(1, 1, 6, 6);
  shGeo.rotateX(-Math.PI / 2);
  const shadow = new THREE.Mesh(shGeo, new THREE.MeshBasicMaterial({ map: blobTexture(), color: 0x000000,
    transparent: true, opacity: 0.32, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
  shadow.renderOrder = 2;
  root.add(shadow);
  const shBase = Float32Array.from(shGeo.attributes.position.array);
  root.traverse(o => { if (o.isMesh){ o.frustumCulled = false; if (o !== shadow) o.castShadow = o.receiveShadow = true; } });

  const state = { spec: CLUB_SPECS.iron, kind: 'iron', S: new THREE.Vector3(), hands0: new THREE.Vector3(),
                  axis: new THREE.Vector3(), pelvis0: new THREE.Vector3(), ankleX: 0, tilt: 0.6, s: 0, style: 'full', idleT: 0 };
  let ground = null, groundKey = '';
  const off = { L: 0, R: 0 };

  function setGround(fn){ ground = fn; groundKey = ''; }
  // world height under a point of the golfer's local frame, relative to the root
  function groundOff(lx, lz){
    if (!ground) return 0;
    const th = root.rotation.y, c = Math.cos(th), s = Math.sin(th);
    const wx = root.position.x + lx * c + lz * s, wz = root.position.z - lx * s + lz * c;
    return Math.max(-0.3, Math.min(0.3, ground(wx, wz) - root.position.y));
  }
  function settle(){
    const key = `${root.position.x.toFixed(3)}|${root.position.z.toFixed(3)}|${root.rotation.y.toFixed(4)}|${state.kind}|${human ? 1 : 0}`;
    if (key === groundKey) return;
    groundKey = key;
    const st = state.spec.stance;
    off.L = groundOff(state.ankleX + 0.06, -st);
    off.R = groundOff(state.ankleX + 0.06, st);
    // stretch the shadow over the stance and lay it on the turf
    const arr = shGeo.attributes.position.array;
    const cx = state.ankleX, sx = 1.0, sz = 1.0 + st * 2.4;
    for (let i = 0; i < arr.length; i += 3){
      const x = cx + shBase[i] * sx, z = shBase[i + 2] * sz;
      arr[i] = x; arr[i + 2] = z;
      arr[i + 1] = groundOff(x, z) + 0.012;
    }
    shGeo.attributes.position.needsUpdate = true;
  }

  function setClub(kind){
    const sp = CLUB_SPECS[kind] || CLUB_SPECS.iron;
    state.spec = sp; state.kind = kind;
    const lie = sp.lie * DEG;
    // hands at address, from the club's length and lie
    const hands = state.hands0.set(-Math.cos(lie) * sp.L, Math.sin(lie) * sp.L, 0);
    if (human){
      const d = human.dims, arm = Math.sqrt(Math.pow((d.upper + d.fore) * sp.bend - 0.04, 2) - Math.pow(d.at.armAR.z * 0.62, 2));
      // the shoulders sit where the arms, hanging nearly straight, can hold the club there; the spine leans to put them there
      const S = state.S.set(hands.x - Math.sin(sp.hang * DEG) * arm, hands.y + Math.cos(sp.hang * DEG) * arm, 0);
      const hipY = d.hipY * 0.925, up = clamp01((S.y - hipY) / d.spine);
      state.tilt = Math.min(48 * DEG, Math.max(18 * DEG, Math.acos(up)));
      state.pelvis0.set(S.x - Math.sin(state.tilt) * d.spine, S.y - Math.cos(state.tilt) * d.spine, 0);
      // balanced over the middle of the feet
      state.ankleX = state.pelvis0.x + 0.115;
    }
    // swing plane: contains the target line and the ball-to-shoulder line
    state.axis.crossVectors(ZAXIS, state.S.clone().normalize()).normalize();

    shaft.scale.set(1, sp.L - 0.24, 1);
    shaft.position.set(0, -0.24 - (sp.L - 0.24) / 2, 0);
    for (const k in heads) heads[k].visible = false;
    const hm = heads[sp.head];
    hosel.position.y = ferrule.position.y = -sp.L; hosel.material = sp.head === 'wood' ? ferrule.material : metal;
    hm.visible = true;
    hm.position.set(0, -sp.L, 0);
    hm.rotation.z = lie - Math.PI / 2;          // the sole sits flat on the turf, whatever the club's lie
    groundKey = '';
    pose(state.s, state.style);
  }

  // scratch
  const v = () => new THREE.Vector3(), q = () => new THREE.Quaternion();
  const hc = v(), look = v(), tmp = v(), side3 = v(), rel = v(), addressDir = v(), eye = v();
  const qRig = q(), qHinge = q(), qAddr = q(), qA = q(), qB = q(), qLook = q(), mLook = new THREE.Matrix4();
  const J = { pelvis: v(), qPelvis: q(), qChest: q(), qHead: q(), club: { p: hc, q: q() }, ankle: { L: v(), R: v() }, qFoot: { L: q(), R: q() },
              toe: { L: q(), R: q() }, knee: { L: v(), R: v() }, elbow: { L: v(), R: v() }, shrug: { L: 0.2, R: 0.2 } };
  const SOLE = new THREE.Vector3(-0.02, 0, 0.075);

  /* opts.down: this is the downswing from opts.top — the hips lead and the
     wrists hold their hinge, so the club whips through instead of retracing. */
  function pose(s, style, opts){
    state.s = s; state.style = style;
    settle();
    const sp = state.spec, down = !!(opts && opts.down);
    let A = sp.arms, H = sp.hinge, Tn = sp.turn, bw = 1;
    if (style === 'chip'){ A *= 0.62; H *= 0.65; Tn *= 0.5; bw = 0.4; }
    if (style === 'putt'){ A = 22; H = 0; Tn = 7; bw = 0; }

    const back = Math.max(0, -s), thru = Math.max(0, s), fin = ease(clamp01(thru)), full = style === 'full' ? 1 : 0;
    const upHinge = b => H * ease(clamp01((b - 0.12) / 0.83));
    // how far into the hit we are: 0 at the top or at address, 1 at impact and after
    const hit = down ? 1 - clamp01(back / Math.max(0.05, opts.top)) : thru > 0 ? 1 : 0;
    let armAng = 0, hinge = 0, turn = 0, hip = 0;
    if (back > 0 || down){
      armAng = A * Math.min(1.08, back);
      turn = Tn * Math.min(1.08, back);
      hinge = upHinge(back);
      hip = turn * 0.5;
      if (down){
        const top = Math.max(0.05, opts.top);
        // the lag holds until the hands are near the trail thigh, then lets go
        hinge = upHinge(top) * ease(clamp01((back / top - 0.03) / 0.6));
        turn = turn - bw * 9 * ease(hit);                                    // the chest is a little open by impact
        hip = Tn * 0.5 * Math.min(1.08, top) * Math.pow(1 - hit, 1.35) - bw * 34 * ease(hit);
      }
    } else if (thru > 0){
      armAng = -(style === 'putt' ? A * 1.1 : A * 1.1) * thru;
      hinge = -H * 1.12 * span(0.22, 1, thru);
      turn = -bw * 9 - Tn * 1.2 * (style === 'putt' ? thru : ease(clamp01(thru * 1.05)) * 0.5 + thru * 0.5);
      hip = -bw * 34 - (style === 'full' ? 56 : 18) * bw * ease(clamp01(thru * 1.25));
    }

    /* ---- hips: load into the trail side, then bump to the target and post up on the lead leg ---- */
    const load = Math.min(1, back), sway = down ? 0.03 * load - 0.05 * ease(hit) : thru > 0 ? -0.05 - 0.1 * fin : 0.03 * load;
    J.pelvis.copy(state.pelvis0);
    J.pelvis.z += bw * sway;
    J.pelvis.x += full * (0.05 * fin + 0.012 * load);                         // the finish stands tall over the lead foot
    J.pelvis.y += bw * (0.045 * fin - 0.012 * load - (down ? 0.012 * Math.sin(Math.PI * hit) + 0.034 * ease(hit) : thru > 0 ? 0.034 * (1 - span(0, 0.45, thru)) : 0));
    const dy = Math.min(0, (off.L + off.R) / 2);                              // on a bank the body sinks so both feet reach
    J.pelvis.y += dy;
    const tilt = state.tilt * (1 - (style === 'full' ? 0.72 : style === 'chip' ? 0.2 : 0) * fin);
    // hips turn level while the trunk leans from them
    qA.setFromAxisAngle(ZAXIS, -tilt * 0.62); qB.setFromAxisAngle(UP, -hip * DEG);
    J.qPelvis.copy(qB).multiply(qA);
    // the chest turns about the leaning spine; through the ball the trail side stays lower
    const side = bw * (down ? 6 * ease(hit) : thru > 0 ? 6 + 6 * Math.sin(Math.PI * clamp01(thru)) - 8 * fin : -2 * load) * DEG;
    J.qChest.setFromAxisAngle(XAXIS, side).multiply(qA.setFromAxisAngle(ZAXIS, -tilt * 1.06)).multiply(qB.setFromAxisAngle(UP, -turn * DEG));

    /* ---- legs: the lead knee kicks in, then braces; the trail heel peels up ---- */
    const st = sp.stance, lift = bw * (down ? 0.16 * ease(hit) : thru > 0 ? 0.16 + 0.84 * span(0.12, 0.85, thru) : 0);
    const d = human ? human.dims : null, bx = d ? d.ball.x : 0.16, ay = d ? d.ankleY : 0.08, by = d ? -d.ball.y : 0.05;
    J.toe.L.setFromAxisAngle(UP, (14 + 10 * fin * full) * DEG);
    J.qFoot.L.setFromAxisAngle(XAXIS, -7 * fin * full * DEG).multiply(J.toe.L);
    J.ankle.L.set(state.ankleX, ay + off.L, -st);
    const yawR = (-9 + 62 * lift * (full ? 1 : 0.5)) * DEG, roll = (full ? 66 : 34) * lift * DEG;
    J.toe.R.setFromAxisAngle(UP, yawR);
    J.qFoot.R.copy(J.toe.R).multiply(qA.setFromAxisAngle(ZAXIS, -roll));
    // the ankle rides on the ball of the foot, which stays on the ground
    tmp.set(bx, -by, 0).applyQuaternion(qA.setFromAxisAngle(UP, -9 * DEG));
    J.ankle.R.set(state.ankleX, ay + off.R, st).add(tmp).add(rel.set(-0.02 * lift, 0, -0.1 * lift * full)).sub(tmp.set(bx, -by, 0).applyQuaternion(J.qFoot.R));
    J.knee.L.set(1, 0, 0.42 * bw * load - 0.12 - 0.2 * fin).normalize();
    J.knee.R.set(1, 0, 0.14 - 1.7 * lift).normalize();

    /* ---- hands: the arms swing about the plane axis through the shoulders ---- */
    qRig.setFromAxisAngle(state.axis, armAng * DEG);
    hc.copy(state.hands0).sub(state.S).applyQuaternion(qRig).add(state.S);
    const k = down ? hit * (1 - hit) * 4 * 0.3 + load : thru > 0 ? fin : load;   // at address and impact the club is exactly on the ball
    hc.x += (J.pelvis.x - state.pelvis0.x) * k; hc.z += (J.pelvis.z - state.pelvis0.z) * k; hc.y += (J.pelvis.y - state.pelvis0.y) * k;
    addressDir.copy(SOLE).sub(state.hands0).normalize();
    qAddr.setFromUnitVectors(tmp.set(0, -1, 0), addressDir);
    qHinge.setFromAxisAngle(state.axis, hinge * DEG);
    J.club.q.copy(qRig).multiply(qHinge).multiply(qAddr);
    if (d && full && thru > 0.4){
      // the finish: hands high by the lead ear, the club resting down behind the back
      tmp.set(0.225, d.spine + 0.15, -0.2).applyQuaternion(J.qChest).add(J.pelvis);
      hc.lerp(tmp, 0.9 * span(0.4, 1, thru));
    }
    if (d){
      // one arm always stays long: the lead arm going back, the trail arm going through
      const lead = thru <= 0, reach = (d.upper + d.fore) * (style === 'putt' ? 1 : 0.992), amt = style === 'putt' ? 0 : lead ? span(0.05, 0.35, back) * (down ? 1 - span(0.55, 1, hit) : 1) : span(0.05, 0.3, thru) * (1 - span(0.4, 0.8, thru));
      J.shrug.L = 0.16 + 0.22 * load * bw; J.shrug.R = 0.16 + 0.22 * fin * bw;
      human.torso(J);
      const wrist = s => human.gripAt(s, J.club.q, rel).add(hc), a = lead ? 'L' : 'R', most = (d.upper + d.fore) * 0.995;
      for (let i = 0; i < 3; i++){                                             // the shoulder follows the hand, so close in on it
        if (amt > 0){ const w = wrist(a), S = human.shoulder(J, a, w); w.sub(S); hc.addScaledVector(w, (reach / w.length() - 1) * amt); }
        // and neither arm can ever be asked for more than it has
        for (const s of 'LR'){ const w = wrist(s), S = human.shoulder(J, s, w), L = w.sub(S).length(); if (L > most) hc.addScaledVector(w, most / L - 1); }
      }
    }
    clubG.position.copy(hc); clubG.quaternion.copy(J.club.q);

    // elbows hang; the trail one folds down like a waiter's going back, the lead one the same going through
    J.elbow.L.set(-0.45, -1, -0.3 - 0.35 * fin).normalize();
    J.elbow.R.set(-0.45 - 0.2 * load, -1, 0.3 + 0.15 * load).normalize();

    /* ---- head: steady over the ball, then turns to watch it go ---- */
    const watch = span(0.2, 0.8, thru);
    look.set(0, 0, 0).lerp(tmp.set(1.2, 1.4 + 2.2 * fin, -16), watch);
    if (style === 'putt') look.set(0, 0, -0.6 * watch);
    eye.set(0, 0.62, 0).applyQuaternion(J.qChest).add(J.pelvis).add(tmp.set(0.1, 0.1, 0));
    // axes of the look: the face points down +x at rest
    tmp.subVectors(look, eye).normalize();
    rel.crossVectors(tmp, side3.set(0, 1, 0).applyQuaternion(J.qChest).lerp(UP, 0.35)).normalize();
    mLook.makeBasis(tmp, side3.crossVectors(rel, tmp), rel);
    qLook.setFromRotationMatrix(mLook);
    // the neck only turns so far, and the eyes do the rest of the looking down
    const far = J.qChest.angleTo(qLook), most = 74 * DEG;
    J.qHead.copy(J.qChest).slerp(qLook, Math.min(0.9, most / Math.max(most, far)));

    if (human) human.drive(J);
  }

  function update(dt, idle){
    if (!idle) return;
    state.idleT += dt;
    // gentle waggle while addressing the ball
    const w = Math.sin(state.idleT * 2.1) * 0.03 * (state.style === 'putt' ? 0.3 : 1);
    pose(-Math.max(0, w), state.style);
  }

  clubG.visible = false;
  loadHuman().then(file => {
    human = makeHuman(file, { shirt: color, skin: skin || '#d9a57e' });
    body.add(human.object);
    clubG.visible = true;
    setClub(state.kind);
  }).catch(e => { clubG.visible = true; console.warn('golfer model', e); });

  // the body's geometry is shared by every golfer, so only what is this one's own goes
  function dispose(){
    root.traverse(o => { if (o.isSkinnedMesh) o.skeleton.dispose(); else if (o.geometry) o.geometry.dispose(); if (o.material && o.material.dispose) o.material.dispose(); });
  }

  setClub('iron');
  return { group: root, dispose, setClub, pose, update, state, J, setGround, get human(){ return human; } };
}
