// renderer.js — WebGL2 renderer: procedural turf, sky, water, instanced trees, sun shadows, flag, ball, tracer.
// GL space is Y-up; course/plan space is z-up. toGL(x, y, z) = [x, z, -y].

import { m4, clamp, DEG } from './math.js';
import { BALL_R } from './physics.js';
import { parseSettings, withDefines } from './gfx/settings.js';
import { lighting, sunElevationRad } from './gfx/lighting.js';
import { packDistanceMask, packShadeMask } from './gfx/masks.js';
import { resolveSky } from './gfx/atmosphere.js';
import { Reflection, mirrorCamera } from './gfx/reflection.js';
import { shoreStones } from './gfx/shore.js';
import { seaFor, shoreHeight, buildDistant, seaQuad } from './gfx/distant.js';
import { DEFAULT_PALETTE, PALETTE_KEYS } from './biomes.js';
import { LAND_VS, LAND_FS, SEA_VS, SEA_FS } from './gfx/shaders/landscape.js';
import { MeshBuilder, icosphere } from './gfx/geometry.js';
import { Grass } from './gfx/grass.js';
import { meshSampler } from './gfx/grassField.js';
import { mowUniforms } from './gfx/mowing.js';
import { windGL } from './gfx/wind.js';
import { Post } from './gfx/post.js';
import { GpuTimer, countDraws } from './gfx/stats.js';
import { TERRAIN_VS, TERRAIN_FS, DEPTH_VS, DEPTH_FS } from './gfx/shaders/terrain.js';
import { SKY_VS, SKY_FS } from './gfx/shaders/sky.js';
import { Trees } from './gfx/trees.js';
import { WATER_VS, WATER_FS, SPRAY_VS, SPRAY_FS } from './gfx/shaders/water.js';
import { BASIC_VS, BASIC_FS, RIBBON_VS, RIBBON_FS } from './gfx/shaders/objects.js';
import { sphereMesh, cylinderMesh, flagMesh } from './gfx/geometry.js';

export const toGL = (x, y, z) => [x, z, -y];

// ---------------------------------------------------------------------------------------------- renderer
export class Renderer {
  constructor(canvas, settings = parseSettings(globalThis.location?.search)) {
    this.settings = settings;
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('This game needs WebGL2, which your browser does not provide.');
    this.gl = gl;
    this.canvas = canvas;
    this.baseDpr = Math.min(window.devicePixelRatio || 1, settings.maxDpr);
    this.dpr = this.baseDpr;
    this.shed = { scale: 1 }; // what adaptive quality currently gives up (see gfx/adaptive.js)
    this.programs = [];
    this.frameStats = countDraws(gl);
    this.timer = new GpuTimer(gl);
    this.progs = {
      terrain: this.program(TERRAIN_VS, TERRAIN_FS),
      depth: this.program(DEPTH_VS, DEPTH_FS),
      sky: this.program(SKY_VS, SKY_FS),
      water: this.program(WATER_VS, WATER_FS),
      spray: this.program(SPRAY_VS, SPRAY_FS),
      basic: this.program(BASIC_VS, BASIC_FS),
      ribbon: this.program(RIBBON_VS, RIBBON_FS),
      land: this.program(LAND_VS, LAND_FS),
      sea: this.program(SEA_VS, SEA_FS),
    };
    this.meshes = {
      sphere: this.upload(sphereMesh()),
      cylinder: this.upload(cylinderMesh()),
      flag: this.upload(flagMesh()),
    };
    this.trees = new Trees(this);
    this.grass = settings.grass ? new Grass(this) : null;
    this.skyVao = gl.createVertexArray();
    this.ribbon = { vao: gl.createVertexArray(), buf: gl.createBuffer(), count: 0 };
    gl.bindVertexArray(this.ribbon.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbon.buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);
    gl.bindVertexArray(null);
    this.initShadows();
    this.reflection = new Reflection(gl);
    this.post = settings.post ? new Post(this) : null;
    this.stones = [];
    this.uniformCache = new Map();
    this.view = m4.identity();
    this.proj = m4.identity();
    this.viewProj = m4.identity();
    this.time = 0;
  }

