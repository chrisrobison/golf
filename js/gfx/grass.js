// GL side of the grass: chunk cache, frustum culling, distance density and drawing.
// Instance buffers are built once per chunk and reused until evicted or the hole changes.
import { mulberry32 } from '../math.js';
import { buildChunk, LAYERS, FLOATS } from './grassField.js';
import { GRASS_VS, GRASS_FS } from './shaders/grass.js';

// range: fade-in start/end, fade-out start/end (m); shape: clump radius, half width, min half width per metre
const DRAW = {
  near:  { range: [-2, -1, 9, 21],    shape: [0.07, 0.0032, 0.00042, 0.75], blades: 6,  segments: 2, keep: 110 },
  mid:   { range: [9, 21, 32, 62],    shape: [0.19, 0.009, 0.00055, 1],     blades: 5,  segments: 1, keep: 90 },
  flora: { range: [-2, -1, 55, 105],  shape: [0.22, 0.0055, 0.0005, 1],     blades: 22, segments: 2, keep: 240 },
};
const BUDGET_MS = 2.5;  // chunk building per frame while the camera moves smoothly
const CUT_MS = 40;      // building allowed on the first frame after a camera cut, nearest chunks first

// a clump: `blades` curved strips of `segments` quads ending in a point
function clumpMesh(blades, segments, seed) {
  const r = mulberry32(seed), v = [], idx = [];
  for (let b = 0; b < blades; b++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()), la = a + (r() - 0.5) * 1.6, lm = 0.15 + r() * 0.85;
    const x = Math.cos(a) * d, z = Math.sin(a) * d, lx = Math.cos(la) * lm, lz = Math.sin(la) * lm, hk = 0.55 + r() * 0.45;
    const base = v.length / 7;
    for (let s = 0; s < segments; s++) for (const side of [-1, 1]) v.push(x, z, s / segments, side, lx, lz, hk);
    v.push(x, z, 1, 0, lx, lz, hk);
    for (let s = 0; s < segments - 1; s++) {
      const k = base + s * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
    const k = base + (segments - 1) * 2;
    idx.push(k, k + 1, k + 2);
  }
  return { v: new Float32Array(v), idx: new Uint16Array(idx) };
}

function frustumPlanes(m) {
  const row = (i) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
  const w = row(3), out = [];
  for (let i = 0; i < 3; i++) {
    const r = row(i);
    out.push(w.map((c, k) => c + r[k]), w.map((c, k) => c - r[k]));
  }
  return out;
}
const boxVisible = (planes, x0, y0, z0, x1, y1, z1) =>
  planes.every((p) => p[0] * (p[0] > 0 ? x1 : x0) + p[1] * (p[1] > 0 ? y1 : y0) + p[2] * (p[2] > 0 ? z1 : z0) + p[3] >= 0);

