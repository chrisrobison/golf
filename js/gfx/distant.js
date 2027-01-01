// Scenery beyond the hole: low-poly ridges, mesas and tree lines, plus the sea for coast and links.
// Pure and deterministic; positions are GL space, colours linear. Nothing here collides: every ridge
// stands well outside the grid and the shoreline is farther out than any tree or ball in play.
import { noise2, mulberry32, clamp, lerp, smoothstep, DEG } from '../math.js';

const SEGMENTS = 160;
export const SHORE_GAP = 170; // m from the farthest grid corner to the top of the cliff

// { dir:[x,y] seaward, offset, level } in plan metres, or null when this hole has no sea.
// A hole that gives its sea level (scenery.distant.level) has a mapped shore: the sea then lies everywhere the
// ground is below that level (full: true), and no cliff is made up.
export function seaFor(hole) {
  const d = hole.spec.scenery.distant || {};
  if (d.type !== 'coast' && d.type !== 'dunes') return null;
  const b = (d.bearing ?? 270) * DEG, dir = [Math.sin(b), Math.cos(b)];
  const G = hole.grid;
  // the far offset keeps the shader's surf line, which belongs to the made-up cliff, out of sight
  if (Number.isFinite(d.level)) return { dir, offset: -1e5, level: d.level * hole.course.U, cliff: false, full: true, hole };
  let offset = -Infinity, level = Infinity;
  for (const x of [G.minX, G.maxX]) for (const y of [G.minY, G.maxY]) offset = Math.max(offset, x * dir[0] + y * dir[1]);
  for (let j = 0; j <= 24; j++)
    for (let i = 0; i <= 24; i++) level = Math.min(level, hole.height(G.minX + ((G.maxX - G.minX) * i) / 24, G.minY + ((G.maxY - G.minY) * j) / 24));
  for (const w of hole.waterBodies) level = Math.min(level, w.level);
  return { dir, offset: offset + SHORE_GAP, level: level - (d.type === 'coast' ? 7 : 3), cliff: d.type === 'coast' };
}

// height of the drawn ground once the sea has taken its side of the world
export function shoreHeight(sea, x, y, h) {
  if (sea.full) return sea.hole.seaGround(sea.level, x, y, h);
  const s = x * sea.dir[0] + y * sea.dir[1] - sea.offset;
  if (s <= 0) return h;
  const along = x * sea.dir[1] - y * sea.dir[0];
  const ragged = (noise2(along / 130, 0.5, 77) * 0.5 + 0.5) * 70 + (noise2(along / 35, 2.5, 78) * 0.5 + 0.5) * 18;
  return lerp(h, sea.level - 14, smoothstep(0, sea.cliff ? 30 : 110, s - ragged));
}

// ridge shape around the circle: noise sampled on a circle so it joins up
const around = (a, freq, seed) => noise2(Math.cos(a) * freq + 7.3, Math.sin(a) * freq + 3.1, seed);

const RIDGES = {
  hills: [
    { at: 800, width: 260, height: [22, 60], freq: 4, colour: [0.030, 0.060, 0.022], top: [0.050, 0.085, 0.030] },
    { at: 1500, width: 380, height: [60, 140], freq: 3, colour: [0.028, 0.056, 0.034], top: [0.050, 0.080, 0.052] },
  ],
  mountains: [
    { at: 850, width: 320, height: [60, 170], freq: 5, colour: [0.018, 0.040, 0.024], top: [0.040, 0.062, 0.040] },
    { at: 1900, width: 560, height: [220, 560], freq: 4.5, jag: 1, colour: [0.060, 0.070, 0.085], top: [0.125, 0.122, 0.130], snow: 0.66 },
  ],
  desert: [
    { at: 800, width: 280, height: [10, 95], freq: 3.2, mesa: true, colour: [0.200, 0.085, 0.040], top: [0.330, 0.180, 0.090] },
    { at: 1650, width: 420, height: [40, 230], freq: 4, mesa: true, colour: [0.190, 0.095, 0.070], top: [0.290, 0.170, 0.120] },
  ],
  coast: [
    { at: 850, width: 260, height: [24, 90], freq: 4, colour: [0.105, 0.085, 0.035], top: [0.180, 0.140, 0.060] },
    { at: 1600, width: 420, height: [80, 200], freq: 3, colour: [0.060, 0.072, 0.060], top: [0.095, 0.100, 0.085] },
  ],
  dunes: [
    { at: 480, width: 150, height: [6, 30], freq: 14, colour: [0.150, 0.120, 0.050], top: [0.280, 0.210, 0.095] },
    { at: 1150, width: 280, height: [20, 80], freq: 6, colour: [0.100, 0.085, 0.050], top: [0.180, 0.145, 0.080] },
  ],
};

