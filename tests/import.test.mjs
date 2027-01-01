// The real-course importer and the terrain grid it writes. No network: everything is built here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCourse, Hole, SURF } from '../js/course.js';
import { gridSampler, gridProblem } from '../js/terrainGrid.js';
import { projector, simplifyRing, assembleRings, inPolygon, clipRing, seaRings } from '../js/import/geo.js';
import { classify, ringsOf, searchQuery } from '../js/import/osm.js';
import { parseTiff, demSampler } from '../js/import/dem.js';
import { fetchRetry } from '../js/import/fetch.js';
import { buildCourse, courseText } from '../js/import/build.js';

// ------------------------------------------------------------------ terrain grid
const plane = { origin: [-10, -10], spacing: 10, scale: 0.5, heights: [0, 1, 2, 3, 4].map((j) => [0, 1, 2, 3, 4].map((i) => 2 * i + 4 * j)) };

test('grid: passes through its samples, is linear on a plane, scales units', () => {
  const h = gridSampler(plane, 1);
  assert.equal(h(-10, -10), 0);
  assert.equal(h(10, 0), 0.5 * (2 * 2 + 4 * 1));
  assert.ok(Math.abs(h(5, 5) - 0.5 * (2 * 1.5 + 4 * 1.5)) < 1e-9);
  assert.equal(gridSampler(plane, 0.5)(5, 0), h(10, 0) / 2); // x = 10 units, U = 0.5
});

test('grid: stays finite and continuous outside its extent', () => {
  const h = gridSampler(plane, 1);
  assert.ok(Math.abs(h(30.001, 0) - h(29.999, 0)) < 0.01);
  for (const [x, y] of [[-1e6, 0], [0, 1e6], [500, -500]]) assert.ok(Number.isFinite(h(x, y)));
});

test('grid: bad grids are rejected with a warning, not an error', () => {
  assert.equal(gridProblem(plane), null);
  for (const bad of [null, { ...plane, spacing: 0 }, { ...plane, heights: [[1, 2], [1]] }, { ...plane, heights: [[1, 'a'], [1, 2]] }, { ...plane, origin: 1 }]) assert.ok(gridProblem(bad));
  const course = parseCourse({ holes: [{ tee: [0, 0], pin: [0, 150], green: { center: [0, 150], radius: 12 }, terrain: { grid: { origin: [0, 0], spacing: -1, heights: [] } } }] });
  assert.match(course.warnings.join(), /terrain\.grid/);
  assert.equal(course.holes[0].terrain.grid, null);
});

test('grid: drives the ground and the green, with no invented undulation', () => {
  const heights = Array.from({ length: 61 }, (_, j) => Array.from({ length: 31 }, () => j * 10)); // climbs 2 %
  const hole = new Hole(parseCourse({ units: 'meters', holes: [{ tee: [0, 0], pin: [0, 150], green: { center: [0, 150], radius: 12 }, terrain: { grid: { origin: [-150, -100], spacing: 10, scale: 0.02, heights } } }] }), 0, { seed: 1 });
  const ground = (y) => (y + 100) * 0.02;
  for (const y of [40, 90, 148, 153]) assert.ok(Math.abs(hole.height(0, y) - ground(y)) < 0.02, `height at ${y}`);
});

// ------------------------------------------------------------------ pieces of the importer
test('geometry: projection, ring joining and simplification', () => {
  const P = projector(37.78, -122.5);
  const [lat, lon] = P.from(...P.to(37.785, -122.495));
  assert.ok(Math.abs(lat - 37.785) < 1e-9 && Math.abs(lon + 122.495) < 1e-9);
  const rings = assembleRings([[[0, 0], [10, 0], [10, 10]], [[0, 0], [0, 10], [10, 10]]]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 4);
  const circle = Array.from({ length: 100 }, (_, i) => [20 * Math.cos(i / 15.915), 20 * Math.sin(i / 15.915)]);
  const s = simplifyRing(circle, 0.5);
  assert.ok(s.length >= 8 && s.length < 40);
  assert.ok(inPolygon([0, 0], s));
});

