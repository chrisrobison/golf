// Ground-shaping operations on a raw course document, and the green slope report. Pure.
import { surfaceParams } from '../physics.js';
import { SURF } from '../course.js';
import { r1 } from './model.js';

export const BRUSHES = ['raise', 'lower', 'smooth', 'flatten'];

export const gridOf = (course, hole) => hole.terrain?.grid ?? course.terrain?.grid ?? null;

function segmentDistance(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const u = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - a[0] - dx * u, py - a[1] - dy * u);
}

// One stroke over a terrain.grid, returning a new grid: the old one is shared with undo snapshots.
// stroke: [[x, y], ...]; radius and strength in course units. The weight depends on the distance to
// the whole stroke, so how fast it was drawn makes no difference.
export function brushGrid(grid, stroke, { mode, radius, strength = 1 }) {
  const scale = grid.scale ?? 1, [x0, y0] = grid.origin, s = grid.spacing;
  const old = grid.heights, rows = old.length, cols = old[0].length;
  const heights = old.map((r) => r.slice());
  const round = scale < 1 ? Math.round : (v) => Math.round(v * 100) / 100;
  const xs = stroke.map((p) => p[0]), ys = stroke.map((p) => p[1]);
  const i0 = Math.max(0, Math.floor((Math.min(...xs) - radius - x0) / s)), i1 = Math.min(cols - 1, Math.ceil((Math.max(...xs) + radius - x0) / s));
  const j0 = Math.max(0, Math.floor((Math.min(...ys) - radius - y0) / s)), j1 = Math.min(rows - 1, Math.ceil((Math.max(...ys) + radius - y0) / s));
  const at = (i, j) => old[Math.max(0, Math.min(rows - 1, j))][Math.max(0, Math.min(cols - 1, i))];
  let level = 0;
  if (mode === 'flatten') level = at(Math.round((stroke[0][0] - x0) / s), Math.round((stroke[0][1] - y0) / s));
  const reach = Math.max(1, Math.round(radius / s / 4)); // neighbourhood averaged when smoothing
  let changed = false;
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const x = x0 + i * s, y = y0 + j * s;
      let d = Math.hypot(x - stroke[0][0], y - stroke[0][1]);
      for (let k = 1; k < stroke.length; k++) d = Math.min(d, segmentDistance(x, y, stroke[k - 1], stroke[k]));
      if (d >= radius) continue;
      const w = (1 - (d / radius) ** 2) ** 2;
      let v = old[j][i];
      if (mode === 'raise') v += (w * strength) / scale;
      else if (mode === 'lower') v -= (w * strength) / scale;
      else if (mode === 'flatten') v += (level - v) * Math.min(1, w * 1.6);
      else {
        let sum = 0, n = 0;
        for (let b = -reach; b <= reach; b++) for (let a = -reach; a <= reach; a++) { sum += at(i + a, j + b); n++; }
        v += (sum / n - v) * Math.min(1, w * 1.6);
      }
      v = round(v);
      if (v !== old[j][i]) { heights[j][i] = v; changed = true; }
    }
  return changed ? { ...grid, heights } : grid;
}

// terrain.hills / terrain.points as the hole sees them: its own list, else the course's
export const terrainList = (course, hole, key) => hole.terrain?.[key] ?? course?.terrain?.[key] ?? [];

// the same list as one the hole owns, ready to change (other holes keep the course's)
export function ownTerrain(course, hole, key) {
  if (!hole.terrain?.[key]) hole.terrain = { ...hole.terrain, [key]: JSON.parse(JSON.stringify(terrainList(course, hole, key))) };
  return hole.terrain[key];
}

export function addHill(course, hole, [x, y], radius, height) {
  const list = ownTerrain(course, hole, 'hills');
  list.push({ center: [r1(x), r1(y)], radius: r1(radius), height: r1(height) });
  return { kind: 'hill', i: list.length - 1 };
}

export function addHeight(course, hole, [x, y], z) {
  const list = ownTerrain(course, hole, 'points');
  list.push([r1(x), r1(y), r1(z)]);
  return { kind: 'height', i: list.length - 1 };
}

export function addContour(hole, [x, y], radius, height) {
  const list = (hole.green.contours ||= []);
  list.push({ center: [r1(x), r1(y)], radius: r1(radius), height: Math.round(height * 100) / 100 });
  return { kind: 'contour', i: list.length - 1 };
}

// Slope of the built green. A ball rolling downhill keeps gathering speed where gravity along the
// surface (5/7 g sin θ for a rolling ball) beats the rolling resistance (μ g cos θ), see physics.js.
export function greenReport(hole) {
  const shape = hole.spec.green.shape, [x0, y0, x1, y1] = shape.bbox;
  const limit = 140 * surfaceParams(SURF.GREEN, hole).mur; // percent
  const step = Math.max(0.8, Math.sqrt(((x1 - x0) * (y1 - y0)) / 1500));
  const samples = [];
  let max = 0, over = 0, sx = 0, sy = 0;
  for (let y = y0 + step / 2; y < y1; y += step)
    for (let x = x0 + step / 2; x < x1; x += step) {
      if (shape.sdf(x, y) > -0.6) continue;
      const gx = (hole.height(x + 0.3, y) - hole.height(x - 0.3, y)) / 0.6;
      const gy = (hole.height(x, y + 0.3) - hole.height(x, y - 0.3)) / 0.6;
      const pct = Math.hypot(gx, gy) * 100;
      samples.push({ x, y, gx, gy, pct });
      max = Math.max(max, pct);
      if (pct > limit) over++;
      sx += gx; sy += gy;
    }
  const n = samples.length || 1;
  const pin = hole.pin, e = 0.3;
  const atPin = Math.hypot(hole.height(pin.x + e, pin.y) - hole.height(pin.x - e, pin.y), hole.height(pin.x, pin.y + e) - hole.height(pin.x, pin.y - e)) / (2 * e) * 100;
  return { samples, step, limit, max, atPin, overall: Math.hypot(sx / n, sy / n) * 100, over: over / n };
}
