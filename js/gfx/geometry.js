// Procedural meshes.
import { clamp, mulberry32 } from '../math.js';

export function icosphere(sub) {
  const t = (1 + Math.sqrt(5)) / 2;
  let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => {
    const l = Math.hypot(...p);
    return p.map((c) => c / l);
  });
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < sub; s++) {
    const cache = new Map();
    const mid = (a, b) => {
      const k = a < b ? a + '_' + b : b + '_' + a;
      if (cache.has(k)) return cache.get(k);
      const p = [(v[a][0] + v[b][0]) / 2, (v[a][1] + v[b][1]) / 2, (v[a][2] + v[b][2]) / 2];
      const l = Math.hypot(...p);
      v.push(p.map((c) => c / l));
      cache.set(k, v.length - 1);
      return v.length - 1;
    };
    const nf = [];
    for (const [a, b, c] of f) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    f = nf;
  }
  return { v, f };
}

export class MeshBuilder {
  constructor() { this.pos = []; this.nrm = []; this.attr = []; this.idx = []; }
  vert(p, n, part = 0, ao = 1) {
    this.pos.push(p[0], p[1], p[2]);
    this.nrm.push(n[0], n[1], n[2]);
    this.attr.push(part, ao);
    return this.pos.length / 3 - 1;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  cylinder(r0, r1, y0, y1, sides, part = 0, ao0 = 0.6, ao1 = 1) {
    const base = this.pos.length / 3;
    for (let i = 0; i <= sides; i++) {
      const a = (i / sides) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      this.vert([c * r0, y0, s * r0], [c, 0.15, s], part, ao0);
      this.vert([c * r1, y1, s * r1], [c, 0.15, s], part, ao1);
    }
    for (let i = 0; i < sides; i++) {
      const a = base + i * 2;
      this.tri(a, a + 1, a + 2);
      this.tri(a + 1, a + 3, a + 2);
    }
  }
  blob(center, rx, ry, rz, seed, ico, canopyCenter, aoFn) {
    const rnd = mulberry32(seed);
    const bumps = [rnd(), rnd(), rnd(), rnd()].map((x) => x * 6.28);
    const base = this.pos.length / 3;
    for (const u of ico.v) {
      const d = 1 + 0.13 * Math.sin(u[0] * 5 + bumps[0]) * Math.sin(u[1] * 4 + bumps[1]) + 0.08 * Math.sin(u[2] * 7 + bumps[2]);
      const p = [center[0] + u[0] * rx * d, center[1] + u[1] * ry * d, center[2] + u[2] * rz * d];
      const cc = [p[0] - canopyCenter[0], (p[1] - canopyCenter[1]) * 1.1, p[2] - canopyCenter[2]];
      const cl = Math.hypot(...cc) || 1;
      const n = [u[0] * 0.45 + (cc[0] / cl) * 0.55, u[1] * 0.45 + (cc[1] / cl) * 0.55, u[2] * 0.45 + (cc[2] / cl) * 0.55];
      const nl = Math.hypot(...n);
      this.vert(p, [n[0] / nl, n[1] / nl, n[2] / nl], 1, aoFn(p, cl));
    }
    for (const [a, b, c] of ico.f) this.tri(base + a, base + c, base + b);
  }
}

export function treeMesh(type) {
  const mb = new MeshBuilder();
  const ico = icosphere(1);
  if (type === 'pine') {
    mb.cylinder(0.022, 0.012, 0, 0.5, 6, 0, 0.5, 0.8);
    const cones = 6;
    for (let k = 0; k < cones; k++) {
      const y0 = 0.16 + k * 0.135, h = 0.27 - k * 0.012;
      const r = 0.22 * (1 - k * 0.15);
      const seg = 11;
      const base = mb.pos.length / 3;
      const ao = 0.45 + 0.55 * (k / (cones - 1));
      for (let i = 0; i < seg; i++) {
        const a = (i / seg) * Math.PI * 2 + k * 0.7, rr = r * (i % 2 ? 0.72 : 1);
        const c = Math.cos(a), s = Math.sin(a);
        mb.vert([c * rr, y0 - (i % 2 ? 0 : 0.035), s * rr], [c * 0.8, 0.55, s * 0.8], 1, ao * 0.85);
      }
      const apex = mb.vert([0, y0 + h, 0], [0, 1, 0], 1, Math.min(1, ao + 0.2));
      const under = mb.vert([0, y0 + 0.03, 0], [0, -1, 0], 1, ao * 0.5);
      for (let i = 0; i < seg; i++) {
        const a = base + i, b = base + ((i + 1) % seg);
        mb.tri(a, apex, b);
        mb.tri(a, b, under);
      }
    }
  } else if (type === 'poplar') {
    mb.cylinder(0.02, 0.012, 0, 0.4, 6, 0, 0.5, 0.8);
    const cc = [0, 0.57, 0];
    const aoFn = (p, cl) => clamp(0.5 + 0.6 * ((p[1] - 0.15) / 0.85), 0.4, 1) * (0.75 + 0.25 * clamp(cl / 0.13, 0, 1));
    mb.blob([0, 0.38, 0], 0.12, 0.2, 0.12, 11, ico, cc, aoFn);
    mb.blob([0.02, 0.6, -0.01], 0.13, 0.24, 0.13, 12, ico, cc, aoFn);
    mb.blob([-0.01, 0.82, 0.01], 0.09, 0.17, 0.09, 13, ico, cc, aoFn);
  } else {
    // oak / broadleaf
    mb.cylinder(0.04, 0.022, 0, 0.5, 7, 0, 0.45, 0.75);
    mb.cylinder(0.018, 0.008, 0.42, 0.62, 5, 0, 0.5, 0.6);
    const cc = [0, 0.64, 0];
    const aoFn = (p, cl) => clamp(0.45 + 0.65 * ((p[1] - 0.34) / 0.6), 0.35, 1) * (0.7 + 0.3 * clamp(cl / 0.34, 0, 1));
    mb.blob([0, 0.66, 0], 0.26, 0.22, 0.26, 1, ico, cc, aoFn);
    const n = 5;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + 0.4;
      mb.blob([Math.cos(a) * 0.19, 0.6 + (k % 2) * 0.07, Math.sin(a) * 0.19], 0.17, 0.15, 0.17, 2 + k, ico, cc, aoFn);
    }
    mb.blob([0.03, 0.84, -0.02], 0.17, 0.13, 0.17, 9, ico, cc, aoFn);
  }
  return mb;
}