  // ---------------------------------------------------------------- GL helpers
  program(vs, fs) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src = withDefines(src, this.settings));
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s);
        console.error(src.split('\n').map((l, i) => i + 1 + ': ' + l).join('\n'));
        throw new Error('Shader compile error: ' + log);
      }
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    for (const s of gl.getAttachedShaders(p) || []) gl.deleteShader(s); // freed with the program
    this.programs.push(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program link error: ' + gl.getProgramInfoLog(p));
    p.u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      p.u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
    }
    return p;
  }

  upload(mb) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = (data, loc, size) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      return b;
    };
    const pos = buf(mb.pos, 0, 3), nrm = buf(mb.nrm, 1, 3), attr = buf(mb.attr, 2, 2);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    const big = mb.pos.length / 3 > 65535;
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, big ? new Uint32Array(mb.idx) : new Uint16Array(mb.idx), gl.STATIC_DRAW);
    const uv = mb.uv ? buf(mb.uv, 5, 2) : null;
    gl.bindVertexArray(null);
    return { vao, count: mb.idx.length, type: big ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, buffers: [pos, nrm, attr, ib, ...(uv ? [uv] : [])], uv };
  }

  initShadows() {
    const gl = this.gl;
    this.shadowSize = Math.min(this.settings.shadowSize, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, this.shadowSize, this.shadowSize);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.shadowTex = tex;
    this.shadowFbo = fbo;
    this.lightVP = m4.identity();
  }

  maskTexture(data, W, H, old) {
    const gl = this.gl;
    if (old) gl.deleteTexture(old);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  disposeHole() {
    const gl = this.gl;
    this.grass?.dispose();
    const T = this.terrain;
    if (T) {
      gl.deleteVertexArray(T.vao);
      for (const b of T.buffers) gl.deleteBuffer(b);
    }
    for (const w of this.waters || []) {
      gl.deleteVertexArray(w.vao);
      gl.deleteBuffer(w.buf);
    }
    this.trees.dispose();
    for (const m of this.stones) {
      gl.deleteVertexArray(m.vao);
      for (const b of m.buffers) gl.deleteBuffer(b);
    }
    this.stones = [];
    for (const m of [this.rocks, this.distant, this.sea]) {
      if (!m) continue;
      gl.deleteVertexArray(m.vao);
      for (const b of m.buffers) gl.deleteBuffer(b);
    }
    this.rocks = this.distant = this.sea = null;
  }

  // release every GPU object; the context itself stays usable for a new Renderer
  dispose() {
    const gl = this.gl;
    this.disposeHole();
    this.hole = null;
    this.grass?.destroy();
    this.trees.destroy();
    this.post?.free();
    this.timer.dispose();
    this.reflection.dispose();
    for (const m of Object.values(this.meshes)) {
      gl.deleteVertexArray(m.vao);
      for (const b of m.buffers) gl.deleteBuffer(b);
    }
    for (const t of [this.maskA, this.maskB, this.maskC, this.maskD, this.shadowTex]) if (t) gl.deleteTexture(t);
    gl.deleteFramebuffer(this.shadowFbo);
    gl.deleteVertexArray(this.skyVao);
    gl.deleteVertexArray(this.ribbon.vao);
    gl.deleteBuffer(this.ribbon.buf);
    for (const p of this.programs) gl.deleteProgram(p);
  }

  // a static mesh with position, normal and colour attributes (indices optional)
  staticMesh(pos, nrm, col, idx) {
    const gl = this.gl, vao = gl.createVertexArray(), buffers = [];
    gl.bindVertexArray(vao);
    [pos, nrm, col].forEach((data, loc) => {
      if (!data) return;
      const b = gl.createBuffer();
      buffers.push(b);
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
    });
    if (idx) {
      const b = gl.createBuffer();
      buffers.push(b);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    }
    gl.bindVertexArray(null);
    return { vao, buffers, count: idx ? idx.length : pos.length / 3 };
  }

  // boulders as one mesh; each is the sphere physics uses, roughened by a few percent
  buildRocks(hole, tone) {
    if (!hole.rocks.length) return null;
    const ico = icosphere(2), pos = [], nrm = [], col = [], idx = [];
    for (const k of hole.rocks) {
      const base = pos.length / 3, g = toGL(k.x, k.y, k.z), shade = 0.75 + 0.55 * k.tone;
      for (const u of ico.v) {
        const bump = 1 + 0.07 * Math.sin(u[0] * 5 + k.yaw * 3) * Math.sin(u[2] * 4 + k.yaw) + 0.05 * Math.sin(u[1] * 7 + k.yaw * 5);
        pos.push(g[0] + u[0] * k.r * bump, g[1] + u[1] * k.r * bump, g[2] + u[2] * k.r * bump);
        const n = [u[0] + 0.25 * Math.sin(u[1] * 6 + k.yaw), u[1], u[2] + 0.25 * Math.sin(u[0] * 6 + k.yaw)], l = Math.hypot(...n);
        nrm.push(n[0] / l, n[1] / l, n[2] / l);
        const under = 0.55 + 0.45 * clamp(u[1] + 0.6, 0, 1);
        col.push(tone[0] * shade * under, tone[1] * shade * under, tone[2] * shade * under);
      }
      for (const [a, b, c] of ico.f) idx.push(base + a, base + b, base + c);
    }
    return this.staticMesh(new Float32Array(pos), new Float32Array(nrm), new Float32Array(col), new Uint32Array(idx));
  }

  drawLand(mesh, far) {
    const gl = this.gl, pr = this.progs.land;
    gl.useProgram(pr);
    this.common(pr);
    gl.uniform1f(pr.u.uFar, far);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
  }

  // ---------------------------------------------------------------- per-hole setup
  setHole(hole, course) {
    const gl = this.gl;
    this.disposeHole();
    this.hole = hole;
    let sky = resolveSky(course.clean?.sky ?? (hole.spec.biomeSky ? null : course.sky), hole.spec.sky, this.settings.sky, course.U, hole.spec.biomeSky);
    if (this.settings.sunElevation !== undefined) sky = { ...sky, sunElevation: this.settings.sunElevation }; // showcase time of day
    if (this.settings.sunAzimuth !== undefined) sky = { ...sky, sunAzimuth: this.settings.sunAzimuth };
    this.sky = sky;
    const look = hole.spec.look, tones = { ...DEFAULT_PALETTE, ...look.palette };
    this.palette = new Float32Array(PALETTE_KEYS.flatMap((k) => tones[k]));
    this.tones = tones;
    this.ground = [look.bare, hole.spec.scenery.grass?.dryness ?? 1, look.cliffs, 0];
    const sea = this.settings.distant ? seaFor(hole) : null;
    const az = sky.sunAzimuth * DEG, el = sunElevationRad(sky);
    const sun = toGL(Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el));
    this.sunDir = sun;
    const warm = clamp((el / DEG - 8) / 30, 0, 1);
    const lit = lighting(sky);
    this.light = lit;
    this.sunColor = this.settings.light ? lit.sun : [3.0, 2.75 + 0.15 * warm, 2.3 + 0.35 * warm];
    this.exposure = this.settings.exposure * (this.settings.grade ? lit.exposure : 1);
    this.mow = mowUniforms(course, this.settings.mowing ? { spec: { mowing: { ...hole.spec.mowing, fairway: this.settings.mowing } } } : hole);
    this.clouds = sky.clouds;
    this.haze = sky.haze;
    this.fogBase = sky.fogColor ? Math.min(hole.tee.z, hole.pin.z) - 2 : 0;

    // ---- terrain mesh: dense tensor grid over the hole, geometrically growing outside
    const G = hole.grid;
    const area = (G.maxX - G.minX) * (G.maxY - G.minY);
    const step = Math.max(0.9, Math.sqrt(area / 190000));
    const axis = (min, max) => {
      const core = [];
      const n = Math.ceil((max - min) / step);
      for (let i = 0; i <= n; i++) core.push(min + (i * (max - min)) / n);
      const left = [], right = [];
      let d = step, v = min;
      while (min - v < 1600) { d *= 1.13; v -= d; left.unshift(v); }
      d = step; v = max;
      while (v - max < 1600) { d *= 1.13; v += d; right.push(v); }
      return [...left, ...core, ...right];
    };
    const xs = axis(G.minX, G.maxX), ys = axis(G.minY, G.maxY);
    const nx = xs.length, ny = ys.length;
    const hgt = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const h = hole.height(xs[i], ys[j]);
      hgt[j * nx + i] = sea ? shoreHeight(sea, xs[i], ys[j], h) : h;
    }
    const vtx = new Float32Array(nx * ny * 6);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const i0 = Math.max(0, i - 1), i1 = Math.min(nx - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(ny - 1, j + 1);
        const dx = (hgt[j * nx + i1] - hgt[j * nx + i0]) / (xs[i1] - xs[i0]);
        const dy = (hgt[j1 * nx + i] - hgt[j0 * nx + i]) / (ys[j1] - ys[j0]);
        const l = Math.hypot(dx, dy, 1);
        const n = [-dx / l, -dy / l, 1 / l];
        vtx[k * 6] = xs[i]; vtx[k * 6 + 1] = hgt[k]; vtx[k * 6 + 2] = -ys[j];
        vtx[k * 6 + 3] = n[0]; vtx[k * 6 + 4] = n[2]; vtx[k * 6 + 5] = -n[1];
      }
    const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
    let p = 0;
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        // GL winding: plan y → -z flips handedness, keep CCW from above
        idx[p++] = a; idx[p++] = b; idx[p++] = c;
        idx[p++] = b; idx[p++] = d; idx[p++] = c;
      }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vtx, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.terrain = { vao, count: idx.length, buffers: [vb, ib], verts: nx * ny };
    this.grass?.setHole(hole, meshSampler(xs, ys, hgt));

    // ---- masks
    const pk = hole.packTextures();
    this.maskA = this.maskTexture(pk.A, pk.W, pk.H, this.maskA);
    this.maskB = this.maskTexture(pk.B, pk.W, pk.H, this.maskB);
    this.maskC = this.maskTexture(packDistanceMask(hole), pk.W, pk.H, this.maskC);
    this.maskD = this.maskTexture(packShadeMask(hole), pk.W, pk.H, this.maskD);
    this.maskRect = [G.minX, G.minY, pk.W * G.res, pk.H * G.res];
    const tb = hole.line[1], ta = hole.line[0];
    const pinFrom = hole.line[hole.line.length - 2];
    const sd = [hole.pin.x - pinFrom[0], hole.pin.y - pinFrom[1]];
    const sl = Math.hypot(sd[0], sd[1]) || 1;
    this.stripe = [sd[0] / sl, sd[1] / sl];
    void ta; void tb;
    const c = Math.cos(this.mow.angle), s = Math.sin(this.mow.angle), [ux, uy] = this.stripe;
    this.mowDir = [ux * c + uy * s, uy * c - ux * s]; // clockwise from the line of play

    // ---- water planes
    this.waters = [];
    for (const wb of hole.waterBodies) {
      if (sea?.full && Math.abs(wb.level - sea.level) < 0.1) continue; // the ocean draws this one
      const b = wb.bbox, pad = 8;
      const y = wb.level;
      const quad = new Float32Array([
        ...toGL(b[0] - pad, b[1] - pad, y), ...toGL(b[2] + pad, b[1] - pad, y), ...toGL(b[2] + pad, b[3] + pad, y),
        ...toGL(b[0] - pad, b[1] - pad, y), ...toGL(b[2] + pad, b[3] + pad, y), ...toGL(b[0] - pad, b[3] + pad, y),
      ]);
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      this.waters.push({ vao, buf, level: y, bbox: [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad] });
    }

    this.trees.setHole(hole, tones.foliage);
    if (this.settings.shore) this.buildStones(hole);
    this.rocks = this.buildRocks(hole, tones.rock);
    const far = this.settings.distant ? buildDistant(hole, sea) : null;
    if (far?.idx.length) this.distant = this.staticMesh(far.pos, far.nrm, far.col, far.idx);
    if (sea) {
      this.sea = this.staticMesh(seaQuad(sea));
      this.sea.shore = [sea.dir[0], sea.dir[1], sea.offset];
    }

    this.renderShadowMap();
  }

  renderShadowMap() {
    const gl = this.gl, hole = this.hole, G = hole.grid;
    const ext = 150;
    const center = toGL((G.minX + G.maxX) / 2, (G.minY + G.maxY) / 2, 0);
    const sun = this.sunDir;
    const eye = [center[0] + sun[0] * 2000, center[1] + sun[1] * 2000, center[2] + sun[2] * 2000];
    const view = m4.lookAt(eye, center, [0, 1, 0]);
    let mins = [Infinity, Infinity, Infinity], maxs = [-Infinity, -Infinity, -Infinity];
    for (const x of [G.minX - ext, G.maxX + ext])
      for (const y of [G.minY - ext, G.maxY + ext])
        for (const z of [-15, 60]) {
          const p = m4.transformPoint(view, toGL(x, y, z));
          for (let k = 0; k < 3; k++) { mins[k] = Math.min(mins[k], p[k]); maxs[k] = Math.max(maxs[k], p[k]); }
        }
    const proj = m4.ortho(mins[0], maxs[0], mins[1], maxs[1], -maxs[2] - 10, -mins[2] + 10);
    this.lightVP = m4.mul(proj, view);
    this.shadowTexel = 1 / this.shadowSize;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.viewport(0, 0, this.shadowSize, this.shadowSize);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 4);
    gl.disable(gl.CULL_FACE);
    let pr = this.progs.depth;
    gl.useProgram(pr);
    gl.uniformMatrix4fv(pr.u.uLightVP, false, this.lightVP);
    gl.bindVertexArray(this.terrain.vao);
    gl.drawElements(gl.TRIANGLES, this.terrain.count, gl.UNSIGNED_INT, 0);
    this.trees.drawShadows(this.lightVP);
    if (this.rocks) {
      gl.useProgram(this.progs.depth);
      gl.bindVertexArray(this.rocks.vao);
      gl.drawElements(gl.TRIANGLES, this.rocks.count, gl.UNSIGNED_INT, 0);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // ---------------------------------------------------------------- frame
  resize() {
    const c = this.canvas;
    const w = Math.max(1, Math.floor(c.clientWidth * this.dpr)), h = Math.max(1, Math.floor(c.clientHeight * this.dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return [w, h];
  }

  setCamera(eyePlan, targetPlan, fovDeg) {
    this.dpr = this.baseDpr * this.shed.scale;
    const [w, h] = this.resize();
    this.fov = fovDeg * DEG;
    this.aspect = w / h;
    this.eye = toGL(...eyePlan);
    const tgt = toGL(...targetPlan);
    this.view = m4.lookAt(this.eye, tgt, [0, 1, 0]);
    const dist = Math.hypot(tgt[0] - this.eye[0], tgt[1] - this.eye[1], tgt[2] - this.eye[2]);
    this.proj = m4.perspective(this.fov, this.aspect, dist < 8 ? 0.05 : 0.2, 6000);
    this.viewProj = m4.mul(this.proj, this.view);
    this.pxPerRad = h / 2 / Math.tan(this.fov / 2);
  }

  // screen-space projection of a plan point → [x, y] in CSS px, or null when behind the camera
  project(x, y, z) {
    const p = m4.transformPoint(this.viewProj, toGL(x, y, z));
    if (p[3] <= 0) return null;
    return [((p[0] + 1) / 2) * this.canvas.clientWidth, ((1 - p[1]) / 2) * this.canvas.clientHeight, p[2]];
  }

  // world size that covers `px` screen pixels at a plan point
  pixelSize(x, y, z, px) {
    const g = toGL(x, y, z);
    const d = Math.hypot(g[0] - this.eye[0], g[1] - this.eye[1], g[2] - this.eye[2]);
    return (px * this.dpr * d) / this.pxPerRad;
  }

  common(pr) {
    const gl = this.gl;
    gl.uniform3fv(pr.u.uSunDir, this.sunDir);
    gl.uniform3fv(pr.u.uSunColor, this.sunColor);
    gl.uniform3fv(pr.u.uCamPos, this.eye);
    gl.uniform1f(pr.u.uHaze, this.haze);
    gl.uniform1f(pr.u.uTime, this.time);
    if (pr.u.uAmbSky) gl.uniform3fv(pr.u.uAmbSky, this.light.ambSky);
    if (pr.u.uAmbGround) gl.uniform3fv(pr.u.uAmbGround, this.light.ambGround);
    if (pr.u.uExposure) gl.uniform1f(pr.u.uExposure, this.exposure);
    if (pr.u.uWarmth) gl.uniform1f(pr.u.uWarmth, this.light.warmth);
    if (pr.u.uZenith) gl.uniform3fv(pr.u.uZenith, this.sky.zenith);
    if (pr.u.uHorizon) gl.uniform3fv(pr.u.uHorizon, this.sky.horizon);
    if (pr.u.uHorizonWarm) gl.uniform3fv(pr.u.uHorizonWarm, this.sky.horizonWarm);
    if (pr.u.uOvercast) gl.uniform1f(pr.u.uOvercast, this.sky.overcast);
    if (pr.u.uFog) gl.uniform4f(pr.u.uFog, this.sky.fogDensity, this.sky.fogHeight, this.sky.fogStart, this.fogBase);
    if (pr.u.uFogColor) gl.uniform4f(pr.u.uFogColor, ...(this.sky.fogColor || [0, 0, 0]), this.sky.fogColor ? 1 : 0);
    if (pr.u.uCloud) gl.uniform2f(pr.u.uCloud, this.sky.clouds, this.sky.cloudShadow);
    if (pr.u.uCloudOff) gl.uniform2fv(pr.u.uCloudOff, this.cloudOffset);
    if (pr.u.uPal) gl.uniform3fv(pr.u.uPal, this.palette);
    if (pr.u.uGround) gl.uniform4fv(pr.u.uGround, this.ground);
    if (pr.u.uShadowStrength) gl.uniform1f(pr.u.uShadowStrength, this.sky.shadowStrength);
    if (pr.u.uViewProj) gl.uniformMatrix4fv(pr.u.uViewProj, false, this.viewProj);
    if (pr.u.uLightVP) gl.uniformMatrix4fv(pr.u.uLightVP, false, this.lightVP);
    if (pr.u.uShadow) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
      gl.uniform1i(pr.u.uShadow, 2);
      gl.uniform1f(pr.u.uShadowTexel, this.shadowTexel);
    }
    if (pr.u.uMaskA) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.maskA);
      gl.uniform1i(pr.u.uMaskA, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.maskB);
      gl.uniform1i(pr.u.uMaskB, 1);
      gl.uniform4fv(pr.u.uMaskRect, this.maskRect);
      if (pr.u.uMaskC) {
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.maskC);
        gl.uniform1i(pr.u.uMaskC, 3);
      }
      if (pr.u.uMaskD) {
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, this.maskD);
        gl.uniform1i(pr.u.uMaskD, 4);
      }
    }
  }

  drawBasic(mesh, model, color, { emissive = 0, alpha = 1, wave = 0, dimples = 0 } = {}) {
    const gl = this.gl, pr = this.progs.basic;
    gl.uniformMatrix4fv(pr.u.uModel, false, model);
    gl.uniform3fv(pr.u.uColor, color);
    gl.uniform1f(pr.u.uEmissive, emissive);
    gl.uniform1f(pr.u.uAlpha, alpha);
    gl.uniform1f(pr.u.uWave, wave);
    gl.uniform1f(pr.u.uDimples, dimples);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, mesh.type, 0);
  }

  drawSky(viewProj) {
    const gl = this.gl, pr = this.progs.sky;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(pr);
    this.common(pr);
    gl.uniformMatrix4fv(pr.u.uInvViewProj, false, m4.invert(viewProj));
    gl.uniform1f(pr.u.uClouds, this.clouds);
    gl.uniform3fv(pr.u.uCloudLit, this.sky.cloudLit);
    gl.uniform3fv(pr.u.uCloudDark, this.sky.cloudDark);
    gl.uniform2fv(pr.u.uFogSky, this.sky.fogSky);
    gl.bindVertexArray(this.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
  }

  // overlay: { grid, ballShadow, target } or nothing for the reflection
  drawTerrain(overlay = {}) {
    const gl = this.gl, hole = this.hole, pr = this.progs.terrain;
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.useProgram(pr);
    this.common(pr);
    gl.uniform2f(pr.u.uPin, hole.pin.x, hole.pin.y);
    gl.uniform2fv(pr.u.uStripe, this.stripe);
    if (pr.u.uMow) gl.uniform4fv(pr.u.uMow, this.mow.mow);
    if (pr.u.uMowDir) gl.uniform2fv(pr.u.uMowDir, this.mowDir);
    gl.uniform1f(pr.u.uGrid, overlay.grid || 0);
    gl.uniform4fv(pr.u.uBallShadow, overlay.ballShadow || [0, 0, 0, 0]);
    gl.uniform4fv(pr.u.uTarget, overlay.target || [0, 0, 0, 0]);
    gl.bindVertexArray(this.terrain.vao);
    gl.drawElements(gl.TRIANGLES, this.terrain.count, gl.UNSIGNED_INT, 0);
  }

  // the level to mirror about: that of the nearest water body on screen, or null
  visibleWater() {
    let best = null, bestD = 450;
    const m = this.viewProj;
    for (const w of this.waters) {
      const [x0, y0, x1, y1] = w.bbox;
      if (this.eye[1] < w.level + 0.15) continue;
      const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => {
        const g = toGL(x, y, w.level);
        return [0, 1, 3].map((r) => m[r] * g[0] + m[4 + r] * g[1] + m[8 + r] * g[2] + m[12 + r]);
      });
      // off screen when all four corners are beyond the same clip plane
      if ([(c) => c[0] > c[2], (c) => c[0] < -c[2], (c) => c[1] > c[2], (c) => c[1] < -c[2]].some((out) => corners.every(out))) continue;
      const ex = this.eye[0], ey = -this.eye[2];
      const d = Math.hypot(Math.max(x0 - ex, 0, ex - x1), Math.max(y0 - ey, 0, ey - y1));
      if (d < bestD) { bestD = d; best = w.level; }
    }
    return best;
  }

  // sky, terrain and trees from the mirrored camera, at reduced size
  renderReflection(level, wind) {
    const gl = this.gl, R = this.reflection, scale = clamp(this.settings.reflectScale, 0.2, 1);
    if (!R.resize(Math.max(1, Math.round(this.canvas.width * scale)), Math.max(1, Math.round(this.canvas.height * scale)))) return false;
    const cam = mirrorCamera(this.view, this.proj, this.eye, level);
    const eye = this.eye, viewProj = this.viewProj;
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.fbo);
    gl.viewport(0, 0, R.w, R.h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.eye = cam.eye;
    this.viewProj = cam.plain;
    this.drawSky(cam.plain);
    this.viewProj = cam.clipped;
    gl.frontFace(gl.CW); // mirroring flips the winding
    this.drawTerrain();
    gl.disable(gl.CULL_FACE);
    this.trees.drawReflection(wind);
    gl.frontFace(gl.CCW);
    this.eye = eye;
    this.viewProj = viewProj;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }

  buildStones(hole) {
    const ico = icosphere(1), tones = [new MeshBuilder(), new MeshBuilder()];
    for (const s of shoreStones(hole)) {
      const mb = tones[s.tone], base = mb.pos.length / 3, c = Math.cos(s.yaw), sn = Math.sin(s.yaw), g = toGL(s.x, s.y, s.z);
      for (const u of ico.v) {
        const bump = 1 + 0.22 * Math.sin(u[0] * 4 + s.yaw * 3) * Math.sin(u[2] * 5 + s.yaw);
        const x = u[0] * s.r * 1.25 * bump, y = u[1] * s.r * 0.55 * bump, z = u[2] * s.r * 0.9 * bump;
        const n = [u[0] / 1.25, u[1] / 0.55, u[2] / 0.9], l = Math.hypot(...n);
        mb.vert([g[0] + c * x + sn * z, g[1] + y, g[2] - sn * x + c * z], [(c * n[0] + sn * n[2]) / l, n[1] / l, (-sn * n[0] + c * n[2]) / l]);
      }
      for (const [a, b, d] of ico.f) mb.tri(base + a, base + b, base + d);
    }
    this.stones = tones.map((mb) => ({ ...this.upload(mb), empty: !mb.idx.length }));
  }

  // state: { ball:{x,y,z}|null, ballVisible, ballShadow:{x,y,h}, tracer:[[x,y,z],...], target:{x,y,r}|null, grid:0..1, time }
  render(state) {
    const gl = this.gl, hole = this.hole;
    if (!hole) return;
    this.time = state.time;
    const w = hole.wind, [wx, wz] = windGL(w), drift = (1.5 + w.ms * 1.6) / (w.ms || 1) * this.time;
    this.cloudOffset = [wx * drift, wz * drift];

    this.frameStats.draws = this.frameStats.triangles = 0;
    this.timer.begin();
    gl.frontFace(gl.CCW);
    const mirrorLevel = this.settings.water && this.settings.reflections && this.shed.reflections !== false ? this.visibleWater() : null;
    const mirrored = mirrorLevel !== null && this.renderReflection(mirrorLevel, w);

    const offscreen = this.post && this.shed.post !== false ? this.post.begin(this.canvas.width, this.canvas.height) : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, offscreen);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.6, 0.7, 0.85, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.drawSky(this.viewProj);

    const bs = state.ballShadow;
    let ballShadow = [0, 0, 0, 0];
    if (bs && state.ballVisible) {
      const strength = clamp(1 - bs.h / 30, 0.15, 0.75);
      const r = Math.max(BALL_R * 1.4, this.pixelSize(bs.x, bs.y, bs.z, 3)) * (1 + bs.h * 0.02);
      ballShadow = [bs.x, bs.y, r, strength];
    }
    const tg = state.target;
    const target = tg ? [tg.x, tg.y, Math.max(tg.r || 2, this.pixelSize(tg.x, tg.y, tg.z, 14)), tg.alpha ?? 0.85] : null;
    this.drawTerrain({ grid: state.grid, ballShadow, target });

    gl.disable(gl.CULL_FACE);
    if (this.grass) {
      // grass lies down around a ball at rest and along the line of aim
      const b = state.ball;
      const low = b && state.ballVisible && !(bs && bs.h > 0.5);
      const aimTo = low && state.aimDir ? [b.x + state.aimDir[0] * 6, b.y + state.aimDir[1] * 6] : null;
      this.grass.prefetch(state.prefetch ? toGL(...state.prefetch) : null);
      this.grass.draw({ ball: low ? [b.x, b.y] : null, aimTo, ballShadow, putting: state.putting }, hole.wind);
    }

    // trees
    this.trees.draw(w);

    if (this.rocks) this.drawLand(this.rocks, 0);
    if (this.distant) this.drawLand(this.distant, 1);
    if (this.sea) {
      const sea = this.progs.sea;
      gl.useProgram(sea);
      this.common(sea);
      gl.uniform3fv(sea.u.uShore, this.sea.shore);
      gl.bindVertexArray(this.sea.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.sea.count);
    }

    // objects
    let pr = this.progs.basic;
    gl.useProgram(pr);
    this.common(pr);
    const pin = hole.pin;
    const pg = toGL(pin.x, pin.y, pin.z);
    const poleR = Math.max(0.0125, this.pixelSize(pin.x, pin.y, pin.z, 1.1));
    const poleH = 2.3;
    if (!state.hidePin) {
      this.drawBasic(this.meshes.cylinder, m4.trs(pg[0], pg[1] - 0.1, pg[2], 0, poleR, poleH, poleR), [0.85, 0.85, 0.82]);
      const fs = Math.max(1, this.pixelSize(pin.x, pin.y, pin.z, 26) / 0.5);
      const wx = w.x, wy = -w.y;
      const yaw = Math.atan2(-wy, wx || 1e-4);
      const flagModel = m4.mul(m4.trs(pg[0], pg[1] + poleH - 0.1 - 0.36 * fs, pg[2], w.ms > 0.3 ? yaw : 0.6), m4.trs(0, 0, 0, 0, 0.52 * fs, 0.36 * fs, 0.52 * fs));
      this.drawBasic(this.meshes.flag, flagModel, [0.75, 0.04, 0.03], { wave: clamp(w.ms / 4, 0.15, 1.6), emissive: 0.15 });
    }
    // shore stones
    this.stones.forEach((m, i) => { if (!m.empty) this.drawBasic(m, m4.identity(), i ? [0.16, 0.15, 0.13] : [0.095, 0.092, 0.085]); });
    // tee markers
    const tf = [Math.sin(hole.teeBearing), Math.cos(hole.teeBearing)];
    for (const side of [-1, 1]) {
      const mx = hole.tee.x + tf[1] * side * 4 + tf[0] * 1.5, my = hole.tee.y - tf[0] * side * 4 + tf[1] * 1.5;
      const mz = hole.height(mx, my);
      const g = toGL(mx, my, mz + 0.08);
      this.drawBasic(this.meshes.sphere, m4.trs(g[0], g[1], g[2], 0, 0.11, 0.11, 0.11), [0.55, 0.42, 0.04]);
    }
    // out-of-bounds stakes
    for (const s of hole.stakes) {
      const g = toGL(s.x, s.y, s.z);
      const r = Math.max(0.03, this.pixelSize(s.x, s.y, s.z, 0.9));
      this.drawBasic(this.meshes.cylinder, m4.trs(g[0], g[1] - 0.05, g[2], 0, r, 1.0, r), [0.85, 0.85, 0.85]);
    }
    // ball
    if (state.ball && state.ballVisible) {
      const b = state.ball;
      const r = Math.max(BALL_R, this.pixelSize(b.x, b.y, b.z, 2.6));
      const g = toGL(b.x, b.y, b.z);
      this.drawBasic(this.meshes.sphere, m4.trs(g[0], g[1] + (r - BALL_R), g[2], 0, r, r, r), [0.9, 0.9, 0.88], { emissive: r > BALL_R * 3 ? 0.35 : 0.05, dimples: 1 });
    }

    // water (blended)
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (this.waters.length) {
      pr = this.progs.water;
      gl.useProgram(pr);
      this.common(pr);
      const sp = state.splash;
      const age = sp ? this.time - sp.t : Infinity;
      if (age < 6) gl.uniform4f(pr.u.uSplash, sp.x, sp.y, age, 1);
      else gl.uniform4f(pr.u.uSplash, 0, 0, 0, 0);
      if (pr.u.uWind) gl.uniform2f(pr.u.uWind, wx, wz);
      if (pr.u.uViewport) gl.uniform2f(pr.u.uViewport, this.canvas.width, this.canvas.height);
      if (pr.u.uReflect) {
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, mirrored ? this.reflection.tex : null);
        gl.uniform1i(pr.u.uReflect, 5);
      }
      for (const wv of this.waters) {
        if (pr.u.uReflectOn) gl.uniform1f(pr.u.uReflectOn, mirrored && Math.abs(wv.level - mirrorLevel) < 0.1 ? 1 : 0);
        gl.bindVertexArray(wv.vao);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      // the next reflection pass renders into this texture, so it must not stay bound for sampling
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (age < 1.4 && this.settings.water) {
        pr = this.progs.spray;
        gl.useProgram(pr);
        gl.uniformMatrix4fv(pr.u.uViewProj, false, this.viewProj);
        gl.uniform3fv(pr.u.uCamPos, this.eye);
        gl.uniform3fv(pr.u.uOrigin, toGL(sp.x, sp.y, hole.waterLevelAt(sp.x, sp.y)));
        gl.uniform1f(pr.u.uAge, age);
        gl.uniform1f(pr.u.uPx, this.pxPerRad);
        gl.bindVertexArray(this.skyVao);
        gl.depthMask(false);
        gl.drawArrays(gl.POINTS, 0, 140);
        gl.depthMask(true);
      }
    }

    // tracer ribbon
    const tr = state.tracer;
    if (tr && tr.length > 1) {
      const data = new Float32Array(tr.length * 2 * 4);
      let n = 0;
      for (let i = 0; i < tr.length; i++) {
        const a = toGL(...tr[Math.max(0, i - 1)]), b = toGL(...tr[Math.min(tr.length - 1, i + 1)]);
        const p = toGL(...tr[i]);
        const t = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const v = [p[0] - this.eye[0], p[1] - this.eye[1], p[2] - this.eye[2]];
        let s = [t[1] * v[2] - t[2] * v[1], t[2] * v[0] - t[0] * v[2], t[0] * v[1] - t[1] * v[0]];
        const sl = Math.hypot(...s) || 1;
        const wdt = this.pixelSize(tr[i][0], tr[i][1], tr[i][2], 1.6);
        s = s.map((c) => (c / sl) * wdt);
        const alpha = Math.min(1, i / 6) * (0.35 + 0.6 * (i / tr.length));
        data.set([p[0] + s[0], p[1] + s[1], p[2] + s[2], alpha, p[0] - s[0], p[1] - s[1], p[2] - s[2], alpha], n);
        n += 8;
      }
      pr = this.progs.ribbon;
      gl.useProgram(pr);
      gl.uniformMatrix4fv(pr.u.uViewProj, false, this.viewProj);
      gl.uniform3f(pr.u.uColor, 1.0, 0.42, 0.22);
      gl.bindVertexArray(this.ribbon.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbon.buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.depthMask(false);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, tr.length * 2);
      gl.depthMask(true);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    if (offscreen) this.post.end();
    this.timer.end();
  }
}
