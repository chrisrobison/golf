// Regressions from review: old and hostile course files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCourse, Hole, MAX_ROCK_R } from '../js/course.js';
import { resolveSky } from '../js/gfx/atmosphere.js';
import { BALL_R } from '../js/physics.js';

const hole = { tee: [0, 0], pin: [0, 200], green: { shape: { type: 'circle', center: [0, 200], radius: 14 } } };
const make = (extra = {}, h = {}) => parseCourse({ ...extra, holes: [{ ...hole, ...h }] });
const build = (c) => new Hole(c, 0, { seed: 5 });
// what decides how a hole plays
const play = (h) => ({ trees: h.trees, stakes: h.stakes, wind: h.wind, z: [h.tee.z, h.pin.z, h.height(10, 90)] });

test('old files: null or non-object sections load and play as if absent', () => {
  const plain = play(build(make()));
  for (const bad of [null, 'none', 5, false, []]) {
    const sections = { sky: bad, terrain: bad, scenery: bad };
    for (const c of [make(sections), make({}, sections)]) assert.deepEqual(play(build(c)), plain, JSON.stringify(bad));
  }
});

test('old files: keys that used to be ignored never make a course unloadable', () => {
  const junk = { biome: 7, sky: { fog: 3, zenith: 'blue' }, terrain: { palette: 'x', bare: 'y' }, scenery: { grass: 'long', rocks: [1], distant: 'far', groundCover: 'lots', understory: {} } };
  const c = make(junk, junk);
  assert.equal(c.biome, null);
  assert.ok(c.warnings.length >= 8);
  assert.deepEqual(play(build(c)), play(build(make())));
});

test('hostile values: render settings come out finite, names come out as strings', () => {
  const sky = { fog: { color: [1, 1, 1], density: 'x', height: {} }, fogSky: 1, sunAzimuth: {}, sunElevation: 'high', preset: { toString: 1 }, sunColor: [1], horizon: [1, 2, null] };
  const c = make({ name: { toString: 1 }, sky }, { name: { toString: 1 }, description: [], number: { valueOf: 1 } });
  assert.equal(c.name, 'Untitled Course');
  assert.equal(c.holes[0].name, '');
  // resolveSky is also safe when handed the raw object
  for (const s of [resolveSky(c.clean.sky, c.holes[0].sky, { toString: 1 }), resolveSky(sky, null, null)]) {
    assert.equal(s.fogSky.length, 2);
    assert.ok([s.sunAzimuth, s.sunElevation, s.fogDensity, s.fogHeight, ...s.fogSky, ...s.horizon].every(Number.isFinite));
  }
  assert.equal(resolveSky(make({ sky: { sunAzimuth: '90' } }).clean.sky, null).sunAzimuth, 90);
  assert.equal(make({}, { trees: [{ position: [40, 40], type: 'constructor' }] }).holes[0].trees[0].type, 'oak');
});

test('hostile values: huge counts are limited', () => {
  const t0 = Date.now();
  const h = build(make({ scenery: { treeDensity: 1e12, groundCover: 1e12, rocks: { density: 1e12, size: [1, 1e12], solid: true } } }));
  assert.ok(h.trees.length < 3000 && h.rocks.length <= 500);
  assert.ok(Date.now() - t0 < 20000);
});

test('rocks: every point just inside any solid rock finds that rock', () => {
  const h = build(make({ scenery: { treeDensity: 0, rocks: { density: 2, size: [30, 30], solid: true } } }));
  assert.ok(h.rocks.length > 0);
  for (const r of h.rocks) {
    assert.ok(r.r <= MAX_ROCK_R);
    for (let a = 0; a < 16; a++) {
      const x = r.x + Math.cos((a / 8) * Math.PI) * (r.r + BALL_R * 0.9), y = r.y + Math.sin((a / 8) * Math.PI) * (r.r + BALL_R * 0.9);
      assert.ok(h.treesNear(x, y).some((o) => o.rock && o.x === r.x && o.y === r.y));
    }
  }
});
