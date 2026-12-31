// ui.js — HUD, swing meter, minimap, scorecard and the course/JSON editor.

import { COURSES } from './courses.js';
import { SURF } from './course.js';
import { clamp } from './math.js';

const $ = (id) => document.getElementById(id);
const YD = 0.9144, FT = 0.3048;

export const METER_MIN = -0.12, METER_MAX = 1.12;
export const meterX = (v) => ((v - METER_MIN) / (METER_MAX - METER_MIN)) * 100;

export function scoreName(strokes, par) {
  if (strokes === 1) return 'Hole in one!';
  const d = strokes - par;
  return { '-4': 'Condor!', '-3': 'Albatross!', '-2': 'Eagle!', '-1': 'Birdie!', 0: 'Par', 1: 'Bogey', 2: 'Double bogey', 3: 'Triple bogey' }[d] ?? `+${d}`;
}

// pretty JSON that keeps short numeric arrays ([x, y], [x, y, w]) on one line
export function prettyJSON(v) {
  return JSON.stringify(v, null, 2).replace(/\[\s*(-?[\d.eE+-]+(?:\s*,\s*-?[\d.eE+-]+)*)\s*\]/g, (m, inner) => '[' + inner.split(/\s*,\s*/).join(', ') + ']');
}

export const fmtToPar =(n) => (n === 0 ? 'E' : n > 0 ? '+' + n : String(n));

export class UI {
  constructor(game) {
    this.game = game;
    this.mm = $('minimap');
    this.mmCtx = this.mm.getContext('2d');
    // meter decorations
    const m = $('meter');
    this.markEls = [];
    for (const v of [0.25, 0.5, 0.75, 1]) {
      const t = document.createElement('div');
      t.className = v === 1 ? 'zone' : 'tick';
      t.style.left = meterX(v) + '%';
      m.appendChild(t);
      const lbl = document.createElement('span');
      lbl.style.left = meterX(v) + '%';
      $('meter-marks').appendChild(lbl);
      this.markEls.push(lbl);
    }
    this.toastBox = $('toast');
    this.bind();
  }

