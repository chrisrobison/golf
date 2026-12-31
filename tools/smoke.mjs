#!/usr/bin/env node
// End-to-end check in headless Chrome with the live frame loop: swing with real key presses, water, a putt,
// next hole, course changes, quality levels, context loss, GPU object counts and frame hitches.
//   node tools/smoke.mjs [--angle=swiftshader] [--throttle=4] [--only=play|resources|perf|safety] [--quality=low] [--shots=dir]
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launch, reload } from './browser.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const only = opt('only', 'play,resources,perf,safety').split(',');

// counts live WebGL objects: every create minus every delete
const BOOT = `(() => {
  const P = WebGL2RenderingContext.prototype, live = (window.__live = {});
  for (const t of ['Buffer', 'Texture', 'VertexArray', 'Framebuffer', 'Renderbuffer', 'Program', 'Shader', 'Query']) {
    const set = (live[t] = new Set()), make = P['create' + t], drop = P['delete' + t];
    P['create' + t] = function (...a) { const o = make.apply(this, a); set.add(o); return o; };
    P['delete' + t] = function (o) { set.delete(o); return drop.call(this, o); };
  }
  window.__counts = () => Object.fromEntries(Object.entries(live).map(([k, v]) => [k, v.size]));
})();`;

const HELPERS = `(() => {
  const g = window.game;
  window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.until = async (f, what, ms = 60000) => {
    const t = performance.now();
    while (!f()) { if (performance.now() - t > ms) throw new Error('timed out waiting for ' + what + ' (phase ' + g.phase + ')'); await sleep(8); }
  };
  window.ready = () => until(() => g.hole && g.phase !== 'loading', 'hole build');
  window.press = (key) => { window.dispatchEvent(new KeyboardEvent('keydown', { key })); window.dispatchEvent(new KeyboardEvent('keyup', { key })); };
  // three presses of Space, timed off the live meter
  window.swing = async (power) => {
    if (g.phase === 'flyover') press(' ');
    await until(() => g.phase === 'aim', 'aim');
    press(' ');
    await until(() => g.meterState.pos >= power, 'power');
    press(' ');
    await until(() => g.meterState.pos <= 0.005, 'accuracy');
    press(' ');
    await until(() => g.phase === 'flight' || g.phase === 'settle', 'flight');
  };
  window.settle = async () => { await until(() => g.shot && g.phase === 'flight', 'flight'); g.shot.fast = true; await until(() => g.phase === 'aim' || g.phase === 'holed', 'ball at rest'); };
  return ready();
})()`;

const PLAY = `(async () => {
  const g = window.game, out = {};
  await ready();
  g.startHole(0, true); await ready();
  // swing meter against the wall clock
  press(' ');
  const t0 = performance.now(), p0 = g.meterState.pos;
  await sleep(600);
  out.meterRatePerSecond = +((g.meterState.pos - p0) / ((performance.now() - t0) / 1000)).toFixed(3);
  g.startHole(0, true); await ready();
  await swing(0.9); await settle();
  out.drive = { strokes: g.strokes, lie: g.lie };
  g.startHole(1, true); await ready();
  await swing(0.45); await settle();
  out.water = { strokes: g.strokes, splashed: !!g.splash };
  g.startHole(0, true); await ready();
  const h = g.hole, x = h.pin.x, y = h.pin.y - 3;
  g.ball = { x, y, z: h.height(x, y) }; g.lie = h.surface(x, y); g.autoClub(); g.autoAim(); g.toAim(true);
  await swing(0.4); await settle();
  out.putt = { strokes: g.strokes, phase: g.phase, putts: g.putts };
  g.ui.closeAll(); g.nextHole(); await ready();
  out.nextHole = g.holeIndex;
  const res = await fetch('courses/saguaro-wash.json');
  g.loadCourseText(await res.text(), 'saguaro', true); await ready();
  out.courseChange = g.course.name;
  g.showcase.toggle(true); g.diag.toggle(true);
  await sleep(600);
  out.diagnostics = document.querySelector('#diag pre').textContent.split('\\n');
  out.showcaseControls = document.querySelectorAll('#showcase select, #showcase input, #showcase button').length;
  return out;
})()`;

