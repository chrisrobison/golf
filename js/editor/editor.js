// The course editor: a top-down view of one hole over its real surface and elevation, with draggable
// features. It edits the course document as written and hands it to the game to play. All course text
// is put into the page as text.
import { parseCourse, Hole, SURF, TREE_TYPES, normShape } from '../course.js';
import { courseText } from '../import/build.js';
import { importCourse } from '../import/import.js';
import { searchQuery, OVERPASS_URLS } from '../import/osm.js';
import { fetchRetry } from '../import/fetch.js';
import * as M from './model.js';
import { storageProblem, LEGACY_DRAFT } from '../library.js';
import * as Ground from './ground.js';
import { el } from './dom.js';
import { TABS, field, groundPanel, greenPanel, weatherPanel } from './panels.js';
import { resolveSky } from '../gfx/atmosphere.js';

const COLORS = { green: '#c8ffb0', fairway: '#8fe070', bunker: '#ffe2a0', water: '#8fd0ff', forest: '#2f8f4a', clearing: '#ffffff' };
const TOOLS = [
  ['select', 'Select / move'], ['green', 'Draw green'], ['fairway', 'Draw fairway'], ['bunker', 'Draw bunker'], ['water', 'Draw water'],
  ['forest', 'Draw woods'], ['clearing', 'Draw clearing'], ['tree', 'Add tree'], ['aim', 'Add aim point'], ['tee', 'Place tee'], ['pin', 'Place pin'],
];
const SURFACE_RGB = {
  [SURF.WATER]: [62, 112, 158], [SURF.SAND]: [222, 203, 150], [SURF.GREEN]: [122, 204, 100], [SURF.FRINGE]: [102, 176, 84],
  [SURF.TEE]: [110, 180, 92], [SURF.FAIRWAY]: [98, 164, 76], [SURF.FIRST_CUT]: [78, 134, 62], [SURF.ROUGH]: [68, 112, 54], [SURF.OB]: [52, 76, 48],
};

