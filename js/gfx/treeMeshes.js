// Vegetation meshes at unit height (y up), one per archetype, level of detail and shape variant.
// Pure JS so Node can check them against the collision shapes in TREE_TYPES.
import { MeshBuilder, icosphere } from './geometry.js';
import { TREE_TYPES } from '../course.js';
import { mulberry32 } from '../math.js';

export const VARIANTS = 2;
export const LODS = 3;
const ICO = [icosphere(1), icosphere(1), icosphere(0)];
const TAU = Math.PI * 2;
const FILL = 1.1; // foliage may reach this far past the collision ellipsoid (normalised radius)

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// pull a foliage point back inside the collision ellipsoid
function fit(p, T) {
  const q = Math.hypot(Math.hypot(p[0], p[2]) / T.rx, (p[1] - T.cz) / T.rz);
  if (q <= FILL) return p;
  const k = FILL / q;
  return [p[0] * k, T.cz + (p[1] - T.cz) * k, p[2] * k];
}

// tapered tube through points; rib > 0 gives shallow vertical ridges (never outside the radius)
function tube(mb, pts, radii, sides, ao0 = 0.6, ao1 = 1, rib = 0) {
  const base = mb.pos.length / 3;
  for (let k = 0; k < pts.length; k++) {
    const d = norm(sub(pts[Math.min(k + 1, pts.length - 1)], pts[Math.max(k - 1, 0)]));
    const u = norm(cross(Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], d)), v = cross(d, u);
    const ao = ao0 + ((ao1 - ao0) * k) / Math.max(1, pts.length - 1);
    for (let i = 0; i <= sides; i++) {
      const a = (i / sides) * TAU, c = Math.cos(a), s = Math.sin(a);
      const n = [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s];
      const rr = radii[k] * (1 - rib * (i % 2));
      mb.vert([pts[k][0] + n[0] * rr, Math.max(0, pts[k][1] + n[1] * rr), pts[k][2] + n[2] * rr], n, 0, ao * (1 - rib * (i % 2) * 2));
    }
  }
  for (let k = 0; k < pts.length - 1; k++)
    for (let i = 0; i < sides; i++) {
      const a = base + k * (sides + 1) + i, b = a + sides + 1;
      mb.tri(a, b, a + 1);
      mb.tri(a + 1, b, b + 1);
    }
}

// a gently bent trunk whose radius at the foot matches the collision cylinder
function trunk(mb, T, top, lod, rnd, bend = 0.7) {
  const n = lod === 0 ? 5 : lod === 1 ? 3 : 2, a = rnd() * TAU;
  const pts = [], radii = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n, o = T.trunkR * bend * Math.sin(t * Math.PI * 0.9);
    pts.push([Math.cos(a) * o, top * t, Math.sin(a) * o]);
    radii.push(T.trunkR * (k === 0 ? 1.3 : 1.05 - 0.5 * t));
  }
  tube(mb, pts, radii, lod === 0 ? 8 : lod === 1 ? 6 : 4, 0.55, 0.85);
}

// ragged leaf tuft: an irregular star lying roughly on the canopy surface
function tuft(mb, T, c, out, size, ao, rnd) {
  const n = norm([out[0] + (rnd() - 0.5) * 1.1, out[1] + (rnd() - 0.5) * 1.1, out[2] + (rnd() - 0.5) * 1.1]);
  const u = norm(cross(Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], n)), v = cross(n, u);
  const shade = norm([out[0], out[1] + 0.25, out[2]]);
  const mid = mb.vert(fit([c[0] + n[0] * size * 0.25, c[1] + n[1] * size * 0.25, c[2] + n[2] * size * 0.25], T), shade, 1, ao);
  const pts = 6, spin = rnd() * TAU, first = mb.pos.length / 3;
  for (let i = 0; i < pts; i++) {
    const a = spin + (i / pts) * TAU, r = size * (i % 2 ? 0.62 : 0.85 + rnd() * 0.4);
    const cs = Math.cos(a) * r, sn = Math.sin(a) * r;
    mb.vert(fit([c[0] + u[0] * cs + v[0] * sn, c[1] + u[1] * cs + v[1] * sn, c[2] + u[2] * cs + v[2] * sn], T), shade, 1, ao * 0.92);
  }
  for (let i = 0; i < pts; i++) mb.tri(mid, first + i, first + ((i + 1) % pts));
}

