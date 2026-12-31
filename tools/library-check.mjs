#!/usr/bin/env node
// "My courses" in headless Chrome: migration from the old single slot, the dialog, and storage that is
// missing or full.   node tools/library-check.mjs [screenshotDir]
import { writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, reload, gameReady } from './browser.mjs';

const out = process.argv[2] || join(tmpdir(), 'fairway-library');
await mkdir(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const hole = { tee: [0, 0], pin: [0, 150], green: { shape: { type: 'circle', center: [0, 150], radius: 14 } } };
const named = (name) => JSON.stringify({ name, holes: [hole] });
const EVIL = '<img src=x onerror="window.__xss=1">';

async function session(boot, body) {
  const b = await launch({ boot });
  const { cdp } = b;
  const ev = (s) => cdp.eval(s);
  const press = async (sel) => {
    const p = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 });
    await sleep(250);
  };
  const type = (sel, v) => ev(`(()=>{const i=document.querySelector(${JSON.stringify(sel)});i.value=${JSON.stringify(v)};i.dispatchEvent(new Event('input'))})()`);
  const shot = async (n) => { const r = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 }); await writeFile(join(out, n + '.jpeg'), Buffer.from(r.data, 'base64')); };
  const lib = (expr) => ev(`(async()=>{const l=game.library, list=await l.list(), cur=await l.current(); return ${expr}})()`);
  const open = async () => { await ev('game.ui.openMenu()'); await press('#m-library'); };
  const row = (name, action) => ev(`(()=>{const li=[...document.querySelectorAll('#library li')].find(l=>l.querySelector('b')?.textContent===${JSON.stringify(name)});li.querySelector('.${action}').click()})()`).then(() => sleep(400));
  try {
    await gameReady(cdp);
    await body({ cdp, ev, press, type, shot, lib, open, row });
  } catch (e) {
    ok(false, e.message);
  }
  if (b.errors.length) { console.log(b.errors); fails++; }
  await b.close();
}

// an earlier version's storage, seeded once
const seed = `if (!sessionStorage.seeded) { sessionStorage.seeded = 1;
  localStorage.setItem('fairway.course.v1', ${JSON.stringify(named('My old course'))});
  localStorage.setItem('fairway.course.v1.previous', ${JSON.stringify(named('Older one'))});
  localStorage.setItem('fairway.editor.v1', ${JSON.stringify(JSON.stringify({ v: 1, dirty: true, hole: 0, course: JSON.parse(named('Half finished')) }))});
}`;

