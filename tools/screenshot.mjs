#!/usr/bin/env node
// Repeatable screenshots and render stats from headless Chrome (real GPU), with no dependencies.
//   node tools/screenshot.mjs <outDir> [--software] [--only=name,name] [--query="gfx=legacy"] [--size=1440x900] [--dpr=1] [--course=path]
// Game-side requirements: only window.game (already exposed). Randomness, time and camera are driven from here.
import { writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launch } from './browser.mjs';
import { VIEWS as FIXED } from '../js/views.js';

const args = process.argv.slice(2);
const opt = (k, d) => (args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)) ?? d;
const OUT = resolve(args.find((a) => !a.startsWith('--')) || 'shots');
const [W, H] = opt('size', '1440x900').split('x').map(Number);
const DPR = Number(opt('dpr', '1'));
const SOFTWARE = args.includes('--software'); // CPU rendering for machines without a GPU: looks only, timings mean nothing
const ONLY = opt('only', '')?.split(',').filter(Boolean);

// ------------------------------------------------------------------ views (positions in course units)
// cam: [eye x, eye y, height above ground], [target x, target y, height above ground]
const VIEWS = [
  ...Array.from({ length: 9 }, (_, i) => ({ name: `tee-${i + 1}`, hole: i })),
  { name: 'putting', hole: 0, ball: [-4, 374] },
  { name: 'rough', hole: 0, ball: [27, 190] },
  { name: 'deeprough', hole: 0, ball: [52, 200] },
  { name: 'fescue', hole: 0, cam: [[34, 150, 1.6], [62, 185, 0]] },
  { name: 'aerial', hole: 0, aerial: true },
  { name: 'flyover', hole: 0, motion: 600 },
  { name: 'flight', hole: 0, flight: 2.2 },
  { name: 'forest', ...FIXED.forest },
  { name: 'island', ...FIXED.island },
  { name: 'water', ...FIXED.water },
  { name: 'bunker', ...FIXED.bunker },
  { name: 'turf', ...FIXED.turf },
  { name: 'lineup', hole: 0, course: 'archetypes', cam: [[0, 27, 7], [-2, 80, 6]], still: true },
  { name: 'lineup-near', hole: 0, course: 'archetypes', cam: [[16, 55, 4], [14, 80, 5]] },
  { name: 'lineup-near2', hole: 0, course: 'archetypes', cam: [[-20, 52, 5], [-17, 80, 6]] },
  { name: 'lineup-mid', hole: 0, course: 'archetypes', cam: [[0, -50, 16], [0, 80, 4]] },
  { name: 'biome-tee', hole: 0, course: 'courses/' },
  { name: 'biome-aerial', hole: 0, course: 'courses/', aerial: true },
  { name: 'biome-wide', hole: 0, course: 'courses/', cam: [[60, -40, 38], [-60, 280, 0]] },
  { name: 'biome-west', hole: 0, course: 'courses/', cam: [[60, 180, 55], [-400, 230, 0]] },
  { name: 'biome-two', hole: 1, course: 'courses/' },
  { name: 'water-green', hole: 8, cam: [[10, 395, 4], [-90, 440, 0]] },
  { name: 'water-close', hole: 1, cam: [[-22, 52, 2.2], [0, 100, 0]] },
  { name: 'splash', hole: 1, cam: [[-14, 66, 3], [-2, 92, 0]], splash: [-2, 90, 0.4] },
  { name: 'greenside', ...FIXED.greenside },
];

// ------------------------------------------------------------------ in-page harness
// Seeded Math.random so wind and swings repeat; draw-call / triangle counters around WebGL2.
const BOOT = `(() => {
  let a = 1;
  window.__reseed = (s) => { a = s >>> 0; };
  Math.random = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const P = WebGL2RenderingContext.prototype;
  const S = (window.__stats = { draws: 0, tris: 0 });
  const tri = (gl, mode, n, k) => { S.draws++; S.tris += (mode === gl.TRIANGLES ? n / 3 : mode === gl.TRIANGLE_STRIP ? n - 2 : 0) * k; };
  for (const [name, f] of [['drawArrays', (m, a, n) => [m, n, 1]], ['drawElements', (m, n) => [m, n, 1]], ['drawArraysInstanced', (m, a, n, k) => [m, n, k]], ['drawElementsInstanced', (m, n, t, o, k) => [m, n, k]]]) {
    const orig = P[name];
    P[name] = function (...args) { const [m, n, k] = f(...args); tri(this, m, n, k); return orig.apply(this, args); };
  }
})();`;

