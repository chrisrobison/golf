import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCourse, Hole, SURF } from '../js/course.js';
import { buildChunk, grassKind, meshSampler, LAYERS, KIND, FLOATS, CUP_CLEAR } from '../js/gfx/grassField.js';
import { holePrint } from './fingerprint.mjs';
import { packDistanceMask, SAND_SCALE } from '../js/gfx/masks.js';

const course = parseCourse(readFileSync(new URL('../courses/lantern-bay.json', import.meta.url), 'utf8'));
const hole = (i) => new Hole(course, i, { seed: 1 });
const flat = () => 0;

function eachInstance(h, layer, x, y, r, fn) {
  const size = LAYERS[layer].chunk;
  for (let cy = Math.floor((y - r) / size); cy <= Math.floor((y + r) / size); cy++)
    for (let cx = Math.floor((x - r) / size); cx <= Math.floor((x + r) / size); cx++) {
      const c = buildChunk(h, layer, cx, cy, flat);
      for (let k = 0; k < c.count; k++) {
        const d = c.data.subarray(k * FLOATS, (k + 1) * FLOATS);
        fn(d[0], -d[2], d);
      }
    }
}

test('chunks are deterministic, sorted by rank, and independent of build order', () => {
  const h = hole(0);
  const a = buildChunk(h, 'near', 1, 30, flat);
  buildChunk(h, 'near', -4, 12, flat);
  assert.deepEqual(buildChunk(h, 'near', 1, 30, flat).data, a.data);
  assert.deepEqual(buildChunk(hole(0), 'near', 1, 30, flat).data, a.data);
  assert.ok(a.count > 100);
  for (let k = 1; k < a.count; k++) assert.ok(Math.floor(a.data[k * FLOATS + 4] * 256) >= Math.floor(a.data[(k - 1) * FLOATS + 4] * 256));
  assert.notDeepEqual(buildChunk(hole(1), 'near', 1, 30, flat).data, a.data);
});

test('no grass in sand, water, on the green or in the cup', () => {
  for (const i of [0, 1, 4, 7]) {
    const h = hole(i);
    const targets = [h.pin, ...h.spec.bunkers.slice(0, 3).map((b) => ({ x: b.center[0], y: b.center[1] })), ...h.spec.water.slice(0, 1).map((w) => ({ x: w.center[0], y: w.center[1] }))];
    let checked = 0;
    for (const t of targets)
      for (const layer of Object.keys(LAYERS))
        eachInstance(h, layer, t.x, t.y, 14, (x, y) => {
          checked++;
          const surf = h.surface(x, y);
          assert.ok(![SURF.SAND, SURF.WATER, SURF.GREEN].includes(surf), `hole ${i + 1} ${layer}: ${surf} at ${x},${y}`);
          assert.ok(Math.hypot(x - h.pin.x, y - h.pin.y) >= CUP_CLEAR - 1e-4);
        });
    assert.ok(checked > 1000);
  }
});

test('grass kind follows the gameplay surface', () => {
  const h = hole(0);
  const want = { [SURF.FAIRWAY]: [KIND.FAIRWAY], [SURF.TEE]: [KIND.TEE], [SURF.FIRST_CUT]: [KIND.FIRST_CUT], [SURF.FRINGE]: [KIND.FRINGE], [SURF.ROUGH]: [KIND.ROUGH, KIND.DEEP] };
  const seen = new Set();
  for (let y = -10; y < 380; y += 1.7)
    for (let x = -60; x < 60; x += 1.7) {
      const k = grassKind(h, x, y), s = h.surface(x, y);
      if (k < 0 || !want[s]) continue;
      assert.ok(want[s].includes(k), `${s} → kind ${k} at ${x},${y}`);
      seen.add(s);
    }
  assert.equal(seen.size, 5);
});

test('building grass leaves gameplay state untouched', () => {
  const h = hole(2), before = JSON.stringify(holePrint(h));
  for (const layer of Object.keys(LAYERS)) eachInstance(h, layer, 0, 200, 30, () => {});
  assert.equal(JSON.stringify(holePrint(h)), before);
});

test('mesh sampler matches the drawn triangles', () => {
  const s = meshSampler([0, 1, 3], [0, 2], new Float32Array([0, 1, 1, 2, 5, 3]));
  assert.equal(s(0, 0), 0);
  assert.equal(s(1, 2), 5);
  assert.equal(s(0.5, 0), 0.5);
  assert.equal(s(0.5, 1), 1.5); // on the diagonal shared by both triangles
  assert.equal(s(0.25, 0.5), 0.75);
  assert.deepEqual([s.dx, s.dy], [1, 1]);
});

test('bunker distance texture is negative inside and positive outside', () => {
  const h = hole(0), m = packDistanceMask(h), G = h.grid, b = h.spec.bunkers[0];
  const at = (x, y) => (m[(Math.floor((y - G.minY) / G.res) * G.W + Math.floor((x - G.minX) / G.res)) * 4 + 1] - 128) / SAND_SCALE;
  assert.ok(at(b.center[0], b.center[1]) < -2);
  assert.ok(at(b.center[0] + 40, b.center[1]) > 2.5);
});
