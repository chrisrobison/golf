// Deterministic grass placement. Pure JS (no DOM, no GL), so it runs in Node tests.
// Placement reads the same masks physics samples and uses its own hashes; it never touches the
// hole's RNG, heights, surfaces or trees.
import { hash2, noise2, mulberry32, clamp, smoothstep } from '../math.js';

export const KIND = { FRINGE: 0, TEE: 1, FAIRWAY: 2, FIRST_CUT: 3, ROUGH: 4, DEEP: 5, STEM: 6, FESCUE: 7, FLOWER: 8, REED: 9 };
// blade height range (m) per kind
export const HEIGHT = [[0.014, 0.022], [0.014, 0.022], [0.02, 0.032], [0.042, 0.066], [0.07, 0.135], [0.12, 0.27], [0.28, 0.42], [0.28, 0.46], [0.1, 0.17], [0.55, 1.05]];
export const FLOATS = 10; // x, y, z (GL), height | rank, random, kind, width scale | normal x, z (GL)
export const CUP_CLEAR = 0.35; // m of bare turf around the hole
const EDGE_CLEAR = 0.2;        // m kept free inside sand/water borders (the shader moves edges by <= 0.141 m)

export const LAYERS = {
  near:  { chunk: 6,  spacing: 0.13 },
  mid:   { chunk: 16, spacing: 0.34 },
  flora: { chunk: 16, spacing: 0.9 },
};

// height on the *drawn* terrain mesh (triangles (a,b,c) and (b,d,c) of a tensor grid), so blades never float
export function meshSampler(xs, ys, hgt) {
  const nx = xs.length;
  const find = (a, v) => {
    let lo = 0, hi = a.length - 2;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (a[m] <= v) lo = m; else hi = m - 1;
    }
    return lo;
  };
  const sampler = (x, y) => {
    const i = find(xs, x), j = find(ys, y);
    const u = clamp((x - xs[i]) / (xs[i + 1] - xs[i]), 0, 1), v = clamp((y - ys[j]) / (ys[j + 1] - ys[j]), 0, 1);
    const k = j * nx + i, a = hgt[k], b = hgt[k + 1], c = hgt[k + nx], d = hgt[k + nx + 1];
    const lower = u + v <= 1;
    sampler.dx = (lower ? b - a : d - c) / (xs[i + 1] - xs[i]);
    sampler.dy = (lower ? c - a : d - b) / (ys[j + 1] - ys[j]);
    return lower ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
  };
  return sampler;
}

function nearSandOrWater(hole, x, y, r) {
  const m = hole.m;
  for (const [dx, dy] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) {
    if (hole.sample(m.sand, x + dx, y + dy) > 0.5) return true;
    if (hole.sample(m.water, x + dx, y + dy) > 0.5) return true;
  }
  return false;
}

// Grass kind at a plan point, or -1 where nothing may grow (water, sand, green, cup).
// Same order and thresholds as Hole.surface().
export function grassKind(hole, x, y) {
  const m = hole.m;
  if ((x - hole.pin.x) ** 2 + (y - hole.pin.y) ** 2 < CUP_CLEAR * CUP_CLEAR) return -1;
  // far from anything playable there is no sand, green, tee or fairway to test for
  const far = hole.inGrid(x, y) ? hole.sample(m.dist, x, y) : 40;
  if (far > 9 && hole.sample(m.waterBlur, x, y) <= 0.001) return rough(x, y, far);
  if (nearSandOrWater(hole, x, y, EDGE_CLEAR)) return -1;
  if (hole.sample(m.waterBlur, x, y) > 0.35) return -1; // wet bank
  if (hole.sample(m.green, x, y) > 0.5) return -1;
  if (hole.sample(m.fringe, x, y) > 0.5) return KIND.FRINGE;
  if (hole.sample(m.tee, x, y) > 0.5) return KIND.TEE;
  if (hole.sample(m.fairway, x, y) > 0.5) return KIND.FAIRWAY;
  if (hole.sample(m.fairwayBlur, x, y) > 0.12) return KIND.FIRST_CUT;
  return rough(x, y, far);
}

const rough = (x, y, far) => (far + noise2(x * 0.09, y * 0.09, 91) * 7 > 13 ? KIND.DEEP : KIND.ROUGH);

export function corridorDistance(hole, x, y) {
  return hole.inGrid(x, y) ? hole.sample(hole.m.dist, x, y) : 40;
}

// distance from the line of play (the corridor mask cannot be used beside water, which counts as playable)
export function lineDistance(hole, x, y) {
  let best = 1e9;
  for (let i = 1; i < hole.line.length; i++) {
    const [ax, ay] = hole.line[i - 1], ex = hole.line[i][0] - ax, ey = hole.line[i][1] - ay;
    const t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1), 0, 1);
    best = Math.min(best, Math.hypot(x - ax - ex * t, y - ay - ey * t));
  }
  return best;
}