const SETUP = `(async () => {
  const g = window.game;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 600 && !(g && g.hole && g.phase !== 'loading'); i++) await sleep(50);
  if (!g.hole) throw new Error('game did not load: ' + document.getElementById('loading-err').textContent);
  g.paused = true;
  g.clearTimers();
  document.head.insertAdjacentHTML('beforeend', '<style>*{transition:none!important;animation:none!important}</style>');
  window.__view = async (v) => {
    window.__reseed(1000 + v.hole);
    g.startHole(v.hole, true);
    for (let i = 0; i < 600 && g.phase === 'loading'; i++) await sleep(20);
    const h = g.hole, U = g.course.U;
    g.time = 12; g.zoom = 1; g.orbit = 0; g.gridAlpha = 0;
    if (v.ball) {
      const x = v.ball[0] * U, y = v.ball[1] * U;
      g.ball = { x, y, z: h.height(x, y) };
      g.lie = h.surface(x, y);
      g.autoClub(); g.autoAim(); g.toAim(true);
    }
    if (v.aerial) g.aerial = true;
    if (v.flight) {
      g.meterState = { stage: 'accuracy', pos: 0, power: 1 };
      g.hit(0);
      for (let i = 0; i < v.flight * 60; i++) g.update(1 / 60);
    } else for (let i = 0; i < 240; i++) g.update(1 / 60);
    g.ui.clearToasts();
    g.ui.banner(false);
    g.time = 12 + (v.flight || 0);
    if (v.cam) {
      const P = ([x, y, z]) => [x * U, y * U, h.height(x * U, y * U) + z];
      g.cam.eye = P(v.cam[0]); g.cam.tgt = P(v.cam[1]);
      g.ballVisible = false;
    }
    g.splash = v.splash ? { x: v.splash[0] * U, y: v.splash[1] * U, t: g.time + 1 - v.splash[2] } : null;
    const r = g.renderer, gl = r.gl, px = new Uint8Array(4);
    const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    g.draw(); sync();
    for (let i = 0; i < 900 && r.grass?.pending; i++) g.draw(); // let background chunk building finish
    g.time += 1; g.draw(); sync();
    const times = [], cpu = [];
    for (let i = 0; i < window.__samples; i++) {
      const t0 = performance.now(); g.draw(); const t1 = performance.now(); sync();
      cpu.push(t1 - t0); times.push(performance.now() - t0);
    }
    let motion;
    if (v.motion) {
      // moving camera: the cost of the first frame after a cut, then of every frame of the hole flyover
      let t0 = performance.now(); g.startFlyover(); g.draw(); sync();
      const cutMs = performance.now() - t0, all = [];
      for (let i = 0; i < v.motion && g.phase === 'flyover'; i++) {
        g.time += 1 / 60; g.update(1 / 60);
        t0 = performance.now(); g.draw(); sync(); all.push(performance.now() - t0);
      }
      all.sort((a, b) => a - b);
      motion = { cutMs: +cutMs.toFixed(1), movingMedianMs: +all[all.length >> 1].toFixed(2), movingP95Ms: +all[Math.floor(all.length * 0.95)].toFixed(2), movingMaxMs: +all[all.length - 1].toFixed(2) };
      g.startFlyover(); for (let i = 0; i < 200; i++) g.update(1 / 60); g.draw(); sync();
    }
    window.__stats.draws = 0; window.__stats.tris = 0;
    g.draw(); sync();
    const med = (a) => +a.sort((x, y) => x - y)[a.length >> 1].toFixed(2);
    const stats = { frameMs: med(times), cpuMs: med(cpu), draws: window.__stats.draws, triangles: Math.round(window.__stats.tris), glError: gl.getError(), ...motion };
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return stats;
  };
  const gl = g.renderer.gl, ext = gl.getExtension('WEBGL_debug_renderer_info');
  return { gpu: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), canvas: [gl.drawingBufferWidth, gl.drawingBufferHeight] };
})()`;

async function main() {
  await mkdir(OUT, { recursive: true });
  const q = new URLSearchParams(opt('query', ''));
  if (opt('course')) q.set('course', opt('course'));
  const { cdp, errors, close } = await launch({ width: W, height: H, dpr: DPR, query: String(q), boot: BOOT, ...(SOFTWARE && { angle: 'swiftshader' }) });
  let failed = false;
  try {
    const info = await cdp.eval(SETUP);
    await cdp.eval(`window.__samples = ${SOFTWARE ? 1 : 40}`);
    if (!SOFTWARE && /swiftshader|software|llvmpipe/i.test(info.gpu)) throw new Error('Software renderer, not a GPU: ' + info.gpu);
    console.log('GPU:', info.gpu, '| canvas', info.canvas.join('x'));
    const report = { ...info, size: [W, H], dpr: DPR, query: String(q), views: {} };
    // --holes=1,17 shoots the tee and an overhead of those holes of --course
    const picked = opt('holes', '').split(',').filter(Boolean).flatMap((n) => [{ name: `h${n}-tee`, hole: n - 1 }, { name: `h${n}-aerial`, hole: n - 1, aerial: true }, ...(args.includes('--flyover') ? [{ name: `h${n}-flyover`, hole: n - 1, motion: 600 }] : [])]);
    for (const v of picked.length ? picked : VIEWS.filter((v) => (!ONLY.length || ONLY.includes(v.name)) && (v.course ? opt('course', '').includes(v.course) : !opt('course')))) {
      const stats = await cdp.eval(`window.__view(${JSON.stringify(v)})`);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
      await writeFile(join(OUT, v.name + '.jpeg'), Buffer.from(shot.data, 'base64'));
      report.views[v.name] = stats;
      console.log(v.name.padEnd(10), JSON.stringify(stats));
    }
    report.errors = errors;
    await writeFile(join(OUT, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log('errors:', errors.length ? '\n' + errors.join('\n') : 'none');
    failed = errors.length > 0 || Object.values(report.views).some((s) => s.glError);
  } finally {
    if (errors.length && failed === false) console.log(errors.join('\n'));
    await close();
  }
  process.exitCode = failed ? 1 : 0;
}
main().catch((e) => { console.error(e.message); process.exit(1); });