export class Editor {
  constructor(game) {
    this.game = game;
    this.open = false;
    this.history = null;
    this.libId = null; // the library entry this document is saved as
    this.pendingDraft = null;
    this.hole = 0;
    this.tool = 'select';
    this.sel = null; // { kind, i }
    this.vertex = null;
    this.draft = []; // points of the shape being drawn
    this.dirty = false;
    this.version = 0;
    this.view = { x: 0, y: 150, s: 2 }; // centre in course units, pixels per unit
    this.preview = null; // { hole, image, rect, index }
    this.treeType = 'cypress';
    this.tab = 'design';
    this.scope = 'course';
    this.brush = { radius: 15, strength: 1.5 };
    this.stroke = null; // the brush stroke being drawn
    this.cursor = null; // where the pointer is, for the brush outline
    this.showTrees = true;
    this.build();
    // a database write may not finish while the page is closing; localStorage is written at once
    window.addEventListener('pagehide', () => this.autosaveNow(true));
    window.addEventListener('beforeunload', (e) => {
      this.autosaveNow(true);
      if (this.dirty && this.autosaveFailed) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  get course() { return this.history.course; }
  get h() { return this.course.holes[this.hole]; }

  // ---------------------------------------------------------------- page
  build() {
    const button = (id, label, fn, title) => el('button', { id, text: label, onclick: fn, title: title || '' });
    this.canvas = el('canvas', { id: 'ed-canvas' });
    this.ctx = this.canvas.getContext('2d');
    this.status = el('div', { id: 'ed-status', role: 'status' });
    this.readout = el('div', { id: 'ed-readout' });
    this.side = el('div', { id: 'ed-side' });
    this.ask = el('div', { id: 'ed-ask' });
    this.importBox = el('div', { id: 'ed-import' });
    this.fileInput = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
    this.fileInput.onchange = async () => {
      const f = this.fileInput.files[0];
      this.fileInput.value = '';
      if (f) this.openFile(f);
    };
    // touch screens have no Enter or Escape
    this.finishBar = el('div', { id: 'ed-finishbar', hidden: true },
      button('ed-pointback', 'Remove last point', () => { this.draft.pop(); this.draw(); }),
      button('ed-drawcancel', 'Cancel', () => { this.draft = []; this.draw(); }),
      el('button', { id: 'ed-finish', className: 'primary', text: 'Finish shape', onclick: () => this.finishDraft() }));
    this.root = el('div', { id: 'course-editor', hidden: true },
      el('div', { id: 'ed-bar' },
        el('b', { text: 'Course editor' }),
        button('ed-panel-toggle', 'Panel', () => { this.root.classList.toggle('panel-off'); this.resize(); }, 'Show or hide the side panel'),
        button('ed-undo', 'Undo', () => this.undo(), 'Ctrl/⌘+Z'),
        button('ed-redo', 'Redo', () => this.redo(), 'Ctrl/⌘+Shift+Z'),
        button('ed-fit', 'Fit', () => { this.fit(); this.draw(); }),
        button('ed-play', '▶ Play this hole', () => this.play()),
        button('ed-save', 'Save', () => this.save(), 'Keep this course in this browser'),
        button('ed-library', 'My courses', () => this.openLibrary(), 'Load, rename, delete or save as a new course'),
        button('ed-start', 'Play course', () => this.playCourse(), 'Save and start a round'),
        button('ed-export', 'Export JSON', () => this.export()),
        button('ed-open', 'Open file…', () => this.fileInput.click()),
        button('ed-real', 'Import real course…', () => this.toggleImport()),
        button('ed-current', 'Open game’s course', () => this.openCurrent()),
        button('ed-new', 'New', () => this.newCourse()),
        button('ed-close', 'Close', () => this.close())),
      el('div', { id: 'ed-main' }, this.side, el('div', { id: 'ed-stage' }, this.canvas, this.readout, this.finishBar, this.importBox, this.ask)),
      this.status, this.fileInput);
    this.back = el('button', { id: 'ed-back', text: '◀ Back to editor', hidden: true, onclick: () => this.show() });
    document.body.append(this.root, this.back);
    this.buildImport();
    this.bindCanvas();
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('resize', () => {
      if (!this.open) return;
      const tall = this.size && this.size.h > this.size.w;
      this.resize();
      if (this.size && tall !== this.size.h > this.size.w) { this.fit(); this.draw(); } // turned round
    });
  }

  say(text, bad) {
    this.status.textContent = text;
    this.status.className = bad ? 'bad' : '';
  }

  // an in-page question; resolves to true only on the confirming button
  confirm(text, yes) {
    this.answer?.(false);
    return new Promise((resolve) => {
      this.answer = (v) => {
        this.answer = null;
        this.ask.style.display = 'none';
        resolve(v);
      };
      const ok = el('button', { id: 'ed-yes', className: 'primary', text: yes, onclick: () => this.answer(true) });
      const no = el('button', { id: 'ed-no', text: 'Cancel', onclick: () => this.answer(false) });
      this.ask.replaceChildren(el('div', { className: 'box' }, el('p', { text }), no, ok));
      this.ask.style.display = 'flex';
    });
  }

  // ---------------------------------------------------------------- opening, closing, documents
  show() {
    const g = this.game;
    g.ui.closeAll();
    this.open = true;
    this.status.textContent = '';
    g.keys.clear();
    this.root.hidden = false;
    this.back.hidden = true;
    if (!this.history) this.restoreDraft();
    else if (!this.dirty && !g.editorPlay && g.course.raw !== this.source) this.load(g.course.raw, { source: g.course.raw, libId: g.libraryId });
    this.touch = !!g.touchUI;
    this.resize();
    this.refresh(true);
  }

  // read at start-up, while the game is still loading, so show() need not wait
  async preload(storage) {
    this.pendingDraft = await this.game.library.draftLoad(storage);
  }

  restoreDraft() {
    const { draft: d, unreadable } = this.pendingDraft ?? {};
    this.pendingDraft = null;
    if (d?.dirty) {
      try {
        this.load(d.course, { dirty: true, hole: d.hole, libId: d.libId });
        return this.say(`Resumed your unsaved edits to “${String(d.course.name ?? 'Untitled course')}”. “Open game’s course” discards them.`);
      } catch (e) {
        this.game.library.store.set('draft.unreadable', JSON.stringify(d)).catch(() => {});
        this.say(`Your last editor draft could not be read (${e.message}). A copy was kept in this browser.`, true);
      }
    } else if (unreadable) this.say('Your last editor draft could not be read. A copy was kept in this browser.', true);
    this.load(this.game.course.raw, { source: this.game.course.raw, libId: this.game.libraryId });
  }

  // replaces the document; callers that would lose edits ask first
  load(raw, { dirty = false, hole = null, source = null, libId = null } = {}) {
    parseCourse(raw); // throws with a readable message if it cannot be played
    this.history = new M.History(M.cloneCourse(raw));
    this.source = source;
    this.libId = libId ?? null;
    this.dirty = dirty;
    const at = hole ?? (source === this.game.course?.raw && source ? this.game.holeIndex : 0);
    this.hole = Math.max(0, Math.min(raw.holes.length - 1, at | 0));
    this.sel = null;
    this.draft = [];
    this.preview = null;
    this.version++;
  }

  async mayReplace() {
    return !this.dirty || this.confirm(`“${this.title()}” has unsaved edits. Discard them?`, 'Discard edits');
  }

  title() { return String(this.course.name ?? 'Untitled course'); }

  async openCurrent() {
    if (!(await this.mayReplace())) return;
    const g = this.game, raw = g.editorPlay ? g.beforeEditor.course.raw : g.course.raw;
    this.load(raw, { source: raw, libId: g.editorPlay ? g.beforeEditor.id : g.libraryId });
    this.autosaveNow();
    this.fit();
    this.refresh(true);
    this.say(`Opened “${this.title()}”.`);
  }

  async newCourse() {
    if (!(await this.mayReplace())) return;
    this.load(M.newCourse(), { dirty: true });
    this.changed();
    this.fit();
    this.say('New course.');
  }

  async openFile(file) {
    let raw;
    try {
      raw = JSON.parse(await file.text());
      parseCourse(raw);
    } catch (e) {
      return this.say(`${file.name}: ${e.message}`, true);
    }
    if (!(await this.mayReplace())) return;
    this.load(raw, { dirty: true });
    this.changed();
    this.fit();
    this.say(`Opened ${file.name}.`);
  }

  async close() {
    this.answer?.(false);
    this.autosaveNow();
    this.open = false;
    this.root.hidden = true;
    this.importBox.style.display = 'none';
    this.game.endDraftPlay();
  }

  // ---------------------------------------------------------------- saving
  autosaveNow(closing) {
    clearTimeout(this.saveTimer);
    // a tab with nothing unsaved must not write over the draft another tab is working on
    if (!this.history || (!this.dirty && !this.wrote)) return;
    const draft = { v: 1, ts: Date.now(), dirty: this.dirty, hole: this.hole, libId: this.libId, course: this.course };
    const failed = (e) => {
      if (!this.autosaveFailed) this.say(`Your edits could not be kept (${storageProblem(e)}). Use “Export JSON” before leaving the page.`, true);
      this.autosaveFailed = true;
    };
    if (closing && this.unflushed) {
      try { localStorage.setItem(LEGACY_DRAFT, JSON.stringify(draft)); } catch (e) { failed(e); }
    }
    this.unflushed = true;
    const version = this.version;
    this.game.library?.draftSave(draft).then(() => {
      this.autosaveFailed = false;
      this.wrote = draft.dirty;
      if (version === this.version) this.unflushed = false;
    }, failed);
  }

  // saves over this document's library entry, or adds one
  async save() {
    try {
      parseCourse(this.course);
    } catch (e) {
      this.say(e.message, true);
      return false;
    }
    const version = this.version, lib = this.game.library;
    let rec;
    try {
      rec = await lib.save(this.course, this.libId);
      await lib.setCurrent(rec.id);
    } catch (e) {
      this.say(`Could not save: ${storageProblem(e)}. Use “Export JSON” instead.`, true);
      return false;
    }
    this.saved(rec, version);
    this.say(`Saved “${rec.name}” in My courses.`);
    return true;
  }

  saved(rec, version = this.version) {
    this.libId = rec.id;
    this.game.savedElsewhere = rec.id; // the game still holds the older copy
    this.game.setCourseParam(null); // a reload opens the saved course, not the one in the address
    if (version === this.version) this.dirty = false;
    this.wrote = true; // so the stored draft is brought up to date
    this.autosaveNow();
    this.refresh();
  }

  openLibrary() {
    this.game.libraryDialog.open({
      current: () => ({ raw: this.course, id: this.libId }),
      onLoad: async (rec) => {
        if (!(await this.mayReplace())) return;
        try {
          this.load(JSON.parse(rec.text), { libId: rec.id });
        } catch (e) {
          return this.say(e.message, true);
        }
        this.wrote = true;
        this.autosaveNow();
        this.fit();
        this.refresh(true);
        this.say(`Opened “${this.title()}”.`);
      },
      onSaved: (rec) => {
        this.course.name = rec.name;
        this.game.library.setCurrent(rec.id).catch(() => {});
        this.saved(rec);
        this.say(`Saved “${rec.name}” in My courses.`);
      },
      onRenamed: (rec) => this.renamed(rec),
      onDeleted: (id) => this.deleted(id),
    });
  }

  renamed(rec) {
    if (!this.history || rec.id !== this.libId) return;
    this.course.name = rec.name;
    this.refresh();
  }

  deleted(id) {
    if (this.libId === id) this.libId = null;
  }

  async playCourse() {
    if (!(await this.save())) return;
    this.open = false;
    this.root.hidden = true;
    this.back.hidden = true;
    this.game.startSaved(M.cloneCourse(this.course), this.hole, this.libId);
  }

  play() {
    let parsed;
    try {
      parsed = parseCourse(M.cloneCourse(this.course));
    } catch (e) {
      return this.say(e.message, true);
    }
    this.autosaveNow();
    this.open = false;
    this.root.hidden = true;
    this.back.hidden = false;
    this.game.playDraft(parsed, this.hole);
  }

  export() {
    const blob = new Blob([courseText(this.course)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: (this.title().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'course') + '.json' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    this.say(`Exported ${a.download}.`);
  }

  // ---------------------------------------------------------------- changes
  // every edit goes through here (or begins with history.remember) so it can be undone and is kept
  edit(fn) {
    const before = M.cloneCourse(this.course);
    const result = fn(this.h, this.course);
    this.history.remember(before);
    this.changed();
    return result;
  }

  changed() {
    this.dirty = true;
    this.unflushed = true;
    this.version++;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.autosaveNow(), 400);
    this.refresh(true);
  }

  undo() { this.step(this.history.undo()); }
  redo() { this.step(this.history.redo()); }
  step(done) {
    if (!done) return;
    this.hole = Math.min(this.hole, this.course.holes.length - 1);
    this.sel = null;
    this.draft = [];
    this.changed();
  }

  // ---------------------------------------------------------------- side panel
  refresh(rebuild) {
    if (!this.history || !this.open) return;
    this.root.querySelector('#ed-undo').disabled = !this.history.past.length;
    this.root.querySelector('#ed-redo').disabled = !this.history.future.length;
    this.panel();
    if (rebuild) this.schedulePreview();
    this.draw();
  }

  panel() {
    const course = this.course, h = this.h;
    const textInput = (id, value, apply, props = {}) => el('input', { id, value: value ?? '', ...props, onchange: (e) => apply(e.target.value.trim()) });
    const set = (o, key, value) => (value === '' || value === undefined ? delete o[key] : (o[key] = value));
    const units = String(course.units || 'yards');

    const holeSelect = el('select', { id: 'ed-hole', onchange: (e) => this.goto(+e.target.value) });
    course.holes.forEach((x, i) => holeSelect.add(new Option(`${x.number ?? i + 1}. ${x.name || 'Hole ' + (x.number ?? i + 1)} — par ${x.par ?? 4}`, i)));
    holeSelect.value = this.hole;

    const tabs = el('div', { id: 'ed-tabs', role: 'tablist' }, ...TABS.map(([id, label]) =>
      el('button', { text: label, role: 'tab', 'data-tab': id, className: this.tab === id ? 'on' : '', onclick: () => this.setTab(id) })));
    const head = [
      field('Course', textInput('ed-name', course.name, (v) => this.edit((x, c) => set(c, 'name', v)))),
      field('Hole', holeSelect),
      el('div', { className: 'row' },
        el('button', { id: 'ed-addhole', text: 'Add hole', onclick: () => this.goto(this.edit((x, c) => M.addHole(c, this.hole))) }),
        el('button', { id: 'ed-dup', text: 'Duplicate', onclick: () => this.goto(this.edit((x, c) => M.duplicateHole(c, this.hole))) }),
        el('button', { id: 'ed-delhole', text: 'Delete hole', disabled: course.holes.length < 2, onclick: () => this.deleteHole() })),
      tabs,
    ];
    let body;
    if (this.tab === 'design') {
      const par = el('select', { id: 'ed-par', onchange: (e) => this.edit((x) => (x.par = +e.target.value)) });
      for (const p of [3, 4, 5, 6]) par.add(new Option(p, p));
      par.value = Math.max(3, Math.min(6, Math.round(h.par || 4)));

      const tools = el('div', { id: 'ed-tools', className: 'ed-tools' });
      for (const [id, label] of TOOLS) tools.append(el('button', { text: label, 'data-tool': id, className: this.tool === id ? 'on' : '', onclick: () => this.setTool(id) }));

      const treeSelect = el('select', { id: 'ed-treetype', onchange: (e) => (this.treeType = e.target.value) });
      for (const t of Object.keys(TREE_TYPES)) treeSelect.add(new Option(t, t));
      treeSelect.value = this.treeType;

      const auto = el('input', { id: 'ed-auto', type: 'checkbox', checked: M.autoTreesOn(course, h), onchange: (e) => this.edit((x) => M.setAutoTrees(x, e.target.checked)) });
      const notes = Array.isArray(h.geo?.notes) && h.geo.notes.length ? el('details', {}, el('summary', { text: `Import notes (${h.geo.notes.length})` }), el('ul', {}, ...h.geo.notes.map((n) => el('li', { text: String(n) })))) : null;
      body = [
        field('Hole name', textInput('ed-holename', h.name, (v) => this.edit((x) => set(x, 'name', v)))),
        field('Par', par),
        field('Handicap', textInput('ed-hcp', h.handicap, (v) => this.edit((x) => set(x, 'handicap', +v >= 1 ? Math.round(+v) : '')), { type: 'number', min: 1, max: 18, placeholder: 'none' })),
        tools,
        this.tool === 'tree' ? field('Tree', treeSelect) : null,
        this.selectionPanel(),
        el('label', { className: 'check' }, auto, el('span', { text: 'Automatic scenery trees on this hole' })),
        el('label', { className: 'check' }, el('input', { id: 'ed-showtrees', type: 'checkbox', checked: this.showTrees, onchange: (e) => { this.showTrees = e.target.checked; this.draw(); } }), el('span', { text: 'Show automatic trees here' })),
        el('button', { id: 'ed-clear', text: 'Remove this hole’s trees and woods', disabled: !M.items(h, 'tree').length && !M.items(h, 'forest').length, onclick: () => { this.sel = null; this.edit((x) => M.clearPlanting(x)); } }),
        notes,
      ];
    } else body = { ground: groundPanel, green: greenPanel, weather: weatherPanel }[this.tab](this);
    const parts = [
      ...head,
      ...body,
      el('p', { className: 'muted', text: `Distances are in ${units}. Drag empty ground to pan, ${this.touch ? 'pinch' : 'wheel'} to zoom.` }),
      el('p', { className: 'muted', id: 'ed-credit', text: String(course.attribution ?? '') }),
    ];
    const scroll = this.side.scrollTop;
    this.side.replaceChildren(...parts.filter(Boolean));
    this.side.scrollTop = scroll;
  }

  setTab(tab) {
    this.tab = tab;
    this.tool = 'select';
    this.draft = [];
    this.stroke = null;
    this.sel = null;
    this.vertex = null;
    this.say({ design: 'Shapes, tee, flag, trees and hole details.', ground: 'Shape the ground.', green: 'Set the green’s slope and contours.', weather: 'Wind and sky.' }[tab]);
    this.refresh();
  }

  selectionPanel() {
    const ref = this.sel;
    if (!ref) return el('div', { id: 'ed-sel', className: 'muted', text: this.tool === 'select' ? 'Click a feature to select it.' : '' });
    const h = this.h;
    const box = el('div', { id: 'ed-sel' }, el('b', { text: { hill: 'Hill or hollow', height: 'Height point', contour: 'Green contour', forest: 'Woods', clearing: 'Clearing (no automatic trees)', aim: 'Aim point', pin: 'Pin', tee: 'Tee' }[ref.kind] || ref.kind[0].toUpperCase() + ref.kind.slice(1) }));
    const number = (label, id, value, apply) => box.append(el('label', {}, el('span', { text: label }), el('input', { id, type: 'number', step: 'any', value: value ?? '', onchange: (e) => { const v = e.target.value === '' ? undefined : +e.target.value; this.edit((x) => apply(x, v)); } })));
    const set = (o, k, v) => (v === undefined ? delete o[k] : (o[k] = v));
    if (M.SHAPE_KINDS.includes(ref.kind)) {
      const s = M.shapeOf(h, ref);
      if (!s) return box;
      const type = M.shapeType(s);
      if (ref.kind === 'bunker' || ref.kind === 'water') number('Depth', 'ed-depth', M.items(h, ref.kind)[ref.i].depth, (x, v) => set(M.items(x, ref.kind)[ref.i], 'depth', v));
      if (ref.kind === 'water') number('Water level', 'ed-level', M.items(h, 'water')[ref.i].elevation, (x, v) => set(M.items(x, 'water')[ref.i], 'elevation', v));
      if (ref.kind === 'forest') number('Tree spacing', 'ed-spacing', M.items(h, 'forest')[ref.i].spacing, (x, v) => set(M.items(x, 'forest')[ref.i], 'spacing', v));
      if (type === 'path') {
        const k = this.vertex;
        if (k !== null && s.points[k]) number('Width here', 'ed-width', s.points[k][2] ?? s.width ?? 30, (x, v) => { if (v > 0) M.shapeOf(x, ref).points[k][2] = v; });
        else box.append(el('div', { className: 'muted', text: 'Click a point to set its width.' }));
      }
      if (type === 'polygon' || type === 'path') {
        box.append(el('label', { className: 'check' }, el('input', { id: 'ed-smooth', type: 'checkbox', checked: s.smooth !== false, onchange: (e) => this.edit((x) => (M.shapeOf(x, ref).smooth = e.target.checked)) }), el('span', { text: 'Rounded outline' })));
        box.append(el('button', { id: 'ed-delvertex', text: 'Delete point', disabled: this.vertex === null, onclick: () => this.deleteVertex() }));
      }
      if (type !== 'polygon') box.append(el('button', { id: 'ed-topoly', text: 'Convert to free outline', onclick: () => { const outline = normShape(s, 1, 'shape').outline; this.vertex = null; this.edit((x) => M.toPolygon(M.shapeOf(x, ref), outline)); } }));
    } else if (ref.kind === 'tree') {
      const t = M.items(h, 'tree')[ref.i];
      if (!t) return box;
      const type = el('select', { id: 'ed-seltype', onchange: (e) => this.edit((x) => this.treeObject(x, ref.i).type = e.target.value) });
      for (const k of Object.keys(TREE_TYPES)) type.add(new Option(k, k));
      type.value = t.type && TREE_TYPES[t.type] ? t.type : 'oak';
      box.append(el('label', {}, el('span', { text: 'Kind' }), type));
      number('Height', 'ed-height', t.height, (x, v) => set(this.treeObject(x, ref.i), 'height', v));
    }
    else if (M.GROUND[ref.kind]) {
      const list = ref.kind === 'contour' ? h.green.contours || [] : Ground.terrainList(this.course, h, M.GROUND[ref.kind]);
      const it = list[ref.i];
      if (!it) return box;
      const own = (x, c) => (ref.kind === 'contour' ? x.green.contours : Ground.ownTerrain(c, x, M.GROUND[ref.kind]))[ref.i];
      const num2 = (label, id, value, apply) => box.append(field(label, el('input', { id, type: 'number', step: 'any', value: value ?? '', onchange: (e) => { if (e.target.value !== '') this.edit((x, c) => apply(own(x, c), +e.target.value)); } })));
      if (ref.kind === 'height') num2('Height', 'ed-pz', it[2], (o, v) => (o[2] = v));
      else {
        num2('Radius', 'ed-pr', it.radius ?? (ref.kind === 'hill' ? 40 : 5), (o, v) => (o.radius = Math.max(0.5, v)));
        num2('Height', 'ed-ph', it.height ?? (ref.kind === 'hill' ? 3 : 0.2), (o, v) => (o.height = v));
      }
    }
    const p = M.pointOf(h, ref, this.course);
    if (p) box.append(el('div', { className: 'muted', text: `at ${M.r1(p[0])}, ${M.r1(p[1])}` }));
    if (!['green', 'tee', 'pin'].includes(ref.kind)) box.append(el('button', { id: 'ed-delete', text: 'Delete', onclick: () => this.deleteSelected() }));
    return box;
  }

  treeObject(hole, i) {
    const list = M.items(hole, 'tree');
    hole.trees = list;
    if (Array.isArray(list[i])) list[i] = { position: list[i] };
    return list[i];
  }

  async deleteHole() {
    if (this.course.holes.length < 2) return;
    if (!(await this.confirm(`Delete hole ${this.h.number ?? this.hole + 1}? Undo brings it back.`, 'Delete hole'))) return;
    this.sel = null;
    this.edit((x, c) => M.removeHole(c, this.hole));
    this.goto(Math.min(this.hole, this.course.holes.length - 1));
  }

  goto(i) {
    this.hole = i;
    this.sel = null;
    this.draft = [];
    this.fit();
    this.refresh(true);
  }

  setTool(tool) {
    this.tool = tool;
    this.draft = [];
    this.sel = null;
    this.say({ select: 'Click to select, drag to move. Drag a round handle to reshape; drag a small one to add a point.', tree: 'Click to plant trees.', aim: 'Click to add a point to the line of play.', tee: 'Click where the tee goes.', pin: 'Click where the flag goes.', raise: 'Drag over the ground to raise it.', lower: 'Drag over the ground to lower it.', smooth: 'Drag over bumps to even them out.', flatten: 'Drag to level the ground to the height where you start.', hill: 'Click to add a hill. Size and Amount set its radius and height.', hollow: 'Click to add a hollow.', height: 'Click to pin the ground height at a spot, then change it.', bump: 'Click on the green to add a bump.', dip: 'Click on the green to add a dip.' }[tool] ?? 'Click to place points. Double-click or Enter finishes, Escape cancels.');
    this.refresh();
  }

  deleteSelected() {
    const ref = this.sel;
    if (!ref || ['green', 'tee', 'pin'].includes(ref.kind)) return this.say('A hole needs its tee, pin and green. Move them or draw a new green.', true);
    this.sel = null;
    this.vertex = null;
    this.edit((x, c) => {
      if (ref.kind === 'hill' || ref.kind === 'height') Ground.ownTerrain(c, x, M.GROUND[ref.kind]);
      M.removeFeature(x, ref);
    });
  }

  deleteVertex() {
    const ref = this.sel, k = this.vertex;
    if (!ref || k === null || !M.shapeOf(this.h, ref)?.points) return;
    const probe = JSON.parse(JSON.stringify(M.shapeOf(this.h, ref)));
    if (!M.removeVertex(probe, k)) return this.say('This shape has as few points as it can.', true);
    this.vertex = null;
    this.edit((x) => M.removeVertex(M.shapeOf(x, ref), k));
  }

  finishDraft() {
    const pts = this.draft;
    this.draft = [];
    if (pts.length < 3) { this.say('A shape needs at least three points.', true); return this.draw(); }
    const kind = this.tool;
    this.tool = 'select';
    this.vertex = null;
    this.sel = this.edit((x) => M.addFeature(x, kind, pts));
    this.refresh();
    this.say(kind === 'green' ? 'Green replaced. Check that the flag is still on it.' : 'Added.');
  }

  onKey(e) {
    if (!this.open || this.game.libraryDialog.isOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (this.answer) return this.answer(false);
      if (this.importBox.style.display === 'block') return (this.importBox.style.display = 'none');
      if (this.draft.length) this.draft = [];
      else if (this.tool !== 'select') return this.setTool('select');
      else this.sel = null;
      return this.refresh();
    }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || this.answer) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); }
    else if (mod && k === 'y') { e.preventDefault(); this.redo(); }
    else if (mod && k === 's') { e.preventDefault(); this.save(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (this.draft.length) { this.draft.pop(); this.draw(); }
      else if (this.vertex !== null && this.sel && M.shapeOf(this.h, this.sel)?.points) this.deleteVertex();
      else if (this.sel) this.deleteSelected();
    } else if (e.key === 'Enter' && this.draft.length) { e.preventDefault(); this.finishDraft(); }
  }

  // ---------------------------------------------------------------- surface preview
  schedulePreview() {
    clearTimeout(this.previewTimer);
    const stale = !this.preview || this.preview.index !== this.hole;
    this.previewTimer = setTimeout(() => this.buildPreview(), stale ? 20 : 250);
  }

  // the backdrop is drawn from the hole the game itself would build
  buildPreview() {
    if (!this.open) return;
    let hole, course;
    try {
      course = parseCourse(this.course);
      hole = new Hole(course, this.hole, { seed: 1 });
    } catch (e) {
      return this.say(e.message, true);
    }
    const G = hole.grid, U = course.U;
    const res = Math.max(0.6, Math.sqrt(((G.maxX - G.minX) * (G.maxY - G.minY)) / 300000));
    const W = Math.ceil((G.maxX - G.minX) / res), H = Math.ceil((G.maxY - G.minY) / res);
    const z = new Float32Array(W * H);
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const v = hole.height(G.minX + (i + 0.5) * res, G.maxY - (j + 0.5) * res);
        z[j * W + i] = v;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    const step = [1, 2, 5, 10, 20].find((s) => (hi - lo) / s <= 18) ?? 40;
    const image = el('canvas', { width: W, height: H });
    const img = image.getContext('2d').createImageData(W, H);
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const k = j * W + i, x = G.minX + (i + 0.5) * res, y = G.maxY - (j + 0.5) * res;
        const rgb = SURFACE_RGB[hole.surface(x, y)];
        const e = z[j * W + Math.min(W - 1, i + 1)], w = z[j * W + Math.max(0, i - 1)];
        const n = z[Math.max(0, j - 1) * W + i], s = z[Math.min(H - 1, j + 1) * W + i];
        // light from the north-west; higher ground a little paler; a line at each contour step
        let shade = 1 + Math.max(-0.45, Math.min(0.45, ((w - e) + (s - n)) / (2 * res) * 1.6));
        shade *= 0.86 + 0.28 * ((z[k] - lo) / Math.max(1, hi - lo));
        const band = Math.floor(z[k] / step);
        if ((i + 1 < W && Math.floor(z[k + 1] / step) !== band) || (j + 1 < H && Math.floor(z[k + W] / step) !== band)) shade *= 0.72;
        for (let c = 0; c < 3; c++) img.data[k * 4 + c] = rgb[c] * shade;
        img.data[k * 4 + 3] = 255;
      }
    image.getContext('2d').putImageData(img, 0, 0);
    const first = !this.preview || this.preview.index !== this.hole;
    this.preview = { index: this.hole, hole, U, image, rect: [G.minX / U, G.maxY / U, (W * res) / U, (H * res) / U], step: step / U, range: (hi - lo) / U, authored: M.items(this.h, 'tree').length };
    const spec = hole.spec;
    this.preview.green = Ground.greenReport(hole);
    this.preview.sky = resolveSky(course.clean.sky, this.scope === 'hole' ? spec.sky : null, undefined, U, spec.biomeSky);
    // these tabs show values worked out from the built hole
    if (this.tab === 'green' || this.tab === 'weather') {
      const focused = this.side.contains(document.activeElement) && document.activeElement.id;
      this.panel();
      if (focused) this.side.querySelector('#' + focused)?.focus();
    }
    this.draw();
    if (course.warnings.length) this.say(course.warnings[0], true);
  }

  // ---------------------------------------------------------------- view
  resize() {
    const stage = this.canvas.parentElement, dpr = window.devicePixelRatio || 1;
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    this.size = { w, h, dpr };
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    if (!this.fitted) this.fit();
    this.draw();
  }

  fit() {
    if (!this.history || !this.size) return;
    const h = this.h, pts = [M.teePosition(h), h.pin, ...M.aims(h)];
    for (const kind of ['green', 'fairway', 'bunker']) {
      const n = kind === 'green' ? 1 : M.items(h, kind).length;
      for (let i = 0; i < n; i++) {
        const s = M.shapeOf(h, { kind, i });
        for (const hd of M.handles(s)) pts.push(hd.at);
      }
    }
    // neighbouring holes' shapes can reach far off; frame the line of play and what is near it
    const xs = [M.teePosition(h)[0], h.pin[0], ...M.aims(h).map((p) => p[0])];
    const near = pts.filter((p) => p[0] > Math.min(...xs) - 90 && p[0] < Math.max(...xs) + 90);
    const x0 = Math.min(...near.map((p) => p[0])), x1 = Math.max(...near.map((p) => p[0]));
    const y0 = Math.min(...near.map((p) => p[1])), y1 = Math.max(...near.map((p) => p[1]));
    const s = Math.min(this.size.w / (x1 - x0 + 60), this.size.h / (y1 - y0 + 40));
    this.view = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, s: Math.max(0.3, Math.min(12, s)) };
    this.fitted = true;
  }

