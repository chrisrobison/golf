#!/usr/bin/env node
// The game and editor on emulated phones and tablets, driven by real touch events.
//   node tools/mobile-check.mjs [screenshotDir]
import { writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, gameReady, reload } from './browser.mjs';

const out = process.argv[2] || join(tmpdir(), 'fairway-mobile');
await mkdir(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const DEVICES = [
  { name: 'phone-portrait', width: 390, height: 844, dpr: 3 },
  { name: 'phone-landscape', width: 844, height: 390, dpr: 3 },
  { name: 'small-portrait', width: 360, height: 640, dpr: 2 },
  { name: 'small-landscape', width: 667, height: 375, dpr: 2 },
  { name: 'tablet-portrait', width: 820, height: 1180, dpr: 2 },
  { name: 'tablet-landscape', width: 1180, height: 820, dpr: 2 },
];
const only = process.argv[3];

for (const d of DEVICES.filter((x) => !only || x.name === only)) {
  console.log('--- ' + d.name);
  const b = await launch({ width: d.width, height: d.height, query: 'course=courses/lincoln-park.json' });
  const { cdp } = b;
  const ev = (s) => cdp.eval(s);
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: d.width, height: d.height, deviceScaleFactor: d.dpr, mobile: true });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await reload(cdp);
    const wait = async (e) => { for (let i = 0; i < 600; i++) { if (await ev(e)) return; await sleep(100); } throw new Error('timeout ' + e); };
    const touch = (type, ...pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const tap = async (x, y) => { await touch('touchStart', [x, y]); await touch('touchEnd'); await sleep(120); };
    const centre = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    const press = async (sel) => tap(...(await centre(sel)));
    const drag = async (a, c) => { await touch('touchStart', a); for (let i = 1; i <= 8; i++) await touch('touchMove', [a[0] + ((c[0] - a[0]) * i) / 8, a[1] + ((c[1] - a[1]) * i) / 8]); await touch('touchEnd'); await sleep(150); };
    const pinch = async (cx, cy, from, to) => { const at = (s) => [[cx - s, cy], [cx + s, cy]]; await touch('touchStart', at(from)[0]); await touch('touchStart', ...at(from)); for (let i = 1; i <= 6; i++) await touch('touchMove', ...at(from + ((to - from) * i) / 6)); await touch('touchEnd'); await sleep(150); };
    const shot = async (n) => { const r = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 }); await writeFile(join(out, `${d.name}-${n}.jpeg`), Buffer.from(r.data, 'base64')); };
    // every visible control on screen, big enough for a finger, and not covering another
    const layout = async (where, selectors) => {
      const bad = await ev(`(()=>{const boxes=[];const bad=[];for(const s of ${JSON.stringify(selectors)}){const e=document.querySelector(s);if(!e||!e.offsetParent&&getComputedStyle(e).position!=='fixed')continue;const r=e.getBoundingClientRect();if(!r.width||getComputedStyle(e).display==='none')continue;
        if(r.left<-1||r.top<-1||r.right>innerWidth+1||r.bottom>innerHeight+1)bad.push(s+' off screen');
        if(e.tagName==='BUTTON'&&(r.height<38||r.width<38))bad.push(s+' small '+Math.round(r.width)+'x'+Math.round(r.height));
        for(const [t,q,o] of boxes)if(!o.contains(e)&&!e.contains(o)){const w=Math.min(r.right,q.right)-Math.max(r.left,q.left),h=Math.min(r.bottom,q.bottom)-Math.max(r.top,q.top);if(w>2&&h>2)bad.push(s+' overlaps '+t)}
        boxes.push([s,r,e]);}return bad})()`);
      ok(!bad.length, `${where}: controls fit${bad.length ? ' — ' + bad.join('; ') : ''}`);
    };
    const HUD = ['#hole-info', '#wind', '#btn-menu', '#btn-card', '#btn-help', '#shot-info', '#meter-wrap', '#swing-btn', '#t-left', '#t-right', '#t-view', '#minimap-wrap'];

    ok(await ev('document.documentElement.classList.contains("touch") && game.level !== "high"'), `touch layout, ${await ev('game.level')} graphics`);
    await ev('game.startHole(0)'); await wait('game.phase==="flyover"'); await sleep(500); await shot('flyover');
    await tap(d.width / 2, d.height * 0.3); await wait('game.phase==="aim"'); ok(true, 'tap skips the flyover');
    await sleep(1200); await shot('game'); await layout('aim', HUD);
    ok(await ev('(()=>{const p=game.renderer.project(game.ball.x,game.ball.y,game.ball.z),e=document.elementFromPoint(p[0],p[1]);return !!e&&e.id==="view"})()'), 'the ball is not hidden behind a control');
    ok(await ev('document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight'), 'page does not scroll');

    let aim = await ev('game.aim');
    await drag([d.width * 0.35, d.height * 0.36], [d.width * 0.65, d.height * 0.36]);
    ok(await ev('game.aim') > aim + 0.05, 'drag aims');
    aim = await ev('game.aim');
    const left = await centre('#t-left');
    await touch('touchStart', left); await sleep(350); await touch('touchEnd');
    ok(await ev('game.aim') < aim - 0.01 && await ev('game.keys.size === 0'), 'holding ◀ aims left and releases');
    const zoom = await ev('game.zoom');
    await pinch(d.width / 2, d.height * 0.36, 30, 90);
    ok(await ev('game.zoom') < zoom * 0.7 && await ev('visualViewport.scale === 1'), 'pinch zooms the camera, not the page');
    await ev('game.zoom=1');
    const club = await ev('game.clubIdx'); await press('#club-next'); ok(await ev('game.clubIdx') !== club, 'club button'); await press('#club-prev');
    const pad = await ev('(()=>{const r=document.querySelector("#shape-pad").getBoundingClientRect();return [r.left+r.width*0.9,r.top+r.height/2]})()');
    await tap(...pad); ok(await ev('game.shape.draw > 0.4'), 'shot shape pad');
    await press('#t-view'); ok(await ev('game.aerial'), 'overhead view'); await press('#t-view');
    await press('#swing-btn'); ok(await ev('game.phase==="swing"'), 'swing starts');
    await sleep(500); await press('#swing-btn'); ok(await ev('game.meterState.stage==="accuracy"'), 'power set');
    await sleep(250); await press('#swing-btn'); ok(await ev('game.strokes===1'), 'ball struck');
    await sleep(700); await shot('flight');
    await ev('game.startHole(0,true)'); await wait('game.phase==="aim"');
    await ev('(()=>{const h=game.hole;game.ball={x:h.pin.x,y:h.pin.y-5,z:h.height(h.pin.x,h.pin.y-5)};game.lie=h.surface(game.ball.x,game.ball.y);game.autoClub();game.autoAim();game.toAim(true)})()');
    await sleep(900); await shot('putting'); await layout('putting', HUD);

    for (const [name, sel] of [['menu', '#btn-menu'], ['card', '#btn-card'], ['help', '#btn-help']]) {
      await press(sel); await sleep(200); await shot(name);
      ok(await ev('(()=>{const r=document.querySelector(".modal.open .box").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight+1})()'), name + ' fits the screen');
      await ev('game.ui.closeAll()');
    }
    await press('#btn-menu'); await press('#m-library'); await sleep(400);
    await press('#lib-save'); await sleep(400); await shot('library');
    ok(await ev('!!game.libraryId'), 'save from the library dialog');
    await press('#lib-close');

    // ---- editor
    await press('#btn-menu'); await press('#m-editor'); await sleep(1500);
    ok(await ev('game.editor.open'), 'editor opens');
    await shot('editor'); await layout('editor', ['#ed-panel-toggle', '#ed-side', '#ed-stage']);
    const state = () => ev('(()=>{const e=game.editor,r=e.canvas.getBoundingClientRect();return {s:e.view.s,x:e.view.x,y:e.view.y,cx:r.left+r.width/2,cy:r.top+r.height/2,w:r.width,h:r.height,past:e.history.past.length}})()');
    let s = await state();
    ok(s.h > d.height * 0.3 && s.w > d.width * 0.4, `map has room (${Math.round(s.w)}×${Math.round(s.h)})`);
    await pinch(s.cx, s.cy, 25, 70);
    ok((await state()).s > s.s * 1.8 && (await state()).past === 0, 'pinch zooms the map without editing');
    await ev('game.editor.fit(); game.editor.draw()');
    const at = (x, y) => ev(`(()=>{const e=game.editor,r=e.canvas.getBoundingClientRect(),p=e.toScreen([${x},${y}]);return [r.left+p[0],r.top+p[1]]})()`);
    const pin = await ev('game.editor.h.pin');
    let p = await at(...pin);
    await drag([p[0] + 12, p[1] + 8], [p[0] + 30, p[1] + 26]);
    ok(await ev(`JSON.stringify(game.editor.h.pin)!==${JSON.stringify(JSON.stringify(pin))}`), 'a near miss still grabs and drags the flag');
    await ev('game.editor.undo()');
    // a second finger part way through a drag turns it into a pinch and leaves the flag alone
    p = await at(...pin);
    await touch('touchStart', p); await touch('touchMove', [p[0] + 20, p[1] + 20]); await touch('touchStart', [p[0] + 20, p[1] + 20], [p[0] - 60, p[1]]); await touch('touchMove', [p[0] + 30, p[1] + 20], [p[0] - 80, p[1]]); await touch('touchEnd'); await sleep(150);
    ok(await ev(`JSON.stringify(game.editor.h.pin)===${JSON.stringify(JSON.stringify(pin))}`), 'a pinch never leaves a half-made edit');
    await ev('game.editor.fit(); game.editor.draw()');
    await press('[data-tool="water"]');
    s = await state();
    const n = await ev('(game.editor.h.water||[]).length');
    for (const [fx, fy] of [[-0.3, -0.1], [-0.15, -0.1], [-0.2, 0.05]]) await tap(s.cx + fx * s.w, s.cy + fy * s.h);
    ok(await ev('!document.querySelector("#ed-finishbar").hidden'), 'finish button while drawing');
    await shot('drawing');
    await press('#ed-finish'); ok(await ev('(game.editor.h.water||[]).length') === n + 1, 'shape drawn by touch');
    await press('[data-tab="ground"]'); await press('[data-tool="raise"]'); await sleep(600);
    s = await state();
    await drag([s.cx - 30, s.cy], [s.cx + 30, s.cy + 20]);
    ok((await state()).past === s.past + 1, 'brush by touch');
    await sleep(700); await shot('editor-ground');
    await press('[data-tab="green"]'); await sleep(700); await shot('editor-green');
    await press('[data-tab="weather"]'); await sleep(300); await shot('editor-weather');
    const before = (await state()).w * (await state()).h;
    await press('#ed-panel-toggle'); s = await state();
    ok(s.w * s.h > before * 1.2, 'panel hides to give the map room');
    await shot('editor-full');
    await press('#ed-panel-toggle');
    await press('#ed-library'); await sleep(300); await shot('editor-library'); await press('#lib-close');
    await press('#ed-play'); await sleep(500); await wait('game.phase==="aim"'); await sleep(600); await shot('playing-draft');
    await layout('playing a draft', [...HUD, '#ed-back']);
    await press('#ed-back'); ok(await ev('game.editor.open'), 'back to the editor');
    // turning the device
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: d.height, height: d.width, deviceScaleFactor: d.dpr, mobile: true }); await sleep(600);
    ok(await ev('(()=>{const e=game.editor;return e.size.w===e.canvas.parentElement.clientWidth && e.size.h===e.canvas.parentElement.clientHeight})()'), 'editor follows rotation');
    await press('#ed-close'); await sleep(500); await wait('game.phase!=="loading"'); await sleep(900); await shot('rotated');
    await layout('after rotation', HUD);
  } catch (e) {
    ok(false, e.message);
    await cdp.send('Page.captureScreenshot', { format: 'jpeg' }).then((r) => writeFile(join(out, d.name + '-failed.jpeg'), Buffer.from(r.data, 'base64'))).catch(() => {});
  }
  if (b.errors.length) { console.log(b.errors.slice(0, 5)); fails++; }
  await b.close();
}
console.log('fails', fails);
process.exit(fails ? 1 : 0);
