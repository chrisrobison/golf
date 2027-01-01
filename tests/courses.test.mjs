// The course picker's list: every entry matches its file, has a picture, and real ones sit on the map.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { COURSES } from '../js/courses.js';
import { parseCourse, Hole, SURF } from '../js/course.js';
import { project, MAP_WIDTH, MAP_HEIGHT } from '../js/usmap.js';

const at = (p) => new URL('../' + p, import.meta.url);

test('picker entries match their course files and have pictures', () => {
  for (const c of COURSES) {
    const course = parseCourse(readFileSync(at(c.file), 'utf8'));
    assert.equal(course.holes.length, c.holes, c.file);
    assert.equal(course.holes.reduce((a, h) => a + h.par, 0), c.par, c.file);
    assert.ok(existsSync(at(c.file.replace('courses/', 'courses/thumbs/').replace('.json', '.jpeg'))), c.file);
  }
});

test('real courses have a place on the map', () => {
  for (const c of COURSES.filter((c) => c.real)) {
    const [x, y] = project(...c.at);
    assert.ok(x > 0 && x < MAP_WIDTH && y > 0 && y < MAP_HEIGHT, c.file);
  }
});

test('a mapped sea keeps its level, and a ball that reaches it is in the water', () => {
  const course = parseCourse(readFileSync(new URL('../courses/pebble-beach.json', import.meta.url), 'utf8'));
  assert.deepEqual(course.warnings, []);
  const h = new Hole(course, 6, { seed: 1 }); // the 7th, out on its headland
  const level = h.spec.scenery.distant.level * course.U;
  assert.ok(Number.isFinite(level));
  let wet = 0;
  for (let y = h.grid.minY; y < h.grid.maxY; y += 5)
    for (let x = h.grid.minX; x < h.grid.maxX; x += 5) if (h.surface(x, y) === SURF.WATER) wet++;
  assert.ok(wet > 50, `${wet} wet samples`);
  for (const t of h.trees) assert.ok(t.z > level, 'a tree stands in the sea');
});