  toScreen([x, y]) { return [(x - this.view.x) * this.view.s + this.size.w / 2, this.size.h / 2 - (y - this.view.y) * this.view.s]; }
  toWorld(px, py) { return [(px - this.size.w / 2) / this.view.s + this.view.x, this.view.y - (py - this.size.h / 2) / this.view.s]; }

  refs() {
    const h = this.h, out = [];
    for (const kind of ['clearing', 'forest', 'fairway', 'water', 'green', 'bunker']) {
      if (kind === 'green') out.push({ kind, i: 0 });
      else M.items(h, kind).forEach((_, i) => out.push({ kind, i }));
    }
    return out;
  }

  points() {
    const h = this.h;
    if (this.tab === 'ground') return ['height', 'hill'].flatMap((kind) => Ground.terrainList(this.course, h, M.GROUND[kind]).map((_, i) => ({ kind, i })));
    if (this.tab === 'green') return [...(h.green.contours || []).map((_, i) => ({ kind: 'contour', i })), { kind: 'pin', i: 0 }];
    return [
      ...M.items(h, 'tree').map((_, i) => ({ kind: 'tree', i })),
      ...M.aims(h).map((_, i) => ({ kind: 'aim', i })),
      { kind: 'tee', i: 0 },
      { kind: 'pin', i: 0 },
    ];
  }

