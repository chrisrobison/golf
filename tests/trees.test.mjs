import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCourse, Hole, TREE_TYPES } from '../js/course.js';
import { simulate } from '../js/physics.js';
import { buildTree, VARIANTS, LODS } from '../js/gfx/treeMeshes.js';
import { parseModels } from '../js/gfx/treeModels.js';

const NEW = Object.keys(TREE_TYPES);
const verts = (mb) => Array.from({ length: mb.pos.length / 3 }, (_, i) => ({ p: mb.pos.slice(i * 3, i * 3 + 3), part: mb.attr[i * 2] }));

function segDist(p, c) {
  const a = c.slice(0, 3), e = [c[3] - c[0], c[4] - c[1], c[5] - c[2]], w = p.map((v, i) => v - a[i]);
  const u = Math.max(0, Math.min(1, (w[0] * e[0] + w[1] * e[1] + w[2] * e[2]) / (e[0] ** 2 + e[1] ** 2 + e[2] ** 2)));
  return Math.hypot(w[0] - e[0] * u, w[1] - e[1] * u, w[2] - e[2] * u);
}

test('drawn silhouettes agree with the collision shapes', () => {
  for (const type of NEW)
    for (let lod = 0; lod < LODS; lod++)
      for (let v = 0; v < VARIANTS; v++) {
        const T = TREE_TYPES[type], mb = buildTree(type, lod, v), all = verts(mb), label = `${type} lod${lod} v${v}`;
        assert.ok(all.length > 0 && all.length < 65536 && mb.idx.every((i) => i < all.length), label);
        if (T.capsules) {
          for (const { p } of all) assert.ok(T.capsules.some((c) => segDist(p, c) <= c[6] * 1.02), `${label}: ${p} outside capsules`);
          continue;
        }
        const q = ({ p }) => Math.hypot(Math.hypot(p[0], p[2]) / T.rx, (p[1] - T.cz) / T.rz);
        const leaves = all.filter((a) => a.part === 1);
        const worst = Math.max(...leaves.map(q));
        assert.ok(worst <= 1.1001, `${label}: foliage reaches ${worst.toFixed(2)} of the ellipsoid`);
        // and the collision volume is not mostly empty air: foliage spans most of its width and height
        const wide = Math.max(...leaves.map((a) => Math.hypot(a.p[0], a.p[2])));
        const top = Math.max(...leaves.map((a) => a.p[1])), low = Math.min(...leaves.map((a) => a.p[1]));
        assert.ok(wide >= T.rx * 0.85, `${label}: width ${(wide / T.rx).toFixed(2)}`);
        const tall = (top - low) / (2 * T.rz);
        assert.ok(tall >= 0.75, `${label}: height ${tall.toFixed(2)}`);
        // below the crown, the trunk stays near the collision cylinder (roots may flare at the foot)
        const bole = Math.min(T.trunkH, T.cz - T.rz);
        for (const { p, part } of all) if (part === 0 && p[1] > 0.02 && p[1] < bole) assert.ok(Math.hypot(p[0], p[2]) <= T.trunkR * 1.9, `${label}: trunk ${(Math.hypot(p[0], p[2]) / T.trunkR).toFixed(2)}`);
      }
});

