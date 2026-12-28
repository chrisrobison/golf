import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, LEVELS, autoDetect, composeSettings, loadChoice } from '../js/gfx/quality.js';
import { Governor, LADDER } from '../js/gfx/adaptive.js';
import { countDraws } from '../js/gfx/stats.js';

test('presets follow the quality table', () => {
  const [low, medium, high] = LEVELS.map((l) => PRESETS[l]);
  assert.equal(low.grass, false);
  assert.ok(medium.grassDensity < high.grassDensity);
  assert.ok(low.shadowSize < medium.shadowSize && medium.shadowSize < high.shadowSize);
  assert.ok(low.treeDetail < medium.treeDetail && medium.treeDetail < high.treeDetail);
  assert.deepEqual([low.reflections, medium.reflectScale < high.reflectScale], [false, true]);
  assert.deepEqual([low.ssao, medium.ssao, high.ssao], [0, 1, 2]);
  assert.deepEqual([low.adaptive, medium.adaptive, high.adaptive], [true, true, false]);
});

test('auto detection picks a level from what the device reports', () => {
  assert.equal(autoDetect({ renderer: 'Google SwiftShader' }), 'low');
  assert.equal(autoDetect({ renderer: 'Intel(R) UHD Graphics 620' }), 'medium');
  assert.equal(autoDetect({ renderer: 'ANGLE Metal: Apple M4 Pro' }), 'high');
  assert.equal(autoDetect({ renderer: 'Mali-G57', coarse: true, memory: 4 }), 'low');
  assert.equal(autoDetect({ renderer: 'Apple GPU', coarse: true }), 'medium');
});

test('URL switches and live overrides win over the preset', () => {
  assert.equal(composeSettings('low', { search: '?gfx.grass=1' }).grass, true);
  assert.equal(composeSettings('high', { overrides: { post: false } }).post, false);
  assert.equal(composeSettings('high', { auto: true }).adaptive, true);
  const legacy = composeSettings('high', { search: '?gfx=legacy' });
  assert.deepEqual([legacy.post, legacy.grass, legacy.msaa, legacy.ssao], [false, false, 0, 0]);
  assert.equal(loadChoice('?quality=medium'), 'medium');
  assert.equal(loadChoice('?quality=ultra'), 'auto');
});

const run = (g, ms, seconds) => { for (let t = 0; t < seconds * 1000; t += ms) g.sample(ms); };

test('adaptive quality steps down on sustained slow frames and back up slowly', () => {
  const g = new Governor(16.7);
  run(g, 16.7, 20);
  assert.equal(g.level, 0);
  g.sample(900); // one stall
  run(g, 16.7, 5);
  assert.equal(g.level, 0);
  run(g, 33, 2);
  assert.equal(g.level, 1);
  run(g, 16.7, 5);
  assert.equal(g.level, 1); // not yet
  run(g, 16.7, 3);
  assert.equal(g.level, 0);
  run(g, 33, 2); // the step up failed: the next one waits longer
  run(g, 16.7, 9);
  assert.equal(g.level, 1);
});

test('very slow devices still adapt, to the bottom of the ladder and no further', () => {
  const g = new Governor(33.3);
  run(g, 600, 60);
  assert.equal(g.level, LADDER.length - 1);
  assert.equal(g.sample(10000), false);
});

test('draw counter wraps a context once', () => {
  const gl = { TRIANGLES: 4, TRIANGLE_STRIP: 5, drawArrays() {}, drawElements() {}, drawArraysInstanced() {}, drawElementsInstanced() {} };
  const stats = countDraws(gl);
  assert.equal(countDraws(gl), stats);
  gl.drawArrays(4, 0, 6);
  gl.drawElementsInstanced(4, 9, 0, 0, 10);
  assert.deepEqual(stats, { draws: 2, triangles: 32 });
});