const RESOURCES = `(async () => {
  const g = window.game, out = { samples: {} };
  const frames = () => sleep(250);
  const course = async (name) => { const t = await (await fetch('courses/' + name + '.json')).text(); g.loadCourseText(t, name, true); await ready(); await frames(); };
  const lap = async () => {
    await course('lantern-bay');
    for (let i = 0; i < 9; i++) { g.startHole(i, true); await ready(); await frames(); }
    await course('pacific-bluff'); await course('granite-pass'); await course('lantern-bay');
  };
  // grass chunks depend on the camera, so compare with the grass cache emptied
  const count = () => { g.paused = true; g.renderer.grass?.dispose(); const c = window.__counts(); g.paused = false; return c; };
  await lap(); out.samples.lap1 = count();
  await lap(); out.samples.lap2 = count();
  await lap(); out.samples.lap3 = count();
  for (const q of ['low', 'medium', 'high']) { g.setQuality(q); await frames(); }
  g.setQuality('high'); await frames(); out.samples.afterQualityChanges = count();
  for (const q of ['low', 'medium', 'high']) { g.setQuality(q); await frames(); }
  g.setQuality('high'); await frames(); out.samples.afterMoreQualityChanges = count();
  // lose and restore the context twice
  const ext = g.renderer.gl.getExtension('WEBGL_lose_context');
  out.contextLoss = [];
  for (let i = 0; i < 2; i++) {
    const hole = g.holeIndex, ball = JSON.stringify(g.ball);
    ext.loseContext(); await until(() => g.contextLost, 'context lost'); await sleep(300);
    ext.restoreContext(); await until(() => !g.contextLost, 'context restored'); await frames();
    const gl = g.renderer.gl;
    g.draw();
    const px = new Uint8Array(4);
    gl.readPixels(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    out.contextLoss.push({ sameState: hole === g.holeIndex && ball === JSON.stringify(g.ball), pixel: [...px], glError: gl.getError(), draws: g.renderer.frameStats.draws });
  }
  return out;
})()`;

// review regressions: course text must stay text, the meter charges only time since the press, the showcase
// must not alter a round, and an unreadable saved course is reported and kept
const SAFETY = `(async () => {
  const g = window.game, out = {};
  await ready();
  const x = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
  const hole = { name: x, description: x, tee: [0, 0], pin: [0, 150], green: { shape: { type: 'circle', center: [0, 150], radius: 14 } } };
  const course = { name: x, author: x, location: x, description: x, sky: { fog: { color: [1, 1, 1] }, fogSky: 1 }, holes: [hole] };
  g.loadCourseText(JSON.stringify(course), x); await ready();
  g.ui.openMenu(); g.ui.showCard(false); g.showcase.toggle(true);
  for (const bad of [{ ...course, biome: x }, { ...course, units: x }, { holes: [{ ...hole, tee: [x, 0] }] }]) g.loadCourseText(JSON.stringify(bad), x);
  await sleep(500);
  out.xss = { ran: window.__xss || 0, injected: document.querySelectorAll('img').length, fogCourseDraws: g.renderer.frameStats.draws };
  g.ui.closeAll(); g.showcase.toggle(false);

  // meter: a press that lands 150 ms after the last frame must not be charged those 150 ms
  g.loadCourseText(await (await fetch('courses/lantern-bay.json')).text(), 'lantern', true); await ready();
  g.startHole(0, true); await ready();
  press(' ');
  await until(() => g.meterState.pos >= 0.5, 'power');
  const busy = performance.now() + 150; while (performance.now() < busy);
  const t0 = performance.now();
  press(' ');
  const power = g.meterState.power;
  await sleep(250);
  const travelled = power - g.meterState.pos, since = (performance.now() - t0) / 1000;
  // driver return swing runs at 1.15 per second, so this is the time the meter was charged for
  out.meter = { power: +power.toFixed(3), secondsSincePress: +since.toFixed(3), secondsCharged: +(travelled / 1.15).toFixed(3) };

  // showcase during a round
  const click = (text) => [...document.querySelectorAll('#showcase button')].find((b) => b.textContent === text).click();
  g.startHole(0, true); await ready();
  await swing(0.5); await settle();
  g.showcase.toggle(true);
  const before = JSON.stringify([g.holeIndex, g.strokes, g.ball]);
  for (const t of ['Tee', 'Putting', 'Flyover']) click(t);
  await sleep(200);
  out.roundUnchanged = before === JSON.stringify([g.holeIndex, g.strokes, g.ball]) && g.phase === 'aim';
  g.startHole(0, true); await ready();
  click('Putting');
  g.recordHole(false);
  out.practiceNotScored = g.unscored && g.scores.every((s) => !s);
  g.showcase.toggle(false);

  await g.library.setCurrent((await g.library.put(null, '{"holes":[],"keep":"me"}', 'Broken')).id);
  return out;
})()`;