await session(seed, async ({ cdp, ev, press, type, shot, lib, open, row }) => {
  ok(await ev('game.library.kind === "idb" && game.course.name === "My old course"'), 'the old saved course opens from IndexedDB');
  ok(await lib('list.map(r=>r.name).sort().join()') === 'My old course,Older one (backup)', 'saved course and backup were moved');
  ok(await ev('!localStorage.getItem("fairway.course.v1") && !localStorage.getItem("fairway.editor.v1")'), 'originals removed after copying');
  await ev('game.editor.show()'); await sleep(600);
  ok(await ev('game.editor.dirty && game.editor.course.name === "Half finished"'), 'the old editor draft was kept');
  await ev('game.editor.close()'); await gameReady(cdp);

  await open();
  await shot('library');
  await type('#lib-name', EVIL);
  await press('#lib-saveas');
  ok(await lib(`list.length === 3 && list.find(r=>r.id===cur).name === ${JSON.stringify(EVIL)}`), 'save as new adds an entry and makes it current');
  ok(await ev('!window.__xss && !document.querySelector("#library img, #hole-info img")'), 'a name is shown as text');
  await type('#lib-name', 'Older one (backup)');
  await press('#lib-saveas');
  ok(await ev('!!document.querySelector("#lib-ask")') && await lib('list.length === 3'), 'a name already in use asks first');
  await press('#lib-no');
  await row('Older one (backup)', 'rename'); await type('#lib-rename', 'Second course'); await row('Older one (backup)', 'rename').catch(() => {});
  await ev('document.querySelector("#lib-rename").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))'); await sleep(400);
  ok(await lib('list.some(r=>r.name === "Second course" && JSON.parse(r.text).name === "Second course")'), 'rename');
  await row('Second course', 'load'); await gameReady(cdp); await sleep(300);
  ok(await ev('game.course.name === "Second course" && !document.querySelector("#library.open")'), 'load plays that course');
  await reload(cdp); await sleep(300);
  ok(await ev('game.course.name === "Second course"'), 'and it is the one opened after a reload');
  await open(); await row('My old course', 'delete');
  await shot('delete');
  ok(await lib('list.length === 3'), 'delete asks first');
  await press('#lib-yes');
  ok(await lib('list.length === 2 && !list.some(r=>r.name === "My old course")'), 'delete');
  await row('Second course', 'delete'); await press('#lib-yes');
  ok(await lib('list.length === 1 && cur === undefined') && await ev('game.libraryId === null'), 'deleting the open course leaves it on screen, unsaved');
  await press('#lib-close');
  // from the editor: load an entry, and replace only after confirming discarded edits
  await ev('game.editor.show()'); await sleep(500);
  await ev('game.editor.edit((h)=>{h.par=5})');
  await press('#ed-library'); await row(EVIL, 'load');
  ok(await ev('document.querySelector("#ed-ask").style.display === "flex"'), 'loading over unsaved edits asks');
  await press('#ed-yes');
  ok(await ev(`game.editor.course.name === ${JSON.stringify(EVIL)} && !game.editor.dirty && !!game.editor.libId`), 'the editor opens a saved course');
  await ev('game.ui.closeAll()');
  // a file loaded in the game, then saved as a copy from the game, must not let the editor write over the original
  await ev(`game.loadCourseText(${JSON.stringify(named('From file'))}, 'f.json')`); await sleep(600);
  ok(await lib('list.find(r=>r.id===cur).name === "From file" && game.libraryId === cur'), 'a loaded file is listed and is the open course');
  await ev('game.editor.show()'); await sleep(500); await ev('game.editor.close()'); await sleep(500);
  await open(); await type('#lib-name', 'Copy'); await press('#lib-saveas'); await press('#lib-close');
  await ev('game.editor.show()'); await sleep(500); await ev('game.editor.edit((h)=>{h.par=4})'); await press('#ed-save');
  ok(await lib('list.find(r=>r.id===cur).name === "Copy" && list.some(r=>r.name==="From file" && JSON.parse(r.text).holes[0].par===undefined)'), 'the editor saves to the copy, not the original');
  // the editor's save leaves the game holding an older copy, which must not overwrite it
  await ev('game.editor.edit((h)=>{h.par=5})'); await press('#ed-save'); await ev('game.editor.close()'); await sleep(500);
  await open(); await press('#lib-save');
  ok(await ev('!!document.querySelector("#lib-ask")') && await lib('list.some(r=>r.name==="Copy" && JSON.parse(r.text).holes[0].par===5)'), 'the game asks before writing its older copy over a newer save');
  await press('#lib-no');
  await type('#lib-name', 'Something else'); await press('#lib-close');
  await open(); await press('#lib-save'); await press('#lib-no'); await press('#lib-close');
  await ev('game.editor.show()'); await sleep(500);
  await press('#ed-library'); await type('#lib-name', 'Renamed by save'); await press('#lib-save');
  ok(await ev('/Write over/.test(document.querySelector("#lib-ask")?.textContent)'), 'saving under a new name asks before writing over the old entry');
  await press('#lib-no'); await press('#lib-close');
  // an edit made just before the page closes is not lost
  await ev('game.editor.edit((h)=>{h.name="last second"})');
  await reload(cdp); await sleep(400); await ev('game.editor.show()'); await sleep(600);
  ok(await ev('game.editor.h.name === "last second" && game.editor.dirty'), 'an edit just before reload is kept');
  // full disk
  await ev('game.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException("full", "QuotaExceededError"); }');
  await press('#ed-save');
  ok(await ev('/out of storage/.test(document.querySelector("#ed-status").textContent)'), 'a full disk is reported by Save');
  await press('#ed-library'); await press('#lib-save');
  ok(await ev('/out of storage/.test(document.querySelector("#lib-msg").textContent)'), 'and in the dialog');
  await shot('full');
});

await session('Object.defineProperty(window, "indexedDB", { value: undefined })', async ({ cdp, ev, press, shot, open }) => {
  ok(await ev('game.library.kind === "local"'), 'without IndexedDB the backup storage is used');
  ok(await ev('document.querySelector("#toast").textContent.includes("Limited storage")'), 'and said so');
  await open(); await press('#lib-save');
  ok(await ev('document.querySelector("#library .warn").textContent.includes("backup storage")'), 'and in the dialog');
  await reload(cdp); await sleep(300);
  ok(await ev('!!game.libraryId'), 'saving there survives a reload');
  await shot('fallback');
});

console.log('fails', fails);
process.exit(fails ? 1 : 0);
