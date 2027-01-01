#!/usr/bin/env node
// Drives the course editor in headless Chrome with real mouse and key events: edit, undo, play, reload, save, export.
//   node tools/editor-check.mjs [screenshotDir]
import { writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, reload } from './browser.mjs';
const out=process.argv[2]||join(tmpdir(),'fairway-editor'); await mkdir(out,{recursive:true});
const b = await launch({ query: 'course=courses/lincoln-park.json' });
const {cdp}=b; const ev=(s)=>cdp.eval(s); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const shot=async(n)=>{const r=await cdp.send('Page.captureScreenshot',{format:'jpeg',quality:80}); await writeFile(`${out}/${n}.jpeg`,Buffer.from(r.data,'base64'));};
let fails=0; const ok=(c,m)=>{console.log((c?'ok   ':'FAIL ')+m); if(!c)fails++;};
const mouse=(type,x,y,o={})=>cdp.send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1,...o});
const click=async(x,y)=>{await mouse('mousePressed',x,y);await mouse('mouseReleased',x,y);await sleep(60)};
const drag=async(a,c)=>{await mouse('mousePressed',...a);for(let i=1;i<=6;i++)await mouse('mouseMoved',a[0]+(c[0]-a[0])*i/6,a[1]+(c[1]-a[1])*i/6);await mouse('mouseReleased',...c);await sleep(80)};
const key=async(k,code,vk,mods=0)=>{for(const type of ['keyDown','keyUp'])await cdp.send('Input.dispatchKeyEvent',{type,key:k,code,windowsVirtualKeyCode:vk,modifiers:mods});await sleep(60)};
// page position of a world point
const at=(x,y)=>ev(`(()=>{const e=game.editor,r=e.canvas.getBoundingClientRect(),p=e.toScreen([${x},${y}]);return [r.left+p[0],r.top+p[1]]})()`);
const press=async(sel)=>{const p=await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);await click(...p)};
const set=(sel,v)=>ev(`(()=>{const i=document.querySelector(${JSON.stringify(sel)});i.value=${JSON.stringify(v)};i.dispatchEvent(new Event('change'));})()`);
const H=()=>ev('JSON.parse(JSON.stringify(game.editor.h,(k,v)=>k==="grid"?undefined:v))');
const wait=async(expr,ms=60000)=>{const t=Date.now();while(!(await ev(expr))){if(Date.now()-t>ms)throw new Error('timeout '+expr);await sleep(100)}};

await wait('game.hole && game.phase!=="loading"');
await ev(`game.startHole(16,true)`); await sleep(300); await wait('game.phase==="aim"');
await ev(`game.strokes=2; game.ball={x:game.ball.x,y:game.ball.y+20,z:game.hole.height(game.ball.x,game.ball.y+20)}; game.scores=[{strokes:5,putts:2,done:true}]`);
const gridBefore=await ev('JSON.stringify(game.course.raw.holes.map(h=>h.terrain.grid))');
await ev(`game.ui.openMenu()`); await press('#m-editor'); await sleep(800);
ok(await ev('game.editor.open && game.editor.hole===16'),'opens on the hole being played');
const noStray=async(when)=>ok(await ev('[...document.querySelector("#ed-side").childNodes].every(n=>n.nodeType===1)'),'no stray text in the side panel '+when);
await noStray('with nothing selected');

