// game.js — game state, controls, cameras and shot flow.

import { loadTreeModels } from './gfx/treeModels.js';
import { parseCourse, Hole, SURF } from './course.js';
import { CLUBS, simulate, launchFromSwing, clubChart, surfaceParams, flatEnv, BALL_R } from './physics.js';
import { Renderer } from './renderer.js';
import { clamp, lerp, DEG, mulberry32 } from './math.js';
import { composeSettings, loadChoice, saveChoice, autoDetect, deviceInfo } from './gfx/quality.js';
import { Governor } from './gfx/adaptive.js';
import { Diagnostics } from './diagnostics.js';
import { Showcase } from './showcase.js';
import { Editor } from './editor/editor.js';
import { Library, storageProblem } from './library.js';
import { LibraryDialog } from './library-ui.js';
import { setupTouch } from './touch.js';
import { UI, METER_MIN, METER_MAX, scoreName, fmtToPar, YD, FT } from './ui.js';

const DEFAULT_COURSE = 'courses/lantern-bay.json';
const PUTT_RANGES = [2.5, 5, 8, 12, 18, 26, 36, 50]; // metres of flat roll at 100%
const G = 9.81;

const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const fmtYds = (m) => `${Math.round(m / YD)} yds`;
function fmtShort(m) {
  const ft = m / FT;
  if (ft < 1) return `${Math.round(ft * 12)} in`;
  if (ft < 60) return `${ft < 10 ? ft.toFixed(1) : Math.round(ft)} ft`;
  return fmtYds(m);
}

// ---------------------------------------------------------------------------------------------- sound
class Sfx {
  constructor() { this.on = true; }
  init() {
    if (!this.ctx) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { this.ctx = null; }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }
  noise(dur, { freq = 2000, q = 1, gain = 0.5, type = 'bandpass', delay = 0, decay = 4 } = {}) {
    const c = this.ctx;
    if (!c || !this.on) return;
    const len = Math.ceil(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp((-decay * i) / len);
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain();
    g.gain.value = gain;
    src.connect(f).connect(g).connect(c.destination);
    src.start(c.currentTime + delay);
  }
  tone(freq, dur, gain = 0.3, delay = 0, type = 'sine') {
    const c = this.ctx;
    if (!c || !this.on) return;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = freq;
    const t = c.currentTime + delay;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(c.destination);
    o.start(t); o.stop(t + dur + 0.02);
  }
  strike(power, putter) {
    if (putter) { this.noise(0.05, { freq: 3200, q: 3, gain: 0.25 * (0.4 + power), decay: 9 }); this.tone(900, 0.06, 0.05); return; }
    this.noise(0.09, { freq: 2600, q: 0.9, gain: 0.55 * (0.5 + power * 0.5), decay: 7 });
    this.tone(140, 0.12, 0.25 * power);
    this.noise(0.5, { freq: 5000, q: 0.5, gain: 0.04, type: 'highpass', delay: 0.05, decay: 3 });
  }
  land(speed) { this.noise(0.08, { freq: 500, q: 0.8, gain: clamp(speed / 40, 0.03, 0.25), decay: 8 }); }
  sand() { this.noise(0.25, { freq: 1500, q: 0.4, gain: 0.25, decay: 5 }); }
  tree() { for (let i = 0; i < 4; i++) this.noise(0.06, { freq: 900 + Math.random() * 1500, q: 2, gain: 0.25, delay: i * 0.045, decay: 6 }); }
  splash() { this.noise(0.9, { freq: 700, q: 0.5, gain: 0.5, type: 'lowpass', decay: 4 }); this.noise(0.4, { freq: 3000, q: 0.6, gain: 0.12, delay: 0.05 }); }
  cup() { [0, 0.09, 0.16, 0.21].forEach((d, i) => this.noise(0.05, { freq: 2200 - i * 200, q: 6, gain: 0.3 - i * 0.05, delay: d, decay: 10 })); }
  cheer() { this.noise(1.6, { freq: 1200, q: 0.3, gain: 0.12, delay: 0.25, decay: 2.5 }); }
}

// ---------------------------------------------------------------------------------------------- game
class Game {
  constructor() {
    this.canvas = document.getElementById('view');
    this.ui = new UI(this);
    this.qualityChoice = loadChoice(location.search);
    this.device = deviceInfo();
    this.autoLevel = autoDetect(this.device);
    this.gfxOverrides = {};
    try {
      this.makeRenderer();
    } catch (e) {
      this.ui.loading(null, e.message);
      throw e;
    }
    this.bindContext();
    this.sfx = new Sfx();
    this.skill = 0.93;
    this.chart = clubChart(this.skill);
    this.time = 0;
    this.phase = 'loading';
    this.zoom = 1;
    this.orbit = 0;
    this.orbitHeld = false;
    this.aerial = false;
    this.keys = new Set();
    this.shape = { draw: 0, height: 0 };
    this.meterState = { stage: 'idle', pos: 0, power: 0 };
    this.cam = { eye: [0, -10, 5], tgt: [0, 100, 0] };
    this.scores = [];
    this.yardages = [];
    this.timers = [];
    this.puttRangeIdx = 3;
    this.paused = false; // test hook: pause the loop and drive it with step()
    this.fixedCam = null; // showcase camera: { eye, tgt } in plan metres
    this.diag = new Diagnostics(this);
    this.showcase = new Showcase(this);
    this.editor = new Editor(this);
    this.library = null; // opened in boot
    this.libraryId = null; // the saved course being played, if it is one
    this.libraryDialog = new LibraryDialog(this);
    this.touchUI = setupTouch(this);
    this.bindInput();
    // keep the round across page reloads when hosted with claude.hot (no-op elsewhere)
    const hot = window.claude?.hot;
    hot?.snapshot?.(() => this.hotState());
    if (hot?.ready) hot.ready((d) => this.boot(d || {}));
    else this.boot(hot?.data ?? {});
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
  }

  get club() { return CLUBS[this.clubIdx]; }

  // ---------------------------------------------------------------- graphics quality
  get level() { return this.qualityChoice === 'auto' ? this.autoLevel : this.qualityChoice; }

  makeRenderer() {
    const settings = composeSettings(this.level, { search: location.search, auto: this.qualityChoice === 'auto', overrides: this.gfxOverrides });
    this.renderer = new Renderer(this.canvas, settings);
    this.governor = settings.adaptive ? new Governor(settings.targetMs) : null;
  }

  // apply new settings: every GPU object is rebuilt, the game state is untouched
  rebuildRenderer() {
    if (this.contextLost) return;
    this.renderer.dispose();
    this.makeRenderer();
    if (this.hole) this.renderer.setHole(this.hole, this.course);
  }

  setQuality(choice) {
    this.qualityChoice = choice;
    saveChoice(choice);
    this.rebuildRenderer();
  }

