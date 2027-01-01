#!/usr/bin/env node
// Render the course picker's thumbnails from the game itself, with headless Chrome.
//   node tools/thumbnails.mjs [name,name]     writes courses/thumbs/<name>.jpeg for each course in js/courses.js
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launch, gameReady, ROOT } from './browser.mjs';
import { COURSES } from '../js/courses.js';

// the hole pictured on each card (default 1)
const HOLE = {
  'sharp-park': 9, 'pebble-beach': 7, 'chambers-bay': 15, 'tpc-scottsdale': 16, 'edgewood-tahoe': 16,
  'augusta-national': 12, 'tpc-sawgrass': 17, 'harding-park': 18, 'olympic-lake': 18,
};

const shoot = (file, hole) => `(async () => {
  const g = window.game, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  g.paused = false;
  await g.loadBundled(${JSON.stringify(file)});
  for (let i = 0; i < 1500 && g.phase === 'loading'; i++) await sleep(20);
  g.paused = true; g.clearTimers();
  g.startHole(${hole - 1}, true);
  for (let i = 0; i < 1500 && g.phase === 'loading'; i++) await sleep(20);
  for (let i = 0; i < 240; i++) g.update(1 / 60);
  const h = g.hole, U = g.course.U, { x: tx, y: ty } = h.tee, { x: px, y: py } = h.pin;
  const L = Math.hypot(px - tx, py - ty), dx = (px - tx) / L, dy = (py - ty) / L;
  const at = (d, up) => [tx + dx * d, ty + dy * d, h.height(tx + dx * d, ty + dy * d) + up * U];
  g.cam.eye = at(-45 * U, 38); g.cam.tgt = at(L * 0.6, 0);
  g.ballVisible = false; g.time = 12;
  g.draw();
  for (let i = 0; i < 900 && g.renderer.grass?.pending; i++) g.draw();
  g.time = 13; g.draw();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
})()`;

const only = process.argv[2]?.split(',');
const out = join(ROOT, 'courses', 'thumbs');
await mkdir(out, { recursive: true });
const { cdp, errors, close } = await launch({ width: 480, height: 270, dpr: 1, query: 'quality=high' });
try {
  await gameReady(cdp);
  await cdp.eval(`document.head.insertAdjacentHTML('beforeend', '<style>body > *:not(canvas) { display: none !important }</style>')`);
  for (const c of COURSES) {
    const name = c.file.split('/').pop().replace('.json', '');
    if (only && !only.includes(name)) continue;
    await cdp.eval(shoot(c.file, HOLE[name] || 1));
    const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 });
    await writeFile(join(out, name + '.jpeg'), Buffer.from(shot.data, 'base64'));
    console.log(name);
  }
  if (errors.length) console.log(errors.join('\n'));
} finally {
  await close();
}