// canopy from ellipsoidal lobes [x, y, z, rx, ry, rz]: a shaded core plus tufts over the surface
function canopy(mb, T, lobes, lod, rnd, { tufts, size }) {
  const lo = T.cz - T.rz, span = 2 * T.rz;
  const aoAt = (p) => Math.min(1, Math.max(0.42, 0.45 + 0.65 * ((p[1] - lo) / span)));
  const core = [0.76, 0.84, 1.1][lod];
  lobes.forEach((L, k) => {
    const first = mb.pos.length / 3;
    mb.blob([L[0], L[1], L[2]], L[3] * core, L[4] * core, L[5] * core, 1 + k + ((rnd() * 1000) | 0), ICO[lod], [0, T.cz, 0], (p) => aoAt(p) * (lod === 2 ? 1 : 0.8));
    for (let v = first; v < mb.pos.length / 3; v++) {
      const p = fit([mb.pos[v * 3], mb.pos[v * 3 + 1], mb.pos[v * 3 + 2]], T);
      mb.pos[v * 3] = p[0]; mb.pos[v * 3 + 1] = p[1]; mb.pos[v * 3 + 2] = p[2];
    }
    const n = [tufts, Math.ceil(tufts * 0.35), 0][lod], s = size * (lod === 0 ? 1 : 1.55);
    for (let i = 0; i < n; i++) {
      const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * 2.39996 + rnd();
      const d = [Math.cos(a) * r, y, Math.sin(a) * r], reach = 0.8 + rnd() * 0.2;
      const c = [L[0] + d[0] * L[3] * reach, L[1] + d[1] * L[4] * reach, L[2] + d[2] * L[5] * reach];
      tuft(mb, T, c, d, s, aoAt(c), rnd);
    }
  });
}

const limbs = (mb, lobes, from, r, rnd) => {
  for (const L of lobes) {
    const a = [0, from + rnd() * 0.06, 0], m = [L[0] * 0.55, (a[1] + L[1]) / 2 + 0.02, L[2] * 0.55];
    tube(mb, [a, m, [L[0] * 0.9, L[1], L[2] * 0.9]], [r, r * 0.65, r * 0.3], 5, 0.5, 0.7);
  }
};
const ring = (n, rnd, f) => Array.from({ length: n }, (_, k) => f((k / n) * TAU + rnd() * 0.8, k));