const generated = () => {
  const file = readFileSync(new URL('../assets/trees/trees.bin', import.meta.url));
  return parseModels(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
};

test('generated models agree with the collision shapes', () => {
  for (const [type, model] of Object.entries(generated()))
    for (const m of Object.values(model.meshes)) {
      const T = TREE_TYPES[type], all = verts(m), label = `${type} lod${m.lod} v${m.variant}`;
      assert.ok(m.idx.every((i) => i < m.verts) && m.uv.length === m.verts * 2, label);
      const leaves = all.filter((a) => a.part === 1);
      const worst = Math.max(...leaves.map((a) => Math.hypot(Math.hypot(a.p[0], a.p[2]) / T.rx, (a.p[1] - T.cz) / T.rz)));
      assert.ok(worst <= 1.1001, `${label}: foliage reaches ${worst.toFixed(2)} of the ellipsoid`);
      assert.ok(Math.max(...leaves.map((a) => Math.hypot(a.p[0], a.p[2]))) >= T.rx * 0.85, `${label}: too narrow`);
      const ys = leaves.map((a) => a.p[1]);
      assert.ok(Math.max(...ys) - Math.min(...ys) >= 1.5 * T.rz, `${label}: too short`);
      const bole = Math.min(T.trunkH, T.cz - T.rz);
      for (const { p, part } of all) if (part === 0 && p[1] > 0.02 && p[1] < bole) assert.ok(Math.hypot(p[0], p[2]) <= T.trunkR * 1.9, `${label}: trunk ${(Math.hypot(p[0], p[2]) / T.trunkR).toFixed(2)}`);
    }
});

const course = () => parseCourse(readFileSync(new URL('./archetypes.course.json', import.meta.url), 'utf8'));

test('new archetypes parse, place and keep deterministic dimensions', () => {
  const a = new Hole(course(), 0, { seed: 1 }), b = new Hole(course(), 0, { seed: 1 });
  assert.deepEqual(a.trees.map((t) => t.type), ['oak', 'pine', 'poplar', 'cypress', 'willow', 'palm', 'shrub', 'cactus']);
  assert.deepEqual(a.trees, b.trees);
  assert.equal(a.trees.filter((t) => t.capsules).length, 1);
});

test('a ball driven at a cactus column or arm is deflected, and passes between them', () => {
  const hole = new Hole(course(), 0, { seed: 1 }), c = hole.trees.find((t) => t.type === 'cactus');
  const shoot = (x, z) => simulate(hole, { x, y: c.y - 6, z: c.z + z }, { putt: false, speed: 60, bearing: 0, elev: 0.02, spin: 0, tilt: 0 }, { seed: 2 });
  assert.ok(shoot(c.x, 3).events.some((e) => e.type === 'tree'), 'column');
  const arm = c.capsules[2];
  assert.ok(shoot((arm.a[0] + arm.b[0]) / 2, (arm.a[2] + arm.b[2]) / 2 - c.z - 0.2).events.some((e) => e.type === 'tree'), 'arm');
  assert.ok(!shoot(c.x + 2.5, 3).events.some((e) => e.type === 'tree'), 'clear');
});

test('understory adds shrubs without moving any other tree', () => {
  const raw = JSON.parse(readFileSync(new URL('../courses/lantern-bay.json', import.meta.url), 'utf8'));
  const base = new Hole(parseCourse(raw), 2, { seed: 1 }).trees;
  raw.scenery.understory = 0.5;
  const more = new Hole(parseCourse(raw), 2, { seed: 1 }).trees;
  assert.ok(more.length > base.length);
  assert.deepEqual(more.slice(0, base.length), base);
  assert.ok(more.slice(base.length).every((t) => t.type === 'shrub'));
});

test('reeds grow only on dry banks away from the line of play', async () => {
  const { buildChunk, lineDistance, KIND, FLOATS } = await import('../js/gfx/grassField.js');
  const raw = JSON.parse(readFileSync(new URL('../courses/lantern-bay.json', import.meta.url), 'utf8'));
  const hole = new Hole(parseCourse(raw), 4, { seed: 1 }); // island green
  let reeds = 0;
  for (let cy = -2; cy < 16; cy++)
    for (let cx = -6; cx < 6; cx++) {
      const c = buildChunk(hole, 'flora', cx, cy, (x, y) => hole.height(x, y));
      for (let i = 0; i < c.count; i++) {
        const o = i * FLOATS, x = c.data[o], y = -c.data[o + 2];
        if (c.data[o + 6] !== KIND.REED) continue;
        reeds++;
        assert.ok(hole.sample(hole.m.water, x, y) <= 0.5 && lineDistance(hole, x, y) >= 21.9);
      }
    }
  assert.ok(reeds > 20, `only ${reeds} reeds`);
});
