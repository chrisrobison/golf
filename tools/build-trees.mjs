#!/usr/bin/env node
// Generates the oak, pine and Monterey cypress models with EZ-Tree (MIT) and writes assets/trees/. Run with `npm run build`.
// Each tree is thinned into levels of detail and reshaped to fit its collision volume in TREE_TYPES.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { PNG } from 'pngjs';
import { TREE_TYPES } from '../js/course.js';

// EZ-Tree loads textures for its own preview materials; give three.js just enough DOM to ignore them
globalThis.document = { createElementNS: () => ({ addEventListener() {}, removeEventListener() {}, set src(v) {} }) };
const { Tree } = await import('@dgreenheck/ez-tree');

const OUT = new URL('../assets/trees/', import.meta.url);
const LEAVES = new URL('../node_modules/@dgreenheck/ez-tree/src/lib/assets/leaves/', import.meta.url);

// per level of detail: leaves kept; for each branch depth [sides, ring step], missing = not drawn
// EZ-Tree has no cypress: a short stout trunk, a few long twisting limbs and needle sprays on top of them.
// The fit to the wide, shallow TREE_TYPES.cypress ellipsoid flattens the crown.
const MONTEREY = {
  type: 'deciduous',
  branch: {
    levels: 2,
    angle: { 1: 52, 2: 72 },
    children: { 0: 6, 1: 5 },
    force: { direction: { x: 0, y: 1, z: 0 }, strength: 0.012 },
    gnarliness: { 0: 0.03, 1: 0.34, 2: 0.2 },
    length: { 0: 26, 1: 22, 2: 8 },
    radius: { 0: 1.8, 1: 0.85, 2: 0.6 },
    sections: { 0: 10, 1: 8, 2: 4 },
    segments: { 0: 8, 1: 5, 2: 3 },
    start: { 1: 0.6, 2: 0.4 },
    taper: { 0: 0.55, 1: 0.6, 2: 0.7 },
    twist: { 0: 0.1, 1: 0.15, 2: 0 },
  },
  leaves: { type: 'pine', billboard: 'double', angle: 55, count: 16, start: 0.15, size: 3.6, sizeVariance: 0.4 },
};

// foliage gathered into flat, uneven pads that trail away from the prevailing wind (towards +x)
function windswept([x, y, z], T) {
  const t = Math.max(0, Math.min(1, (y - (T.cz - T.rz)) / (2 * T.rz)));
  const pad = Math.min(2, Math.floor(t * 3));
  const level = T.cz - T.rz + (pad + 0.55) * ((2 * T.rz) / 3);
  return [x + T.rx * [-0.2, 0.3, 0.05][pad], level + (y - level) * 0.4, z + T.rx * [0.12, -0.08, 0][pad]];
}

const SPECIES = {
  cypress: {
    preset: 'Oak Medium', options: MONTEREY, seeds: [1907, 5521], cutoff: 0.3, texture: 'pine', leafScale: 1.15, shape: windswept, trunk: 1.6,
    lods: [{ leaves: 1100, branches: [[8, 1], [5, 1], [3, 3]] }, { leaves: 300, branches: [[5, 2], [3, 4]] }],
  },
  oak: {
    preset: 'Oak Medium', seeds: [35729, 4211], cutoff: 0.5,
    lods: [{ leaves: 1000, branches: [[8, 1], [4, 2], [3, 3]] }, { leaves: 260, branches: [[5, 2], [3, 6]] }],
  },
  pine: {
    preset: 'Pine Medium', seeds: [13977, 90210], cutoff: 0.3, leafScale: 1.2,
    lods: [{ leaves: 1100, branches: [[8, 1], [3, 5]] }, { leaves: 300, branches: [[5, 3], [3, 10]] }],
  },
};

function generate(preset, seed, options = {}) {
  const tree = new Tree();
  tree.loadPreset(preset);
  tree.options.copy(options);
  tree.options.seed = seed;
  // note where each branch's rings start so they can be rebuilt with fewer triangles
  const branches = [], original = tree.generateBranch.bind(tree);
  tree.generateBranch = (b) => {
    branches.push({ level: b.level, start: tree.branches.verts.length / 3, rings: b.sectionCount + 1, segs: b.segmentCount });
    original(b);
  };
  tree.generate();
  return { branches, wood: tree.branches.verts, leaves: tree.leaves.verts, uvs: tree.leaves.uvs };
}

const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.floor(q * (list.length - 1))];
const chunk = (flat, n) => Array.from({ length: flat.length / n }, (_, i) => flat.slice(i * n, i * n + n));
const mean = (pts) => [0, 1, 2].map((k) => pts.reduce((s, p) => s + p[k], 0) / pts.length);
const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((c) => c / l); };