const BUILD = {
  oak(mb, T, lod, rnd) {
    trunk(mb, T, 0.55, lod, rnd);
    const outer = ring(5, rnd, (a, k) => { const d = 0.17 + rnd() * 0.04; return [Math.cos(a) * d, 0.52 + (k % 2) * 0.12 + rnd() * 0.04, Math.sin(a) * d, 0.17, 0.16, 0.17]; });
    const lobes = [[0, 0.66, 0, 0.25, 0.21, 0.25], ...outer, [0.03, 0.83, -0.02, 0.18, 0.14, 0.18]];
    if (lod === 0) limbs(mb, outer, 0.34, T.trunkR * 0.55, rnd);
    canopy(mb, T, lod === 2 ? [lobes[0], lobes[1], lobes[3], lobes[6]] : lobes, lod, rnd, { tufts: 38, size: 0.042 });
  },
  poplar(mb, T, lod, rnd) {
    trunk(mb, T, 0.45, lod, rnd, 0.3);
    const j = () => (rnd() - 0.5) * 0.035;
    const lobes = [[j(), 0.36, j(), 0.12, 0.2, 0.12], [j(), 0.55, j(), 0.13, 0.22, 0.13], [j(), 0.73, j(), 0.11, 0.2, 0.11], [j(), 0.87, j(), 0.075, 0.12, 0.075]];
    canopy(mb, T, lobes, lod, rnd, { tufts: 46, size: 0.03 });
  },
  // tiers of drooping boughs; the radius follows the collision ellipsoid
  pine(mb, T, lod, rnd) {
    trunk(mb, T, 0.6, lod, rnd, 0.25);
    const tiers = [11, 7, 4][lod], seg = [15, 11, 7][lod];
    for (let k = 0; k < tiers; k++) {
      const t = k / (tiers - 1), y = 0.19 + t * 0.66;
      const R = T.rx * Math.sqrt(Math.max(0.05, 1 - ((y - T.cz) / T.rz) ** 2)) * (1.02 - 0.12 * t);
      const h = Math.min(1.02 - y, 0.9 / tiers + 0.07), ao = 0.48 + 0.52 * t, turn = rnd() * TAU;
      const base = mb.pos.length / 3;
      for (let i = 0; i < seg; i++) {
        const a = turn + (i / seg) * TAU, tip = i % 2 === 0, rr = R * (tip ? 0.95 + rnd() * 0.18 : 0.62);
        const c = Math.cos(a), s = Math.sin(a);
        mb.vert(fit([c * rr, y - (tip ? 0.03 + rnd() * 0.015 : 0), s * rr], T), norm([c, 0.65, s]), 1, ao * (tip ? 0.95 : 0.7));
      }
      const apex = mb.vert([0, y + h, 0], [0, 1, 0], 1, Math.min(1, ao + 0.15));
      const under = mb.vert([0, y + 0.035, 0], [0, -1, 0], 1, ao * 0.5);
      for (let i = 0; i < seg; i++) {
        const a = base + i, b = base + ((i + 1) % seg);
        mb.tri(a, apex, b);
        mb.tri(a, b, under);
      }
    }
  },
  // Monterey cypress: leaning limbs under flat, wind-shorn pads
  cypress(mb, T, lod, rnd) {
    trunk(mb, T, 0.6, lod, rnd, 0.9);
    const pads = ring(5, rnd, (a, k) => { const d = 0.23 + rnd() * 0.05; return [Math.cos(a) * d, 0.69 + (k % 3) * 0.045, Math.sin(a) * d, 0.18, 0.065, 0.18]; });
    const lobes = [[0, 0.8, 0, 0.29, 0.1, 0.29], ...pads, [(rnd() - 0.5) * 0.2, 0.89, (rnd() - 0.5) * 0.2, 0.18, 0.065, 0.18]];
    if (lod < 2) limbs(mb, pads, 0.42, T.trunkR * 0.6, rnd);
    canopy(mb, T, lod === 2 ? [lobes[0], lobes[1], lobes[2], lobes[4], lobes[6]] : lobes, lod, rnd, { tufts: 34, size: 0.042 });
  },
  willow(mb, T, lod, rnd) {
    trunk(mb, T, 0.55, lod, rnd, 0.6);
    const top = [[0, 0.76, 0, 0.3, 0.19, 0.3], ...ring(4, rnd, (a) => [Math.cos(a) * 0.19, 0.68, Math.sin(a) * 0.19, 0.17, 0.14, 0.17])];
    canopy(mb, T, lod === 2 ? top.slice(0, 3) : top, lod, rnd, { tufts: 24, size: 0.038 });
    const n = [120, 46, 14][lod], w = [0.016, 0.03, 0.075][lod];
    for (let i = 0; i < n; i++) {
      const a = i * 2.39996, r = T.rx * (0.5 + 0.47 * Math.sqrt(rnd()));
      const c = Math.cos(a), s = Math.sin(a), y1 = 0.62 + rnd() * 0.13;
      const y0 = Math.max(0.16 + rnd() * 0.14, T.cz - T.rz * Math.sqrt(Math.max(0, 1 - (r / T.rx) ** 2)));
      const at = (y, rr, side) => fit([c * rr - s * side, y, s * rr + c * side], T);
      const nrm = norm([c, 0.35, s]);
      const v = [at(y1, r * 0.86, -w), at(y1, r * 0.86, w), at((y0 + y1) / 2, r, -w * 0.8), at((y0 + y1) / 2, r, w * 0.8), at(y0, r * 0.97, 0)]
        .map((p, k) => mb.vert(p, nrm, 1, k < 2 ? 0.9 : k < 4 ? 0.75 : 0.62));
      mb.tri(v[0], v[2], v[1]); mb.tri(v[1], v[2], v[3]); mb.tri(v[2], v[4], v[3]);
    }
  },
  shrub(mb, T, lod, rnd) {
    const lobes = [[0, 0.48, 0, 0.44, 0.42, 0.44], ...ring(5, rnd, (a) => { const d = 0.3 + rnd() * 0.08; return [Math.cos(a) * d, 0.3 + rnd() * 0.22, Math.sin(a) * d, 0.27, 0.27, 0.27]; })];
    canopy(mb, T, lod === 2 ? lobes.slice(0, 3) : lobes, lod, rnd, { tufts: 40, size: 0.085 });
  },
  palm(mb, T, lod, rnd) {
    trunk(mb, T, T.cz - 0.02, lod, rnd, 0.6);
    const n = [13, 10, 7][lod], seg = [9, 5, 3][lod];
    for (let f = 0; f < n; f++) {
      const a = (f / n) * TAU + rnd() * 0.4, c = Math.cos(a), s = Math.sin(a);
      const low = f % 3 === 0; // older fronds hang below the crown
      const reach = T.rx * (low ? 0.6 + rnd() * 0.12 : 0.9 + rnd() * 0.1), lift = low ? 0.01 : 0.05 + rnd() * 0.07, droop = low ? 0.12 + rnd() * 0.03 : 0.08 + rnd() * 0.05;
      let prev = null;
      for (let k = 0; k <= seg; k++) {
        const t = k / seg, r = reach * t, y = T.cz + lift * 4 * t * (1 - t) - droop * t * t;
        // toothed outline reads as leaflets
        const w = (lod === 0 && k % 2 ? 0.45 : 1) * 0.062 * Math.sin(Math.PI * Math.min(0.94, t * 0.85 + 0.1));
        const row = [-1, 0, 1].map((side) => mb.vert(fit([c * r - s * w * side, y - Math.abs(side) * w * 0.45, s * r + c * w * side], T), norm([c * 0.3, 1, s * 0.3]), 1, 0.6 + 0.4 * t));
        if (prev) for (const i of [0, 1]) { mb.tri(prev[i], prev[i + 1], row[i]); mb.tri(prev[i + 1], row[i + 1], row[i]); }
        prev = row;
      }
    }
    canopy(mb, T, [[0, T.cz, 0, 0.045, 0.05, 0.045]], 2, rnd, { tufts: 0, size: 0 });
  },
  // saguaro: the drawn column and arms are exactly the collision capsules
  cactus(mb, T, lod) {
    const sides = [16, 12, 6][lod];
    for (const [x0, y0, z0, x1, y1, z1, r] of T.capsules) {
      const a = [x0, y0, z0], b = [x1, y1, z1], d = norm(sub(b, a));
      const at = (p, o) => [p[0] + d[0] * o, p[1] + d[1] * o, p[2] + d[2] * o];
      const caps = lod === 2 ? [0.9] : [0.5, 0.87, 1];
      const pts = [a, b, ...caps.map((c) => at(b, r * c))], radii = [r, r, ...caps.map((c) => r * Math.max(0.05, Math.sqrt(1 - c * c)))];
      tube(mb, pts, radii, sides, 0.7, 1, lod === 2 ? 0 : 0.1);
    }
  },
};

export function buildTree(type, lod, variant = 0) {
  const mb = new MeshBuilder();
  const rnd = mulberry32(101 + variant * 977 + Object.keys(TREE_TYPES).indexOf(type) * 31);
  BUILD[type](mb, TREE_TYPES[type], lod, rnd);
  return mb;
}
