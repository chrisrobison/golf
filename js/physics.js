// physics.js — golf ball flight, bounce and roll.
// Frame: x = east, y = north, z = up (metres, seconds, radians).
//
// Flight:  gravity + quadratic drag + Magnus lift (Cl, Cd as functions of spin ratio S = Rω/v),
//          spin decay, wind with a logarithmic boundary-layer profile.
// Impact:  rigid-sphere impulse with Coulomb friction against a turf normal that is tilted toward
//          the incoming ball (crater wall) — this is what lets high-spin wedges check and spin back.
// Ground:  sliding (kinetic friction couples spin and velocity) → rolling (5/7 g slope term,
//          stimpmeter-calibrated rolling resistance, grass drag), cup capture by entry speed.

import { clamp, DEG, mulberry32 } from './math.js';
import { SURF } from './course.js';

export const BALL_R = 0.021335;
export const BALL_M = 0.04593;
export const CUP_R = 0.054;
const AREA = Math.PI * BALL_R * BALL_R;
const RHO = 1.225;
const G = 9.81;
const KAERO = (0.5 * RHO * AREA) / BALL_M;
const I_M = 0.4 * BALL_R * BALL_R; // moment of inertia / mass (solid-sphere approximation)
export const RPM = (2 * Math.PI) / 60;

// Aerodynamic model, calibrated against TrackMan PGA Tour averages (see tools/calibrate.mjs).
export const AERO = { cd0: 0.2, cd1: 0.1, cdV: 0.14, clA: 0.5, clB: 0.5, spinTau: 22 };
// drag rises at lower Reynolds number (slower ball) and with spin
export const cdOf = (S, v) => AERO.cd0 + AERO.cd1 * S + AERO.cdV * clamp((60 - v) / 30, -0.6, 1.5);
export const clOf = (S) => AERO.clA * Math.pow(S, AERO.clB);

// Reference launch (deg) and spin (rpm) are TrackMan tour averages; ball speed (m/s) is trimmed so the
// model reproduces tour carry distances exactly (tools/calibrate.mjs). The game scales speed by skill.
export const CLUBS = [
  { id: 'DR', name: 'Driver', speed: 76.47, launch: 10.9, spin: 2686, wood: true },
  { id: '3W', name: '3 Wood', speed: 70.57, launch: 9.2, spin: 3655, wood: true },
  { id: '5W', name: '5 Wood', speed: 67.61, launch: 9.4, spin: 4350, wood: true },
  { id: '4H', name: '4 Hybrid', speed: 66.43, launch: 10.2, spin: 4437 },
  { id: '4I', name: '4 Iron', speed: 61.74, launch: 11.0, spin: 4836 },
  { id: '5I', name: '5 Iron', speed: 59.41, launch: 12.1, spin: 5361 },
  { id: '6I', name: '6 Iron', speed: 56.54, launch: 14.1, spin: 6231 },
  { id: '7I', name: '7 Iron', speed: 53.89, launch: 16.3, spin: 7097 },
  { id: '8I', name: '8 Iron', speed: 51.13, launch: 18.1, spin: 7998 },
  { id: '9I', name: '9 Iron', speed: 48.41, launch: 20.4, spin: 8647 },
  { id: 'PW', name: 'Pitching Wedge', speed: 45.99, launch: 24.2, spin: 9304, wedge: true },
  { id: 'GW', name: 'Gap Wedge', speed: 41.6, launch: 27.5, spin: 9700, wedge: true },
  { id: 'SW', name: 'Sand Wedge', speed: 37.5, launch: 31.0, spin: 10100, wedge: true },
  { id: 'LW', name: 'Lob Wedge', speed: 32.5, launch: 35.0, spin: 10400, wedge: true },
  { id: 'PT', name: 'Putter', putter: true },
];