  bind() {
    const g = this.game;
    $('club-prev').onclick = () => g.changeClub(-1);
    $('club-next').onclick = () => g.changeClub(1);
    $('pr-down').onclick = () => g.changePuttRange(-1);
    $('pr-up').onclick = () => g.changePuttRange(1);
    $('meter').addEventListener('pointerdown', (e) => { e.preventDefault(); g.swingPress(); });
    $('swing-btn').addEventListener('pointerdown', (e) => { e.preventDefault(); g.swingPress(); });
    const pad = $('shape-pad');
    pad.addEventListener('pointerdown', (e) => {
      const r = pad.getBoundingClientRect();
      const x = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      const y = clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1);
      g.setShape(Math.round(x * 4) / 4, Math.round(-y * 4) / 4);
    });
    pad.addEventListener('dblclick', () => g.setShape(0, 0));
    $('btn-menu').onclick = () => this.openMenu();
    $('btn-card').onclick = () => this.showCard(false);
    $('btn-help').onclick = () => this.openModal('help');
    $('help-close').onclick = () => this.closeModal('help');
    $('m-close').onclick = () => this.closeModal('menu');
    $('m-quality').onchange = (e) => { e.target.blur(); g.setQuality(e.target.value); };
    $('m-diag').onclick = () => { this.closeModal('menu'); g.diag.toggle(true); };
    $('m-showcase').onclick = () => { this.closeModal('menu'); g.showcase.toggle(true); };
    $('m-load').onclick = () => $('file-input').click();
    $('loading-pick').onclick = () => $('file-input').click();
    $('file-input').onchange = async (e) => {
      const f = e.target.files[0];
      if (f) g.loadCourseText(await f.text(), f.name);
      e.target.value = '';
    };
    $('m-download').onclick = () => this.download();
    $('m-copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(prettyJSON(g.course.raw));
        $('m-copy').textContent = 'Copied ✓';
      } catch {
        $('m-copy').textContent = 'Copy blocked — use the editor';
      }
      setTimeout(() => ($('m-copy').textContent = 'Copy course JSON'), 2000);
    };
    for (const c of COURSES) {
      const card = document.createElement('button');
      card.type = 'button';
      card.dataset.file = c.file;
      const img = new Image(480, 270);
      img.loading = 'lazy';
      img.alt = '';
      img.src = c.file.replace(/courses\/(.*)\.json$/, 'courses/thumbs/$1.jpeg');
      const name = document.createElement('b'), about = document.createElement('small');
      name.textContent = c.name;
      about.textContent = `${c.place} · ${c.holes} holes · par ${c.par}`;
      card.append(img, name, about);
      if (c.real) {
        const tag = document.createElement('span');
        tag.textContent = 'Real';
        card.append(tag);
      }
      card.onclick = () => g.loadBundled(c.file);
      $('m-courses').append(card);
    }
    $('m-reset').onclick = () => g.loadDefault(true);
    $('m-editor').onclick = () => g.editor.show();
    $('m-library').onclick = () => g.openLibrary();
    $('m-edit-hole').onclick = () => this.openEditor('hole');
    $('m-edit-course').onclick = () => this.openEditor('course');
    $('ed-cancel').onclick = () => ($('editor').style.display = 'none');
    $('ed-apply').onclick = () => this.applyEditor();
    $('editor-text').addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Tab') {
        e.preventDefault();
        const t = e.target, s = t.selectionStart;
        t.setRangeText('  ', s, t.selectionEnd, 'end');
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') this.applyEditor();
    });
    // drag & drop course files
    let depth = 0;
    window.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; $('drop-hint').style.display = 'flex'; });
    window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('drop-hint').style.display = 'none'; } });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0;
      $('drop-hint').style.display = 'none';
      const f = e.dataTransfer.files[0];
      if (!f) return;
      if (g.editor.open) g.editor.openFile(f);
      else g.loadCourseText(await f.text(), f.name);
    });
  }

  // ---------------------------------------------------------------- modals
  openModal(id) { $(id).classList.add('open'); this.game.modalOpen = true; }
  closeModal(id) {
    $(id).classList.remove('open');
    this.game.modalOpen = document.querySelectorAll('.modal.open').length > 0;
  }
  anyModal() { return document.querySelectorAll('.modal.open').length > 0; }
  closeAll() { for (const m of document.querySelectorAll('.modal.open')) this.closeModal(m.id); }

  loading(msg, err) {
    $('loading').classList.toggle('hidden', !msg && !err);
    $('loading-msg').textContent = msg || '';
    $('loading-err').style.display = err ? 'block' : 'none';
    $('loading-err').textContent = err || '';
    $('loading-actions').style.display = err ? 'block' : 'none';
  }

  // ---------------------------------------------------------------- course & hole
  setCourse(course) {
    $('hi-course').textContent = course.name;
    $('credit').textContent = course.attribution;
    document.title = course.name + ' — Fairway 3D Golf';
  }

  setHole(hole) {
    const g = this.game;
    $('hi-num').textContent = `Hole ${hole.number}`;
    $('hi-name').textContent = hole.name || `Hole ${hole.number}`;
    $('hi-par').textContent = hole.par;
    $('hi-yds').textContent = Math.round(hole.yardage / YD);
    $('bn-num').textContent = `Hole ${hole.number}`;
    $('bn-name').textContent = hole.name || `Hole ${hole.number}`;
    $('bn-par').textContent = hole.par;
    $('bn-yds').textContent = Math.round(hole.yardage / YD);
    $('bn-hcp').textContent = hole.spec.handicap || '—';
    $('bn-wind').textContent = `${Math.round(hole.wind.mph)} mph`;
    $('bn-desc').textContent = hole.description || '';
    $('wind-mph').textContent = Math.round(hole.wind.mph);
    this.buildMinimap(hole);
    void g;
  }

  banner(show) { $('banner').style.display = show ? 'block' : 'none'; }

  // ---------------------------------------------------------------- HUD
  update(s) {
    $('hi-stroke').textContent = s.stroke;
    $('hi-score').textContent = fmtToPar(s.toPar);
    $('club-name').textContent = s.club.name;
    $('club-dist').textContent = s.club.putter ? 'Roll to the hole' : `Carry ${s.carry} · Total ${s.total} yds`;
    $('lie').textContent = s.lie;
    $('to-pin').textContent = s.toPin;
    $('plays-like').textContent = s.playsLike;
    $('shape').style.display = s.club.putter ? 'none' : 'flex';
    $('putt-range').style.display = s.club.putter ? 'flex' : 'none';
    $('pr-val').textContent = s.puttRange;
    const dot = $('shape-dot');
    dot.style.left = 50 + s.shape.draw * 34 + '%';
    dot.style.top = 50 - s.shape.height * 34 + '%';
    $('shape-draw').textContent = s.shape.draw < 0 ? (s.shape.draw <= -0.75 ? 'Big draw' : 'Draw') : s.shape.draw > 0 ? (s.shape.draw >= 0.75 ? 'Big fade' : 'Fade') : 'Straight';
    $('shape-height').textContent = s.shape.height > 0 ? 'High' : s.shape.height < 0 ? 'Low' : 'Normal';
    $('wind-arrow').style.transform = `rotate(${s.windScreenDeg}deg)`;
  }

  meter(st) {
    $('m-marker').style.left = meterX(st.pos) + '%';
    $('m-fill').style.width = meterX(Math.max(0, st.stage === 'power' ? st.pos : st.power ?? 0)) + '%';
    const pm = $('m-pmark');
    if (st.stage === 'accuracy' || st.stage === 'done') {
      pm.style.display = 'block';
      pm.style.left = meterX(st.power) + '%';
    } else pm.style.display = 'none';
    const sw = $('m-sweet');
    const w = st.sweet;
    sw.style.left = meterX(-w) + '%';
    sw.style.width = meterX(w) - meterX(-w) + '%';
    $('meter-hint').innerHTML = st.hint;
    $('meter-wrap').style.opacity = st.visible ? 1 : 0.35;
  }

  meterMarks(labels) {
    const key = labels.join('|');
    if (key === this.marksKey) return;
    this.marksKey = key;
    labels.forEach((t, i) => (this.markEls[i].textContent = t));
  }

  pinMarker(p, text) {
    const el = $('pin-marker');
    if (!p) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    el.style.left = p[0] + 'px';
    el.style.top = p[1] - 6 + 'px';
    el.textContent = text;
  }

  targetMarker(p, text) {
    const el = $('target-marker');
    if (!p) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    el.style.left = p[0] + 'px';
    el.style.top = p[1] + 'px';
    el.firstChild.textContent = text;
  }

  toast(title, { kind = '', ms = 2600, sub = '' } = {}) {
    const d = document.createElement('div');
    d.className = 'panel t ' + kind;
    d.textContent = title;
    if (sub) d.appendChild(document.createElement('small')).textContent = sub;
    this.toastBox.appendChild(d);
    while (this.toastBox.children.length > 3) this.toastBox.firstChild.remove();
    setTimeout(() => { d.style.transition = 'opacity .4s'; d.style.opacity = 0; setTimeout(() => d.remove(), 450); }, ms);
  }
  clearToasts() { this.toastBox.innerHTML = ''; }

  // ---------------------------------------------------------------- minimap
  buildMinimap(hole) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = this.mm.clientWidth || 170, ch = this.mm.clientHeight || 300;
    this.mm.width = cw * dpr;
    this.mm.height = ch * dpr;
    const W = this.mm.width, H = this.mm.height;
    const th = Math.atan2(hole.pin.x - hole.tee.x, hole.pin.y - hole.tee.y);
    const c = Math.cos(th), s = Math.sin(th);
    // rotate plan so tee→pin points up: u = x c − y s, v = x s + y c
    const rot = (x, y) => [x * c - y * s, x * s + y * c];
    const fb = hole.featureBox;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, y] of [[fb[0], fb[1]], [fb[2], fb[1]], [fb[0], fb[3]], [fb[2], fb[3]], [hole.tee.x, hole.tee.y], [hole.pin.x, hole.pin.y]]) {
      const [u, v] = rot(x, y);
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const pad = 22;
    u0 -= pad; u1 += pad; v0 -= pad; v1 += pad;
    const scale = Math.min(W / (u1 - u0), H / (v1 - v0));
    const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
    const toMap = (x, y) => {
      const [u, v] = rot(x, y);
      return [W / 2 + (u - uc) * scale, H / 2 - (v - vc) * scale];
    };
    const fromMap = (px, py) => {
      const u = (px - W / 2) / scale + uc, v = -(py - H / 2) / scale + vc;
      return [u * c + v * s, -u * s + v * c];
    };
    const img = this.mmCtx.createImageData(W, H);
    const d = img.data;
    for (let py = 0; py < H; py++)
      for (let px = 0; px < W; px++) {
        const [x, y] = fromMap(px + 0.5, py + 0.5);
        let col;
        const surf = hole.surface(x, y);
        switch (surf) {
          case SURF.WATER: col = [52, 104, 150]; break;
          case SURF.SAND: col = [226, 206, 152]; break;
          case SURF.GREEN: col = [110, 200, 92]; break;
          case SURF.FRINGE: col = [92, 172, 76]; break;
          case SURF.TEE: col = [96, 170, 80]; break;
          case SURF.FAIRWAY: col = [84, 158, 66]; break;
          case SURF.FIRST_CUT: col = [62, 124, 52]; break;
          case SURF.OB: col = [36, 66, 34]; break;
          default: col = [50, 100, 44];
        }
        if (surf !== SURF.WATER && hole.inWaterMask(x, y)) col = [70, 110, 60];
        const k = (py * W + px) * 4;
        d[k] = col[0]; d[k + 1] = col[1]; d[k + 2] = col[2]; d[k + 3] = 255;
      }
    const base = document.createElement('canvas');
    base.width = W; base.height = H;
    const bc = base.getContext('2d');
    bc.putImageData(img, 0, 0);
    bc.fillStyle = 'rgba(20,48,22,0.85)';
    for (const t of hole.trees) {
      const [mx, my] = toMap(t.x, t.y);
      if (mx < -5 || my < -5 || mx > W + 5 || my > H + 5) continue;
      bc.beginPath();
      bc.arc(mx, my, Math.max(1.5, t.rx * scale * 0.9), 0, Math.PI * 2);
      bc.fill();
    }
    bc.fillStyle = '#fff';
    for (const st of hole.stakes) {
      const [mx, my] = toMap(st.x, st.y);
      bc.fillRect(mx - 1, my - 1, 2 * dpr, 2 * dpr);
    }
    this.mmBase = base;
    this.mmMap = toMap;
    this.mmScale = scale;
    this.mmDpr = dpr;
  }

  drawMinimap(s) {
    if (!this.mmBase) return;
    const ctx = this.mmCtx, W = this.mm.width, H = this.mm.height, toMap = this.mmMap, dpr = this.mmDpr;
    ctx.drawImage(this.mmBase, 0, 0);
    const hole = s.hole;
    // flight path
    if (s.path && s.path.length > 1) {
      ctx.strokeStyle = 'rgba(255,140,90,0.95)';
      ctx.lineWidth = 1.6 * dpr;
      ctx.beginPath();
      s.path.forEach((p, i) => { const [x, y] = toMap(p[0], p[1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke();
    }
    // aim line & target
    if (s.target && s.ball) {
      const [bx, by] = toMap(s.ball.x, s.ball.y), [tx, ty] = toMap(s.target.x, s.target.y);
      ctx.strokeStyle = 'rgba(242,193,78,0.95)';
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.lineWidth = 1.4 * dpr;
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(tx, ty, Math.max(4 * dpr, 6 * this.mmScale), 0, Math.PI * 2); ctx.stroke();
    }
    // pin
    const [px, py] = toMap(hole.pin.x, hole.pin.y);
    ctx.fillStyle = '#fff';
    ctx.fillRect(px - 0.75 * dpr, py - 11 * dpr, 1.5 * dpr, 11 * dpr);
    ctx.fillStyle = '#e0352b';
    ctx.beginPath(); ctx.moveTo(px, py - 11 * dpr); ctx.lineTo(px + 7 * dpr, py - 8 * dpr); ctx.lineTo(px, py - 5 * dpr); ctx.fill();
    // ball
    if (s.ball) {
      const [bx, by] = toMap(s.ball.x, s.ball.y);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 1 * dpr;
      ctx.beginPath(); ctx.arc(bx, by, 3.2 * dpr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    void W; void H;
  }

  // ---------------------------------------------------------------- scorecard
  showCard(holeDone, final = false) {
    const g = this.game, course = g.course;
    if (!course) return;
    const n = course.holes.length;
    const head = ['Hole', ...course.holes.map((h) => h.number), 'Tot'];
    const par = ['Par', ...course.holes.map((h) => h.par), course.holes.reduce((a, h) => a + h.par, 0)];
    const yds = ['Yards', ...g.yardages.map((y) => (y ? Math.round(y / YD) : '—')), ''];
    let tot = 0, totPar = 0, putts = 0;
    const sc = ['Score'], pt = ['Putts'];
    for (let i = 0; i < n; i++) {
      const r = g.scores[i];
      if (r && r.done) {
        tot += r.strokes; totPar += course.holes[i].par; putts += r.putts;
        const d = r.strokes - course.holes[i].par;
        const cls = d <= -2 ? 'eagle' : d === -1 ? 'birdie' : d === 1 ? 'bogey' : d >= 2 ? 'double' : '';
        sc.push(`<span class="sc ${cls}">${r.strokes}${r.pickedUp ? '*' : ''}</span>`);
        pt.push(r.putts);
      } else { sc.push(''); pt.push(''); }
    }
    sc.push(tot || ''); pt.push(putts || '');
    const row = (cells, th) => '<tr>' + cells.map((c) => (th ? `<th>${c}</th>` : `<td>${c}</td>`)).join('') + '</tr>';
    $('card-table').innerHTML = `<table class="card">${row(head, true)}${row(yds)}${row(par)}${row(sc)}${row(pt)}</table>`;
    const done = g.scores.filter((r) => r && r.done).length;
    $('card-title').textContent = final ? 'Round complete' : holeDone ? (g.unscored ? 'Practice — not scored' : scoreName(g.scores[g.holeIndex].strokes, g.hole.par)) : 'Scorecard';
    $('card-sub').textContent = `${course.name} · ${done ? `${fmtToPar(tot - totPar)} through ${done}` : 'No holes completed yet'}`;
    const actions = $('card-actions');
    actions.innerHTML = '';
    const add = (label, fn, primary) => {
      const b = document.createElement('button');
      b.textContent = label;
      if (primary) b.className = 'primary';
      b.onclick = fn;
      actions.appendChild(b);
      return b;
    };
    if (final) add('Play again', () => { this.closeModal('card'); g.newRound(); }, true);
    else if (holeDone) {
      const b = add(g.holeIndex + 1 < n ? `Next hole ▸` : 'Finish round', () => { this.closeModal('card'); g.nextHole(); }, true);
      setTimeout(() => b.focus(), 50);
    } else add('Close', () => this.closeModal('card'), true);
    this.openModal('card');
  }

  // ---------------------------------------------------------------- course menu / editor
  openMenu() {
    const g = this.game, course = g.course;
    if (!course) return;
    $('menu-title').textContent = course.name;
    $('menu-sub').textContent = [course.location, course.description].filter(Boolean).join(' — ');
    $('menu-credit').textContent = course.attribution;
    const shown = g.libraryId ? null : new URLSearchParams(location.search).get('course') || COURSES[0].file;
    for (const card of $('m-courses').children) card.toggleAttribute('aria-current', card.dataset.file === shown);
    const list = $('hole-list');
    list.innerHTML = '';
    course.holes.forEach((h, i) => {
      const b = document.createElement('button');
      b.innerHTML = `<b></b><small>Par ${h.par}${g.yardages[i] ? ' · ' + Math.round(g.yardages[i] / YD) + ' yds' : ''}</small>`;
      b.firstChild.textContent = `${h.number}. ${h.name || 'Hole ' + h.number}`;
      if (i === g.holeIndex) b.style.borderColor = 'var(--accent)';
      b.onclick = () => { this.closeModal('menu'); g.startHole(i); };
      list.appendChild(b);
    });
    $('editor').style.display = 'none';
    // applying JSON saves it, which a draft being tried out must not do behind the editor's back
    for (const id of ['m-edit-hole', 'm-edit-course']) $(id).disabled = !!g.editorPlay;
    $('m-quality').value = g.qualityChoice;
    $('m-quality').options[0].textContent = `Auto (${g.autoLevel})`;
    this.openModal('menu');
  }

  openEditor(mode) {
    const g = this.game;
    this.editMode = mode;
    const raw = g.course.raw;
    const txt = mode === 'hole' ? prettyJSON(raw.holes[g.holeIndex]) : prettyJSON(raw);
    $('editor-title').textContent = mode === 'hole'
      ? `Hole ${g.hole.number} as JSON — positions are [x, y] in ${g.course.units} (x = right, y = toward the green). Ctrl/⌘+Enter applies.`
      : 'Whole course JSON. Ctrl/⌘+Enter applies.';
    $('editor-text').value = txt;
    $('editor-error').textContent = '';
    $('editor').style.display = 'block';
    $('editor-text').focus();
  }

  applyEditor() {
    const g = this.game;
    const txt = $('editor-text').value;
    try {
      let raw;
      if (this.editMode === 'hole') {
        const hole = JSON.parse(txt);
        raw = JSON.parse(JSON.stringify(g.course.raw));
        raw.holes[g.holeIndex] = hole;
      } else raw = JSON.parse(txt);
      g.applyRawCourse(raw, this.editMode === 'hole');
      $('editor-error').style.color = 'var(--good)';
      $('editor-error').textContent = 'Applied ✓' + (g.course.warnings.length ? '\n' + g.course.warnings.join('\n') : '');
    } catch (e) {
      $('editor-error').style.color = 'var(--bad)';
      $('editor-error').textContent = e.message;
    }
  }

  download() {
    const g = this.game;
    const blob = new Blob([prettyJSON(g.course.raw)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (g.course.name || 'course').toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
}

export { YD, FT };