// map the raw tree into unit height so that its crown fills the collision ellipsoid
function fitter(raw, T) {
  const pts = chunk(raw.leaves, 3);
  const lo = quantile(pts.map((p) => p[1]), 0.005), hi = quantile(pts.map((p) => p[1]), 0.995);
  const wide = quantile(pts.map((p) => Math.hypot(p[0], p[2])), 0.97);
  const low = T.cz - T.rz, high = Math.min(1, T.cz + T.rz), k = T.rx / wide;
  return ([x, y, z]) => [x * k, y <= lo ? (y * low) / lo : low + ((y - lo) * (high - low)) / (hi - lo), z * k];
}

const q = (p, T) => Math.hypot(Math.hypot(p[0], p[2]) / T.rx, (p[1] - T.cz) / T.rz);

function wood(mesh, raw, fit, T, lod, girth = 1.25) {
  const bole = Math.min(T.trunkH, T.cz - T.rz);
  const trunk = raw.branches[0];
  const ringPoints = (b, r) => Array.from({ length: b.segs }, (_, j) => fit(raw.wood.slice((b.start + r * (b.segs + 1) + j) * 3, (b.start + r * (b.segs + 1) + j) * 3 + 3)));
  const radius = (pts, c) => pts.reduce((s, p) => s + Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]), 0) / pts.length;
  const foot = ringPoints(trunk, 0), trunkScale = (T.trunkR * girth) / radius(foot, mean(foot));
  for (const b of raw.branches) {
    const detail = lod.branches[b.level];
    if (!detail) continue;
    const [sides, step] = detail;
    const rings = [];
    for (let r = 0; r < b.rings - 1; r += step) rings.push(r);
    rings.push(b.rings - 1);
    const base = mesh.pos.length / 3;
    for (const r of rings) {
      const pts = ringPoints(b, r), c = mean(pts);
      let rad = radius(pts, c);
      const u = unit(pts[0].map((v, i) => v - c[i]));
      const quarter = pts[Math.round(b.segs / 4) % b.segs].map((v, i) => v - c[i]);
      const d = quarter.reduce((s, v, i) => s + v * u[i], 0);
      const v = unit(quarter.map((w, i) => w - d * u[i]));
      if (b === trunk) {
        rad *= trunkScale;
        // keep the lower trunk on the collision cylinder
        const off = Math.hypot(c[0], c[2]), max = T.trunkR * 0.5;
        if (c[1] < bole + 0.1 && off > max) { c[0] *= max / off; c[2] *= max / off; }
      }
      for (let j = 0; j <= sides; j++) {
        const a = (j / sides) * Math.PI * 2;
        const n = u.map((w, i) => w * Math.cos(a) + v[i] * Math.sin(a));
        let p = c.map((w, i) => w + n[i] * rad);
        p[1] = Math.max(0, p[1]);
        if (b !== trunk) {
          if (p[1] < bole && Math.hypot(p[0], p[2]) > T.trunkR * 1.8) p[1] = bole + 0.001;
          const out = q(p, T);
          if (p[1] > bole && out > 1.05) p = [(p[0] * 1.05) / out, T.cz + ((p[1] - T.cz) * 1.05) / out, (p[2] * 1.05) / out];
        }
        mesh.vert(p, n, 0, 0.7 + 0.3 * p[1], [0, 0]);
      }
    }
    for (let k = 0; k < rings.length - 1; k++)
      for (let j = 0; j < sides; j++) {
        const a = base + k * (sides + 1) + j, d = a + sides + 1;
        mesh.idx.push(a, d, a + 1, a + 1, d, d + 1);
      }
  }
}