  draw() {
    if (this.finishBar) this.finishBar.hidden = !this.draft.length;
    if (!this.open || !this.size || !this.history) return;
    const c = this.ctx, { w, h: H, dpr } = this.size, h = this.h;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#1a221c';
    c.fillRect(0, 0, w, H);
    const pv = this.preview?.index === this.hole ? this.preview : null;
    if (pv) {
      const [x, y] = this.toScreen([pv.rect[0], pv.rect[1]]);
      c.drawImage(pv.image, x, y, pv.rect[2] * this.view.s, pv.rect[3] * this.view.s);
      // the trees the game adds by itself (authored ones are drawn below, from the document)
      if (this.showTrees) {
        c.fillStyle = 'rgba(16,48,24,0.55)';
        for (const t of pv.hole.trees.slice(pv.authored)) this.circle(this.toScreen([t.x / pv.U, t.y / pv.U]), Math.max(1.5, (t.rx / pv.U) * this.view.s), true);
      }
    }
    const trace = (pts, closed) => {
      c.beginPath();
      pts.forEach((p, k) => { const [x, y] = this.toScreen(p); k ? c.lineTo(x, y) : c.moveTo(x, y); });
      if (closed) c.closePath();
    };
    const same = (a, b) => a && b && a.kind === b.kind && a.i === b.i;
    for (const ref of this.refs()) {
      let shape;
      try { shape = normShape(M.shapeOf(h, ref), 1, ref.kind); } catch { continue; }
      const on = same(ref, this.sel);
      c.strokeStyle = on ? '#fff' : COLORS[ref.kind];
      c.lineWidth = on ? 2.5 : 1.2;
      c.setLineDash(ref.kind === 'clearing' ? [6, 5] : []);
      c.globalAlpha = ref.kind === 'clearing' && !on ? 0.45 : 1;
      if (shape.type === 'path') {
        const s = M.shapeOf(h, ref);
        trace(shape.centerline, false);
        c.stroke();
        const copy = JSON.parse(JSON.stringify(s));
        M.toPolygon(copy);
        trace(copy.points, true);
        c.stroke();
      } else {
        trace(shape.outline, true);
        if (ref.kind === 'forest') { c.fillStyle = 'rgba(47,143,74,0.18)'; c.fill(); }
        c.stroke();
      }
      c.globalAlpha = 1;
    }
    c.setLineDash([]);
    // line of play
    const line = [M.teePosition(h), ...M.aims(h), h.pin];
    c.strokeStyle = 'rgba(242,193,78,0.85)';
    c.lineWidth = 1.5;
    c.setLineDash([7, 5]);
    trace(line, false);
    c.stroke();
    c.setLineDash([]);
    if (this.tab === 'green' && pv?.green) this.drawSlopes(pv);
    for (const ref of this.points()) {
      const at = M.pointOf(h, ref, this.course);
      if (!at) continue;
      const p = this.toScreen(at), on = same(ref, this.sel);
      c.strokeStyle = on ? '#fff' : 'rgba(0,0,0,0.7)';
      c.lineWidth = on ? 2.5 : 1;
      if (M.GROUND[ref.kind]) {
        const it = ref.kind === 'contour' ? h.green.contours[ref.i] : ref.kind === 'hill' ? Ground.terrainList(this.course, h, 'hills')[ref.i] : null;
        const up = it ? (it.height ?? 1) >= 0 : true;
        if (it) {
          c.save();
          c.strokeStyle = on ? '#fff' : up ? '#ffd78a' : '#9fd8ff';
          c.setLineDash([4, 4]);
          this.circle(p, (it.radius ?? (ref.kind === 'hill' ? 40 : 5)) * this.view.s, false, true);
          c.restore();
        }
        c.fillStyle = ref.kind === 'height' ? '#c9a2ff' : up ? '#f2c14e' : '#6fc0f0';
        this.circle(p, this.touch ? 10 : 7, true, true);
        c.fillStyle = '#000';
        c.font = 'bold 11px system-ui, sans-serif';
        c.textAlign = 'center';
        c.fillText(ref.kind === 'height' ? '•' : up ? '+' : '−', p[0], p[1] + 4);
        c.textAlign = 'start';
      } else if (ref.kind === 'tree') {
        c.fillStyle = 'rgba(24,110,52,0.95)';
        this.circle(p, Math.max(4, 3 * this.view.s), true, true);
      } else if (ref.kind === 'aim') {
        c.fillStyle = '#f2c14e';
        this.circle(p, 6, true, true);
      } else if (ref.kind === 'tee') {
        c.fillStyle = '#fff';
        c.fillRect(p[0] - 6, p[1] - 6, 12, 12);
        c.strokeRect(p[0] - 6, p[1] - 6, 12, 12);
      } else {
        c.fillStyle = '#e0352b';
        this.circle(p, 5, true, true);
        c.fillStyle = '#fff';
        c.fillRect(p[0] - 1, p[1] - 18, 2, 14);
        c.fillStyle = '#e0352b';
        c.beginPath(); c.moveTo(p[0] + 1, p[1] - 18); c.lineTo(p[0] + 12, p[1] - 14); c.lineTo(p[0] + 1, p[1] - 10); c.fill();
      }
    }
    if (this.sel && M.SHAPE_KINDS.includes(this.sel.kind) && M.shapeOf(h, this.sel)) {
      for (const hd of this.grips(M.shapeOf(h, this.sel)).list) {
        c.fillStyle = hd.type === 'vertex' && hd.k === this.vertex ? '#f2c14e' : '#fff';
        c.strokeStyle = '#000';
        c.lineWidth = 1;
        this.circle(this.toScreen(hd.at), (hd.type === 'mid' ? 3 : 5) * (this.touch ? 1.6 : 1), true, true);
      }
    }
    if (this.draft.length) {
      c.strokeStyle = '#fff';
      c.lineWidth = 2;
      trace(this.draft, false);
      c.stroke();
      c.fillStyle = '#fff';
      for (const p of this.draft) this.circle(this.toScreen(p), 4, true);
    }
    if (Ground.BRUSHES.includes(this.tool) && (this.stroke || this.cursor)) {
      const line = this.stroke ?? [this.cursor];
      c.save();
      if (this.stroke) {
        c.strokeStyle = 'rgba(255,255,255,0.28)';
        c.lineWidth = this.brush.radius * 2 * this.view.s;
        c.lineCap = c.lineJoin = 'round';
        trace(line.length > 1 ? line : [line[0], line[0]], false);
        c.stroke();
      }
      c.strokeStyle = '#fff';
      c.lineWidth = 1.5;
      this.circle(this.toScreen(line[line.length - 1]), this.brush.radius * this.view.s, false, true);
      c.restore();
    }
    // scale bar and contour interval
    const unit = String(this.course.units || 'yards');
    const bar = [10, 20, 50, 100, 200].find((v) => v * this.view.s > 60) ?? 500;
    c.fillStyle = '#fff';
    c.fillRect(14, H - 16, bar * this.view.s, 3);
    c.font = '11px system-ui, sans-serif';
    c.fillText(`${bar} ${unit}${pv ? ` · contours every ${+pv.step.toFixed(1)} ${unit}` : ''}`, 14, H - 22);
  }