const h0=await H();
// move the bunker: select, then drag
const c=h0.bunkers[0].points.reduce((s,p)=>[s[0]+p[0]/h0.bunkers[0].points.length,s[1]+p[1]/h0.bunkers[0].points.length],[0,0]);
await click(...await at(...c));
ok(await ev('game.editor.sel?.kind==="bunker"'),'click selects the bunker');
await noStray('with a feature selected'); await key('Escape','Escape',27); await noStray('after deselecting');
await press('[data-tool="tree"]'); await noStray('with the tree tool'); await press('[data-tool="select"]');
await click(...await at(...c));
let p=await at(...c); await drag(p,[p[0]-90,p[1]+60]);
let h1=await H();
ok(h1.bunkers[0].points[0][0]<h0.bunkers[0].points[0][0]-5 && h1.bunkers[0].points[0][1]<h0.bunkers[0].points[0][1]-3,'drag moves the bunker');
await press('#ed-undo'); ok(JSON.stringify((await H()).bunkers)===JSON.stringify(h0.bunkers),'undo');
await press('#ed-redo'); ok(JSON.stringify((await H()).bunkers)===JSON.stringify(h1.bunkers),'redo');
// vertex drag, midpoint insert, delete with the keyboard
await ev('game.editor.sel={kind:"bunker",i:0}; game.editor.refresh()');
const n=h1.bunkers[0].points.length;
p=await at(...h1.bunkers[0].points[0]); await drag(p,[p[0]-20,p[1]-15]);
let h2=await H(); ok(JSON.stringify(h2.bunkers[0].points[0])!==JSON.stringify(h1.bunkers[0].points[0]) && h2.bunkers[0].points.length===n,'drag a point');
const q=h2.bunkers[0].points, mid=[(q[2][0]+q[3][0])/2,(q[2][1]+q[3][1])/2];
await ev('game.editor.view.s=14; game.editor.view.x='+mid[0]+'; game.editor.view.y='+mid[1]+'; game.editor.draw()');
p=await at(...mid); await drag(p,[p[0]+30,p[1]+10]);
ok((await H()).bunkers[0].points.length===n+1,'drag a midpoint adds a point');
await key('Delete','Delete',46); ok((await H()).bunkers[0].points.length===n,'Delete removes the point');
await ev('game.editor.fit(); game.editor.draw()');
// draw water, plant a tree, aim point, pin, tee
await press('[data-tool="water"]');
for (const w of [[-35,110],[-15,115],[-18,135],[-38,130]]) await click(...await at(...w));
await key('Enter','Enter',13);
ok((await H()).water?.length===1 && (await H()).water[0].points.length===4,'draw water');
await set('#ed-level','30');
await press('[data-tool="tree"]'); await click(...await at(20,60)); await click(...await at(26,75));
ok((await H()).trees?.length===2,'plant two trees');
await press('[data-tool="aim"]'); await click(...await at(8,120));
ok((await H()).tee.aim?.length===1,'add aim point');
await press('[data-tool="pin"]'); await click(...await at(2,218));
ok(Math.abs((await H()).pin[0]-2)<1,'place pin');
await press('[data-tool="select"]');
await drag(await at(0,0),await at(6,2));
ok(Math.abs((await H()).tee.position[0]-6)<1.5,'drag tee');
await set('#ed-par','4'); await set('#ed-hcp','7'); await set('#ed-holename','<img src=x onerror="window.__xss=1">Ocean'); await set('#ed-name','Lincoln <b>edited</b>');
let h3=await H(); ok(h3.par===4&&h3.handicap===7,'par and handicap');
await set('#ed-hcp',''); ok(!('handicap' in await H()),'clearing handicap removes it'); await set('#ed-hcp','7');
await sleep(900); await shot('edited');
// automatic trees off
const autoCount=await ev('game.editor.preview.hole.trees.length');
await press('#ed-auto'); await sleep(900);
ok((await H()).scenery.treeDensity===0 && await ev('game.editor.preview.hole.trees.length')<=2+0,'automatic trees cleared ('+autoCount+' -> '+await ev('game.editor.preview.hole.trees.length')+')');
await press('#ed-undo'); await sleep(200);
// holes
await press('#ed-addhole'); await sleep(900); ok(await ev('game.editor.course.holes.length===19 && game.editor.hole===17'),'add hole'); await shot('newhole');
await press('#ed-delhole'); await press('#ed-yes'); ok(await ev('game.editor.course.holes.length===18'),'delete hole');
await ev('game.editor.goto(16)');
// play and return
const saved0=await ev('game.library.list().then(l=>JSON.stringify(l))');
const edited=await ev('JSON.stringify(game.editor.course)');
await press('#ed-play'); await sleep(400); await wait('game.phase==="aim"');
ok(await ev('game.hole.spec.water.length===1 && game.hole.par===4 && !game.editor.open && !document.querySelector("#ed-back").hidden'),'play this hole uses the draft');
await sleep(600); await shot('play');
ok(await ev('!window.__xss'),'course text not run');
await key(' ','Space',32); await sleep(100); ok(await ev('game.phase==="swing"'),'game takes keys while playing the draft');
await press('#ed-back'); await sleep(300);
ok(await ev('game.editor.open')&&await ev('JSON.stringify(game.editor.course)')===edited,'back: edits intact');
ok(await ev('game.editor.history.past.length>5'),'undo history kept');
ok(await ev('game.library.list().then(l=>JSON.stringify(l))')===saved0,'playing did not write the saved course');
await press('#ed-close'); await sleep(400); await wait('game.phase!=="loading"');
ok(await ev('game.holeIndex===16 && game.strokes===2 && game.scores[0].strokes===5 && !game.editorPlay && !(game.course.raw.holes[16].water)'),'close restores the round that was in progress');
// reload keeps unsaved draft
await reload(cdp); await wait('game.phase!=="loading"');
await ev('game.ui.openMenu()'); await press('#m-editor'); await sleep(900);
ok(await ev('game.editor.dirty && JSON.stringify(game.editor.course)')===edited,'unsaved edits survive a reload');
ok(await ev('JSON.stringify(game.editor.course.holes.map(h=>h.terrain.grid))')===gridBefore,'terrain grids unchanged');
ok(await ev('game.editor.course.license==="ODbL-1.0" && game.editor.course.attribution.includes("OpenStreetMap")'),'attribution kept');
// export
await ev('window.__c=URL.createObjectURL; URL.createObjectURL=(bl)=>{window.__blob=bl; return window.__c(bl)}; HTMLAnchorElement.prototype.click=function(){window.__dl=this.download}');
await press('#ed-export'); const text=await ev('window.__blob.text()');
await writeFile(out+'/export.json',text);
ok(JSON.stringify(JSON.parse(text))===edited,'export matches the draft ('+(text.length/1024|0)+' KB)');
// saving adds to the library and leaves other courses alone
const lib=(expr)=>ev(`(async()=>{const l=game.library, list=await l.list(), cur=await l.current(); return ${expr}})()`);
await ev('game.library.save({name:"Mine",holes:[{tee:[0,0],pin:[0,100],green:{type:"circle",center:[0,100],radius:10}}]}).then(()=>1)');
await press('#ed-save'); await sleep(400);
ok(await lib('list.length===2 && list.find(r=>r.id===cur).name==="Lincoln <b>edited</b>" && list.some(r=>r.name==="Mine")') && await ev('!game.editor.dirty'),'save adds an entry and keeps the others');
await set('#ed-holename','Again'); await press('#ed-save'); await sleep(400);
ok(await lib('list.length===2 && JSON.parse(list.find(r=>r.id===cur).text).holes[16].name==="Again"'),'saving again updates the same entry');
ok(await ev('!location.search.includes("course=")'),'address no longer overrides the saved course');
// new, with unsaved edits, asks
await set('#ed-holename','Once more'); await press('#ed-new'); ok(await ev('document.querySelector("#ed-ask").style.display==="flex"'),'New asks first');
await key('Escape','Escape',27); ok(await ev('game.editor.course.holes.length===18'),'Escape cancels');
await reload(cdp); await wait('game.phase!=="loading"');
ok(await ev('game.course.name==="Lincoln <b>edited</b>" && game.course.holes[16].water.length===1'),'reload opens the saved course in the game');
// exported file loads in the game
await ev(`game.loadCourseText(${JSON.stringify(text)},'export.json')`); await sleep(300); await wait('game.phase!=="loading"');
ok(await ev('game.course.holes.length===18 && game.course.warnings.length===0'),'exported JSON loads with no warnings');
ok(await ev('!window.__xss && !document.querySelector("#ed-side b b, #hole-info img")'),'no injected markup');
// ---- ground, green and weather
ok(await ev('!document.documentElement.classList.contains("touch") && !document.querySelector("#touch-controls") && game.viewFov()===50'),'a mouse-driven page has no touch layout');
await ev('game.editor.show()'); await sleep(900); await ev('game.editor.goto(16)'); await sleep(900);
await press('[data-tab="ground"]'); await press('[data-tool="raise"]');
const Z='game.editor.preview.hole.height(0,100*game.editor.preview.U)';
const z0=await ev(Z), grid0=await ev('game.editor.h.terrain.grid.heights.map(r=>r.join()).join()');
await set('#ed-strength','4'); await drag(await at(-6,100),await at(6,100)); await sleep(900);
ok(await ev(Z)>z0+2,'the raise brush lifts the ground');
await shot('ground');
await press('#ed-undo'); await sleep(900); ok(await ev('game.editor.h.terrain.grid.heights.map(r=>r.join()).join()')===grid0 && Math.abs(await ev(Z)-z0)<0.01,'undo restores the ground');
await press('#ed-redo'); await sleep(900);
const raised=await ev(Z);
await press('#ed-play'); await sleep(400); await wait('game.phase==="aim"');
ok(Math.abs(await ev('game.hole.height(0,100*0.9144)')-raised)<0.01,'the played hole has the same ground as the map');
await press('#ed-back'); await sleep(900);
await press('[data-tool="hill"]'); await click(...await at(30,120));
ok(await ev('game.editor.h.terrain.hills.length===1 && game.editor.sel.kind==="hill"'),'add a hill');
await set('#ed-ph','6'); p=await at(30,120); await drag(p,[p[0]+20,p[1]]);
ok(await ev('game.editor.h.terrain.hills[0].height===6 && game.editor.h.terrain.hills[0].center[0]>31'),'edit and move the hill');
await press('[data-tab="green"]'); await sleep(900);
await set('#ed-slope','12'); await sleep(900);
ok(await ev('/will not stop/.test(document.querySelector("#ed-side").textContent)'),'warns about a green too steep to hold a ball');
await shot('green-steep');
await set('#ed-slope','1.5'); await set('#ed-toward','90'); await sleep(900);
ok(await ev('!/will not stop/.test(document.querySelector("#ed-side").textContent) && game.editor.h.green.slope.toward===90'),'slope and direction');
const pin=await ev('game.editor.h.pin');
await press('[data-tool="bump"]'); await click(...await at(pin[0]+3,pin[1]-3));
ok(await ev('game.editor.h.green.contours.length===1'),'add a bump');
await set('#ed-ph','0.4'); ok(await ev('game.editor.h.green.contours[0].height===0.4'),'bump height');
await press('#ed-measured'); ok(await ev('!game.editor.h.green.slope'),'back to the measured ground');
await press('[data-tab="weather"]'); await sleep(300);
await press('#ed-unown-wind'); await press('#ed-unown-sky');
await set('#ed-wind','fixed'); await set('#ed-speed0','17'); await set('#ed-from','270'); await set('#ed-preset','golden-hour'); await set('#ed-clouds','0.8');
ok(await ev('JSON.stringify(game.editor.course.wind)===\'{"from":270,"speed":17}\' && game.editor.course.sky.clouds===0.8'),'course wind and sky');
await set('#ed-scope','hole'); await set('#ed-wind','range'); await set('#ed-speed1','30'); await set('#ed-speed0','30'); await set('#ed-sunel','60');
ok(await ev('game.editor.h.wind.speed[0]===30 && game.editor.h.sky.sunElevation===60'),'wind and sky for one hole');
await shot('weather');
await press('#ed-play'); await sleep(400); await wait('game.phase==="aim"');
ok(await ev('Math.abs(game.hole.wind.mph-30)<0.01 && game.renderer.sky.sunElevation===60'),'the hole plays with that wind and sun');
await press('#ed-back'); await sleep(300);
await set('#ed-wind',''); await press('#ed-skyreset');
ok(await ev('!game.editor.h.wind && !game.editor.h.sky'),'hole settings can be cleared');
await press('#ed-play'); await sleep(400); await wait('game.phase==="aim"');
ok(await ev('Math.abs(game.hole.wind.mph-17)<0.01 && game.hole.wind.from===270'),'and the course settings apply again');
await press('#ed-back');
console.log('errors',b.errors,'fails',fails); await b.close();
process.exit(fails||b.errors.length?1:0);
