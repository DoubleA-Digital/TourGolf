/* ============================================================
   PHYSICS — one ball model for every shot.
   Flight uses drag and Magnus lift from the spin axis, in a wind that is
   lighter near the ground. Landing is an impact with friction on the true
   terrain normal: speed and spin trade against each other, so a wedge
   checks and a driver runs because of how they arrive. On the ground the
   ball skids until it rolls, feels the slope (5/7 g for a rolling sphere)
   and the surface's rolling resistance, and leaves the ground again when
   the ground drops away faster than it can fall. Shots are simulated to
   completion up front and then played back, so the camera knows where the
   ball will land.
   ============================================================ */
import { G, BALL_R, CUP_R, CUP_DEPTH, POLE_R, POLE_H, AIR_K, CD0, CD_SPIN, CD_SLOW, SLOW_V, CL_K, CL_POW, CL_MAX,
         SPIN_DECAY, WIND_REF, SURF, MPH } from './config.js';
import { gradAt } from './course.js';

const DT = 1 / 240;
const STEPS = 2;                            // physics steps per stored sample
const SAMPLE = DT * STEPS;                  // 120 Hz, so playback is smooth on fast displays and in slow motion
const ROLL_K = 5 / 7;
const DROP_T = Math.sqrt(2 * BALL_R / G);   // time to fall one ball radius
const RPM = Math.PI / 30;
const YD_M = 0.9144;

export function windVec(hole, scale = 1){
  const s = hole.wind.mph * MPH * scale;
  return { x: Math.sin(hole.wind.dir) * s, z: -Math.cos(hole.wind.dir) * s };
}
// how much of the dial's wind blows `y` yards above the ground (the usual logarithmic profile)
const windAt = y => y < 0.15 ? 0.27 : Math.min(1.25, Math.log(y / 0.033) / Math.log(WIND_REF / 0.033));

/* Build the initial state of a struck ball.
   yaw: 0 = toward -z. tilt > 0 tilts the spin axis to curve the ball left. */
export function launch(pos, yaw, speed, launchDeg, spinRpm, tilt = 0){
  const la = launchDeg * Math.PI / 180;
  const fx = Math.sin(yaw), fz = -Math.cos(yaw);
  const v = { x: fx * Math.cos(la) * speed, y: Math.sin(la) * speed, z: fz * Math.cos(la) * speed };
  // pure backspin axis is the golfer's right; tilting it toward up curves left
  const rx = -fz, rz = fx;               // right = cross(f, up)
  const c = Math.cos(tilt), s = Math.sin(tilt);
  const axis = { x: rx * c, y: s, z: rz * c };
  return { p: { x: pos.x, y: pos.y, z: pos.z }, v, spin: spinRpm, axis, mode: 'air', slip: false };
}

/* A putt (or any shot that starts on the ground), already rolling true. */
export function rollStart(pos, yaw, speed){
  return { p: { x: pos.x, y: pos.y, z: pos.z },
           v: { x: Math.sin(yaw) * speed, y: 0, z: -Math.cos(yaw) * speed },
           spin: 0, axis: { x: 1, y: 0, z: 0 }, mode: 'roll', slip: false };
}

