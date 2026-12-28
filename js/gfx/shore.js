// Small stones along water edges. Pure and deterministic. Every stone stands inside the water mask, where
// a ball is already in the hazard, so they cannot imply a collision the physics does not have.
import { hash2, noise2 } from '../math.js';

const STEP = 0.8, MAX = 600, TOP = 0.09; // m; TOP is the most a stone rises above the water

export function shoreStones(hole) {
  const out = [], seed = (hole.spec.terrain.seed | 0) + 97;
  for (const body of hole.waterBodies) {
    const [x0, y0, x1, y1] = body.bbox;
    for (let j = Math.floor(y0 / STEP); j <= Math.ceil(y1 / STEP); j++)
      for (let i = Math.floor(x0 / STEP); i <= Math.ceil(x1 / STEP); i++) {
        if (noise2(i * STEP / 7, j * STEP / 7, seed) < 0.12 || hash2(i, j, seed) > 0.45) continue;
        const x = (i + hash2(i, j, seed + 1) - 0.5) * STEP, y = (j + hash2(i, j, seed + 2) - 0.5) * STEP;
        if (hole.sample(hole.m.water, x, y) <= 0.55) continue;
        const h = hole.height(x, y), depth = body.level - h;
        if (depth < -0.02 || depth > 0.22) continue;
        const r = 0.05 + 0.11 * hash2(i, j, seed + 3) ** 2;
        const z = Math.min(h + r * 0.3, body.level + TOP - r * 0.55);
        out.push({ x, y, z, r, yaw: hash2(i, j, seed + 4) * 6.283, tone: hash2(i, j, seed + 5) < 0.5 ? 0 : 1 });
        if (out.length >= MAX) return out;
      }
  }
  return out;
}
