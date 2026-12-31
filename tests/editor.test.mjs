import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as M from '../js/editor/model.js';
import { parseCourse, Hole, SURF, normShape } from '../js/course.js';
import { courseText } from '../js/import/build.js';

const load = async (name) => JSON.parse(await readFile(new URL(`../courses/${name}.json`, import.meta.url)));
const plain = () => ({ name: 'T', unknownTop: { a: 1 }, holes: [{ ...M.newHole(1), mine: 'keep' }] });

test('clone shares terrain grids and copies everything else', () => {
  const grid = { origin: [0, 0], spacing: 4, heights: [[1, 2], [3, 4]] };
  const c = { holes: [{ terrain: { grid, hills: [] } }] };
  const d = M.cloneCourse(c);
  assert.equal(d.holes[0].terrain.grid, grid);
  assert.notEqual(d.holes[0].terrain.hills, c.holes[0].terrain.hills);
});

test('undo and redo', () => {
  const h = new M.History(plain());
  h.remember();
  h.course.holes[0].par = 5;
  assert.equal(h.undo(), true);
  assert.equal(h.course.holes[0].par, 4);
  h.redo();
  assert.equal(h.course.holes[0].par, 5);
});

test('every edit leaves a playable course and unknown data alone', () => {
  const c = plain(), h = c.holes[0];
  M.addFeature(h, 'water', [[40, 100], [60, 100], [60, 130]]);
  M.addFeature(h, 'bunker', [[-20, 330], [-10, 330], [-10, 340]]);
  M.addFeature(h, 'forest', [[50, 200], [90, 200], [90, 260]]);
  M.addFeature(h, 'clearing', [[-90, 200], [-50, 200], [-50, 260]]);
  M.addTree(h, [30, 40], 'pine');
  M.addAim(h, [20, 200]);
  M.setPoint(h, { kind: 'pin' }, [2.04, 356]);
  M.setPoint(h, { kind: 'tee' }, [1, 1]);
  M.setAutoTrees(h, false);
  const parsed = parseCourse(c);
  assert.deepEqual(parsed.warnings, []);
  const hole = new Hole(parsed, 0, { seed: 1 });
  assert.equal(hole.trees.filter((t) => t.type === 'pine').length >= 1, true);
  assert.equal(hole.surface(55 * 0.9144, 108 * 0.9144), SURF.WATER);
  assert.equal(h.mine, 'keep');
  assert.deepEqual(c.unknownTop, { a: 1 });
  assert.deepEqual(h.pin, [2, 356]);
});

test('aim points are inserted in order, moved from hole.aim, and removed', () => {
  const h = { ...M.newHole(1), aim: [0, 200] };
  M.addAim(h, [5, 80]);
  assert.deepEqual(h.tee.aim, [[5, 80], [0, 200]]);
  assert.equal('aim' in h, false);
  M.removeFeature(h, { kind: 'aim', i: 0 });
  M.removeFeature(h, { kind: 'aim', i: 0 });
  assert.equal('aim' in h.tee, false);
});

test('moving a green takes the flag and contours; a new outline keeps the surface settings', () => {
  const h = M.newHole(1);
  h.green = { type: 'circle', center: [0, 358], radius: 12, slope: { toward: 180, percent: 2 }, contours: [{ center: [2, 360], radius: 3 }] };
  M.moveShape(h, { kind: 'green' }, 10, -5);
  assert.deepEqual([h.green.center, h.pin, h.green.contours[0].center], [[10, 353], [10, 355], [12, 355]]);
  M.addFeature(h, 'green', [[0, 340], [20, 340], [20, 370]]);
  assert.equal(h.green.slope.percent, 2);
  assert.equal(h.green.shape.points.length, 3);
  assert.equal('radius' in h.green, false);
});

test('handles reshape ellipses, circles, polygons and paths', () => {
  const e = { type: 'ellipse', center: [0, 0], size: [10, 20] };
  const by = (s, type) => M.handles(s).find((h) => h.type === type);
  M.dragHandle(e, by(e, 'length'), [15, 0]);
  assert.deepEqual([e.size, e.angle], [[10, 30], 90]);
  const c = { type: 'circle', center: [0, 0], radius: 4 };
  M.dragHandle(c, by(c, 'radius'), [0, 9]);
  assert.equal(c.radius, 9);
  const p = { type: 'path', width: 20, points: [[0, 0], [0, 100]] };
  assert.equal(M.insertVertex(p, 0), 1);
  assert.deepEqual(p.points[1], [0, 50]);
  assert.equal(M.removeVertex(p, 1), true);
  assert.equal(M.removeVertex(p, 1), false);
  M.toPolygon(p);
  assert.ok(normShape(p, 1, 'p').sdf(5, 50) < 0);
  M.toPolygon(c, normShape(c, 1, 'c').outline);
  assert.equal(c.type, 'polygon');
});

test('a single fairway object becomes a list when edited', () => {
  const h = M.newHole(1);
  h.fairway = h.fairways[0];
  delete h.fairways;
  M.moveShape(h, { kind: 'fairway', i: 0 }, 1, 0);
  assert.equal(h.fairways[0].points[0][0], 1);
  assert.equal('fairway' in h, false);
});

test('holes can be added, duplicated and removed, but not the last one', () => {
  const c = M.newCourse();
  assert.equal(M.removeHole(c, 0), false);
  M.addHole(c, 0);
  c.holes[0].handicap = 3;
  M.duplicateHole(c, 0);
  assert.deepEqual(c.holes.map((h) => h.number), [1, 3, 2]);
  assert.equal('handicap' in c.holes[1], false);
  assert.equal(M.removeHole(c, 1), true);
  parseCourse(c);
});

test('an imported course survives an edit and export with its grids and licence', async () => {
  const src = await load('golden-gate-park');
  const c = M.cloneCourse(src);
  M.addTree(c.holes[0], [5, 5], 'oak');
  c.holes[0].name = '@@0';
  const out = JSON.parse(courseText(c));
  assert.equal(out.license, 'ODbL-1.0');
  assert.equal(out.attribution, src.attribution);
  assert.equal(out.holes[0].name, '@@0');
  assert.deepEqual(out.holes.map((h) => h.terrain.grid), src.holes.map((h) => h.terrain.grid));
  assert.deepEqual(out.holes[0].geo, src.holes[0].geo);
});
