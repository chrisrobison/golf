// Developer graphics showcase (G key, the course menu, or ?showcase=1): switch biome, lighting, grass,
// materials, water and quality, and jump to fixed cameras. Nothing
// here can alter a round: those controls are refused once one is being scored.
import { VIEWS } from './views.js';
import { PRESET_NAMES } from './gfx/atmosphere.js';
import { MOW_PATTERNS } from './course.js';

const COURSES = [
  ['Temperate parkland — Lantern Bay', 'courses/lantern-bay.json'],
  ['California coastal — Pacific Bluff', 'courses/pacific-bluff.json'],
  ['Scottish links — Kirk Links', 'courses/kirk-links.json'],
  ['Sonoran desert — Saguaro Wash', 'courses/saguaro-wash.json'],
  ['Alpine mountain — Granite Pass', 'courses/granite-pass.json'],
  ['Tree archetype line-up', 'tests/archetypes.course.json'],
];

export class Showcase {
  constructor(game) {
    this.game = game;
    this.el = null;
    this.open = new URLSearchParams(location.search).get('showcase') === '1';
    if (this.open) this.toggle(true);
  }

  toggle(on = !this.el) {
    const g = this.game;
    if (!on) {
      this.el?.remove();
      this.el = null;
      g.fixedCam = null;
      for (const k of ['sky', 'sunElevation', 'sunAzimuth', 'grassDensity', 'mowing']) delete g.gfxOverrides[k];
      g.rebuildRenderer();
      return;
    }
    if (this.el) return;
    const el = (this.el = document.createElement('div'));
    el.id = 'showcase';
    el.className = 'devpanel';
    el.innerHTML = '<h3>Graphics showcase</h3>';
    const row = (name, control) => {
      const label = document.createElement('label');
      label.textContent = name;
      label.appendChild(control);
      el.appendChild(label);
      return control;
    };
    const select = (name, options, value, change) => {
      const s = document.createElement('select');
      for (const [text, v] of options) s.add(new Option(text, v));
      s.value = value;
      s.onchange = () => { s.blur(); change(s.value); };
      return row(name, s);
    };
    const slider = (name, min, max, step, value, change) => {
      const s = document.createElement('input');
      Object.assign(s, { type: 'range', min, max, step, value });
      s.onchange = () => { s.blur(); change(Number(s.value)); };
      return row(name, s);
    };
    const set = (key, value) => {
      if (value === '' || value === undefined) delete g.gfxOverrides[key];
      else g.gfxOverrides[key] = value;
      g.rebuildRenderer();
    };
    select('course', [['(current)', ''], ...COURSES], '', (url) => url && this.unlessPlaying(() => this.load(url)));
    this.holes = select('hole', [], '', (i) => this.unlessPlaying(() => { g.fixedCam = null; g.startHole(Number(i), true); }));
    this.fillHoles();
    select('lighting', [['course default', ''], ...PRESET_NAMES.map((n) => [n, n])], g.gfxOverrides.sky || '', (v) => set('sky', v));
    slider('sun height', 8, 80, 1, g.renderer.sky?.sunElevation ?? 38, (v) => set('sunElevation', v));
    slider('time of day', 80, 280, 5, g.renderer.sky?.sunAzimuth ?? 215, (v) => set('sunAzimuth', v));
    slider('grass density', 0, 1.5, 0.1, g.renderer.settings.grassDensity, (v) => set('grassDensity', v));
    select('mowing', [['course default', ''], ...MOW_PATTERNS.fairway.map((n) => [n, n])], g.gfxOverrides.mowing || '', (v) => set('mowing', v));
    select('quality', ['auto', 'low', 'medium', 'high'].map((n) => [n, n]), g.qualityChoice, (v) => g.setQuality(v));

    const cameras = document.createElement('div');
    const button = (text, run) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.onclick = () => { b.blur(); run(); };
      cameras.appendChild(b);
    };
    button('Tee', () => this.unlessPlaying(() => { g.fixedCam = null; g.aerial = false; g.startHole(g.holeIndex, true); }));
    button('Aerial', () => { g.fixedCam = null; g.aerial = true; });
    button('Putting', () => this.unlessPlaying(() => this.putting()));
    button('Flyover', () => this.unlessPlaying(() => { g.fixedCam = null; g.startFlyover(); }));
    for (const [name, v] of Object.entries(VIEWS)) button(v.label, () => this.view(name));
    button('Splash', () => { const w = g.hole.waterBodies[0]; if (w) { const [x, y] = w.shape.center; g.splash = { x, y, t: g.time }; } });
    button('Close', () => this.toggle(false));
    el.appendChild(cameras);
    document.body.appendChild(el);
  }

  // moving the ball, restarting a hole or swapping courses would change a round being scored
  unlessPlaying(run) {
    const g = this.game;
    const playing = ['swing', 'flight', 'settle'].includes(g.phase) || g.scores.some(Boolean) || (g.strokes > 0 && !g.unscored);
    if (!playing) return run();
    this.fillHoles();
    g.ui.toast('Not during a round', { sub: 'Finish the round or reload the course first', ms: 2500 });
  }

  fillHoles() {
    const g = this.game;
    if (!this.holes || !g.course) return;
    this.holes.replaceChildren(...g.course.holes.map((h, i) => new Option(`${h.number} ${h.name}`, i)));
    this.holes.value = g.holeIndex ?? 0;
  }

  async load(url) {
    const g = this.game;
    g.fixedCam = null;
    const res = await fetch(url, { cache: 'no-cache' });
    g.loadCourseText(await res.text(), url, true);
    this.fillHoles();
  }

  // the fixed views are Lantern Bay's; other courses keep the camera where it makes sense
  view(name) {
    const g = this.game, v = VIEWS[name];
    const go = () => {
      const h = g.hole, U = g.course.U, P = ([x, y, z]) => [x * U, y * U, h.height(x * U, y * U) + z];
      g.fixedCam = { eye: P(v.cam[0]), tgt: P(v.cam[1]) };
    };
    const i = Math.min(v.hole, g.course.holes.length - 1);
    if (g.holeIndex === i) return go();
    this.unlessPlaying(() => {
      g.startHole(i, true);
      const wait = () => (g.phase === 'loading' ? setTimeout(wait, 50) : go());
      wait();
    });
  }

  putting() {
    const g = this.game, h = g.hole;
    g.fixedCam = null;
    g.aerial = false;
    const x = h.pin.x - 4, y = h.pin.y - 8;
    g.ball = { x, y, z: h.height(x, y) };
    g.lie = h.surface(x, y);
    g.unscored = true; // a placed ball cannot count towards the card
    g.autoClub(); g.autoAim(); g.toAim(true);
  }
}