function airAccel(px, py, pz, spin, a, wx, wz, out){
  const vx = px - wx, vy = py, vz = pz - wz;
  const sp = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1e-6;
  const S = BALL_R * spin * RPM / sp;
  const CL = Math.min(CL_MAX, CL_K * Math.pow(S, CL_POW));
  const Cd = CD0 + CD_SPIN * Math.min(S, 0.6) + CD_SLOW * Math.max(0, 1 - sp / SLOW_V);
  // lift direction = axis x v
  let lx = a.y * vz - a.z * vy, ly = a.z * vx - a.x * vz, lz = a.x * vy - a.y * vx;
  const lL = Math.sqrt(lx * lx + ly * ly + lz * lz) || 1;
  const kd = AIR_K * Cd * sp;
  const kl = AIR_K * CL * sp * sp / lL;
  out.x = -kd * vx + kl * lx;
  out.y = -kd * vy + kl * ly - G;
  out.z = -kd * vz + kl * lz;
}
const _a1 = { x: 0, y: 0, z: 0 }, _a2 = { x: 0, y: 0, z: 0 };
// one midpoint step of flight: the step size barely matters, so solving for a club's speed and flying the shot agree
function stepAir(st, wx, wz, dt){
  const v = st.v, p = st.p, h = dt / 2;
  airAccel(v.x, v.y, v.z, st.spin, st.axis, wx, wz, _a1);
  const mx = v.x + _a1.x * h, my = v.y + _a1.y * h, mz = v.z + _a1.z * h;
  airAccel(mx, my, mz, st.spin, st.axis, wx, wz, _a2);
  p.x += mx * dt; p.y += my * dt; p.z += mz * dt;
  v.x += _a2.x * dt; v.y += _a2.y * dt; v.z += _a2.z * dt;
  st.spin *= 1 - dt / SPIN_DECAY;
}

/* Air-only flight against flat ground at height `floor` (used to calibrate
   clubs and solve for launch speed). Returns carry and apex. */
export function flatCarry(speed, launchDeg, spin, floor = 0){
  const st = launch({ x: 0, y: floor, z: 0 }, 0, speed, launchDeg, spin, 0);
  let apex = 0, t = 0;
  const dt = 1 / 120;
  while (t < 20){
    const y0 = st.p.y, d0 = Math.hypot(st.p.x, st.p.z);
    stepAir(st, 0, 0, dt);
    t += dt;
    if (st.p.y > apex) apex = st.p.y;
    if (st.p.y < floor && st.v.y < 0){
      // land between the two steps, so carry changes smoothly with speed
      const k = (y0 - floor) / (y0 - st.p.y || 1);
      return { carry: d0 + (Math.hypot(st.p.x, st.p.z) - d0) * k, apex, time: t - dt * (1 - k) };
    }
  }
  return { carry: Math.hypot(st.p.x, st.p.z), apex, time: t };
}

/* Find x in [lo, hi] where a rising f(x) reaches `target`. Regula falsi
   (Illinois) keeps a bracket like bisection but needs a fraction of the
   evaluations; a bisection step is forced whenever the bracket stops shrinking. */
