import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCourse, Hole, CourseError } from '../js/course.js';

const raw = () => JSON.parse(readFileSync(new URL('../courses/lantern-bay.json', import.meta.url), 'utf8'));
const minimal = { holes: [{ par: 3, tee: [0, 0], pin: [0, 150], green: { shape: { type: 'circle', center: [0, 150], radius: 14 } } }] };

test('the sample course parses without warnings', () => {
  const c = parseCourse(raw());
  assert.equal(c.holes.length, 9);
  assert.deepEqual(c.warnings, []);
  assert.equal(c.sky.sunAzimuth, 215);
});

test('a minimal legacy course gets defaults and builds', () => {
  const c = parseCourse(JSON.stringify(minimal));
  assert.deepEqual([c.sky.sunAzimuth, c.sky.sunElevation, c.sky.clouds, c.sky.haze], [215, 38, 0.35, 0.35]);
  assert.ok(new Hole(c, 0, { seed: 1 }).trees.length >= 0);
});

test('invalid documents raise CourseError', () => {
  for (const bad of ['{', '{}', { holes: [] }, { units: 'cubits', holes: minimal.holes }]) assert.throws(() => parseCourse(bad), CourseError);
});

test('schema stays valid JSON', () => {
  JSON.parse(readFileSync(new URL('../course.schema.json', import.meta.url), 'utf8'));
});
