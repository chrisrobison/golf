import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCourse, Hole } from '../js/course.js';
import { resolveSky, SKY_PRESETS, PRESET_NAMES } from '../js/gfx/atmosphere.js';
import { lighting } from '../js/gfx/lighting.js';
import { shoreStones } from '../js/gfx/shore.js';
import { packShadeMask } from '../js/gfx/masks.js';
import { mirrorCamera } from '../js/gfx/reflection.js';
import { m4 } from '../js/math.js';

const course = parseCourse(readFileSync(new URL('../courses/lantern-bay.json', import.meta.url), 'utf8'));

test('sky: a course without presets keeps the previous haze, colours and light', () => {
  const s = resolveSky(course.raw.sky, null);
  assert.ok(Math.abs(s.fogDensity - (0.6 + 1.6 * 0.35) * 0.00042) < 1e-12);
  assert.deepEqual([s.fogHeight, s.fogStart, s.fogColor, s.overcast], [110, 60, null, 0]);
  assert.deepEqual(lighting(s), lighting(course.sky));
});

test('sky: preset < course values < hole preset < hole values < forced preset', () => {
  const c = { preset: 'golden-hour', clouds: 0.1 };
  assert.equal(resolveSky(c, null).sunElevation, SKY_PRESETS['golden-hour'].sunElevation);
  assert.equal(resolveSky(c, null).clouds, 0.1);
  assert.equal(resolveSky(c, { preset: 'overcast' }).clouds, SKY_PRESETS.overcast.clouds);
  assert.equal(resolveSky(c, { preset: 'overcast', clouds: 0.5 }).clouds, 0.5);
  assert.equal(resolveSky(c, { clouds: 0.5 }, 'overcast').clouds, SKY_PRESETS.overcast.clouds);
  assert.equal(resolveSky(c, null, 'nonsense').clouds, 0.1);
});

test('sky: course fog distances are in course units and merge with the preset', () => {
  const s = resolveSky({ preset: 'morning-mist', fog: { start: 100 } }, null, undefined, 0.9144);
  assert.ok(Math.abs(s.fogStart - 91.44) < 1e-9);
  assert.equal(s.fogDensity, SKY_PRESETS['morning-mist'].fog.density);
});

test('sky: every preset gives finite light, and overcast trades sun for sky', () => {
  for (const name of PRESET_NAMES) {
    const l = lighting(resolveSky({}, null, name));
    assert.ok([...l.sun, ...l.ambSky, ...l.ambGround, l.exposure].every(Number.isFinite), name);
  }
  const clear = lighting({ sunElevation: 40 }), grey = lighting({ sunElevation: 40, overcast: 1 });
  assert.ok(grey.sun[0] < clear.sun[0] * 0.3 && grey.ambSky[0] > clear.ambSky[0]);
});

test('sky: unknown preset warns; hole sky is kept', () => {
  const raw = structuredClone(course.raw);
  raw.holes[0].sky = { preset: 'blizzard' };
  const c = parseCourse(raw);
  assert.equal(c.warnings.length, 1);
  assert.equal(c.holes[0].sky.preset, 'blizzard');
});

test('shore stones are deterministic, inside the water and barely above it', () => {
  const hole = new Hole(course, 4, { seed: 1 });
  const a = shoreStones(hole);
  assert.ok(a.length > 20);
  assert.deepEqual(a, shoreStones(new Hole(course, 4, { seed: 2 })));
  for (const s of a) {
    assert.ok(hole.sample(hole.m.water, s.x, s.y) > 0.5);
    assert.ok(s.z + s.r * 0.55 <= hole.waterBodies[0].level + 0.1);
  }
  const d = packShadeMask(hole);
  assert.equal(d.length, hole.grid.W * hole.grid.H * 4);
  assert.ok(d.some((v, i) => i % 4 === 0 && v > 100) && d.some((v, i) => i % 4 === 1 && v > 100));
});

test('mirrored camera: points on the water keep their screen position; points below it are clipped', () => {
  const eye = [0, 6, 0];
  const view = m4.lookAt(eye, [0, 0, -40], [0, 1, 0]), proj = m4.perspective(0.9, 1.6, 0.2, 6000);
  const cam = mirrorCamera(view, proj, eye, 1);
  const on = [3, 1, -30];
  const a = m4.transformPoint(m4.mul(proj, view), on), b = m4.transformPoint(cam.plain, on);
  assert.ok(Math.abs(a[0] - b[0]) < 1e-5 && Math.abs(a[1] - b[1]) < 1e-5);
  assert.ok(m4.transformPoint(cam.clipped, [3, -2, -30])[2] < -1, 'below the water: before the near plane');
  const above = m4.transformPoint(cam.clipped, [3, 5, -30]);
  assert.ok(above[2] > -1 && above[2] < 1);
  assert.deepEqual(cam.eye, [0, -4, 0]);
});