  // downhill arrows on the green; red where a rolling ball would not stop
  drawSlopes(pv) {
    const c = this.ctx, r = pv.green, U = pv.U;
    const every = Math.max(1, Math.ceil(14 / ((r.step / U) * this.view.s)));
    r.samples.forEach((q) => {
      const col = Math.floor(q.x / r.step), row = Math.floor(q.y / r.step);
      if (col % every || row % every || q.pct < 0.2) return;
      const [x, y] = this.toScreen([q.x / U, q.y / U]);
      const len = Math.min(16, 5 + q.pct * 1.6), a = Math.atan2(q.gy, -q.gx); // screen y points down
      c.strokeStyle = c.fillStyle = q.pct > r.limit ? '#ff3b2f' : q.pct > 3 ? '#ffe04a' : '#ffffff';
      c.lineWidth = 1.4;
      const ex = x + Math.cos(a) * len / 2, ey = y + Math.sin(a) * len / 2;
      c.beginPath(); c.moveTo(x - Math.cos(a) * len / 2, y - Math.sin(a) * len / 2); c.lineTo(ex, ey); c.stroke();
      c.beginPath(); c.moveTo(ex, ey); c.lineTo(ex - Math.cos(a - 0.5) * 5, ey - Math.sin(a - 0.5) * 5); c.lineTo(ex - Math.cos(a + 0.5) * 5, ey - Math.sin(a + 0.5) * 5); c.fill();
    });
  }

