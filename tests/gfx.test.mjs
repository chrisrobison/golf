import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCourse } from '../js/course.js';
import { parseSettings, withDefines, DEFAULTS } from '../js/gfx/settings.js';
import { lighting } from '../js/gfx/lighting.js';
import { mowUniforms } from '../js/gfx/mowing.js';

const raw = () => JSON.parse(readFileSync(new URL('../courses/lantern-bay.json', import.meta.url), 'utf8'));

test('settings: defaults, legacy switch and single toggles', () => {
  assert.deepEqual(parseSettings(''), { ...DEFAULTS });
  const off = parseSettings('?gfx=legacy');
  assert.ok(Object.values(off).every((v) => v === false || typeof v === 'number'));
  assert.equal(parseSettings('?gfx.turf=0').turf, false);
  assert.equal(parseSettings('?gfx=legacy&gfx.light=1').light, true);
  assert.equal(parseSettings('?gfx.exposure=1.3').exposure, 1.3);
});

test('defines go after the #version line', () => {
  const src = withDefines('#version 300 es\nvoid main(){}', parseSettings('?gfx=legacy&gfx.turf=1'));
  assert.equal(src, '#version 300 es\n#define TURF\nvoid main(){}');
});

test('sun warms and dims as it drops; course overrides apply', () => {
  const high = lighting({ sunElevation: 70 }).sun, low = lighting({ sunElevation: 10 }).sun;
  assert.ok(low[0] < high[0] && low[2] / low[0] < high[2] / high[0]);
  assert.deepEqual(lighting({ sunElevation: 40, sunIntensity: 0 }).sun, [0, 0, 0]);
  assert.ok(lighting({ sunColor: 'red', exposure: 'x' }).sun.every(Number.isFinite));
});

test('mowing: existing courses keep stripes; hole overrides course; bad names warn', () => {
  const plain = parseCourse(raw());
  assert.deepEqual(mowUniforms(plain, { spec: plain.holes[0] }), { mow: [1, 8, 1, 0], angle: 0 });
  const r = raw();
  r.mowing = { fairway: 'checkerboard', width: 10 };
  r.holes[1].mowing = { fairway: 'curved', green: 'none' };
  r.holes[2].mowing = { fairway: 'plaid' };
  const c = parseCourse(r);
  assert.equal(c.holes[0].mowing.fairway, 'checkerboard');
  assert.ok(Math.abs(c.holes[0].mowing.width - 9.144) < 1e-9);
  assert.deepEqual([c.holes[1].mowing.fairway, c.holes[1].mowing.green], ['curved', 'none']);
  assert.equal(c.holes[2].mowing.fairway, 'checkerboard');
  assert.equal(c.warnings.length, 1);
});
