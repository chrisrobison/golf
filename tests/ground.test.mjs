import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as M from '../js/editor/model.js';
import * as Ground from '../js/editor/ground.js';
import { parseCourse, Hole } from '../js/course.js';
import { simulate } from '../js/physics.js';

const build = (c, i = 0) => new Hole(parseCourse(c), i, { seed: 1 });
const flatGrid = () => ({ origin: [-60, -40], spacing: 4, scale: 0.01, heights: Array.from({ length: 111 }, () => new Array(31).fill(1000)) });
const gridCourse = () => ({ name: 'G', holes: [{ ...M.newHole(1), terrain: { grid: flatGrid() } }] });
const yd = 0.9144;

test('brushes change a copy of the grid and the built ground follows', () => {
  const c = gridCourse(), grid = c.holes[0].terrain.grid;
  const up = Ground.brushGrid(grid, [[0, 180]], { mode: 'raise', radius: 16, strength: 3 });
  assert.notEqual(up, grid);
  assert.equal(grid.heights[55][15], 1000);
  assert.equal(up.heights[55][15], 1300);
  const before = build(c).height(0, 180 * yd);
  c.holes[0].terrain.grid = up;
  const hole = build(c);
  assert.ok(Math.abs(hole.height(0, 180 * yd) - before - 3 * yd) < 0.2);
  const down = Ground.brushGrid(up, [[0, 180]], { mode: 'lower', radius: 16, strength: 3 });
  assert.equal(down.heights[55][15], 1000);
  const soft = Ground.brushGrid(up, [[0, 180]], { mode: 'smooth', radius: 16 });
  assert.ok(soft.heights[55][15] < 1300 && soft.heights[55][15] > 1000);
  const level = Ground.brushGrid(up, [[20, 180], [0, 180]], { mode: 'flatten', radius: 12 });
  assert.equal(level.heights[55][15], 1000);
  assert.equal(Ground.brushGrid(grid, [[0, 180]], { mode: 'smooth', radius: 16 }), grid, 'no change, same object');
});

test('a stroke does not depend on how many points it has', () => {
  const g = flatGrid(), o = { mode: 'raise', radius: 10, strength: 2 };
  assert.deepEqual(Ground.brushGrid(g, [[0, 100], [0, 140]], o), Ground.brushGrid(g, [[0, 100], [0, 110], [0, 125], [0, 140]], o));
});

test('hills and height points: a hole takes over the course list before changing it', () => {
  const c = { terrain: { undulation: 0, surround: 0, hills: [{ center: [50, 50], radius: 20, height: 2 }] }, holes: [M.newHole(1), M.newHole(2)] };
  Ground.addHill(c, c.holes[0], [0, 180], 30, 5);
  Ground.addHeight(c, c.holes[0], [20, 100], 4);
  assert.equal(c.terrain.hills.length, 1);
  assert.equal(c.holes[0].terrain.hills.length, 2);
  assert.equal(c.holes[1].terrain, undefined);
  assert.ok(build(c).height(0, 180 * yd) > 3);
  M.setPoint(c.holes[0], { kind: 'hill', i: 1 }, [5, 170]);
  assert.deepEqual(M.pointOf(c.holes[0], { kind: 'hill', i: 1 }, c), [5, 170]);
  M.removeFeature(c.holes[0], { kind: 'hill', i: 1 });
  assert.equal(c.holes[0].terrain.hills.length, 1);
});

test('the green report matches what a rolling ball does', () => {
  const at = (percent) => {
    const c = { terrain: { undulation: 0, surround: 0 }, holes: [M.newHole(1)] };
    c.holes[0].green.slope = { toward: 180, percent };
    c.holes[0].green.shape = { type: 'circle', center: [0, 358], radius: 30 };
    c.holes[0].pin = [20, 358];
    const hole = build(c), r = Ground.greenReport(hole);
    const start = { x: 0, y: 372 * yd, z: hole.height(0, 372 * yd) + 0.021 };
    const res = simulate(hole, start, { putt: true, speed: 0.5, bearing: Math.PI, elev: 0, spin: 0, tilt: 0 }, {});
    return { r, travelled: start.y - res.rest.y };
  };
  const gentle = at(2), steep = at(11);
  assert.ok(Math.abs(gentle.r.overall - 2) < 0.2 && gentle.r.over === 0);
  assert.ok(steep.r.limit > 6 && steep.r.limit < 9);
  assert.ok(steep.r.over > 0.8);
  assert.ok(gentle.travelled < 4 && steep.travelled > 12, `${gentle.travelled} ${steep.travelled}`);
});

test('contours are added to the green and can be removed', async () => {
  const c = JSON.parse(await readFile(new URL('../courses/lincoln-park.json', import.meta.url)));
  const h = c.holes[0], pin = h.pin;
  const before = build(c).height(pin[0] * yd, pin[1] * yd);
  Ground.addContour(h, pin, 5, 0.3);
  assert.ok(build(c).height(pin[0] * yd, pin[1] * yd) - before > 0.2);
  M.removeFeature(h, { kind: 'contour', i: h.green.contours.length - 1 });
  assert.equal(h.green.contours.length, 0);
});