export function sphereMesh(lat = 14, lon = 20) {
  const mb = new MeshBuilder();
  for (let i = 0; i <= lat; i++) {
    const th = (i / lat) * Math.PI;
    for (let j = 0; j <= lon; j++) {
      const ph = (j / lon) * Math.PI * 2;
      const n = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      mb.vert(n, n);
    }
  }
  for (let i = 0; i < lat; i++)
    for (let j = 0; j < lon; j++) {
      const a = i * (lon + 1) + j, b = a + lon + 1;
      mb.tri(a, a + 1, b);
      mb.tri(b, a + 1, b + 1);
    }
  return mb;
}

export function cylinderMesh(sides = 12) {
  const mb = new MeshBuilder();
  mb.cylinder(1, 1, 0, 1, sides);
  const top = mb.vert([0, 1, 0], [0, 1, 0]);
  const base = mb.pos.length / 3;
  for (let i = 0; i <= sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    mb.vert([Math.cos(a), 1, Math.sin(a)], [0, 1, 0]);
  }
  for (let i = 0; i < sides; i++) mb.tri(top, base + i + 1, base + i);
  return mb;
}

export function flagMesh() {
  const mb = new MeshBuilder();
  const nx = 10, ny = 4;
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) mb.vert([i / nx, j / ny, 0], [0, 0, 1]);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      mb.tri(a, a + 1, a + nx + 1);
      mb.tri(a + 1, a + nx + 2, a + nx + 1);
    }
  return mb;
}