// Surface response. Values given as [soft, firm] are blended by course/hole firmness (0..1).
// e0/vref: restitution falls off with impact speed; mub: friction during impact; muk: sliding friction;
// mur: rolling resistance (fraction of g; greens derive it from the stimpmeter); lin: grass drag (1/s);
// tilt: crater-wall tilt of the effective normal (deg per m/s of impact); plug: tangential speed lost
// to the turf on a steep impact.
export const GROUND = {
  green:   { e0: [0.32, 0.46], vref: 8, mub: 0.55, muk: 0.35, mur: null, lin: 0, tilt: [1.3, 0.8], plug: [0.62, 0.42] },
  fringe:  { e0: 0.36, vref: 7, mub: 0.55, muk: 0.4, mur: 0.1, lin: 0.25, tilt: 1.1, plug: 0.45 },
  fairway: { e0: [0.32, 0.5], vref: 7, mub: 0.5, muk: 0.4, mur: 0.085, lin: [0.9, 0.4], tilt: [1.0, 0.5], plug: [0.4, 0.15] },
  firstcut:{ e0: 0.3, vref: 6, mub: 0.55, muk: 0.45, mur: 0.16, lin: 1.2, tilt: 1.1, plug: 0.45 },
  rough:   { e0: 0.2, vref: 5, mub: 0.62, muk: 0.55, mur: 0.28, lin: 2.6, tilt: 1.2, plug: 0.6 },
  sand:    { e0: 0.05, vref: 4, mub: 0.85, muk: 0.85, mur: 0.95, lin: 4.0, tilt: 1.6, plug: 0.92 },
};
const SURF_KEY = {
  [SURF.GREEN]: 'green', [SURF.FRINGE]: 'fringe', [SURF.FAIRWAY]: 'fairway', [SURF.TEE]: 'fairway',
  [SURF.FIRST_CUT]: 'firstcut', [SURF.SAND]: 'sand', [SURF.ROUGH]: 'rough', [SURF.OB]: 'rough',
};
export function surfaceParams(surf, env) {
  const f = env.firmness ?? 0.5;
  const g = GROUND[SURF_KEY[surf] || 'rough'];
  const o = {};
  for (const k in g) {
    const v = g[k];
    o[k] = Array.isArray(v) ? v[0] + (v[1] - v[0]) * f : v;
  }
  if (o.mur === null) o.mur = 0.56 / (env.greenSpeed || 10.5); // stimp (ft) → rolling resistance
  return o;
}