export function solveRising(f, target, lo, hi, xTol, fTol = 1e-5, maxIt = 60){
  let flo = f(lo) - target, fhi = f(hi) - target;
  if (flo >= 0 || fhi <= 0){
    // not bracketed (or f folds over): plain bisection, as the callers always did
    for (let i = 0; i < maxIt && hi - lo > xTol; i++){
      const mid = (lo + hi) / 2;
      if (f(mid) < target) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }
  let side = 0, width = hi - lo;
  for (let i = 0; i < maxIt && hi - lo > xTol; i++){
    let x = hi - fhi * (hi - lo) / (fhi - flo);
    if (!(x > lo && x < hi) || (i % 3 === 2 && hi - lo > width * 0.5)) x = (lo + hi) / 2;
    if (i % 3 === 2) width = hi - lo;
    const fx = f(x) - target;
    if (Math.abs(fx) < fTol) return x;
    if (fx < 0){ lo = x; flo = fx; if (side === -1) fhi /= 2; side = -1; }
    else { hi = x; fhi = fx; if (side === 1) flo /= 2; side = 1; }
  }
  return (lo + hi) / 2;
}

/* Launch speed that carries `carry` yards (calm, flat) for this launch/spin. */
export function speedFor(carry, launchDeg, spin){
  if (carry <= 0.2) return 0.5;
  return solveRising(v => flatCarry(v, launchDeg, spin).carry, carry, 1, 140, 139 / (1 << 28), 1e-6);
}

/* Simulate a shot to completion.
   opts: wind {x,z}, trees (bool), airOnly (stop at first landing), rng */
export function simulate(hole, st, opts = {}){
  const wind = opts.wind || { x: 0, z: 0 };
  const rng = opts.rng || Math.random;
  const pin = hole.pin;
  const samples = [];                // [x,y,z, x,y,z, ...] every SAMPLE seconds, then the exact end
  const events = [];
  const start = { ...st.p }, flew = st.mode === 'air';
  let t = 0, step = 0, apex = st.p.y;
  let carryPt = null, result = 'rest', entry = null;
  const treeT = new Map();           // when each tree was last heard from
  let cupCooldown = false, cupT = 0;
  let lastSurf = hole.surfaceAt(st.p.x, st.p.z);
  let gh = hole.heightAt(st.p.x, st.p.z), highFor = 0, vyG = null;
  const maxSteps = Math.round((opts.maxT || 32) / DT);
  if (st.mode === 'roll') st.p.y = gh + BALL_R;
  const rec = () => { samples.push(st.p.x, st.p.y, st.p.z); };
  const holed = dunk => {
    events.push({ type: 'holed', t, x: pin.x, y: pin.y, z: pin.z, dunk: !!dunk });
    result = 'holed'; st.mode = 'cup'; cupT = 0;
  };
  rec();

  while (step < maxSteps){
    step++; t = step * DT;
    if (st.mode === 'air'){
      const ox = st.p.x, oy = st.p.y, oz = st.p.z;
      const wk = wind.x || wind.z ? windAt(oy - gh) : 0;
      stepAir(st, wind.x * wk, wind.z * wk, DT);
      if (st.p.y > apex) apex = st.p.y;
      if (opts.trees) hitTrees(hole, st, t, rng, treeT, events);
      // far above the ground there is no need to ask for its height every step
      if (highFor > 0) highFor--;
      else { gh = hole.heightAt(st.p.x, st.p.z); if (st.p.y - gh > 6) highFor = 7; }

      // the flagstick
      const ex = st.p.x - pin.x, ez = st.p.z - pin.z;
      if (ex * ex + ez * ez < 0.5 && st.p.y < pin.y + POLE_H && !opts.airOnly && hitPole(st, ox, oz, pin))
        events.push({ type: 'pin', t, x: st.p.x, y: st.p.y, z: st.p.z, speed: Math.hypot(st.v.x, st.v.z) });

      // contact is judged against the slope, not just "falling": a low ball still rising
      // into a steeper bank hits it instead of flying on underground
      let into = st.p.y <= gh + BALL_R, g = null;
      if (into){
        st.p.y = gh + BALL_R;
        g = gradAt(hole, st.p.x, st.p.z);
        into = st.v.y - g.x * st.v.x - g.z * st.v.z < 0;   // velocity against the surface normal
      }
      if (into){
        const surf = hole.surfaceAt(st.p.x, st.p.z, gh);
        if (!carryPt && flew){ carryPt = { x: st.p.x, y: st.p.y, z: st.p.z, t }; }
        if (opts.airOnly) break;
        if (surf === 'water'){
          entry = { x: st.p.x, y: st.p.y, z: st.p.z };
          events.push({ type: 'splash', t, ...entry });
          result = 'water'; break;
        }
        // straight into the cup
        const dPin = Math.hypot(st.p.x - pin.x, st.p.z - pin.z);
        if (surf === 'green' && dPin < CUP_R && Math.hypot(st.v.x, st.v.z) < 12){
          st.v.x *= 0.12; st.v.z *= 0.12; st.v.y = Math.max(-3, st.v.y * 0.3);
          holed(true);
        } else {
          const hit = -(st.v.y - g.x * st.v.x - g.z * st.v.z);
          bounce(st, g, SURF[surf] || SURF.rough);
          if (hit > 0.7 || st.mode === 'air')
            events.push({ type: 'bounce', t, x: st.p.x, y: st.p.y, z: st.p.z, surf,
                          speed: Math.hypot(st.v.x, st.v.y, st.v.z), hit });
          lastSurf = surf; vyG = null; highFor = 0;
        }
      }
    } else if (st.mode === 'roll'){
      // ---------- on the ground ----------
      const g = gradAt(hole, st.p.x, st.p.z);
      const surf = hole.surfaceAt(st.p.x, st.p.z);
      if (surf === 'water'){
        entry = { x: st.p.x, y: st.p.y, z: st.p.z };
        events.push({ type: 'splash', t, ...entry });
        result = 'water'; break;
      }
      if (surf !== lastSurf){ events.push({ type: 'surface', t, surf }); lastSurf = surf; }
      const S = SURF[surf] || SURF.rough;
      let vx = st.v.x, vz = st.v.z;

      if (st.slip){
        // skidding: friction works on the contact point until its speed is gone, and the
        // spin left after landing pulls the ball back or drives it on while it does
        let ux = vx + BALL_R * st.wz, uz = vz - BALL_R * st.wx;
        const u = Math.hypot(ux, uz), f = S.mu * 0.75 * G * DT;
        if (u <= 3.5 * f){ st.slip = false; }
        else {
          const ax = -ux / u * f, az = -uz / u * f;
          vx += ax - G * g.x * DT; vz += az - G * g.z * DT;
          st.wx -= 2.5 / BALL_R * az; st.wz += 2.5 / BALL_R * ax;
        }
      }
      if (!st.slip){ vx -= ROLL_K * G * g.x * DT; vz -= ROLL_K * G * g.z * DT; }
      let sp = Math.hypot(vx, vz);
      const drop = S.roll * G * DT;
      if (sp <= drop && !st.slip){
        // friction wins: the ball stops unless the slope is steeper than it can hold
        if (ROLL_K * Math.hypot(g.x, g.z) <= S.roll){ st.v.x = 0; st.v.z = 0; break; }
        vx = 0; vz = 0;
      } else if (sp > drop){
        vx -= vx / sp * drop; vz -= vz / sp * drop;
      }
      const ox = st.p.x, oz = st.p.z;
      st.p.x += vx * DT; st.p.z += vz * DT;
      st.v.x = vx; st.v.z = vz; st.v.y = 0;
      gh = hole.heightAt(st.p.x, st.p.z);
      sp = Math.hypot(vx, vz);
      // the ground falling away faster than the ball can: it is in the air again
      const vy = (gh + BALL_R - st.p.y) / DT;
      if (vyG !== null && sp > 2.5 && vy < vyG - G * DT * 1.5){
        st.p.y += (vyG - G * DT) * DT; st.v.y = vyG - G * DT;
        if (st.p.y > gh + BALL_R){
          st.mode = 'air'; highFor = 0;
          if (!st.slip) setSpin(st, vz / BALL_R, 0, -vx / BALL_R);
          else setSpin(st, st.wx, 0, st.wz);
        } else { st.p.y = gh + BALL_R; st.v.y = 0; }
      } else st.p.y = gh + BALL_R;
      vyG = vy;

      // the cup: closest approach of this step's segment to the pin
      if (st.mode === 'roll' && (surf === 'green' || surf === 'fringe')){
        const sx = st.p.x - ox, sz = st.p.z - oz;
        const L2 = sx * sx + sz * sz || 1e-9;
        let k = ((pin.x - ox) * sx + (pin.z - oz) * sz) / L2;
        k = k < 0 ? 0 : k > 1 ? 1 : k;
        const d = Math.hypot(ox + sx * k - pin.x, oz + sz * k - pin.z);
        if (d < CUP_R){
          if (!cupCooldown){
            // how far off centre the ball's line of travel passes
            const ux = sx / Math.sqrt(L2), uz = sz / Math.sqrt(L2);
            const off = ux * (pin.z - oz) - uz * (pin.x - ox), b = Math.abs(off);
            const f = Math.min(1, b / CUP_R);
            // it drops if it is over the hole long enough to fall its own radius; a ball
            // that meets the flagstick loses most of its pace and can drop from faster
            const chord = 2 * Math.sqrt(Math.max(0, CUP_R * CUP_R - b * b));
            const pole = b < BALL_R + POLE_R;
            const vmax = (chord / DROP_T + 0.05) * (pole ? 1.55 : 1);
            if (sp < vmax){
              if (pole && sp > 1.2) events.push({ type: 'pin', t, x: st.p.x, y: st.p.y, z: st.p.z, speed: sp });
              const keep = Math.min(1, 0.9 / (sp + 0.01));
              st.v.x *= keep; st.v.z *= keep; st.v.y = 0;
              holed(false);
            } else {
              const side = off > 0 ? -1 : 1;
              if (pole){
                // square into the stick, too firm to drop: it kicks off to one side
                const ang = side * (0.5 + 1.4 * rng()), c = Math.cos(ang), s = Math.sin(ang);
                const nx = st.v.x * c - st.v.z * s, nz = st.v.x * s + st.v.z * c;
                st.v.x = nx * 0.35; st.v.z = nz * 0.35;
                events.push({ type: 'pin', t, x: st.p.x, y: st.p.y, z: st.p.z, speed: sp });
              } else if (sp < 4.5){
                // too firm: it catches the lip and kicks off line
                const ang = side * (0.08 + 0.55 * f) * Math.min(1, 2.2 / sp);
                const c = Math.cos(ang), s = Math.sin(ang);
                const nx = st.v.x * c - st.v.z * s, nz = st.v.x * s + st.v.z * c;
                const keep = 0.62 + 0.3 * f;
                st.v.x = nx * keep; st.v.z = nz * keep;
                events.push({ type: 'lip', t, x: st.p.x, y: st.p.y, z: st.p.z });
              }
              cupCooldown = true;
            }
          }
        } else if (d > CUP_R * 2.5) cupCooldown = false;
      }
    } else {
      // ---------- dropping into the cup ----------
      cupT += DT;
      st.v.y -= G * DT;
      st.p.x += st.v.x * DT; st.p.y += st.v.y * DT; st.p.z += st.v.z * DT;
      const dx = st.p.x - pin.x, dz = st.p.z - pin.z, d = Math.hypot(dx, dz) || 1e-6;
      // the wall closes in as the ball sinks below the rim
      const wall = CUP_R - BALL_R * Math.max(0, Math.min(1, (pin.y + BALL_R - st.p.y) / BALL_R));
      if (d > wall){
        const nx = dx / d, nz = dz / d, vn = st.v.x * nx + st.v.z * nz;
        st.p.x = pin.x + nx * wall; st.p.z = pin.z + nz * wall;
        if (vn > 0){
          st.v.x -= 1.45 * vn * nx; st.v.z -= 1.45 * vn * nz;
          if (vn > 0.35) events.push({ type: 'rattle', t });
        }
      }
      const floor = pin.y - CUP_DEPTH + BALL_R;
      if (st.p.y < floor){
        st.p.y = floor;
        if (st.v.y < -0.45) events.push({ type: 'rattle', t });
        st.v.y = st.v.y < -0.45 ? st.v.y * -0.32 : 0;
        st.v.x *= 0.7; st.v.z *= 0.7;
        if (st.v.y === 0 && Math.hypot(st.v.x, st.v.z) < 0.05) break;
      }
      if (cupT > 0.8) break;
    }
    if (step % STEPS === 0) rec();
  }
  // the exact end of the shot goes on last; the final interval is as long as it needs to be
  const endDt = Math.max(1e-4, t - (samples.length / 3 - 1) * SAMPLE);
  rec();
  if (result === 'rest'){
    const surf = hole.surfaceAt(st.p.x, st.p.z);
    if (surf === 'ob') result = 'ob';
  }
  const rest = { x: st.p.x, y: st.p.y, z: st.p.z };
  const carry = carryPt ? Math.hypot(carryPt.x - start.x, carryPt.z - start.z) : 0;
  const total = Math.hypot(rest.x - start.x, rest.z - start.z);
  return { samples: new Float32Array(samples), sampleDt: SAMPLE, endDt, events, rest, result,
           carryPt, carry, total, apex: apex - start.y, entry, duration: t };
}

function setSpin(st, x, y, z){
  const w = Math.hypot(x, y, z);
  st.spin = w / RPM;
  if (w > 1e-6){ st.axis.x = x / w; st.axis.y = y / w; st.axis.z = z / w; }
}

/* How lively tour turf is at normal impact speed v (m/s): firm for soft
   landings, dead for hard ones (A. R. Penner, "The run of a golf ball"). */
const turfE = v => (v < 20 ? 0.51 - 0.0375 * v + 0.000903 * v * v : 0.12) * settle(v);
/* Grass swallows the last little hops: below about 1.5 m/s the blades cushion the ball. */
const settle = v => { const k = Math.max(0, Math.min(1, (v - 0.35) / 1.25)); return k * k * (3 - 2 * k); };
const FULL_DIG = 12;                        // m/s straight down that makes a full pitch mark

/* Landing: an impact with friction. The ground gives under a hard landing,
   which tips the bounce back toward where the ball came from (also Penner; a
   ball that only skims in barely marks the turf, so it is not kicked upward);
   friction then works on the contact point, up to what the surface can grip,
   taking pace and spin together. */
function bounce(st, g, S){
  const L = Math.hypot(g.x, 1, g.z);
  const nx = -g.x / L, ny = 1 / L, nz = -g.z / L;               // the real surface
  const v = st.v, vn0 = v.x * nx + v.y * ny + v.z * nz;          // negative: incoming
  let tx = v.x - vn0 * nx, ty = v.y - vn0 * ny, tz = v.z - vn0 * nz;
  const vt0 = Math.hypot(tx, ty, tz);
  const speed = Math.hypot(v.x, v.y, v.z);
  // the effective surface, tilted by the pitch mark the ball digs
  const phi = Math.atan2(vt0, -vn0) * 180 / Math.PI;
  const tilt = Math.min(0.5, 15.4 * (speed * YD_M / 18.6) * (phi / 44.4) * S.dig * Math.min(1, 0.2 + 0.8 * -vn0 * YD_M / FULL_DIG) * Math.PI / 180, phi * 0.6 * Math.PI / 180);
  let ex = nx, ey = ny, ez = nz;
  if (vt0 > 1e-3){
    const c = Math.cos(tilt), s = Math.sin(tilt) / vt0;
    ex = nx * c - tx * s; ey = ny * c - ty * s; ez = nz * c - tz * s;
  }
  const vn = v.x * ex + v.y * ey + v.z * ez;
  tx = v.x - vn * ex; ty = v.y - vn * ey; tz = v.z - vn * ez;
  const w = st.spin * RPM;
  let wx = st.axis.x * w, wy = st.axis.y * w, wz = st.axis.z * w;
  const e = turfE(-vn * YD_M) * S.e;
  // velocity of the contact point: v_t + w x (-R n)
  const ux = tx - BALL_R * (wy * ez - wz * ey), uy = ty - BALL_R * (wz * ex - wx * ez), uz = tz - BALL_R * (wx * ey - wy * ex);
  const u = Math.hypot(ux, uy, uz);
  let jx = 0, jy = 0, jz = 0;
  if (u > 1e-4){
    const j = Math.min(u * 2 / 7, S.mu * (1 + e) * -vn) / u;      // enough to stop the slip, or all the grip there is
    jx = -ux * j; jy = -uy * j; jz = -uz * j;
  }
  // and the grass itself drags on the ball as it ploughs through
  const keep = 1 - S.drag * Math.min(1, -vn * YD_M / 2.5);
  v.x = (tx + jx) * keep - e * vn * ex; v.y = (ty + jy) * keep - e * vn * ey; v.z = (tz + jz) * keep - e * vn * ez;
  // the same impulse turns the ball: dw = -(5 / 2R) n x j
  const k = -2.5 / BALL_R;
  wx += k * (ey * jz - ez * jy); wy = (wy + k * (ez * jx - ex * jz)) * 0.6; wz += k * (ex * jy - ey * jx);
  const out = v.x * nx + v.y * ny + v.z * nz;
  if (out < 0.6){
    // not enough left to hop: it stays down and skids or rolls
    v.x -= out * nx; v.z -= out * nz; v.y = 0;
    st.mode = 'roll'; st.slip = true; st.wx = wx; st.wz = wz;
    st.spin = 0;
  } else setSpin(st, wx, wy, wz);
}

/* The flagstick: a thin post. True if this step ran into it. */
function hitPole(st, ox, oz, pin){
  const sx = st.p.x - ox, sz = st.p.z - oz, L2 = sx * sx + sz * sz;
  if (L2 < 1e-10) return false;
  let k = ((pin.x - ox) * sx + (pin.z - oz) * sz) / L2;
  if (k < 0 || k > 1) return false;
  let nx = ox + sx * k - pin.x, nz = oz + sz * k - pin.z;
  const d = Math.hypot(nx, nz), R = BALL_R + POLE_R;
  if (d > R) return false;
  // where on the stick it struck: walk back along the path to first contact
  const back = Math.sqrt(Math.max(0, R * R - d * d)) / Math.sqrt(L2);
  nx = ox + sx * (k - back) - pin.x; nz = oz + sz * (k - back) - pin.z;
  const nL = Math.hypot(nx, nz) || 1; nx /= nL; nz /= nL;
  const vn = st.v.x * nx + st.v.z * nz;
  if (vn >= 0) return false;
  // the stick flexes and soaks up most of it
  st.v.x -= 1.35 * vn * nx; st.v.z -= 1.35 * vn * nz;
  st.v.x *= 0.75; st.v.z *= 0.75; st.v.y *= 0.8; st.spin *= 0.4;
  st.p.x = pin.x + nx * R * 1.02; st.p.z = pin.z + nz * R * 1.02;
  return true;
}

/* Trees and rocks. Trunks and boulders are solid; a crown is mostly air, so a
   ball going through it brushes leaves all the way and may catch a branch. */
function hitTrees(hole, st, t, rng, heard, events){
  const p = st.p, v = st.v;
  for (let i = 0; i < hole.trees.length; i++){
    const tr = hole.trees[i];
    const dx = p.x - tr.x, dz = p.z - tr.z;
    const rad = tr.kind === 'cactus' ? 0.55 : tr.r;
    if (dx * dx + dz * dz > (rad + 0.5) * (rad + 0.5)) continue;
    const yy = p.y - tr.y, d = Math.hypot(dx, dz) || 1e-4;
    const say = kind => {
      if (t - (heard.get(i) ?? -9) < 0.18) return;
      heard.set(i, t);
      events.push({ type: 'tree', t, x: p.x, y: p.y, z: p.z, kind, tree: tr.kind });
    };
    if (tr.kind === 'rock' || tr.kind === 'lantern'){
      // a boulder is an ellipsoid as drawn: 0.66 as tall as it is wide
      const ry = tr.kind === 'rock' ? tr.r * 0.66 : 1.2, ex = dx / tr.r, ey = (yy - tr.r * 0.12) / ry, ez = dz / tr.r;
      const q = ex * ex + ey * ey + ez * ez;
      if (q >= 1) continue;
      let nx = ex / tr.r, ny = ey / ry, nz = ez / tr.r;
      const nL = Math.hypot(nx, ny, nz) || 1; nx /= nL; ny /= nL; nz /= nL;
      const vn = v.x * nx + v.y * ny + v.z * nz;
      if (vn < 0){
        v.x = (v.x - 1.55 * vn * nx) * 0.85; v.y = (v.y - 1.55 * vn * ny) * 0.85; v.z = (v.z - 1.55 * vn * nz) * 0.85;
        st.spin *= 0.5;
        say('stone');
      }
      continue;
    }
    const trunkR = tr.kind === 'cactus' ? 0.32 : tr.kind === 'gorse' || tr.kind === 'vine' ? 0 : 0.26;
    if (trunkR && yy < tr.trunk * (tr.kind === 'cactus' ? 1 : 1.15) && d < trunkR + BALL_R){
      const nx = dx / d, nz = dz / d, vn = v.x * nx + v.z * nz;
      if (vn < 0){
        v.x = (v.x - 1.42 * vn * nx) * 0.8; v.z = (v.z - 1.42 * vn * nz) * 0.8; v.y *= 0.8;
        st.spin *= 0.4;
        say('trunk');
      }
      continue;
    }
    if (tr.kind === 'cactus') continue;
    // the crown
    let inside, dense;
    if (tr.kind === 'gorse' || tr.kind === 'vine'){ inside = yy < tr.r * 0.8 && d < tr.r; dense = 1.6; }
    else {
      const cy = tr.h, ry = tr.kind === 'pine' || tr.kind === 'spruce' ? tr.r * 1.6 : tr.kind === 'cypress' ? tr.r * 2.8 :
                 tr.kind === 'palm' || tr.kind === 'fern' ? tr.r * 0.5 : tr.kind === 'jpine' ? tr.r * 0.6 : tr.r * 0.9;
      const ex = dx / tr.r, ey = (yy - cy) / ry, ez = dz / tr.r;
      inside = ex * ex + ey * ey + ez * ez < 1;
      dense = tr.kind === 'palm' || tr.kind === 'fern' ? 0.16 : tr.kind === 'cypress' ? 0.5 : 0.26;
    }
    if (!inside) continue;
    const sp = Math.hypot(v.x, v.y, v.z), travel = sp * DT;
    const brush = Math.exp(-dense * 0.22 * travel);
    v.x *= brush; v.y *= brush; v.z *= brush;
    if (rng() < 1 - Math.exp(-dense * travel)){
      // a branch: it keeps part of its pace and goes somewhere else
      const keep = 0.2 + rng() * 0.4, a = rng() * Math.PI * 2, kick = sp * keep * 0.45;
      v.x = v.x * keep + Math.cos(a) * kick; v.z = v.z * keep + Math.sin(a) * kick;
      v.y = v.y * keep - rng() * kick * 0.6;
      st.spin *= 0.25;
      say('branch');
    }
  }
}

/* Where the ball is at time t (seconds). */
export function samplePath(shot, t, out){
  const s = shot.samples, n = s.length / 3, last = n - 2;       // the final interval has its own length
  let i, k;
  if (n < 2){ i = 0; k = 0; }
  else {
    const f = Math.max(0, t) / shot.sampleDt;
    if (f >= last){ i = last; k = Math.min(1, (t - last * shot.sampleDt) / (shot.endDt || shot.sampleDt)); }
    else { i = Math.floor(f); k = f - i; }
  }
  const a = i * 3, b = Math.min(n - 1, i + 1) * 3;
  out.x = s[a] + (s[b] - s[a]) * k;
  out.y = s[a + 1] + (s[b + 1] - s[a + 1]) * k;
  out.z = s[a + 2] + (s[b + 2] - s[a + 2]) * k;
  return out;
}
export const pathDuration = shot => Math.max(0, shot.samples.length / 3 - 2) * shot.sampleDt + (shot.endDt || shot.sampleDt);