  circle([x, y], r, fill, stroke) {
    const c = this.ctx;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    if (fill) c.fill();
    if (stroke) c.stroke();
  }

  // handles of a shape; on a small one they shrink, so its middle can still be grabbed to move it
  grips(shape) {
    const list = M.handles(shape), p = list.map((h) => this.toScreen(h.at));
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    const size = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const small = size < 50 && (M.shapeType(shape) === 'polygon');
    // a finger needs far more room than a mouse, but a small shape must keep a middle to grab
    const grip = this.finger ? Math.max(14, Math.min(22, size / 4)) : Math.max(3, Math.min(8, size / 6));
    return { list: small ? list.filter((h) => h.type !== 'mid') : list, grip };
  }

  // ---------------------------------------------------------------- pointer
  // what is under the pointer: a handle of the selection, a point feature, or a shape
  hit(px, py) {
    const h = this.h, near = (p, r) => { const q = this.toScreen(p); return Math.hypot(q[0] - px, q[1] - py) <= r; };
    if (this.sel && M.SHAPE_KINDS.includes(this.sel.kind) && M.shapeOf(h, this.sel)) {
      const { list, grip } = this.grips(M.shapeOf(h, this.sel));
      const found = list.find((x) => x.type !== 'mid' && near(x.at, grip)) || list.find((x) => x.type === 'mid' && near(x.at, grip * 0.75));
      if (found) return { ref: this.sel, handle: found };
    }
    for (const ref of this.points().reverse()) {
      const at = M.pointOf(h, ref, this.course);
      if (at && near(at, Math.max(this.finger ? 22 : 0, ref.kind === 'tree' ? Math.max(7, 3 * this.view.s) : 10))) return { ref };
    }
    const p = this.toWorld(px, py), slack = (this.finger ? 14 : 5) / this.view.s;
    for (const ref of this.refs().reverse()) {
      try {
        if (normShape(M.shapeOf(h, ref), 1, ref.kind).sdf(p[0], p[1]) < slack) return { ref };
      } catch {}
    }
    return null;
  }