// ------------------------------------------------------------------ small vector helpers (scalars for speed)
function crossArr(ax, ay, az, bx, by, bz) {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

// wind speed multiplier at height above ground h (10 m reference, rough-turf z0)
function windProfile(h) {
  const z0 = 0.03;
  return clamp(Math.log(Math.max(h, 0.05) / z0) / Math.log(10 / z0), 0.15, 1.3);
}

// aerodynamic acceleration
function aeroAccel(vx, vy, vz, wx, wy, wz, windx, windy, out) {
  const rx = vx - windx, ry = vy - windy, rz = vz;
  const sp = Math.hypot(rx, ry, rz);
  if (sp < 1e-6) { out[0] = 0; out[1] = 0; out[2] = -G; return; }
  const wmag = Math.hypot(wx, wy, wz);
  const S = (BALL_R * wmag) / sp;
  const cd = cdOf(S, sp), cl = wmag > 1e-6 ? clOf(S) : 0;
  let ax = -KAERO * cd * sp * rx, ay = -KAERO * cd * sp * ry, az = -KAERO * cd * sp * rz - G;
  if (cl > 0) {
    // lift direction = ω̂ × v̂_rel
    let lx = wy * rz - wz * ry, ly = wz * rx - wx * rz, lz = wx * ry - wy * rx;
    const ll = Math.hypot(lx, ly, lz);
    if (ll > 1e-9) {
      const k = (KAERO * cl * sp * sp) / ll;
      ax += lx * k; ay += ly * k; az += lz * k;
    }
  }
  out[0] = ax; out[1] = ay; out[2] = az;
}

// ------------------------------------------------------------------ launch conditions
// club: entry of CLUBS; power 0..1.1; accuracy -1..1 (0 = perfect); shape {draw:-1..1, height:-1..1}; lie: surface name
export function launchFromSwing({ club, power, accuracy = 0, shape = { draw: 0, height: 0 }, lie = SURF.FAIRWAY, aim, skill = 0.93, rng = Math.random }) {
  if (club.putter) {
    // putter: power maps to initial roll speed; accuracy pushes/pulls the start line
    return { putt: true, speed: power, bearing: aim + accuracy * 1.2 * DEG, elev: 0, spin: 0, tilt: 0 };
  }
  let speed = club.speed * skill * power;
  let launch = club.launch;
  let spin = club.spin * (0.55 + 0.45 * power); // partial swings spin less
  // contact quality
  const miss = Math.abs(accuracy);
  speed *= 1 - 0.1 * miss * miss - 0.03 * miss;
  // intentional shape: draw (<0) / fade (>0) is set up with an open/closed face; height adjusts loft
  launch += shape.height * (club.wedge ? 6 : 3.5);
  spin *= 1 + shape.height * 0.18;
  if (shape.height < 0) speed *= 1 + shape.height * 0.03;
  // lie
  let lieSpeed = 1, lieSpin = 1, lieLaunch = 0, jitter = 0;
  switch (lie) {
    case SURF.FIRST_CUT: lieSpeed = 0.97; lieSpin = 0.85; jitter = 0.02; break;
    case SURF.ROUGH: lieSpeed = 0.86; lieSpin = 0.55; lieLaunch = 1.5; jitter = 0.06; break;
    case SURF.SAND:
      lieSpeed = club.wedge ? 0.78 : club.wood ? 0.55 : 0.68;
      lieSpin = 0.5; lieLaunch = club.wedge ? 3 : 0; jitter = 0.05; break;
    case SURF.FRINGE: lieSpeed = 0.99; lieSpin = 0.95; break;
    default:
      if (club.id === 'DR' && lie !== SURF.TEE) { lieSpeed = 0.94; lieLaunch = -2; }
  }
  speed *= lieSpeed * (1 + (rng() - 0.5) * 2 * jitter);
  spin *= lieSpin;
  launch += lieLaunch;
  // face/path error: start direction and curve. Positive = right for a right-handed golfer.
  const faceErr = accuracy * 4.5 + shape.draw * 1.5;
  const tilt = (accuracy * 22 - shape.draw * 14) * DEG * (club.wood ? 1.25 : 1);
  return { putt: false, speed, elev: launch * DEG, bearing: aim + faceErr * DEG * (shape.draw ? -0.6 : 1), spin: spin * RPM, tilt };
}

// ------------------------------------------------------------------ simulation
// env: hole-like object: height(x,y), normal(x,y), surface(x,y,z), isOB(x,y), inWaterMask(x,y),
//      treesNear(x,y) (optional), pin {x,y}, greenSpeed, firmness
export function simulate(env, start, launch, opts = {}) {
  const rng = opts.rng || mulberry32(opts.seed ?? ((Math.random() * 2 ** 31) | 0));
  const wind = opts.wind || { x: 0, y: 0 };
  const carryOnly = !!opts.carryOnly;
  const maxTime = opts.maxTime ?? 40;
  const R = BALL_R;

  let cap = 4096, n = 0;
  let frames = new Float32Array(cap * 4);
  const rec = (t, x, y, z) => {
    if (n >= cap) {
      cap *= 2;
      const f = new Float32Array(cap * 4);
      f.set(frames);
      frames = f;
    }
    frames[n * 4] = t; frames[n * 4 + 1] = x; frames[n * 4 + 2] = y; frames[n * 4 + 3] = z;
    n++;
  };
  const events = [];
  const ev = (t, type, x, y, z, extra) => events.push(Object.assign({ t, type, x, y, z }, extra || {}));

  let x = start.x, y = start.y, z = start.z;
  const sb = Math.sin(launch.bearing), cb = Math.cos(launch.bearing);
  let vx, vy, vz, wx, wy, wz;
  let mode = 'air';
  if (launch.putt) {
    vx = sb * launch.speed; vy = cb * launch.speed; vz = 0;
    // a putter imparts (nearly) pure forward roll: ω = n × v / R
    wx = -vy / BALL_R; wy = vx / BALL_R; wz = 0;
    mode = 'ground';
    z = env.height(x, y) + R;
  } else {
    const ce = Math.cos(launch.elev), se = Math.sin(launch.elev);
    vx = sb * ce * launch.speed; vy = cb * ce * launch.speed; vz = se * launch.speed;
    // backspin axis = right vector; tilt rotates it about the velocity so lift leans right (+) / left (-)
    const rgt = [cb, -sb, 0];
    const vhat = [sb * ce, cb * ce, se];
    const upPerp = crossArr(rgt[0], rgt[1], rgt[2], vhat[0], vhat[1], vhat[2]);
    const ct = Math.cos(launch.tilt), st = Math.sin(launch.tilt);
    wx = (rgt[0] * ct - upPerp[0] * st) * launch.spin;
    wy = (rgt[1] * ct - upPerp[1] * st) * launch.spin;
    wz = (rgt[2] * ct - upPerp[2] * st) * launch.spin;
  }

  let t = 0;
  let apex = z, carry = null, outcome = null;
  let lastDry = { x, y };
  let overCup = false, lastTreeT = -1, bounces = 0;
  const acc = [0, 0, 0];
  rec(t, x, y, z);

  const dtA = 1 / 120;
  const dtG = 1 / 240;

  const groundH = (px, py) => env.height(px, py);

  function settle() {
    outcome = 'rest';
  }

  function impact() {
    // returns true if the ball keeps flying
    const surf = env.surface(x, y, z - R);
    if (surf === SURF.WATER) { outcome = 'water'; ev(t, 'water', x, y, z); return false; }
    const dp = Math.hypot(x - env.pin.x, y - env.pin.y);
    const sp = Math.hypot(vx, vy, vz);
    if (dp < CUP_R && sp < 9) { outcome = 'holed'; ev(t, 'holed', x, y, z); return false; }
    const P = surfaceParams(surf, env);
    const n = env.normal(x, y);
    let vn = vx * n[0] + vy * n[1] + vz * n[2];
    if (vn >= 0) return true;
    // tangential direction of travel
    let tx = vx - vn * n[0], ty = vy - vn * n[1], tz = vz - vn * n[2];
    const tl = Math.hypot(tx, ty, tz);
    // crater tilt: lean the effective normal back toward the incoming ball
    const vin = -vn;
    const tilt = Math.min(24, P.tilt * vin) * DEG;
    let nx = n[0], ny = n[1], nz = n[2];
    if (tl > 1e-6 && tilt > 0) {
      const c = Math.cos(tilt), s = Math.sin(tilt);
      nx = n[0] * c - (tx / tl) * s; ny = n[1] * c - (ty / tl) * s; nz = n[2] * c - (tz / tl) * s;
    }
    vn = vx * nx + vy * ny + vz * nz;
    if (vn >= 0) vn = -0.01;
    const e = P.e0 / (1 + -vn / P.vref);
    const vtx = vx - vn * nx, vty = vy - vn * ny, vtz = vz - vn * nz;
    // contact point velocity: v_t + ω × (−R n)
    const rc = [-R * nx, -R * ny, -R * nz];
    const wr = crossArr(wx, wy, wz, rc[0], rc[1], rc[2]);
    const ux = vtx + wr[0], uy = vty + wr[1], uz = vtz + wr[2];
    const ul = Math.hypot(ux, uy, uz);
    const Jn = (1 + e) * -vn;
    let jx = 0, jy = 0, jz = 0;
    if (ul > 1e-6) {
      const need = (2 / 7) * ul;
      const J = Math.min(need, P.mub * Jn);
      jx = (-ux / ul) * J; jy = (-uy / ul) * J; jz = (-uz / ul) * J;
    }
    vx = vtx + jx - e * vn * nx;
    vy = vty + jy - e * vn * ny;
    vz = vtz + jz - e * vn * nz;
    const dw = crossArr(rc[0], rc[1], rc[2], jx, jy, jz);
    wx += dw[0] / I_M; wy += dw[1] / I_M; wz += dw[2] / I_M;
    // turf plowing on steep, fast impacts
    let out = vx * n[0] + vy * n[1] + vz * n[2];
    const keep = 1 - P.plug * clamp(vin / 18, 0, 1);
    vx = out * n[0] + (vx - out * n[0]) * keep;
    vy = out * n[1] + (vy - out * n[1]) * keep;
    vz = out * n[2] + (vz - out * n[2]) * keep;
    bounces++;
    ev(t, bounces === 1 ? 'land' : 'bounce', x, y, z, { surface: surf, speed: sp });
    // relative to the true ground normal: does it leave the ground again?
    if (out < 0.9) {
      vx -= out * n[0]; vy -= out * n[1]; vz -= out * n[2];
      return false;
    }
    z = groundH(x, y) + R + 0.002;
    return true;
  }

  // ---------------------------------------------------------------- flight
  function flyStep(dt) {
    const g0 = groundH(x, y);
    const hag = Math.max(0, z - g0);
    const wf = windProfile(hag);
    const wdx = wind.x * wf, wdy = wind.y * wf;
    // RK4 on position/velocity with spin held over the step
    const k1v = [0, 0, 0], k2v = [0, 0, 0], k3v = [0, 0, 0], k4v = [0, 0, 0];
    aeroAccel(vx, vy, vz, wx, wy, wz, wdx, wdy, k1v);
    const v2x = vx + k1v[0] * dt / 2, v2y = vy + k1v[1] * dt / 2, v2z = vz + k1v[2] * dt / 2;
    aeroAccel(v2x, v2y, v2z, wx, wy, wz, wdx, wdy, k2v);
    const v3x = vx + k2v[0] * dt / 2, v3y = vy + k2v[1] * dt / 2, v3z = vz + k2v[2] * dt / 2;
    aeroAccel(v3x, v3y, v3z, wx, wy, wz, wdx, wdy, k3v);
    const v4x = vx + k3v[0] * dt, v4y = vy + k3v[1] * dt, v4z = vz + k3v[2] * dt;
    aeroAccel(v4x, v4y, v4z, wx, wy, wz, wdx, wdy, k4v);
    const px = x, py = y, pz = z, pvx = vx, pvy = vy, pvz = vz;
    x += (dt / 6) * (vx + 2 * v2x + 2 * v3x + v4x);
    y += (dt / 6) * (vy + 2 * v2y + 2 * v3y + v4y);
    z += (dt / 6) * (vz + 2 * v2z + 2 * v3z + v4z);
    vx += (dt / 6) * (k1v[0] + 2 * k2v[0] + 2 * k3v[0] + k4v[0]);
    vy += (dt / 6) * (k1v[1] + 2 * k2v[1] + 2 * k3v[1] + k4v[1]);
    vz += (dt / 6) * (k1v[2] + 2 * k2v[2] + 2 * k3v[2] + k4v[2]);
    const decay = Math.exp(-dt / AERO.spinTau);
    wx *= decay; wy *= decay; wz *= decay;
    t += dt;
    if (z > apex) apex = z;

    // trees
    if (env.treesNear) {
      for (const tr of env.treesNear(x, y)) {
        if (tr.capsules) {
          hitCapsules(tr.capsules, px, py, pz);
          continue;
        }
        const dx = x - tr.x, dy = y - tr.y, d2 = dx * dx + dy * dy;
        if (z < tr.z + tr.trunkH + 0.3 && d2 < (tr.trunkR + R) ** 2) {
          const d = Math.sqrt(d2) || 1e-3, nx = dx / d, ny = dy / d;
          const vn = vx * nx + vy * ny;
          if (vn < 0) {
            vx -= 1.4 * vn * nx; vy -= 1.4 * vn * ny;
            vx *= 0.75; vy *= 0.75; vz *= 0.75;
            x = tr.x + nx * (tr.trunkR + R + 0.01); y = tr.y + ny * (tr.trunkR + R + 0.01);
            if (t - lastTreeT > 0.2) ev(t, 'tree', x, y, z, { part: 'trunk' });
            lastTreeT = t;
          }
          continue;
        }
        const ez = (z - tr.cz) / tr.rz;
        const e = d2 / (tr.rx * tr.rx) + ez * ez;
        if (e < 1) {
          const sp = Math.hypot(vx, vy, vz);
          const pHit = 1 - Math.exp(-0.5 * sp * dt * (1.25 - e));
          if (rng() < pHit) {
            const f = 0.12 + 0.38 * rng();
            let dx2 = vx / sp + (rng() - 0.5) * 1.8, dy2 = vy / sp + (rng() - 0.5) * 1.8, dz2 = vz / sp + (rng() - 0.5) * 1.8 - 0.5;
            const dl = Math.hypot(dx2, dy2, dz2) || 1;
            vx = (dx2 / dl) * sp * f; vy = (dy2 / dl) * sp * f; vz = (dz2 / dl) * sp * f;
            wx *= 0.3; wy *= 0.3; wz *= 0.3;
            if (t - lastTreeT > 0.25) ev(t, 'tree', x, y, z, { part: 'branch' });
            lastTreeT = t;
          } else {
            const k = 1 - 0.9 * dt;
            vx *= k; vy *= k; vz *= k;
          }
        }
      }
    }

    // ground contact (bisect along the step)
    const gh = groundH(x, y);
    if (z < gh + R) {
      let lo = 0, hi = 1;
      for (let i = 0; i < 10; i++) {
        const m = (lo + hi) / 2;
        const mx = px + (x - px) * m, my = py + (y - py) * m, mz = pz + (z - pz) * m;
        if (mz < groundH(mx, my) + R) hi = m; else lo = m;
      }
      x = px + (x - px) * hi; y = py + (y - py) * hi;
      vx = pvx + (vx - pvx) * hi; vy = pvy + (vy - pvy) * hi; vz = pvz + (vz - pvz) * hi;
      z = groundH(x, y) + R;
      t -= dt * (1 - hi);
      if (!carry) carry = { x, y, z: z - R, t };
      if (carryOnly) return 'stop';
      return impact() ? 'air' : outcome ? 'stop' : 'ground';
    }
    return 'air';
  }

  // solid limbs (cactus): swept in quarter steps so a fast ball cannot pass through a thin arm
  function hitCapsules(capsules, px, py, pz) {
    for (let k = 1; k <= 4; k++) {
      const sx = px + ((x - px) * k) / 4, sy = py + ((y - py) * k) / 4, sz = pz + ((z - pz) * k) / 4;
      for (const c of capsules) {
        const ex = c.b[0] - c.a[0], ey = c.b[1] - c.a[1], ez = c.b[2] - c.a[2];
        const u = clamp(((sx - c.a[0]) * ex + (sy - c.a[1]) * ey + (sz - c.a[2]) * ez) / (ex * ex + ey * ey + ez * ez || 1), 0, 1);
        const qx = c.a[0] + ex * u, qy = c.a[1] + ey * u, qz = c.a[2] + ez * u;
        const d = Math.hypot(sx - qx, sy - qy, sz - qz);
        if (d >= c.r + R || d < 1e-6) continue;
        const nx = (sx - qx) / d, ny = (sy - qy) / d, nz = (sz - qz) / d;
        const vn = vx * nx + vy * ny + vz * nz;
        if (vn >= 0) continue;
        vx = (vx - 1.4 * vn * nx) * 0.75; vy = (vy - 1.4 * vn * ny) * 0.75; vz = (vz - 1.4 * vn * nz) * 0.75;
        const out = c.r + R + 0.01;
        x = qx + nx * out; y = qy + ny * out; z = qz + nz * out;
        if (t - lastTreeT > 0.2) ev(t, 'tree', x, y, z, { part: c.part || 'trunk' });
        lastTreeT = t;
        return;
      }
    }
  }

  // a rolling ball bounces off solid boulders
  function rollIntoRocks() {
    for (const o of env.treesNear(x, y)) {
      if (!o.rock) continue;
      const dx = x - o.x, dy = y - o.y, d = Math.hypot(dx, dy);
      const reach = Math.sqrt(Math.max(0, (o.r + R) ** 2 - (z - o.z) ** 2));
      if (d >= reach || d < 1e-6) continue;
      const nx = dx / d, ny = dy / d, vn = vx * nx + vy * ny;
      if (vn >= 0) continue;
      vx = (vx - 1.4 * vn * nx) * 0.7; vy = (vy - 1.4 * vn * ny) * 0.7;
      x = o.x + nx * (reach + 0.002); y = o.y + ny * (reach + 0.002);
      z = groundH(x, y) + R;
      if (t - lastTreeT > 0.2) ev(t, 'tree', x, y, z, { part: 'rock' });
      lastTreeT = t;
    }
  }

  // ---------------------------------------------------------------- ground (slide / roll)
  function groundStep(dt) {
    const surf = env.surface(x, y);
    if (surf === SURF.WATER) { outcome = 'water'; ev(t, 'water', x, y, z); return 'stop'; }
    const P = surfaceParams(surf, env);
    const n = env.normal(x, y);
    // keep velocity in the tangent plane
    const vn = vx * n[0] + vy * n[1] + vz * n[2];
    vx -= vn * n[0]; vy -= vn * n[1]; vz -= vn * n[2];
    // gravity along the slope
    const gtx = G * n[2] * n[0], gty = G * n[2] * n[1], gtz = -G + G * n[2] * n[2];
    const rc0 = -R * n[0], rc1 = -R * n[1], rc2 = -R * n[2];
    const wr = crossArr(wx, wy, wz, rc0, rc1, rc2);
    const ux = vx + wr[0], uy = vy + wr[1], uz = vz + wr[2];
    const ul = Math.hypot(ux, uy, uz);
    const N = G * n[2];
    if (ul > 0.03) {
      const fk = P.muk * N;
      const fx = (-ux / ul) * fk, fy = (-uy / ul) * fk, fz = (-uz / ul) * fk;
      vx += (gtx + fx) * dt; vy += (gty + fy) * dt; vz += (gtz + fz) * dt;
      const tq = crossArr(rc0, rc1, rc2, fx, fy, fz);
      wx += (tq[0] / I_M) * dt; wy += (tq[1] / I_M) * dt; wz += (tq[2] / I_M) * dt;
      const k = 1 - P.lin * dt;
      vx *= k; vy *= k; vz *= k;
    } else {
      let sp = Math.hypot(vx, vy, vz);
      const gslope = Math.hypot(gtx, gty, gtz) * (5 / 7);
      if (sp < 0.025 && gslope < P.mur * N * 1.25) {
        settle();
        return 'stop';
      }
      vx += gtx * (5 / 7) * dt; vy += gty * (5 / 7) * dt; vz += gtz * (5 / 7) * dt;
      sp = Math.hypot(vx, vy, vz);
      if (sp > 1e-6) {
        const dec = (P.mur * N + P.lin * sp) * dt;
        const k = Math.max(0, sp - dec) / sp;
        vx *= k; vy *= k; vz *= k;
      }
      // rolling without slip: ω = n × v / R
      const r = crossArr(n[0], n[1], n[2], vx, vy, vz);
      wx = r[0] / R; wy = r[1] / R; wz = r[2] / R;
    }
    x += vx * dt; y += vy * dt;
    z = groundH(x, y) + R;
    t += dt;
    if (env.hasRocks) rollIntoRocks();

    // cup
    const dx = env.pin.x - x, dy = env.pin.y - y;
    const dc = Math.hypot(dx, dy);
    if (dc < CUP_R) {
      const sp = Math.hypot(vx, vy);
      if (!overCup) {
        overCup = true;
        const b = sp > 1e-6 ? Math.abs(vx * dy - vy * dx) / sp : 0; // impact parameter
        const chord = 2 * Math.sqrt(Math.max(CUP_R * CUP_R - b * b, 0));
        if (sp < chord / 0.066 + 0.05 || sp < 0.25) {
          outcome = 'holed';
          ev(t, 'holed', env.pin.x, env.pin.y, z);
          return 'stop';
        }
        // lip: deflect away from the centre and lose speed
        const side = Math.sign(vx * dy - vy * dx) || 1;
        const ang = side * (1 - b / CUP_R) * 0.9 * (rng() * 0.5 + 0.5);
        const c = Math.cos(ang), s = Math.sin(ang);
        const nvx = (vx * c + vy * s) * 0.72, nvy = (-vx * s + vy * c) * 0.72;
        vx = nvx; vy = nvy;
        ev(t, 'lip', x, y, z);
      }
    } else if (overCup && dc > CUP_R + 0.01) overCup = false;
    return 'ground';
  }

  // ---------------------------------------------------------------- main loop
  let step = 0;
  while (!outcome && t < maxTime) {
    if (mode === 'air') {
      const r = flyStep(dtA);
      if (r === 'stop') { rec(t, x, y, z); break; }
      mode = r;
      rec(t, x, y, z);
    } else {
      const r = groundStep(dtG);
      if (r === 'stop') { rec(t, x, y, z); break; }
      if ((step++ & 1) === 0) rec(t, x, y, z);
    }
    if (!env.inWaterMask || !env.inWaterMask(x, y)) lastDry = { x, y };
    if (Math.abs(x - start.x) + Math.abs(y - start.y) > 2500) { outcome = 'ob'; break; }
  }
  if (!outcome) outcome = 'rest';
  if (carryOnly) return { carry: carry || { x, y, z: z - R, t }, apex, frames, count: n };

  let surface = null;
  if (outcome === 'rest') {
    surface = env.surface(x, y);
    if (surface === SURF.OB) outcome = 'ob';
    else if (surface === SURF.WATER) outcome = 'water';
  }
  if (outcome === 'holed') { x = env.pin.x; y = env.pin.y; }
  return {
    frames, count: n, events, outcome, surface,
    rest: { x, y, z: z - R },
    carry: carry || { x, y, z: z - R, t },
    apex: apex - start.z,
    duration: t,
    lastDry,
  };
}

// Flat practice ground used to build the club distance chart.
export function flatEnv(surface = SURF.FAIRWAY) {
  return {
    height: () => 0,
    normal: () => [0, 0, 1],
    surface: () => surface,
    isOB: () => false,
    inWaterMask: () => false,
    pin: { x: 1e6, y: 1e6 },
    greenSpeed: 10.5,
    firmness: 0.5,
  };
}

// carry & total (metres) for each club at full power on a flat fairway, no wind
export function clubChart(skill = 0.93) {
  const env = flatEnv();
  return CLUBS.map((club) => {
    if (club.putter) return { club, carry: 0, total: 0 };
    const L = launchFromSwing({ club, power: 1, aim: 0, skill, lie: SURF.TEE, rng: () => 0.5 });
    const r = simulate(env, { x: 0, y: 0, z: BALL_R + 0.02 }, L, { seed: 1, maxTime: 30 });
    return { club, carry: r.carry.y, total: r.rest.y, apex: r.apex };
  });
}