// dry ground right beside water, away from the line of play and from greens, tees and sand
function reedBank(hole, x, y) {
  const m = hole.m;
  const wb = hole.sample(m.waterBlur, x, y);
  if (wb < 0.06 || wb > 0.42 || lineDistance(hole, x, y) < 22 || nearSandOrWater(hole, x, y, EDGE_CLEAR)) return false;
  return hole.sample(m.green, x, y) <= 0.01 && hole.sample(m.fringe, x, y) <= 0.01 && hole.sample(m.tee, x, y) <= 0.01 && hole.sample(m.fairway, x, y) <= 0.01;
}

// Low ornamental plants: only well outside the line of play, where they cannot read as hazards.
function floraKind(hole, x, y, seed, r) {
  if (reedBank(hole, x, y)) return noise2(x / 6, y / 6, seed + 12) > 0.05 && r < 0.8 ? KIND.REED : -1;
  const k = grassKind(hole, x, y);
  if (k !== KIND.ROUGH && k !== KIND.DEEP) return -1;
  if (corridorDistance(hole, x, y) < 5 || nearSandOrWater(hole, x, y, 1.2)) return -1;
  const patch = noise2(x / 14, y / 14, seed + 5) + 0.5 * noise2(x / 5, y / 5, seed + 6);
  // scenery.groundCover 0..1 spreads or thins the tufts and flowers; 0.5 is the plain look
  const cover = hole.spec.scenery.groundCover ?? 0.5, at = 0.18 - 0.5 * (cover - 0.5);
  if (patch > at) return r < (patch - at) * 4.4 * cover ? KIND.FESCUE : -1;
  const bloom = noise2(x / 11, y / 11, seed + 8);
  return bloom > 0.55 && r < (bloom - 0.55) * 3.2 * cover ? KIND.FLOWER : -1;
}

// Instances of one square chunk, sorted by rank so that drawing a prefix thins the chunk evenly.
export function buildChunk(hole, layer, cx, cy, height, density = 1) {
  const L = LAYERS[layer];
  const seed = hole.spec.terrain.seed | 0;
  const rnd = mulberry32((hash2(cx, cy, seed * 31 + L.chunk + Math.round(L.spacing * 100)) * 4294967296) >>> 0);
  const spacing = L.spacing / Math.sqrt(clamp(density, 0.05, 4));
  const tall = hole.spec.scenery.grass || {}; // biome height and density of the long grass
  const n = Math.round(L.chunk / spacing), step = L.chunk / n;
  const raw = new Float32Array(n * n * FLOATS), bin = new Uint16Array(n * n);
  const bins = new Uint32Array(257);
  let count = 0, minY = Infinity, maxY = -Infinity;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      // every candidate consumes the same randoms, so exclusions never shift its neighbours
      const jx = rnd(), jy = rnd(), rank = rnd(), r1 = rnd(), r2 = rnd(), r3 = rnd();
      const x = (cx + (i + jx) / n) * L.chunk, y = (cy + (j + jy) / n) * L.chunk;
      let kind;
      if (layer === 'flora') kind = floraKind(hole, x, y, seed, r1);
      else {
        kind = grassKind(hole, x, y);
        if (kind === KIND.DEEP && r3 < 0.035 && layer === 'near') kind = KIND.STEM;
        if (layer === 'mid' && kind >= 0 && kind < KIND.FIRST_CUT) kind = -1; // short turf is shader-only far away
      }
      const long = kind >= KIND.ROUGH && kind <= KIND.FESCUE;
      if (kind < 0 || (long && layer !== 'flora' && r1 > (tall.density ?? 1))) continue;
      const [h0, h1] = HEIGHT[kind];
      const clump = kind >= KIND.ROUGH ? clamp(0.5 + noise2(x * 0.9, y * 0.9, seed + 2), 0, 1) : 0.5;
      const h = (h0 + (h1 - h0) * smoothstep(0, 1, 0.55 * clump + 0.45 * r2)) * (long ? tall.height ?? 1 : 1);
      const z = height(x, y), dx = height.dx || 0, dy = height.dy || 0;
      const l = Math.hypot(dx, dy, 1);
      if (z < minY) minY = z;
      if (z + h > maxY) maxY = z + h;
      const k = count * FLOATS;
      raw[k] = x; raw[k + 1] = z - 0.004; raw[k + 2] = -y; raw[k + 3] = h;
      raw[k + 4] = rank; raw[k + 5] = r3; raw[k + 6] = kind; raw[k + 7] = 0.8 + 0.4 * r1;
      raw[k + 8] = -dx / l; raw[k + 9] = dy / l;
      bin[count] = (rank * 256) | 0;
      bins[bin[count] + 1]++;
      count++;
    }
  // counting sort on rank (1/256 steps): linear, and stable so it stays deterministic
  for (let k = 1; k < 257; k++) bins[k] += bins[k - 1];
  const data = new Float32Array(count * FLOATS);
  for (let k = 0; k < count; k++) {
    const to = bins[bin[k]]++ * FLOATS;
    for (let f = 0; f < FLOATS; f++) data[to + f] = raw[k * FLOATS + f];
  }
  return { data, count, minY, maxY };
}