function leaves(mesh, raw, fit, T, lod, scale = 1, shape = (p) => p) {
  // EZ-Tree emits each leaf as two crossed quads of four vertices
  const pairs = raw.leaves.length / 24;
  const keep = Math.min(pairs, lod.leaves), grow = Math.pow(pairs / keep, 0.45) * scale;
  for (let n = 0; n < keep; n++) {
    const pair = Math.floor((n * pairs) / keep);
    for (let card = 0; card < 2; card++) {
      const first = pair * 8 + card * 4;
      const corners = [0, 1, 2, 3].map((i) => fit(raw.leaves.slice((first + i) * 3, (first + i) * 3 + 3)));
      let c = shape(mean(corners), T), size = grow;
      const place = () => corners.map((p) => { const m = mean(corners); return c.map((v, i) => v + (p[i] - m[i]) * size); });
      let quad = place();
      while (quad.some((p) => q(p, T) > 1.08 || p[1] < 0)) {
        c = [c[0] * 0.96, T.cz + (c[1] - T.cz) * 0.96, c[2] * 0.96];
        size *= 0.96;
        quad = place();
      }
      // light the crown as one rounded mass rather than as loose flat cards
      const out = unit([c[0] / T.rx ** 2, (c[1] - T.cz) / T.rz ** 2, c[2] / T.rx ** 2]);
      const normal = unit([out[0], out[1] + 0.35, out[2]]);
      const ao = Math.min(1, 0.4 + 0.45 * Math.min(1, q(c, T)) + 0.2 * c[1]);
      const base = mesh.pos.length / 3;
      quad.forEach((p, i) => mesh.vert(p, normal, 1, ao, [raw.uvs[(first + i) * 2], 1 - raw.uvs[(first + i) * 2 + 1]]));
      mesh.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
}

const builder = () => ({
  pos: [], nrm: [], attr: [], uv: [], idx: [],
  vert(p, n, part, ao, uv) { this.pos.push(...p); this.nrm.push(...n); this.attr.push(part, ao); this.uv.push(...uv); },
});

// leaf texture: 512 px, colour stored as a ratio to the mean (0.5 = mean, linear) so biomes still set the hue,
// and bled into the transparent texels so that mipmaps have no dark or pale fringes
function leafTexture(name) {
  const src = PNG.sync.read(readFileSync(new URL(`${name}_color.png`, LEAVES)));
  const N = 512, f = src.width / N;
  const rgb = new Float64Array(N * N * 3), alpha = new Float64Array(N * N), known = new Uint8Array(N * N);
  const linear = (v) => Math.pow(v / 255, 2.2);
  const sum = [0, 0, 0];
  let weight = 0;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const i = y * N + x, c = [0, 0, 0];
      let a = 0;
      for (let dy = 0; dy < f; dy++)
        for (let dx = 0; dx < f; dx++) {
          const o = ((y * f + dy) * src.width + x * f + dx) * 4, w = src.data[o + 3] / 255;
          a += w;
          for (let k = 0; k < 3; k++) c[k] += linear(src.data[o + k]) * w;
        }
      alpha[i] = a / (f * f);
      if (a > 0) {
        known[i] = 1;
        for (let k = 0; k < 3; k++) { rgb[i * 3 + k] = c[k] / a; sum[k] += c[k]; }
        weight += a;
      }
    }
  const avg = sum.map((s) => s / weight);
  for (let pass = 0; pass < 24; pass++) {
    const next = [];
    for (let i = 0; i < N * N; i++) {
      if (known[i]) continue;
      const near = [i - 1, i + 1, i - N, i + N].filter((j) => known[j]);
      if (near.length) next.push([i, [0, 1, 2].map((k) => near.reduce((s, j) => s + rgb[j * 3 + k], 0) / near.length)]);
    }
    for (const [i, c] of next) { known[i] = 1; rgb.set(c, i * 3); }
  }
  const out = new PNG({ width: N, height: N });
  for (let i = 0; i < N * N; i++) {
    for (let k = 0; k < 3; k++) out.data[i * 4 + k] = known[i] ? Math.min(255, Math.round((rgb[i * 3 + k] / avg[k]) * 127.5)) : 128;
    out.data[i * 4 + 3] = Math.round(alpha[i] * 255);
  }
  return PNG.sync.write(out, { deflateLevel: 9 });
}

// trees.bin: uint32 header length, JSON header (space padded to 4 bytes), then per mesh
// float32 positions, normals, attributes, uvs and uint16 indices (padded to 4 bytes)
mkdirSync(OUT, { recursive: true });
const header = { types: {}, meshes: [] }, parts = [];
let offset = 0;
for (const [type, s] of Object.entries(SPECIES)) {
  const T = TREE_TYPES[type];
  header.types[type] = { variants: s.seeds.length, lods: s.lods.length, cutoff: s.cutoff };
  s.seeds.forEach((seed, variant) => {
    const raw = generate(s.preset, seed, s.options), fit = fitter(raw, T);
    s.lods.forEach((lod, level) => {
      const mesh = builder();
      wood(mesh, raw, fit, T, lod, s.trunk);
      leaves(mesh, raw, fit, T, lod, s.leafScale, s.shape);
      const verts = mesh.pos.length / 3;
      if (verts > 65535) throw new Error(`${type} lod${level}: ${verts} vertices do not fit 16-bit indices`);
      const floats = Buffer.from(Float32Array.from([...mesh.pos, ...mesh.nrm, ...mesh.attr, ...mesh.uv]).buffer);
      const idx = Buffer.alloc(Math.ceil((mesh.idx.length * 2) / 4) * 4);
      Buffer.from(Uint16Array.from(mesh.idx).buffer).copy(idx);
      header.meshes.push({ type, variant, lod: level, verts, indices: mesh.idx.length, offset });
      offset += floats.length + idx.length;
      parts.push(floats, idx);
      console.log(`${type} v${variant} lod${level}: ${mesh.idx.length / 3} triangles`);
    });
  });
  writeFileSync(new URL(`${type}-leaves.png`, OUT), leafTexture(s.texture || type));
}
let json = JSON.stringify(header);
json += ' '.repeat((4 - (json.length % 4)) % 4);
const length = Buffer.alloc(4);
length.writeUInt32LE(json.length);
writeFileSync(new URL('trees.bin', OUT), Buffer.concat([length, Buffer.from(json), ...parts]));