const SAVED = `(async () => {
  const g = window.game;
  await ready(); await sleep(300);
  const list = await g.library.list();
  const out = { playing: g.course.name, toast: document.querySelector('#toast').textContent, kept: list.find((r) => r.name === 'Broken')?.text };
  if (out.kept !== '{"holes":[],"keep":"me"}' || !out.toast.includes('could not be loaded')) throw new Error('unreadable saved course: ' + JSON.stringify(out));
  return out;
})()`;

// live frame intervals over a flyover and then standing at the tee
const PERF = `(async () => {
  const g = window.game;
  await ready();
  const measure = async (ms) => {
    const t = [];
    let last = performance.now(), on = true;
    const tick = (now) => { t.push(now - last); last = now; if (on) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    await sleep(ms); on = false;
    t.shift();
    const s = [...t].sort((a, b) => a - b), at = (p) => +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(1);
    return { frames: t.length, medianMs: at(0.5), p95Ms: at(0.95), maxMs: at(1), over50ms: t.filter((v) => v > 50).length };
  };
  const out = { quality: g.level };
  g.startHole(2); await ready();
  out.flyover = await measure(6000);
  g.startHole(0, true); await ready(); await sleep(500);
  out.tee = await measure(3000);
  out.adaptive = g.governor ? { step: g.governor.level, ...g.governor.state } : 'off';
  out.canvas = g.canvas.width + 'x' + g.canvas.height;
  g.startHole(1, true); await ready();
  press(' ');
  const t0 = performance.now(), p0 = g.meterState.pos;
  await sleep(700);
  out.meterRatePerSecond = +((g.meterState.pos - p0) / ((performance.now() - t0) / 1000)).toFixed(3);
  return out;
})()`;

const quality = opt('quality');
const { cdp, errors, close } = await launch({ boot: BOOT, query: quality ? 'quality=' + quality : '', angle: opt('angle') });
try {
  if (opt('throttle')) await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(opt('throttle')) });
  await cdp.eval(HELPERS);
  console.log('GPU:', await cdp.eval(`window.game.device.renderer + ' | auto level: ' + window.game.autoLevel`));
  const run = async (name, code) => { if (only.includes(name)) console.log(name, JSON.stringify(await cdp.eval(code), null, 1)); };
  await run('perf', PERF);
  await run('play', PLAY);
  if (opt('shots') && only.includes('play')) {
    await mkdir(opt('shots'), { recursive: true });
    const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
    await writeFile(join(opt('shots'), 'panels.jpeg'), Buffer.from(shot.data, 'base64'));
  }
  await run('resources', RESOURCES);
  await run('safety', SAFETY);
  if (only.includes('safety')) {
    await reload(cdp);
    await cdp.eval(HELPERS);
    console.log('saved', JSON.stringify(await cdp.eval(SAVED), null, 1));
  }
} catch (e) {
  errors.push('smoke run failed: ' + e.message); // so the summary below can never read "none"
} finally {
  // the safety run loads a course with a bad fogSky on purpose
  const unexpected = errors.filter((e) => !(only.includes('safety') && e.includes('"sky.fogSky"')));
  console.log('errors:', unexpected.length ? '\n' + unexpected.join('\n') : 'none');
  if (unexpected.length) process.exitCode = 1;
  await close();
}
