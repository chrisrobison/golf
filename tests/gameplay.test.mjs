import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCourse, Hole } from '../js/course.js';
import { coursePrint, holePrint, COURSE_URL, FIXTURE_URL, SEED } from './fingerprint.mjs';

const fixture = JSON.parse(readFileSync(FIXTURE_URL, 'utf8'));
const now = coursePrint();

test('all nine holes are covered', () => assert.equal(now.holes.length, 9));
for (let i = 0; i < fixture.holes.length; i++)
  test(`hole ${i + 1} gameplay matches the recorded fingerprint`, () => assert.deepStrictEqual(now.holes[i], fixture.holes[i]));

test('building a hole twice with one seed is deterministic', () => {
  const course = parseCourse(readFileSync(COURSE_URL, 'utf8'));
  for (const i of [0, 2, 4]) assert.deepStrictEqual(holePrint(new Hole(course, i, { seed: SEED })), holePrint(new Hole(course, i, { seed: SEED })));
});