export class Grass {
  constructor(renderer) {
    this.r = renderer;
    const gl = renderer.gl;
    this.prog = renderer.program(GRASS_VS, GRASS_FS);
    this.layers = {};
    let seed = 5;
    for (const name in DRAW) {
      const m = clumpMesh(DRAW[name].blades, DRAW[name].segments, seed++);
      const vb = gl.createBuffer(), ib = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, m.v, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.idx, gl.STATIC_DRAW);
      this.layers[name] = { vb, ib, indices: m.idx.length, chunks: new Map() };
    }
    this.hole = null;
    this.pinned = new Set();
    this.pending = 0; // chunks still waiting to be built
  }

  setHole(hole, height) {
    this.dispose();
    this.hole = hole;
    this.height = height;
    this.lastEye = null;
  }

  dispose() {
    this.pinned = new Set();
    this.ahead = null;
    for (const name in this.layers) {
      for (const c of this.layers[name].chunks.values()) this.free(c);
      this.layers[name].chunks.clear();
    }
  }

  destroy() {
    this.dispose();
    this.hole = null;
    for (const L of Object.values(this.layers)) {
      this.r.gl.deleteBuffer(L.vb);
      this.r.gl.deleteBuffer(L.ib);
    }
  }

  free(c) {
    if (!c.vao) return;
    this.r.gl.deleteVertexArray(c.vao);
    this.r.gl.deleteBuffer(c.buf);
  }

  build(name, cx, cy, born) {
    const gl = this.r.gl, L = this.layers[name];
    const c = buildChunk(this.hole, name, cx, cy, this.height, this.r.settings.grassDensity);
    const chunk = { cx, cy, count: c.count, minY: c.minY, maxY: c.maxY, born, vao: null, buf: null };
    if (c.count) {
      chunk.vao = gl.createVertexArray();
      gl.bindVertexArray(chunk.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, L.vb);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 16);
      chunk.buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, chunk.buf);
      gl.bufferData(gl.ARRAY_BUFFER, c.data, gl.STATIC_DRAW);
      for (const [loc, size, off] of [[3, 4, 0], [4, 4, 16], [5, 2, 32]]) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, FLOATS * 4, off);
        gl.vertexAttribDivisor(loc, 1);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, L.ib);
      gl.bindVertexArray(null);
    }
    L.chunks.set(cx + ',' + cy, chunk);
    return chunk;
  }

  // build, a little per frame, the chunks a coming camera position will need, and keep them
  prefetch(eye) {
    if (!eye) {
      if (this.ahead) { this.ahead = null; this.pinned.clear(); }
      return;
    }
    const key = eye.map((v) => Math.round(v)).join(',');
    if (this.ahead?.key !== key) {
      const list = [];
      for (const name in DRAW) {
        const size = LAYERS[name].chunk, reach = Math.min(DRAW[name].range[3], 70), ex = eye[0], ey = -eye[2];
        for (let cy = Math.floor((ey - reach) / size); cy <= Math.floor((ey + reach) / size); cy++)
          for (let cx = Math.floor((ex - reach) / size); cx <= Math.floor((ex + reach) / size); cx++) {
            const d = Math.hypot(Math.max(cx * size - ex, 0, ex - (cx + 1) * size), Math.max(cy * size - ey, 0, ey - (cy + 1) * size));
            if (d <= reach) list.push({ name, cx, cy, d });
          }
      }
      list.sort((a, b) => a.d - b.d);
      this.ahead = { key, list, next: 0 };
      this.pinned = new Set(list.map((c) => c.name + ':' + c.cx + ',' + c.cy));
    }
    const A = this.ahead, t0 = performance.now();
    while (A.next < A.list.length && performance.now() - t0 < BUDGET_MS) {
      const c = A.list[A.next++];
      if (!this.layers[c.name].chunks.has(c.cx + ',' + c.cy)) this.build(c.name, c.cx, c.cy, -1e3);
    }
  }

  // chunks within reach of the camera, building what is missing
  gather(eye, planes, time) {
    // a cut builds the nearest chunks at once; everything else is built a little per frame and fades in
    const cut = !this.lastEye || Math.hypot(eye[0] - this.lastEye[0], eye[1] - this.lastEye[1], eye[2] - this.lastEye[2]) > 6;
    this.lastEye = eye.slice();
    const ex = eye[0], ey = -eye[2];
    const visible = [], missing = [];
    for (const name in DRAW) {
      const size = LAYERS[name].chunk, far = DRAW[name].range[3], near = Math.max(0, DRAW[name].range[0]);
      const L = this.layers[name];
      for (let cy = Math.floor((ey - far) / size); cy <= Math.floor((ey + far) / size); cy++)
        for (let cx = Math.floor((ex - far) / size); cx <= Math.floor((ex + far) / size); cx++) {
          const dx = Math.max(cx * size - ex, 0, ex - (cx + 1) * size), dy = Math.max(cy * size - ey, 0, ey - (cy + 1) * size);
          const chunk = L.chunks.get(cx + ',' + cy);
          const y0 = chunk?.count ? chunk.minY : eye[1] - 30, y1 = chunk?.count ? chunk.maxY : eye[1] + 10;
          // unbuilt chunks estimate their height from the hole, so a high camera skips layers it cannot see
          const dz = chunk ? Math.max(y0 - eye[1], 0, eye[1] - y1) : Math.max(0, eye[1] - this.height((cx + 0.5) * size, (cy + 0.5) * size) - 4);
          const dist = Math.hypot(dx, dy, dz);
          if (dist > far) continue;
          if (near > 0 && Math.hypot(Math.max(ex - cx * size, (cx + 1) * size - ex), Math.max(ey - cy * size, (cy + 1) * size - ey), eye[1] - y0) < near) continue;
          const seen = boxVisible(planes, cx * size - 1, y0 - 1, -(cy + 1) * size - 1, (cx + 1) * size + 1, y1 + 1, -cy * size + 1);
          if (!chunk) missing.push({ name, cx, cy, dist, seen });
          else if (seen && chunk.count) visible.push({ name, chunk, dist });
        }
    }
    missing.sort((a, b) => (a.seen === b.seen ? a.dist - b.dist : a.seen ? -1 : 1));
    const t0 = performance.now();
    this.pending = missing.length;
    for (const m of missing) {
      const spent = performance.now() - t0;
      const now = cut && m.seen && spent < CUT_MS; // shown immediately, without a fade
      if (!now && spent > BUDGET_MS) break;
      const chunk = this.build(m.name, m.cx, m.cy, now ? -1e3 : time);
      this.pending--;
      if (m.seen && chunk.count) visible.push({ name: m.name, chunk, dist: m.dist });
    }
    // evict the farthest chunks beyond each layer's budget, never one about to be drawn or pre-built
    const shown = new Set(visible.map((v) => v.chunk));
    for (const name in DRAW) {
      const L = this.layers[name], size = LAYERS[name].chunk, keep = DRAW[name].keep;
      if (L.chunks.size <= keep) continue;
      const far = [...L.chunks].sort((a, b) => Math.hypot((b[1].cx + 0.5) * size - ex, (b[1].cy + 0.5) * size - ey) - Math.hypot((a[1].cx + 0.5) * size - ex, (a[1].cy + 0.5) * size - ey));
      for (const [k, c] of far.filter(([k, c]) => !shown.has(c) && !this.pinned.has(name + ':' + k)).slice(0, L.chunks.size - keep)) { this.free(c); L.chunks.delete(k); }
    }
    return visible;
  }

  // focus: { ball:[x,y]|null, aimTo:[x,y]|null, ballShadow:[x,y,r,strength] } in plan metres
  draw(focus, wind) {
    if (!this.hole) return;
    const r = this.r, gl = r.gl, pr = this.prog;
    const eye = r.eye;
    const visible = this.gather(eye, frustumPlanes(r.viewProj), r.time);
    gl.useProgram(pr);
    r.common(pr);
    gl.uniform2f(pr.u.uWind, wind.x, -wind.y);
    gl.uniform2fv(pr.u.uStripe, r.stripe);
    if (pr.u.uMow) gl.uniform4fv(pr.u.uMow, r.mow.mow);
    gl.uniform2fv(pr.u.uMowDir, r.mowDir);
    const b = focus.ball;
    if (b) {
      const dx = eye[0] - b[0], dz = eye[2] + b[1], d = Math.hypot(dx, dz) || 1;
      gl.uniform4f(pr.u.uBall, b[0], -b[1], dx / d, dz / d);
    } else gl.uniform4f(pr.u.uBall, 1e6, 1e6, 0, 0);
    const a = b && focus.aimTo;
    gl.uniform1f(pr.u.uAimCap, focus.putting ? 0.04 : 0.13);
    gl.uniform4f(pr.u.uAim, a ? a[0] : 0, a ? -a[1] : 0, b ? Math.min(2.5, Math.hypot(eye[0] - b[0], eye[2] + b[1])) : 0, a ? 1 : 0);
    gl.uniform2f(pr.u.uCup, this.hole.pin.x, -this.hole.pin.y);
    gl.uniform4fv(pr.u.uBallShadow, focus.ballShadow);
    for (const name in DRAW) {
      const D = DRAW[name], L = this.layers[name];
      gl.uniform4fv(pr.u.uRange, D.range);
      gl.uniform4fv(pr.u.uShape, D.shape);
      for (const v of visible) {
        if (v.name !== name) continue;
        // instances are sorted by rank: draw only the share that can be visible at this distance
        const t = Math.min(1, Math.max(0, (v.dist - D.range[2]) / (D.range[3] - D.range[2])));
        const share = Math.min(1, (1 - t * t * (3 - 2 * t)) * 1.2) * (r.shed.grass ?? 1);
        const n = Math.ceil(v.chunk.count * share);
        if (!n) continue;
        gl.uniform1f(pr.u.uBorn, v.chunk.born);
        gl.bindVertexArray(v.chunk.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, L.indices, gl.UNSIGNED_SHORT, 0, n);
      }
    }
    gl.bindVertexArray(null);
  }
}