  bindContext() {
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.contextLost = true;
      this.ui.toast('Graphics context lost', { sub: 'Waiting for the browser to restore it…', ms: 2500 });
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      try {
        this.makeRenderer(); // the old objects died with the context
        if (this.hole) this.renderer.setHole(this.hole, this.course);
        this.ui.toast('Graphics restored', { ms: 1500 });
      } catch (e) {
        console.error(e);
        this.ui.loading(null, 'Graphics could not be restored. Reload the page to carry on.');
      }
    });
  }

  async boot(d) {
    this.restore = d && d.v === 1 ? d : null;
    let storage = null;
    try { storage = localStorage; } catch {}
    this.library = await Library.open();
    try {
      // a course kept by an earlier version moves into the library
      if (this.library.kind !== 'memory') {
        const failed = await this.library.migrate(storage);
        if (failed.length) this.storageNote = `A saved course could not be moved and stays where it was (${failed[0]}).`;
      }
      await this.editor.preload(storage);
    } catch (e) {
      this.storageNote = `Saved courses could not be read: ${storageProblem(e)}.`;
    }
    if (this.library.kind !== 'idb') this.storageNote ||= `Limited storage: ${this.library.problem}.`;
    this.loadDefault(false);
  }

  hotState() {
    if (this.editorPlay) return this.beforeEditor.state;
    if (!this.course || !this.hole) return {};
    if (this.unscored) return { v: 1, holeIndex: this.holeIndex, scores: this.scores, strokes: 0, putts: 0, ball: null, lie: null, done: false };
    const mid = (this.phase === 'flight' || this.phase === 'settle') && this.shot;
    return {
      v: 1,
      holeIndex: this.holeIndex,
      scores: this.scores,
      strokes: mid ? this.strokes - 1 : this.strokes,
      putts: this.putts,
      ball: mid ? this.shot.ballBefore : this.ball,
      lie: mid ? this.shot.lieBefore : this.lie,
      done: this.phase === 'holed',
    };
  }

  // ---------------------------------------------------------------- loading
  async loadDefault(force) {
    await loadTreeModels(); // never rejects
    if (force) {
      // the saved courses stay in the library; the game just stops opening one of them
      this.setCourseParam(null);
      await this.library.setCurrent(null).catch(() => {});
    } else if (!new URLSearchParams(location.search).get('course')) {
      try {
        const rec = await this.library.get(await this.library.current());
        if (rec) {
          if (this.loadCourseText(rec.text, 'your saved course', true)) return void (this.libraryId = rec.id);
          this.savedFailed = true; // said once a hole is up; the entry is left as it is
          this.restore = null;
        }
      } catch (e) {
        this.storageNote = `Your saved course could not be read: ${storageProblem(e)}.`;
      }
    }
    this.libraryId = null;
    const url = new URLSearchParams(location.search).get('course') || DEFAULT_COURSE;
    this.ui.loading('Loading course…');
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.loadCourseText(await res.text(), url, true);
    } catch (e) {
      this.ui.loading(null, `Couldn't load ${url} (${e.message}).\n\nIf you opened index.html straight from disk, serve the folder instead (for example: python3 -m http.server) — or choose a course JSON file below.`);
    }
  }

  // a course from the picker: it goes in the address so a reload keeps it, and any saved course is left alone
  async loadBundled(url) {
    this.ui.closeAll();
    this.ui.loading('Loading course…');
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      this.restore = null;
      if (!this.loadCourseText(text, url, true)) return this.ui.loading(null);
      this.libraryId = null;
      this.setCourseParam(url);
    } catch (e) {
      this.ui.loading(null);
      this.ui.toast('Course not loaded', { kind: 'bad', sub: e.message, ms: 5000 });
    }
  }

  setCourseParam(url) {
    const u = new URL(location.href);
    if (url) u.searchParams.set('course', url);
    else u.searchParams.delete('course');
    history.replaceState(null, '', u);
  }

  loadCourseText(text, name, quiet) {
    let course;
    try {
      course = parseCourse(text);
    } catch (e) {
      if (!this.course) this.ui.loading(null, `${name}: ${e.message}`);
      else this.ui.toast('Course not loaded', { kind: 'bad', sub: e.message, ms: 5000 });
      this.loadError = e.message;
      return false;
    }
    if (!quiet) {
      this.setCourseParam(null); // the saved copy, not the address, is what a reload should open
      this.libraryId = null;
      this.keep(course.raw, () => this.library.addUnique(course.raw));
      this.ui.toast(`Loaded ${course.name}`, { sub: `${course.holes.length} holes` });
    }
    if (course.warnings.length) console.warn(course.warnings.join('\n'));
    this.ui.closeAll();
    this.startCourse(course);
    return true;
  }

  applyRawCourse(raw, keepHole) {
    const course = parseCourse(raw);
    const idx = keepHole ? clamp(this.holeIndex, 0, course.holes.length - 1) : 0;
    this.course = course;
    this.computeYardages();
    this.setCourseParam(null);
    const id = this.ownEntry(); // read before the save: it may have changed under us
    this.keep(raw, () => this.library.save(raw, id));
    this.ui.setCourse(course);
    this.scores[idx] = undefined;
    this.startHole(idx, true);
  }

  // save to the library and make that entry the one the game opens with
  async keep(raw, write) {
    this.savedElsewhere = null;
    try {
      const rec = await write();
      await this.library.setCurrent(rec.id);
      if (this.course?.raw === raw) this.libraryId = rec.id;
    } catch (e) {
      this.ui.toast('Course not saved', { kind: 'bad', sub: `${storageProblem(e)}. Download the course JSON to keep it.`, ms: 9000 });
    }
  }

  // the entry this game's copy of the course may write over: none once the editor has saved a newer one
  ownEntry() {
    return this.libraryId === this.savedElsewhere ? null : this.libraryId;
  }

  openLibrary() {
    this.ui.closeModal('menu');
    this.libraryDialog.open({
      current: () => (this.editorPlay || !this.course ? null : { raw: this.course.raw, id: this.ownEntry() }),
      onLoad: (rec) => this.loadSaved(rec),
      onSaved: (rec) => {
        this.setCourseParam(null);
        this.libraryId = rec.id;
        this.renameCourse(rec.name);
        this.keep(this.course.raw, () => Promise.resolve(rec));
        this.editor.source = null; // it reloads from here unless it has edits of its own
      },
      onRenamed: (rec) => { if (rec.id === this.libraryId) this.renameCourse(rec.name); this.editor.renamed(rec); },
      onDeleted: (id) => { if (id === this.libraryId) this.libraryId = null; this.editor.deleted(id); },
    });
  }

  renameCourse(name) {
    this.course.raw.name = this.course.name = name;
    this.ui.setCourse(this.course);
  }

  loadSaved(rec) {
    this.restore = null;
    if (!this.loadCourseText(rec.text, rec.name, true)) return;
    this.setCourseParam(null);
    this.libraryId = rec.id;
    this.keep(this.course.raw, () => Promise.resolve(rec));
    this.ui.toast(`Loaded ${this.course.name}`, { sub: `${this.course.holes.length} holes` });
  }

  computeYardages() {
    this.yardages = this.course.holes.map((h) => {
      const line = [h.tee.position, ...h.aims, h.pin];
      let L = 0;
      for (let i = 1; i < line.length; i++) L += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
      return L;
    });
  }

  // the editor's draft, tried out: nothing is written to storage, and the round in progress is set aside
  playDraft(course, i) {
    if (!this.editorPlay) this.beforeEditor = { course: this.course, state: this.hotState(), id: this.libraryId };
    this.editorPlay = true;
    this.clearTimers();
    this.ui.closeAll();
    this.course = course;
    this.scores = [];
    this.computeYardages();
    this.ui.setCourse(course);
    this.startHole(i, true);
  }

  endDraftPlay() {
    if (!this.editorPlay) return;
    const { course, state, id } = this.beforeEditor;
    this.libraryId = id;
    this.ui.closeAll();
    this.restore = state.v === 1 ? state : null;
    this.startCourse(course);
  }

  // a round on the course the editor has just saved
  startSaved(raw, i, id) {
    this.ui.closeAll();
    this.savedElsewhere = null;
    this.libraryId = id;
    this.restore = null;
    this.startCourse(parseCourse(raw));
    if (i) this.startHole(i);
  }

  startCourse(course) {
    this.editorPlay = false;
    this.course = course;
    this.scores = [];
    this.computeYardages();
    this.ui.setCourse(course);
    const r = this.restore;
    this.restore = null;
    if (r && r.holeIndex < course.holes.length && !r.done) this.startHole(r.holeIndex, true, r);
    else {
      if (r && r.scores) this.scores = r.scores.slice(0, course.holes.length);
      this.startHole(r && r.done ? Math.min(r.holeIndex + 1, course.holes.length - 1) : 0);
    }
  }

  newRound() {
    this.scores = [];
    this.startHole(0);
  }

  clearTimers() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }
  later(ms, fn) { this.timers.push(setTimeout(fn, ms)); }

  startHole(i, skipFlyover = false, restore = null) {
    this.clearTimers();
    this.ui.loading(`Building hole ${this.course.holes[i].number}…`);
    this.phase = 'loading';
    setTimeout(() => {
      try {
        this.holeIndex = i;
        const hole = (this.hole = new Hole(this.course, i));
        if (!this.contextLost) this.renderer.setHole(hole, this.course);
        this.ui.setHole(hole);
        this.ui.clearToasts();
        this.unscored = false;
        if (this.storageNote) {
          this.ui.toast('Saved courses', { kind: 'bad', sub: this.storageNote, ms: 12000 });
          this.storageNote = '';
        }
        if (this.savedFailed) {
          this.savedFailed = false;
          this.ui.toast('Your saved course could not be loaded', { kind: 'bad', sub: `It is still saved. ${this.loadError}`, ms: 15000 });
        }
        this.ball = { x: hole.tee.x, y: hole.tee.y, z: hole.tee.z };
        this.lie = SURF.TEE;
        this.strokes = 0;
        this.putts = 0;
        this.ballVisible = true;
        this.shot = null;
        this.tracer = null;
        this.path = null;
        this.splash = null;
        this.shape = { draw: 0, height: 0 };
        this.orbit = 0;
        this.aerial = false;
        if (restore) {
          this.scores = (restore.scores || []).slice(0, this.course.holes.length);
          this.strokes = restore.strokes | 0;
          this.putts = restore.putts | 0;
          if (restore.ball) this.ball = { x: restore.ball.x, y: restore.ball.y, z: hole.height(restore.ball.x, restore.ball.y) };
          this.lie = restore.lie || hole.surface(this.ball.x, this.ball.y);
        }
        this.autoClub();
        this.autoAim();
        this.previewDirty = true;
        this.ui.loading(null);
        if (skipFlyover) this.toAim(true);
        else this.startFlyover();
      } catch (e) {
        console.error(e);
        this.ui.loading(null, `Couldn't build hole ${i + 1}: ${e.message}`);
      }
    }, 30);
  }

  nextHole() {
    if (this.holeIndex + 1 < this.course.holes.length) this.startHole(this.holeIndex + 1);
    else this.ui.showCard(false, true);
  }

  // ---------------------------------------------------------------- input
  bindInput() {
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.keys.clear());
    const cv = this.canvas;
    let drag = null;
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    // two fingers: spread to zoom, move together to look around
    const fingers = new Map();
    let pinch = null;
    const span = () => {
      const [a, b] = [...fingers.values()];
      return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2 };
    };
    cv.addEventListener('pointerdown', (e) => {
      this.sfx.init();
      if (e.pointerType === 'touch') {
        fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (fingers.size >= 2) {
          drag = null;
          pinch = span();
          this.orbitHeld = true;
          try { cv.setPointerCapture(e.pointerId); } catch {}
          return;
        }
      }
      if (this.phase === 'flyover') { this.endFlyover(); return; }
      if (this.phase === 'flight') { if (this.shot) this.shot.fast = true; return; }
      drag = { x: e.clientX, y: e.clientY, button: e.button, moved: 0 };
      cv.setPointerCapture(e.pointerId);
      if (e.button === 2) this.orbitHeld = true;
    });
    cv.addEventListener('pointermove', (e) => {
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && fingers.size >= 2) {
        const now = span();
        this.zoom = clamp(this.zoom * (pinch.d / now.d), 0.45, 3.5);
        this.orbit = clamp(this.orbit + (now.x - pinch.x) * 0.006, -Math.PI, Math.PI);
        pinch = now;
        return;
      }
      if (!drag) return;
      const dx = e.clientX - drag.x;
      drag.x = e.clientX; drag.y = e.clientY;
      drag.moved += Math.abs(dx);
      if (drag.button === 2) this.orbit = clamp(this.orbit + dx * 0.006, -Math.PI, Math.PI);
      else if (this.phase === 'aim') {
        const sens = this.club.putter ? 0.04 : 0.12;
        this.aim += dx * sens * DEG * (e.shiftKey ? 0.25 : 1);
        this.previewDirty = true;
      }
    });
    const end = (e) => {
      fingers.delete(e.pointerId);
      if (fingers.size < 2) pinch = null;
      drag = null;
      this.orbitHeld = false;
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = clamp(this.zoom * (1 + clamp(e.deltaY, -100, 100) * 0.0012), 0.45, 3.5);
    }, { passive: false });
    window.addEventListener('resize', () => {
      clearTimeout(this.resizeT);
      this.resizeT = setTimeout(() => this.hole && this.ui.buildMinimap(this.hole), 200);
    });
  }

  onKey(e, down) {
    if (this.editor.open) return;
    if (e.target && (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT')) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!down) { this.keys.delete(k); return; }
    if (k === 'Escape') {
      if (this.ui.anyModal()) this.ui.closeAll();
      else this.ui.openMenu();
      return;
    }
    if (this.ui.anyModal()) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(k)) e.preventDefault();
    this.keys.add(k);
    if (e.repeat && k !== 'ArrowLeft' && k !== 'ArrowRight' && k !== 'a' && k !== 'd') return;
    this.sfx.init();
    switch (k) {
      case ' ': this.swingPress(); break;
      case 'Enter': if (this.phase === 'flyover') this.endFlyover(); break;
      case 'ArrowUp': case 'w': this.changeClub(-1); break;
      case 'ArrowDown': case 's': this.changeClub(1); break;
      case 'q': this.setShape(this.shape.draw - 0.25, this.shape.height); break;
      case 'e': this.setShape(this.shape.draw + 0.25, this.shape.height); break;
      case 'r': this.setShape(this.shape.draw, this.shape.height + 0.25); break;
      case 'f': this.setShape(this.shape.draw, this.shape.height - 0.25); break;
      case '[': this.changePuttRange(-1); break;
      case ']': this.changePuttRange(1); break;
      case 'm': this.aerial = !this.aerial; break;
      case 'c': this.ui.showCard(false); break;
      case 'h': case '?': this.ui.openModal('help'); break;
      case '`': this.diag.toggle(); break;
      case 'g': this.showcase.toggle(); break;
      case 'n': this.sfx.on = !this.sfx.on; this.ui.toast(this.sfx.on ? 'Sound on' : 'Sound off', { ms: 1200 }); break;
    }
  }

  changeClub(d) {
    if (this.phase !== 'aim') return;
    this.clubIdx = (this.clubIdx + d + CLUBS.length) % CLUBS.length;
    if (this.club.putter) this.autoPuttRange();
    this.previewDirty = true;
  }

  setShape(draw, height) {
    if (this.phase !== 'aim' && this.phase !== 'loading') return;
    this.shape = { draw: clamp(draw, -1, 1), height: clamp(height, -1, 1) };
    this.previewDirty = true;
  }

  changePuttRange(d) {
    this.puttRangeIdx = clamp(this.puttRangeIdx + d, 0, PUTT_RANGES.length - 1);
  }

  // ---------------------------------------------------------------- club / aim helpers
  autoClub() {
    const h = this.hole, b = this.ball;
    const dp = dist2(b, h.pin);
    const lie = this.lie;
    if (lie === SURF.GREEN || (lie === SURF.FRINGE && dp < 22)) {
      this.clubIdx = CLUBS.length - 1;
      this.autoPuttRange();
      return;
    }
    let d = dp + (h.pin.z - b.z);
    if (lie === SURF.TEE && h.par >= 4) {
      const first = { x: h.line[1][0], y: h.line[1][1] };
      d = Math.max(dist2(b, first), dp > 260 ? 1e9 : dp);
    }
    if (lie === SURF.ROUGH) d /= 0.86;
    if (lie === SURF.SAND) d /= 0.78;
    let pick = -1;
    for (let i = this.chart.length - 2; i >= 0; i--) {
      if (i === 0 && lie !== SURF.TEE) continue;
      if (this.chart[i].total >= d) { pick = i; break; }
    }
    if (pick < 0) pick = lie === SURF.TEE ? 0 : 1;
    this.clubIdx = pick;
  }

  autoPuttRange() {
    const dp = dist2(this.ball, this.hole.pin) + Math.max(0, (this.hole.pin.z - this.ball.z) * 6);
    const need = dp * 1.3 + 0.5;
    let i = PUTT_RANGES.findIndex((r) => r >= need);
    this.puttRangeIdx = i < 0 ? PUTT_RANGES.length - 1 : i;
  }

  autoAim() {
    const h = this.hole, b = this.ball;
    let target = { x: h.pin.x, y: h.pin.y };
    if (this.lie === SURF.TEE && this.strokes === 0) target = { x: h.line[1][0], y: h.line[1][1] };
    else if (!this.club.putter) {
      const reach = this.chart[this.clubIdx].total;
      const dp = dist2(b, h.pin);
      if (dp > reach + 15 && h.line.length > 2) {
        let best = null;
        for (const p of h.line.slice(1, -1)) {
          const q = { x: p[0], y: p[1] };
          const d = dist2(b, q);
          if (d > 40 && d <= reach + 15 && dist2(q, h.pin) < dp - 20 && (!best || dist2(q, h.pin) < dist2(best, h.pin))) best = q;
        }
        if (best) target = best;
      }
    }
    this.aim = Math.atan2(target.x - b.x, target.y - b.y);
  }

  updatePreview() {
    this.previewDirty = false;
    const key = this.club.id + '|' + this.lie + '|' + this.shape.draw + '|' + this.shape.height;
    if (key !== this.marksKey && !this.club.putter) {
      // The meter is linear in carry: build carry(swing speed) for this club/lie/shape on flat ground in
      // still air, then invert it when the ball is struck. Labels show carry at 25/50/75/100%.
      this.marksKey = key;
      const env = flatEnv(SURF.FAIRWAY);
      const curve = [];
      for (const s of [0.06, 0.12, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.08]) {
        const L = launchFromSwing({ club: this.club, power: s, shape: this.shape, lie: this.lie, aim: 0, skill: this.skill, rng: () => 0.5 });
        const r = simulate(env, { x: 0, y: 0, z: BALL_R }, L, { carryOnly: true, seed: 1 });
        curve.push([s, Math.max(0.1, r.carry.y)]);
      }
      this.powerCurve = curve;
      const full = curve[10][1];
      this.powerMarks = [0.25, 0.5, 0.75, 1].map((p) => Math.round((p * full) / YD));
    }
    if (this.club.putter) { this.preview = null; return; }
    const L = launchFromSwing({ club: this.club, power: 1, accuracy: 0, shape: this.shape, lie: this.lie, aim: this.aim, skill: this.skill, rng: () => 0.5 });
    const start = { x: this.ball.x, y: this.ball.y, z: this.ball.z + BALL_R + (this.lie === SURF.TEE ? 0.03 : 0) };
    const r = simulate(this.hole, start, L, { carryOnly: true, seed: 3 });
    this.preview = r.carry;
  }

  // ---------------------------------------------------------------- flyover
  pointAlong(d) {
    const line = this.hole.line;
    if (d <= 0) {
      const a = line[0], b = line[1];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [a[0] + ((b[0] - a[0]) / L) * d, a[1] + ((b[1] - a[1]) / L) * d];
    }
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d <= L || i === line.length - 1) {
        const t = Math.min(d / (L || 1), 1);
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      }
      d -= L;
    }
    return line[line.length - 1];
  }

  startFlyover() {
    this.phase = 'flyover';
    this.fly = { t: 0, T: clamp(this.hole.yardage / 60 + 2.5, 5, 10) };
    this.ui.banner(true);
    this.updateFlyover(0);
    this.cam.eye = this.fly.eye; this.cam.tgt = this.fly.tgt;
  }

  updateFlyover(dt) {
    const f = this.fly, h = this.hole;
    f.t += dt;
    if (f.t > 2.2) this.ui.banner(false);
    const u = clamp(f.t / f.T, 0, 1);
    const e = u * u * (3 - 2 * u);
    const Lt = h.yardage;
    const dc = lerp(-45, Lt - 40, e);
    const p = this.pointAlong(dc);
    const look = this.pointAlong(Math.min(dc + 110, Lt));
    let gz = -1e9;
    for (const k of [-20, 0, 20, 40]) {
      const q = this.pointAlong(dc + k);
      gz = Math.max(gz, h.height(q[0], q[1]));
    }
    const alt = lerp(30, 14, e);
    f.eye = [p[0], p[1], gz + alt];
    f.tgt = [look[0], look[1], h.height(look[0], look[1]) + lerp(0, 1, e)];
    if (u >= 1) this.endFlyover();
  }

  endFlyover() {
    this.ui.banner(false);
    this.toAim(true);
  }

  toAim(cut) {
    this.phase = 'aim';
    this.meterState = { stage: 'idle', pos: 0, power: 0 };
    this.previewDirty = true;
    this.updatePreview();
    if (cut) {
      const c = this.addressCam();
      this.cam.eye = c.eye; this.cam.tgt = c.tgt;
    }
  }

  // ---------------------------------------------------------------- swing
  sweetSpot() { return this.club.putter ? 0.05 : 0.032; }

  // meter power (fraction of full carry) → swing speed fraction, via the club's carry curve
  swingSpeedFor(p) {
    const c = this.powerCurve;
    if (!c) return p;
    const want = p * c[10][1];
    if (want <= c[0][1]) return (c[0][0] * want) / c[0][1];
    for (let i = 1; i < c.length; i++) {
      if (want <= c[i][1] || i === c.length - 1) {
        const [s0, d0] = c[i - 1], [s1, d1] = c[i];
        return clamp(s0 + ((s1 - s0) * (want - d0)) / Math.max(1e-6, d1 - d0), 0.02, 1.1);
      }
    }
    return p;
  }

  swingPress() {
    if (this.ui.anyModal()) return;
    this.sfx.init();
    if (this.phase === 'flyover') return this.endFlyover();
    if (this.phase === 'flight') { if (this.shot) this.shot.fast = true; return; }
    if (this.phase === 'aim') {
      if (this.previewDirty) this.updatePreview();
      this.phase = 'swing';
      this.last = performance.now(); // the meter counts from the press, not from the previous frame
      this.meterState = { stage: 'power', pos: 0, power: 0 };
      return;
    }
    if (this.phase === 'swing') {
      const m = this.meterState;
      // power is the value on screen; the return swing is only charged for time after this press
      if (m.stage === 'power') { m.power = Math.max(0.02, m.pos); m.stage = 'accuracy'; this.last = performance.now(); }
      else if (m.stage === 'accuracy') this.hit(m.pos);
    }
  }

  updateMeter(dt) {
    const m = this.meterState, putter = this.club.putter;
    if (m.stage === 'power') {
      m.pos += (putter ? 0.62 : 0.9) * dt;
      if (m.pos >= METER_MAX) { m.pos = METER_MAX; m.power = METER_MAX; m.stage = 'accuracy'; }
    } else if (m.stage === 'accuracy') {
      m.pos -= (putter ? 0.9 : 1.15) * dt;
      if (m.pos <= METER_MIN) this.hit(METER_MIN);
    }
  }

  hit(accPos) {
    const m = this.meterState;
    m.stage = 'done';
    const sw = this.sweetSpot();
    let acc = Math.abs(accPos) <= sw ? 0 : (Math.sign(accPos) * (Math.abs(accPos) - sw)) / 0.1;
    const rng = Math.random;
    if (m.power > 1) acc += (rng() - 0.5) * (m.power - 1) * 9;
    acc = clamp(acc, -1.2, 1.2);
    const club = this.club;
    const hole = this.hole;
    const start = { x: this.ball.x, y: this.ball.y, z: this.ball.z + BALL_R + (this.lie === SURF.TEE && !club.putter ? 0.03 : 0) };
    let launch;
    if (club.putter) {
      const P = surfaceParams(SURF.GREEN, hole);
      const D = PUTT_RANGES[this.puttRangeIdx] * m.power;
      const v = Math.sqrt(2 * P.mur * G * Math.max(0.02, D)) * (1 + (rng() - 0.5) * 0.02);
      launch = { putt: true, speed: v, bearing: this.aim + acc * 1.6 * DEG, elev: 0, spin: 0, tilt: 0 };
    } else {
      launch = launchFromSwing({ club, power: this.swingSpeedFor(Math.min(m.power, 1.08)), accuracy: acc, shape: this.shape, lie: this.lie, aim: this.aim, skill: this.skill * (m.power > 1 ? 1 + (m.power - 1) * 0.25 : 1) });
    }
    const res = simulate(hole, start, launch, { wind: hole.wind, rng: mulberry32((rng() * 2 ** 31) | 0) });
    this.strokes++;
    if (this.lie === SURF.GREEN) this.putts++;
    this.sfx.strike(Math.min(1, m.power), club.putter);
    const dirH = [Math.sin(launch.bearing), Math.cos(launch.bearing)];
    this.shot = { res, t: 0, idx: 0, ev: 0, club, start, launch, fast: false, dirH, lieBefore: this.lie, ballBefore: { ...this.ball }, acc, power: m.power };
    this.prepareFlightCams();
    this.tracer = [];
    this.path = [[start.x, start.y]];
    this.phase = 'flight';
    this.orbit = 0;
    if (!club.putter && Math.abs(acc) > 0.45) this.ui.toast(acc > 0 ? 'Pushed it right' : 'Pulled it left', { kind: 'bad', ms: 1600 });
    else if (!club.putter && acc === 0 && m.power <= 1.0) this.ui.toast('Pure strike', { ms: 1200 });
    if (m.power > 1.04 && !club.putter) this.ui.toast('Overswing!', { kind: 'bad', ms: 1400 });
  }

  prepareFlightCams() {
    const s = this.shot, h = this.hole, res = s.res;
    s.short = s.club.putter || dist2(s.start, res.carry) < 45;
    if (s.short) return;
    const L = res.carry;
    const dx = L.x - s.start.x, dy = L.y - s.start.y, dl = Math.hypot(dx, dy) || 1;
    const f = [dx / dl, dy / dl], side = [f[1], -f[0]];
    const look = res.outcome === 'rest' ? res.rest : L;
    let best = null;
    for (const sg of [1, -1]) {
      const x = look.x + f[0] * 22 + side[0] * 16 * sg, y = look.y + f[1] * 22 + side[1] * 16 * sg;
      let blocked = 0;
      for (const t of h.treesNear(x, y)) if (Math.hypot(t.x - x, t.y - y) < t.rx + 4) blocked++;
      const z = Math.max(h.height(x, y), h.inWaterMask(x, y) ? h.waterLevelAt(x, y) : -1e9) + 6.5;
      if (!best || blocked < best.blocked) best = { eye: [x, y, z], blocked };
    }
    s.landCam = best.eye;
    s.cutT = Math.max(0.6, L.t * 0.45);
  }

  // ---------------------------------------------------------------- flight playback
  updateFlight(dt) {
    const s = this.shot, res = s.res, f = res.frames, n = res.count;
    s.t += dt * (s.fast ? 6 : 1);
    while (s.idx < n - 1 && f[(s.idx + 1) * 4] <= s.t) s.idx++;
    const i = s.idx, j = Math.min(n - 1, i + 1);
    const t0 = f[i * 4], t1 = f[j * 4];
    const u = t1 > t0 ? clamp((s.t - t0) / (t1 - t0), 0, 1) : 0;
    this.ballPos = { x: lerp(f[i * 4 + 1], f[j * 4 + 1], u), y: lerp(f[i * 4 + 2], f[j * 4 + 2], u), z: lerp(f[i * 4 + 3], f[j * 4 + 3], u) };
    // tracer over the airborne part
    if (!s.club.putter) {
      const airEnd = res.carry.t;
      const tr = [];
      for (let k = 0; k <= i; k += 2) {
        if (f[k * 4] > airEnd) break;
        tr.push([f[k * 4 + 1], f[k * 4 + 2], f[k * 4 + 3]]);
      }
      if (s.t <= airEnd) tr.push([this.ballPos.x, this.ballPos.y, this.ballPos.z]);
      this.tracer = tr;
    }
    if (!this.path.length || Math.hypot(this.path[this.path.length - 1][0] - this.ballPos.x, this.path[this.path.length - 1][1] - this.ballPos.y) > 2) this.path.push([this.ballPos.x, this.ballPos.y]);
    while (s.ev < res.events.length && res.events[s.ev].t <= s.t) this.onEvent(res.events[s.ev++]);
    if (s.t >= res.duration) this.finishShot();
  }

  onEvent(ev) {
    switch (ev.type) {
      case 'land':
        if (ev.surface === SURF.SAND) this.sfx.sand(); else this.sfx.land(ev.speed);
        break;
      case 'bounce': this.sfx.land(ev.speed * 0.6); break;
      case 'tree': this.sfx.tree(); this.ui.toast(ev.part === 'rock' ? 'Off the rocks!' : ev.part === 'trunk' ? 'Off the trunk!' : 'Into the branches', { kind: 'bad', ms: 1500 }); break;
      case 'water': this.sfx.splash(); this.splash = { x: ev.x, y: ev.y, t: this.time }; this.ballVisible = false; break;
      case 'holed': this.sfx.cup(); break;
      case 'lip': this.ui.toast('Lipped out!', { kind: 'bad', ms: 1500 }); break;
    }
  }

  finishShot() {
    const s = this.shot, res = s.res, h = this.hole;
    this.phase = 'settle';
    const maxStrokes = h.par + 5;
    const toPin = (p) => dist2(p, h.pin);
    const shotLen = dist2(s.start, res.rest);
    const carry = dist2(s.start, res.carry);
    if (res.outcome === 'holed') {
      this.ballVisible = false;
      const name = scoreName(this.strokes, h.par);
      if (this.strokes <= h.par - 1) this.sfx.cheer();
      this.ui.toast(name, { kind: 'big', ms: 3200, sub: `${this.strokes} stroke${this.strokes > 1 ? 's' : ''}${s.club.putter ? ` · ${fmtShort(shotLen)} putt` : ` · holed from ${fmtYds(shotLen)}`}` });
      this.recordHole(false);
      this.later(2800, () => this.ui.showCard(true));
      return;
    }
    let delay = 1300;
    let next = null;
    if (res.outcome === 'water') {
      this.strokes++;
      const drop = this.findDrop(res);
      this.ui.toast('In the water', { kind: 'bad', sub: drop ? 'Penalty stroke — drop where it crossed the hazard' : 'Penalty stroke — replay from the previous spot', ms: 3200 });
      next = drop ? { x: drop.x, y: drop.y } : { ...s.ballBefore };
      if (!drop) this.lieNext = s.lieBefore;
      delay = 2400;
    } else if (res.outcome === 'ob') {
      this.strokes++;
      this.ui.toast('Out of bounds', { kind: 'bad', sub: 'Stroke and distance — replay from the previous spot', ms: 3200 });
      next = { ...s.ballBefore };
      this.lieNext = s.lieBefore;
      delay = 2400;
    } else {
      next = { x: res.rest.x, y: res.rest.y };
      const surf = h.surface(next.x, next.y);
      const dp = toPin(next);
      const where = surf === SURF.GREEN ? `${fmtShort(dp)} from the pin` : `${fmtYds(dp)} to go`;
      if (s.club.putter) this.ui.toast(dp < 3 ? `${fmtShort(dp)} left` : where, { ms: 2000 });
      else this.ui.toast(`${surf} · ${fmtYds(shotLen)}`, { sub: `Carry ${fmtYds(carry)} · ${where}`, ms: 2600 });
    }
    this.later(delay, () => {
      if (this.strokes >= maxStrokes) {
        this.ui.toast('Picked up', { kind: 'bad', sub: `Maximum score is ${maxStrokes} on this hole`, ms: 2600 });
        this.ball = { x: next.x, y: next.y, z: h.height(next.x, next.y) };
        this.recordHole(true);
        this.later(1800, () => this.ui.showCard(true));
        this.phase = 'holed';
        return;
      }
      this.placeBall(next);
    });
  }

  findDrop(res) {
    const h = this.hole, s = this.shot;
    const from = res.lastDry;
    let dx = s.start.x - from.x, dy = s.start.y - from.y;
    let L = Math.hypot(dx, dy);
    if (L < 0.5) { dx = from.x - h.pin.x; dy = from.y - h.pin.y; L = Math.hypot(dx, dy) || 1; }
    dx /= L; dy /= L;
    for (let d = 1.5; d < 45; d += 0.75) {
      const x = from.x + dx * d, y = from.y + dy * d;
      const surf = h.surface(x, y);
      if (surf !== SURF.WATER && surf !== SURF.OB && !h.inWaterMask(x, y) && h.sample(h.m.waterBlur, x, y) < 0.2) return { x, y };
    }
    return null;
  }

  placeBall(p) {
    const h = this.hole;
    this.ball = { x: p.x, y: p.y, z: h.height(p.x, p.y) };
    this.lie = this.lieNext || h.surface(p.x, p.y);
    if (this.lie === SURF.WATER || this.lie === SURF.OB) this.lie = SURF.ROUGH;
    this.lieNext = null;
    this.ballVisible = true;
    this.tracer = null;
    this.shape = { draw: 0, height: 0 };
    this.autoClub();
    this.autoAim();
    this.toAim(false);
  }

  recordHole(pickedUp) {
    this.phase = 'holed';
    if (this.unscored) return;
    this.scores[this.holeIndex] = { strokes: this.strokes, putts: this.putts, done: true, pickedUp };
  }

  // ---------------------------------------------------------------- cameras
  // vertical field of view: a tall phone screen needs a wider lens, or the view to either side is lost
  viewFov() {
    const aspect = innerWidth / innerHeight;
    return this.touchUI && aspect < 1 ? clamp((2 * Math.atan(Math.tan(20 * DEG) / aspect)) / DEG, 50, 72) : 50;
  }

  addressCam() {
    const h = this.hole, b = this.ball;
    const yaw = this.aim + this.orbit;
    const f = [Math.sin(yaw), Math.cos(yaw)];
    const putter = this.club.putter;
    let D, Hh, pitch;
    // how far below the centre of the view the ball sits; raised on a touch screen whose controls would cover it
    let drop = (putter ? 13 : 14) * DEG;
    if (this.clearTop < 1) drop = Math.min(drop, Math.atan((2 * clamp(this.clearTop - 0.04, 0.4, 0.9) - 1) * Math.tan((this.viewFov() * DEG) / 2)));
    if (putter) {
      const dp = dist2(b, h.pin);
      D = clamp(1.4 + dp * 0.22, 1.7, 7.5) * this.zoom;
      Hh = clamp(0.75 + dp * 0.075, 0.85, 3.4) * this.zoom;
      pitch = -Math.atan2(Hh, D) + drop;
    } else {
      D = 5.2 * this.zoom;
      Hh = 1.75 * Math.sqrt(this.zoom) + (this.zoom > 1 ? (this.zoom - 1) * 2.5 : 0);
      const look = this.preview ? dist2(b, this.preview) : 150;
      const lp = [b.x + f[0] * look, b.y + f[1] * look];
      const slope = Math.atan2(h.height(lp[0], lp[1]) - b.z, look);
      pitch = -Math.atan2(Hh, D) + drop + slope * 0.6;
    }
    const eye = [b.x - f[0] * D, b.y - f[1] * D, b.z + Hh];
    eye[2] = Math.max(eye[2], h.height(eye[0], eye[1]) + 0.6);
    const tgt = [eye[0] + f[0] * Math.cos(pitch) * 10, eye[1] + f[1] * Math.cos(pitch) * 10, eye[2] + Math.sin(pitch) * 10];
    return { eye, tgt };
  }

  aerialCam() {
    const h = this.hole, b = this.ball;
    const tg = this.club.putter || !this.preview ? h.pin : this.preview;
    const d = Math.max(30, dist2(b, tg));
    const f = [Math.sin(this.aim), Math.cos(this.aim)];
    const mid = [(b.x + tg.x) / 2, (b.y + tg.y) / 2];
    const alt = d * 0.95 + 25;
    const eye = [mid[0] - f[0] * d * 0.42, mid[1] - f[1] * d * 0.42, h.height(mid[0], mid[1]) + alt];
    return { eye, tgt: [mid[0] + f[0] * d * 0.08, mid[1] + f[1] * d * 0.08, h.height(mid[0], mid[1])] };
  }

  updateCamera(dt) {
    const cam = this.cam, h = this.hole;
    if (!h) return;
    if (this.fixedCam) {
      cam.eye = this.fixedCam.eye.slice(); cam.tgt = this.fixedCam.tgt.slice();
      return;
    }
    let des = null, k = 4, kt = 6;
    if (this.phase === 'flyover') {
      cam.eye = this.fly.eye; cam.tgt = this.fly.tgt;
      return;
    }
    if (this.phase === 'aim' || this.phase === 'swing') {
      if (!this.orbitHeld) this.orbit *= Math.exp(-dt * 2.5);
      des = this.aerial ? this.aerialCam() : this.addressCam();
      k = 5; kt = 7;
    } else if (this.phase === 'flight' && this.ballPos) {
      const s = this.shot, b = this.ballPos;
      const f = s.dirH;
      if (s.short) {
        const back = s.club.putter ? 3.2 : 8, up = s.club.putter ? 1.2 : 3.5;
        des = { eye: [b.x - f[0] * back, b.y - f[1] * back, b.z + up], tgt: [b.x, b.y, b.z] };
        k = 2.2; kt = 6;
      } else if (s.t < s.cutT) {
        des = { eye: [b.x - f[0] * 26, b.y - f[1] * 26, b.z + 7], tgt: [b.x, b.y, b.z] };
        k = 3; kt = 12;
      } else {
        if (!s.cut) { s.cut = true; cam.eye = s.landCam.slice(); }
        des = { eye: s.landCam, tgt: [b.x, b.y, b.z] };
        k = 10; kt = 7;
      }
    }
    if (des) {
      const a = 1 - Math.exp(-k * dt), at = 1 - Math.exp(-kt * dt);
      for (let i = 0; i < 3; i++) {
        cam.eye[i] += (des.eye[i] - cam.eye[i]) * a;
        cam.tgt[i] += (des.tgt[i] - cam.tgt[i]) * at;
      }
      const gz = h.height(cam.eye[0], cam.eye[1]) + 0.4;
      if (cam.eye[2] < gz) cam.eye[2] = gz;
    }
  }

  // ---------------------------------------------------------------- frame
  step(dt = 1 / 60, n = 1) {
    for (let i = 0; i < n; i++) { this.time += dt; this.update(dt); }
    this.draw();
  }

  // game time follows the clock even when frames are slow: a long frame is simulated in short steps,
  // so the swing meter keeps its speed. A gap over a second is a pause (hidden tab), not a slow frame.
  advance(seconds) {
    let left = seconds > 1 ? 0.05 : Math.max(0, seconds);
    while (left > 1e-6) {
      const dt = Math.min(left, 0.05);
      left -= dt;
      this.time += dt;
      this.update(dt, left <= 1e-6);
    }
  }

  frame(now) {
    const elapsed = Math.max(0, now - this.last), interval = now - (this.prevFrame ?? now);
    this.prevFrame = now;
    // a frame timestamp can predate a press handled just before it, so never move the clock backwards
    this.last = Math.max(now, this.last);
    requestAnimationFrame((t) => this.frame(t));
    if (this.paused || this.contextLost || this.editor.open) return;
    const t0 = performance.now();
    try {
      this.advance(elapsed / 1000);
      this.draw();
    } catch (e) {
      console.error(e);
    }
    if (this.governor && this.hole && this.phase !== 'loading' && !document.hidden && this.governor.sample(interval)) this.renderer.shed = this.governor.state;
    this.diag.sample(interval, performance.now() - t0);
  }

  // last: false for all but the final step of a long frame, so the aim preview is simulated once
  update(dt, last = true) {
    if (!this.hole || this.phase === 'loading') return;
    if (this.phase === 'flyover') this.updateFlyover(dt);
    if (this.phase === 'aim' && !this.ui.anyModal()) {
      const left = this.keys.has('ArrowLeft') || this.keys.has('a');
      const right = this.keys.has('ArrowRight') || this.keys.has('d');
      if (left || right) {
        this.aimHold = (this.aimHold || 0) + dt;
        const fine = this.keys.has('Shift');
        const base = this.club.putter ? 4 : 12;
        const rate = (fine ? base * 0.2 : base * Math.min(3, 1 + this.aimHold)) * DEG;
        this.aim += (right ? 1 : -1) * rate * dt;
        this.previewDirty = true;
      } else this.aimHold = 0;
      if (this.previewDirty && last) this.updatePreview();
    }
    if (this.phase === 'swing') this.updateMeter(dt);
    if (this.phase === 'flight') this.updateFlight(dt);
    const onGreen = this.lie === SURF.GREEN || this.lie === SURF.FRINGE;
    const wantGrid = (this.phase === 'aim' || this.phase === 'swing' || this.phase === 'flight') && this.club.putter && onGreen ? 1 : 0;
    this.gridAlpha = lerp(this.gridAlpha || 0, wantGrid, 1 - Math.exp(-dt * 4));
    this.updateCamera(dt);
  }

  draw() {
    const h = this.hole;
    if (!h || this.phase === 'loading' || this.contextLost) return;
    const r = this.renderer;
    const cam = this.cam;
    r.setCamera(cam.eye, cam.tgt, this.viewFov());
    const inFlight = this.phase === 'flight' || (this.phase === 'settle' && this.shot);
    let ball;
    if (inFlight && this.ballPos) ball = this.ballPos;
    else ball = { x: this.ball.x, y: this.ball.y, z: this.ball.z + BALL_R };
    const gz = h.height(ball.x, ball.y);
    const sky = this.renderer.sky;
    const az = sky.sunAzimuth * DEG, el = clamp(sky.sunElevation, 8, 80) * DEG;
    const hag = Math.max(0, ball.z - BALL_R - gz);
    const k = hag / Math.tan(el);
    const shadow = { x: ball.x - Math.sin(az) * k, y: ball.y - Math.cos(az) * k, z: gz, h: hag };
    const showTarget = (this.phase === 'aim' || this.phase === 'swing') && this.preview && !this.club.putter;
    r.render({
      // lets the renderer prepare the address view while the flyover is still running
      prefetch: this.phase === 'flyover' ? this.addressCam().eye : null,
      time: this.time,
      ball,
      ballVisible: this.ballVisible && this.phase !== 'flyover',
      ballShadow: shadow,
      tracer: this.tracer,
      splash: this.splash,
      target: showTarget ? { x: this.preview.x, y: this.preview.y, z: this.preview.z, r: 2.5 } : null,
      grid: this.gridAlpha,
      putting: !!this.club.putter,
      aimDir: this.phase === 'aim' || this.phase === 'swing' ? [Math.sin(this.aim), Math.cos(this.aim)] : null,
    });
    this.drawHud(ball);
  }

  drawHud(ball) {
    const h = this.hole, ui = this.ui;
    const done = this.scores.reduce((a, s, i) => (s && s.done ? a + s.strokes - this.course.holes[i].par : a), 0);
    const club = this.club;
    const ch = this.chart[this.clubIdx];
    const dp = dist2(this.ball, h.pin);
    const dz = h.pin.z - this.ball.z;
    const camYaw = Math.atan2(this.cam.tgt[0] - this.cam.eye[0], this.cam.tgt[1] - this.cam.eye[1]);
    const windToward = Math.atan2(h.wind.x, h.wind.y);
    const onGreen = this.lie === SURF.GREEN;
    let playsLike;
    if (club.putter) playsLike = Math.abs(dz) < 0.02 ? 'Flat' : `${dz > 0 ? 'Uphill' : 'Downhill'} ${fmtShort(Math.abs(dz))}`;
    else {
      const along = h.wind.x * Math.sin(this.aim) + h.wind.y * Math.cos(this.aim);
      const pl = dp + dz - along * dp * 0.011;
      playsLike = `${fmtYds(pl)} (${dz >= 0 ? '+' : '−'}${Math.abs(Math.round(dz / FT))} ft)`;
    }
    ui.update({
      stroke: Math.max(1, this.strokes + (this.phase === 'aim' || this.phase === 'swing' || this.phase === 'flyover' ? 1 : 0)),
      toPar: done + (this.phase === 'holed' ? 0 : 0),
      club,
      carry: Math.round(ch.carry / YD),
      total: Math.round(ch.total / YD),
      lie: this.lie,
      toPin: onGreen || dp < 18 ? fmtShort(dp) : fmtYds(dp),
      playsLike,
      shape: this.shape,
      puttRange: `${Math.round(PUTT_RANGES[this.puttRangeIdx ?? 0] / FT)} ft`,
      windScreenDeg: ((windToward - camYaw) * 180) / Math.PI,
    });
    const m = this.meterState;
    let hint;
    const touch = this.touchUI;
    const key = touch ? 'Tap' : '<span class="kbd">Space</span>';
    if (this.phase === 'aim') hint = touch ? `Drag to aim, then tap Swing${club.putter ? ' to putt' : ''}` : club.putter ? `Read the slope, then ${key} to start your stroke` : `Aim with <span class="kbd">←</span><span class="kbd">→</span>, then ${key} to start the swing`;
    else if (this.phase === 'swing') hint = m.stage === 'power' ? `${key} to set power` : `${key} on the gold sweet spot`;
    else if (this.phase === 'flight') hint = `${key} to fast-forward`;
    else if (this.phase === 'flyover') hint = `Hole flyover — ${key} to skip`;
    else hint = '&nbsp;';
    ui.meter({ stage: m.stage, pos: m.pos, power: m.power, sweet: this.sweetSpot(), hint, visible: this.phase === 'aim' || this.phase === 'swing' });
    if (club.putter) {
      const R = PUTT_RANGES[this.puttRangeIdx ?? 0] / FT;
      ui.meterMarks([0.25, 0.5, 0.75, 1].map((p) => `${Math.round(R * p)} ft`));
    } else if (this.powerMarks) ui.meterMarks(this.powerMarks.map((y, i) => (i === 3 ? `${y} yds` : String(y))));
    // pin marker
    if (this.phase !== 'flyover' && this.phase !== 'holed') {
      const p = this.renderer.project(h.pin.x, h.pin.y, h.pin.z + 2.6);
      const onScreen = p && p[0] > 0 && p[1] > 0 && p[0] < innerWidth && p[1] < innerHeight;
      const d = dist2(this.phase === 'flight' && this.ballPos ? this.ballPos : this.ball, h.pin);
      ui.pinMarker(onScreen ? p : null, d < 18 ? fmtShort(d) : fmtYds(d));
    } else ui.pinMarker(null);
    const showTarget = (this.phase === 'aim' || this.phase === 'swing') && this.preview && !club.putter;
    if (showTarget && !this.aerial) {
      const tp = this.renderer.project(this.preview.x, this.preview.y, this.preview.z + 0.3);
      ui.targetMarker(tp && tp[0] > 0 && tp[1] > 0 && tp[0] < innerWidth && tp[1] < innerHeight ? tp : null, fmtYds(dist2(this.ball, this.preview)));
    } else ui.targetMarker(null);
    ui.drawMinimap({ hole: h, ball: this.phase === 'flight' ? this.ballPos : this.ball, target: showTarget ? this.preview : null, path: this.path });
    void ball;
  }
}

window.game = new Game();