test('osm: multipolygon outlines and tags are sorted into features', () => {
  const g = (pts) => pts.map(([lat, lon]) => ({ lat, lon }));
  const square = [[0, 0], [0, 0.001], [0.001, 0.001], [0.001, 0], [0, 0]];
  const rel = { type: 'relation', id: 1, tags: { golf: 'fairway' }, members: [{ role: 'outer', geometry: g(square.slice(0, 3)) }, { role: 'outer', geometry: g(square.slice(2)) }, { role: 'inner', geometry: g(square) }] };
  assert.equal(ringsOf(rel).length, 1);
  const f = classify([rel, { type: 'node', id: 2, lat: 0, lon: 0, tags: { natural: 'tree' } }, { type: 'way', id: 3, tags: { golf: 'hole', ref: '1' }, geometry: g(square.slice(0, 2)) }]);
  assert.deepEqual([f.fairways.length, f.trees.length, f.holes.length], [1, 1, 1]);
  assert.equal(searchQuery('Lincoln"];node(1);["Park').includes('"];node'), false);
});

// a little-endian, uncompressed Float32 GeoTIFF in one strip
function tiff(width, height, values, west, north, d) {
  const tags = [[256, 3, [width]], [257, 3, [height]], [258, 3, [32]], [259, 3, [1]], [273, 4, [0]], [277, 3, [1]], [278, 3, [height]], [339, 3, [3]], [33550, 12, [d, d, 0]], [33922, 12, [0, 0, 0, west, north, 0]]];
  const extra = 8 + 2 + tags.length * 12 + 4, dataAt = extra + 72;
  const v = new DataView(new ArrayBuffer(dataAt + values.length * 4));
  v.setUint16(0, 0x4949); v.setUint16(2, 42, true); v.setUint32(4, 8, true); v.setUint16(8, tags.length, true);
  let at = extra;
  tags.forEach(([tag, type, val], i) => {
    const e = 10 + i * 12;
    v.setUint16(e, tag, true); v.setUint16(e + 2, type, true); v.setUint32(e + 4, val.length, true);
    if (type === 12) { v.setUint32(e + 8, at, true); for (const x of val) { v.setFloat64(at, x, true); at += 8; } }
    else if (type === 3) v.setUint16(e + 8, val[0], true);
    else v.setUint32(e + 8, tag === 273 ? dataAt : val[0], true);
  });
  values.forEach((x, i) => v.setFloat32(dataAt + i * 4, x, true));
  return v.buffer;
}

test('dem: reads a GeoTIFF and samples it by position', () => {
  const s = demSampler(parseTiff(tiff(3, 2, [1, 2, 3, 11, 12, 13], -122, 38, 0.01)));
  assert.ok(Math.abs(s(37.995, -121.995) - 1) < 1e-6); // centre of the first pixel
  assert.ok(Math.abs(s(37.99, -121.99) - 6.5) < 1e-6);
  assert.equal(s(39, -121.99), null);
  assert.throws(() => parseTiff(new TextEncoder().encode('<html>504</html>').buffer), /TIFF/);
});

test('fetch: retries gateway time-outs, then caches', async () => {
  const store = new Map(), cache = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) };
  let calls = 0;
  const fetchFn = async () => (++calls < 3 ? { ok: false, status: 504 } : { ok: true, arrayBuffer: async () => new Uint8Array([7]).buffer });
  const opts = { cache, fetchFn, sleep: async () => {} };
  assert.deepEqual([...(await fetchRetry('http://a.test/x', opts))], [7]);
  await fetchRetry('http://a.test/x', opts);
  assert.equal(calls, 3);
  await assert.rejects(fetchRetry('http://a.test/y', { fetchFn: async () => ({ ok: false, status: 400 }), sleep: async () => {} }), /HTTP 400/);
});

// ------------------------------------------------------------------ a whole course
const P = projector(37.78, -122.5);
const ll = (pts) => pts.map(([x, y]) => P.from(x, y));
const disc = (x, y, r) => ll(Array.from({ length: 16 }, (_, i) => [x + r * Math.cos(i * Math.PI / 8), y + r * Math.sin(i * Math.PI / 8)]));
const area = (x, y, r, id) => ({ id, ring: disc(x, y, r), tags: {} });
// hole 1 runs east and climbs; hole 2 is mapped backwards and has no green polygon or par
const features = {
  holes: [{ id: 'h1', line: ll([[0, 0], [300, 0]]), tags: { ref: '1', par: '4' } }, { id: 'h2', line: ll([[0, 80], [130, 80]]).reverse(), tags: { ref: '2' } }],
  greens: [area(300, 0, 14, 'g1')], fairways: [area(160, 0, 25, 'f1')], tees: [area(0, 0, 5, 't1')], bunkers: [area(285, 18, 5, 'b1')],
  pins: [{ id: 'p', at: P.from(302, 1) }], water: [], woods: [], treeRows: [], trees: [{ at: P.from(100, 40), tags: {} }], coast: [],
};
const outlines = [ll([[-60, -60], [360, -60], [360, 140], [-60, 140]])];
const slope = (lat, lon) => 20 + P.to(lat, lon)[0] * 0.02;