  bindCanvas() {
    const cv = this.canvas;
    let drag = null, pinch = null;
    const fingers = new Map();
    const at = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const span = () => {
      const [a, b] = [...fingers.values()];
      return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 };
    };
    const zoomAt = (px, py, factor) => {
      const before = this.toWorld(px, py);
      this.view.s = Math.max(0.2, Math.min(24, this.view.s * factor));
      const after = this.toWorld(px, py);
      this.view.x += before[0] - after[0];
      this.view.y += before[1] - after[1];
    };
    cv.addEventListener('pointerdown', (e) => {
      if (e.button > 1 || !this.history) return;
      cv.focus?.();
      document.activeElement?.blur?.();
      try { cv.setPointerCapture(e.pointerId); } catch {}
      this.finger = e.pointerType === 'touch';
      if (this.finger) {
        fingers.set(e.pointerId, at(e));
        if (fingers.size >= 2) {
          // the first finger was the start of a pinch, not an edit: put back anything it moved
          if (drag?.before && drag.moved) { this.history.course = drag.before; this.vertex = null; this.refresh(); }
          drag = null;
          this.stroke = null;
          pinch = span();
          return this.draw();
        }
      }
      const [px, py] = at(e), p = this.toWorld(px, py);
      drag = { px, py, x: px, y: py, moved: false, mode: 'pan' };
      if (e.button === 1) return;
      if (Ground.BRUSHES.includes(this.tool)) { drag.mode = 'brush'; this.stroke = [p]; return this.draw(); }
      if (this.tool !== 'select') { drag.mode = 'tool'; return; }
      const hit = this.hit(px, py);
      if (!hit) return;
      drag.on = true;
      const was = this.sel && this.sel.kind === hit.ref.kind && this.sel.i === hit.ref.i;
      if (hit.handle) {
        drag.mode = 'handle';
        drag.handle = hit.handle;
        if (hit.handle.type === 'vertex') this.vertex = hit.handle.k;
      } else {
        if (!was) this.vertex = null;
        this.sel = hit.ref;
        // points drag at once; a shape only once it is already selected, so panning stays easy
        if (!M.SHAPE_KINDS.includes(hit.ref.kind)) drag.mode = 'point';
        else if (was) drag.mode = 'shape';
      }
      drag.last = p;
      this.refresh();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!this.history) return;
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, at(e));
      if (pinch) {
        if (fingers.size < 2) return;
        const now = span();
        this.view.x -= (now.x - pinch.x) / this.view.s;
        this.view.y += (now.y - pinch.y) / this.view.s;
        zoomAt(now.x, now.y, now.d / pinch.d);
        pinch = now;
        return this.draw();
      }
      const [px, py] = at(e), p = this.toWorld(px, py);
      this.showReadout(p);
      this.cursor = e.pointerType === 'mouse' ? p : null;
      if (Ground.BRUSHES.includes(this.tool)) {
        if (drag?.mode === 'brush') {
          const last = this.stroke[this.stroke.length - 1];
          if (Math.hypot(p[0] - last[0], p[1] - last[1]) * this.view.s >= 3) { this.stroke.push(p); drag.moved = true; }
          return this.draw();
        }
        if (!drag) return this.draw();
      }
      if (!drag) return;
      if (!drag.moved && Math.hypot(px - drag.px, py - drag.py) < (this.finger ? 8 : 4)) return;
      const dx = px - drag.x, dy = py - drag.y;
      drag.x = px; drag.y = py;
      if (drag.mode === 'pan' || drag.mode === 'tool') {
        this.view.x -= dx / this.view.s;
        this.view.y += dy / this.view.s;
        drag.moved = true;
        return this.draw();
      }
      if (!drag.moved) {
        drag.moved = true;
        drag.before = M.cloneCourse(this.course);
        if (this.sel.kind === 'hill' || this.sel.kind === 'height') Ground.ownTerrain(this.course, this.h, M.GROUND[this.sel.kind]);
        if (this.sel.kind !== 'green' && M.LISTS[this.sel.kind]) this.h[M.LISTS[this.sel.kind][0]] = M.items(this.h, this.sel.kind);
        if (drag.handle?.type === 'mid') {
          const k = M.insertVertex(M.shapeOf(this.h, this.sel), drag.handle.k);
          drag.handle = { type: 'vertex', k };
          this.vertex = k;
        }
        if (drag.mode !== 'handle') drag.from = drag.last;
      }
      if (drag.mode === 'handle') M.dragHandle(M.shapeOf(this.h, this.sel), drag.handle, p);
      else if (drag.mode === 'point') M.setPoint(this.h, this.sel, p);
      else {
        // whole tenths, so rounding cannot drift over a long drag
        const sx = M.r1(p[0] - drag.from[0]), sy = M.r1(p[1] - drag.from[1]);
        if (sx || sy) {
          M.moveShape(this.h, this.sel, sx, sy);
          drag.from = [drag.from[0] + sx, drag.from[1] + sy];
        }
      }
      this.draw();
    });
    const up = (e) => {
      fingers.delete(e.pointerId);
      if (pinch) {
        if (fingers.size < 2) pinch = null;
        return;
      }
      if (!drag) return;
      const d = drag;
      drag = null;
      if (d.mode === 'brush') {
        const stroke = this.stroke;
        this.stroke = null;
        return e.type === 'pointercancel' ? this.draw() : this.paint(stroke);
      }
      if (d.mode !== 'pan' && d.mode !== 'tool' && d.moved) {
        this.history.remember(d.before);
        return this.changed();
      }
      if (d.moved || e.type === 'pointercancel') return;
      const [px, py] = at(e), p = this.toWorld(px, py);
      if (d.mode === 'tool') this.click(p, px, py);
      else if (!d.on && e.button === 0) { this.sel = null; this.vertex = null; this.refresh(); }
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', () => { if (this.cursor) { this.cursor = null; this.draw(); } });
    cv.addEventListener('dblclick', () => this.draft.length && this.finishDraft());
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomAt(...at(e), Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.003));
      this.draw();
    }, { passive: false });
  }

  click(p, px, py) {
    const tool = this.tool;
    if (['hill', 'hollow', 'height', 'bump', 'dip'].includes(tool)) this.tool = 'select';
    if (tool === 'hill' || tool === 'hollow') { this.sel = this.edit((x, c) => Ground.addHill(c, x, p, this.brush.radius, (tool === 'hill' ? 1 : -1) * this.brush.strength)); this.refresh(); return; }
    if (tool === 'height') {
      const pv = this.preview?.index === this.hole ? this.preview : null;
      const z = pv ? pv.hole.height(p[0] * pv.U, p[1] * pv.U) / pv.U : 0;
      this.sel = this.edit((x, c) => Ground.addHeight(c, x, p, z));
      return this.refresh();
    }
    if (tool === 'bump' || tool === 'dip') { this.sel = this.edit((x) => Ground.addContour(x, p, 5, tool === 'bump' ? 0.25 : -0.25)); this.refresh(); return; }
    if (Ground.BRUSHES.includes(tool)) return this.paint([p]);
    if (tool === 'tree') { this.edit((x) => M.addTree(x, p, this.treeType)); return; }
    if (tool === 'aim') { this.edit((x) => M.addAim(x, p)); return; }
    if (tool === 'tee' || tool === 'pin') {
      this.tool = 'select';
      this.sel = { kind: tool, i: 0 };
      this.edit((x) => M.setPoint(x, this.sel, p));
      return;
    }
    // the second click of a double-click lands on the last point; do not add it twice
    const last = this.draft[this.draft.length - 1];
    if (last) { const q = this.toScreen(last); if (Math.hypot(q[0] - px, q[1] - py) < 4) return; }
    this.draft.push(p);
    this.draw();
  }

  // the grid is copied before it changes: undo snapshots share the old one
  paint(stroke) {
    const grid = Ground.gridOf(this.course, this.h);
    if (!grid) return this.say('This hole has no measured ground to brush.', true);
    let next;
    try {
      next = Ground.brushGrid(grid, stroke, { mode: this.tool, ...this.brush });
    } catch (e) {
      return this.say(e.message, true);
    }
    if (next === grid) return this.draw();
    this.edit((x) => (x.terrain = { ...x.terrain, grid: next }));
  }

  showReadout(p) {
    const pv = this.preview?.index === this.hole ? this.preview : null;
    if (!pv) return;
    const x = p[0] * pv.U, y = p[1] * pv.U;
    const tee = M.teePosition(this.h);
    const inside = pv.hole.inGrid(x, y);
    const rise = inside ? (pv.hole.height(x, y) - pv.hole.tee.z) / 0.3048 : null;
    this.readout.textContent = `${Math.round(Math.hypot(p[0] - tee[0], p[1] - tee[1]))} from tee · ${Math.round(Math.hypot(p[0] - this.h.pin[0], p[1] - this.h.pin[1]))} to pin${inside ? ` · ${rise >= 0 ? '+' : ''}${Math.round(rise)} ft · ${pv.hole.surface(x, y)}` : ''}`;
  }

  // ---------------------------------------------------------------- importing a real course
  buildImport() {
    const input = el('input', { id: 'ed-search', placeholder: 'Course name, e.g. Lincoln Park' });
    const results = el('div', { id: 'ed-results' });
    const log = el('div', { id: 'ed-log' });
    const go = el('button', { id: 'ed-searchgo', text: 'Search', className: 'primary' });
    const net = { log: (m) => (log.textContent = m), wait: 2000 };
    const run = async (task) => {
      if (this.importing) return;
      this.importing = true;
      go.disabled = true;
      try {
        await task();
      } catch (e) {
        log.textContent = e.message;
      }
      this.importing = false;
      go.disabled = false;
    };
    const search = () => run(async () => {
      const q = searchQuery(input.value);
      results.replaceChildren();
      log.textContent = 'Searching OpenStreetMap…';
      const bytes = await fetchRetry(OVERPASS_URLS, { ...net, method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
      const found = JSON.parse(new TextDecoder().decode(bytes)).elements.filter((e) => e.type === 'way' || e.type === 'relation');
      log.textContent = found.length ? 'Pick a course.' : 'No golf course by that name.';
      for (const f of found) {
        const where = f.center ? ` (${f.center.lat.toFixed(3)}, ${f.center.lon.toFixed(3)})` : '';
        results.append(el('button', { text: String(f.tags?.name ?? 'Unnamed') + where, onclick: () => load({ [f.type]: f.id }) }));
      }
    });
    const load = (ref) => run(async () => {
      const { course } = await importCourse(ref, net);
      parseCourse(course);
      if (!this.open) this.show();
      if (!(await this.mayReplace())) return (log.textContent = 'Import dropped; your edits are unchanged.');
      this.load(course, { dirty: true });
      this.changed();
      this.fit();
      this.draw();
      this.importBox.style.display = 'none';
      this.say(`Imported ${this.title()}: ${course.holes.length} holes. See each hole’s import notes, then Save.`);
    });
    go.onclick = search;
    input.addEventListener('keydown', (e) => e.key === 'Enter' && search());
    this.importBox.append(
      el('b', { text: 'Import a real course' }),
      el('p', { className: 'muted', text: 'From OpenStreetMap, with USGS elevation: United States only, and only as complete as the map. It can take a few minutes; the free servers are often busy. Imported map data is under the ODbL: keep the credit with the file.' }),
      el('div', { className: 'row' }, input, go), results, log,
      el('button', { text: 'Close', onclick: () => (this.importBox.style.display = 'none') }));
  }

  toggleImport() {
    const show = this.importBox.style.display !== 'block';
    this.importBox.style.display = show ? 'block' : 'none';
    if (show) this.importBox.querySelector('#ed-search').focus();
  }
}