export function buildDistant(hole, sea = seaFor(hole)) {
  const type = hole.spec.scenery.distant?.type || 'none';
  const pos = [], col = [], idx = [];
  const G = hole.grid;
  const cx = (G.minX + G.maxX) / 2, cy = (G.minY + G.maxY) / 2;
  const reach = Math.hypot(G.maxX - G.minX, G.maxY - G.minY) / 2;
  const seed = (hole.spec.terrain.seed | 0) + 400;
  const ground = (x, y) => (sea ? shoreHeight(sea, x, y, hole.height(x, y)) : hole.height(x, y));
  const vert = (x, y, z, c) => {
    pos.push(x, z, -y);
    col.push(c[0], c[1], c[2]);
    return pos.length / 3 - 1;
  };
  const kind = type === 'forest' ? 'hills' : type;
  const rings = RIDGES[kind] || [];
  rings.forEach((ring, n) => {
    const R = reach + ring.at;
    // cross-section: [radial offset / width, share of the ridge height]
    const profile = ring.mesa
      ? [[-1, -1], [-0.55, 0.25], [-0.34, 0.45], [-0.3, 1], [0.3, 1], [0.9, -1]]
      : [[-1, -1], [-0.6, 0.28], [-0.3, 0.66], [0, 1], [0.35, 0.6], [0.9, -1]];
    const rows = [];
    for (let i = 0; i <= SEGMENTS; i++) {
      const a = (i / SEGMENTS) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      let u = clamp(0.5 + around(a, ring.freq, seed + n * 13) * 0.75 + around(a, ring.freq * 3.1, seed + n * 13 + 1) * 0.3, 0, 1);
      if (ring.jag) u = clamp(u * 0.75 + Math.abs(around(a, ring.freq * 6.3, seed + n * 13 + 2)) * 0.6, 0, 1.05);
      if (ring.mesa) u = smoothstep(0.42, 0.58, u) * (0.55 + 0.45 * clamp(0.5 + around(a, ring.freq * 1.7, seed + n + 5), 0, 1)) + 0.06;
      // nothing on the seaward side; with a mapped shore, nothing where the ground runs out under water
      // (a hill needs dry land well to either side too, or it stands as an island)
      const dry = (b) => smoothstep(-1, 0.5, ground(cx + Math.sin(b) * R, cy + Math.cos(b) * R) - sea.level);
      const land = !sea ? 1 : sea.full ? Math.min(...[-0.35, -0.17, 0, 0.17, 0.35].map((o) => dry(a + o))) : 1 - smoothstep(-0.05, 0.35, c * sea.dir[1] + s * sea.dir[0]);
      // a hill partly sunk would leave slivers awash: by a mapped sea it is all there or not at all
      const H = lerp(ring.height[0], ring.height[1], u) * (sea?.full && land < 0.99 ? 0 : land);
      const base = ground(cx + s * R, cy + c * R);
      rows.push(profile.map(([off, share], k) => {
        const r = R + off * ring.width;
        const x = cx + s * r, y = cy + c * r;
        const rough = share > 0 && !ring.mesa ? 1 + noise2(x / 90, y / 90, seed + 3) * 0.16 : 1;
        const z = share < 0 ? Math.min(ground(x, y), base) - 30 : base + H * share * rough - (land < (sea?.full ? 0.99 : 0.05) ? 40 : 0);
        const t = clamp(share, 0, 1);
        const band = ring.mesa ? 0.82 + 0.36 * (noise2(z / 9, 0.5, seed) * 0.5 + 0.5) : 1 + noise2(x / 130, y / 130, seed + 4) * 0.3;
        let colour = ring.colour.map((v, j) => lerp(v, ring.top[j], ring.mesa ? smoothstep(0.9, 1, t) : t) * band);
        if (ring.snow && H * share > ring.height[1] * ring.snow * (0.85 + noise2(x / 60, y / 60, seed + 6) * 0.3)) {
          const patch = smoothstep(-0.35, 0.25, noise2(x / 45, y / 140, seed + 7) + noise2(x / 17, y / 30, seed + 9) * 0.5);
          colour = colour.map((v, j) => lerp(v, [0.56, 0.60, 0.70][j], 0.25 + 0.75 * patch));
        }
        return vert(x, y, z, colour);
      }));
    }
    for (let i = 0; i < SEGMENTS; i++)
      for (let k = 0; k < profile.length - 1; k++) {
        const a = rows[i][k], b = rows[i + 1][k], c = rows[i][k + 1], d = rows[i + 1][k + 1];
        idx.push(a, b, c, b, d, c);
      }
  });

  // a forested horizon: conifer spikes along the near side of the first ridge
  if (type === 'forest' || type === 'mountains') {
    const r = mulberry32(seed + 99);
    for (let i = 0; i < 1500; i++) {
      const a = r() * Math.PI * 2, d = reach + 330 + r() * 300, x = cx + Math.sin(a) * d, y = cy + Math.cos(a) * d;
      const h = 9 + r() * 13, w = h * (0.22 + r() * 0.16), z = ground(x, y) - 1, tone = 0.7 + r() * 0.6;
      if (noise2(x / 140, y / 140, seed + 8) < -0.15) continue;
      const c = [0.016 * tone, 0.040 * tone, 0.020 * tone];
      const top = vert(x, y, z + h, c.map((v) => v * 1.7));
      const ring = [0, 1, 2, 3, 4].map((k) => vert(x + Math.sin((k / 5) * 6.283) * w, y + Math.cos((k / 5) * 6.283) * w, z + h * 0.12, c));
      for (let k = 0; k < 5; k++) idx.push(top, ring[k], ring[(k + 1) % 5]);
    }
  }

  // smooth normals from the triangles
  const nrm = new Float32Array(pos.length);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
    const u = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]];
    const v = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (n[1] < 0) n = n.map((q) => -q);
    for (const k of [a, b, c]) for (let j = 0; j < 3; j++) nrm[k + j] += n[j];
  }
  for (let k = 0; k < nrm.length; k += 3) {
    const l = Math.hypot(nrm[k], nrm[k + 1], nrm[k + 2]) || 1;
    nrm[k] /= l; nrm[k + 1] /= l; nrm[k + 2] /= l;
  }
  return { pos: new Float32Array(pos), nrm, col: new Float32Array(col), idx: new Uint32Array(idx) };
}

// the sea as one quad reaching from under the cliff to the horizon (GL space)
export function seaQuad(sea) {
  const [dx, dy] = sea.dir, at = (s, a) => [dx * (sea.offset + s) + dy * a, sea.level, -(dy * (sea.offset + s) - dx * a)];
  const p = sea.full
    ? [[-6000, -6000], [6000, -6000], [6000, 6000], [-6000, 6000]].map(([x, z]) => [x, sea.level, z])
    : [at(-5, -6000), at(6000, -6000), at(6000, 6000), at(-5, 6000)];
  return new Float32Array([...p[0], ...p[1], ...p[2], ...p[0], ...p[2], ...p[3]]);
}