test('build: per-hole frames, yardage, heights and honest notes', () => {
  const { course, report } = buildCourse({ name: 'Test', outlines, features, elevation: slope });
  assert.match(course.attribution, /OpenStreetMap/);
  const [a, b] = course.holes;
  assert.deepEqual(a.tee.position, [0, 0]);
  assert.ok(Math.abs(a.pin[0]) < 1 && Math.abs(a.pin[1] - 302 / 0.9144) < 2, 'pin is straight up +y');
  assert.equal(a.geo.bearing, 89.81);
  assert.equal(report.holes[0].yards, Math.round(Math.hypot(302, 1) / 0.9144));
  assert.equal(a.wind.from, 180); // a westerly blows from behind-right of an east-facing hole's frame
  const notes = b.geo.notes.join(' ');
  for (const re of [/green to tee/, /No green/, /Par is not mapped/, /Handicap/]) assert.match(notes, re);
  assert.equal(a.handicap, undefined);

  const parsed = parseCourse(courseText(course));
  assert.deepEqual(parsed.warnings, []);
  const hole = new Hole(parsed, 0, { seed: 1 });
  assert.equal(hole.surface(hole.tee.x, hole.tee.y), SURF.TEE);
  assert.equal(hole.surface(hole.pin.x, hole.pin.y), SURF.GREEN);
  assert.ok(Math.abs(hole.height(0, 150) - hole.height(0, 50) - 2) < 0.1, '2 % climb survives');
});

test('build: a green too steep to hold a ball is smoothed in the ground', () => {
  const steep = (lat, lon) => 20 + P.to(lat, lon)[0] * 0.08;
  const { course } = buildCourse({ name: 'Steep', outlines, features, elevation: steep });
  assert.match(course.holes[0].geo.notes.join(), /too steep/);
  const hole = new Hole(parseCourse(course), 0, { seed: 1 });
  const { x, y } = hole.pin;
  assert.ok(Math.abs(hole.height(x, y + 2) - hole.height(x, y - 2)) / 4 < 0.035);
});

// ------------------------------------------------------------------ the shipped imports
for (const [file, holes, par] of [['lincoln-park', 18, 69], ['golden-gate-park', 9, 27]]) {
  test(`${file}: loads cleanly, is credited, and every hole starts and ends on grass`, () => {
    const course = parseCourse(readFileSync(new URL(`../courses/${file}.json`, import.meta.url), 'utf8'));
    assert.deepEqual(course.warnings, []);
    assert.match(course.attribution, /OpenStreetMap contributors \(ODbL\)/);
    assert.equal(course.holes.length, holes);
    assert.equal(course.holes.reduce((s, h) => s + h.par, 0), par);
    for (let i = 0; i < holes; i++) {
      const h = new Hole(course, i, { seed: 1 });
      assert.equal(h.surface(h.tee.x, h.tee.y), SURF.TEE, `hole ${i + 1} tee`);
      assert.equal(h.surface(h.pin.x, h.pin.y), SURF.GREEN, `hole ${i + 1} pin`);
    }
  });
}

test('geometry: a long lake is trimmed to the window round a hole', () => {
  const ring = [[-5000, -2], [5000, -2], [5000, 2], [-5000, 2]];
  const cut = clipRing(ring, [-100, -100, 100, 100]);
  assert.deepEqual([Math.min(...cut.map((p) => p[0])), Math.max(...cut.map((p) => p[0]))], [-100, 100]);
  assert.equal(clipRing(ring, [-100, 50, 100, 100]).length, 0);
});

test('the sea is on the right of a coastline, across the box or round a headland', () => {
  const box = [0, 0, 100, 100];
  // heading north: sea to the east
  const [east] = seaRings([[[60, -10], [60, 110]]], box);
  assert.ok(inPolygon([80, 50], east) && !inPolygon([40, 50], east));
  // a headland from the south, in two pieces: water to the west, north and east of it
  const [round] = seaRings([[[70, -10], [70, 60]], [[70, 60], [30, 60], [30, -10]]], box);
  for (const p of [[10, 30], [50, 80], [90, 30]]) assert.ok(inPolygon(p, round), String(p));
  assert.ok(!inPolygon([50, 30], round));
  assert.deepEqual(seaRings([[[200, 0], [200, 100]]], box), []);
});
