// GL side of the vegetation: instances partitioned into cells, culled and sorted into levels of detail.
// Instance lists are rewritten only when the set of visible cells or their levels changes.
import { hash2 } from '../math.js';
import { treeMesh } from './geometry.js';
import { buildTree, VARIANTS, LODS } from './treeMeshes.js';
import { TREE_VS, TREE_FS, TREE_DEPTH_VS, TREE_DEPTH_FS } from './shaders/trees.js';
import { windGL } from './wind.js';
import { treeModels } from './treeModels.js';

const CELL = 40;       // m
const FLOATS = 8;
// cross-fade bands are kept narrow: inside them the dithering can show as a faint stipple
const FADE = [[-2, -1, 90, 95], [90, 95, 242, 250], [242, 250, 1e8, 2e8]];
const ALWAYS = [-2, -1, 1e8, 2e8];
const LEGACY = ['oak', 'pine', 'poplar'];
const SHADOW_LOD = 1;

// leaf colour range, bark colour, flexibility (all linear)
export const LOOK = {
  oak:     { leaf: [[0.038, 0.072, 0.016], [0.07, 0.085, 0.02]], bark: [0.085, 0.062, 0.042], sway: 1 },
  pine:    { leaf: [[0.018, 0.042, 0.02], [0.03, 0.058, 0.026]], bark: [0.09, 0.055, 0.036], sway: 0.8 },
  poplar:  { leaf: [[0.048, 0.088, 0.02], [0.062, 0.1, 0.024]], bark: [0.1, 0.082, 0.058], sway: 1.2 },
  cypress: { leaf: [[0.020, 0.048, 0.022], [0.042, 0.066, 0.024]], bark: [0.11, 0.092, 0.074], sway: 0.6 },
  willow:  { leaf: [[0.075, 0.115, 0.030], [0.110, 0.135, 0.034]], bark: [0.075, 0.060, 0.042], sway: 1.6 },
  palm:    { leaf: [[0.045, 0.095, 0.022], [0.085, 0.110, 0.028]], bark: [0.15, 0.115, 0.074], sway: 1.3 },
  shrub:   { leaf: [[0.030, 0.066, 0.018], [0.058, 0.090, 0.024]], bark: [0.08, 0.060, 0.040], sway: 0.7 },
  cactus:  { leaf: [[0.05, 0.1, 0.04], [0.05, 0.1, 0.04]], bark: [0.062, 0.118, 0.052], sway: 0 },
};

function boxVisible(m, x0, y0, z0, x1, y1, z1) {
  for (let i = 0; i < 3; i++)
    for (const s of [1, -1]) {
      const a = m[3] + s * m[i], b = m[7] + s * m[4 + i], c = m[11] + s * m[8 + i], d = m[15] + s * m[12 + i];
      if (a * (a > 0 ? x1 : x0) + b * (b > 0 ? y1 : y0) + c * (c > 0 ? z1 : z0) + d < 0) return false;
    }
  return true;
}

export class Trees {
  constructor(renderer) {
    this.r = renderer;
    this.prog = renderer.program(TREE_VS, TREE_FS);
    this.depthProg = renderer.program(TREE_DEPTH_VS, TREE_DEPTH_FS);
    this.meshes = new Map(); // built on first use, kept for the life of the context
    this.textures = new Map();
    this.groups = [];
    this.cells = [];
    const d = renderer.settings.treeDetail;
    this.fades = FADE.map((f) => f.map((v) => (v > 0 && v < 1e7 ? v * d : v)));
  }

  destroy() {
    const gl = this.r.gl;
    this.dispose();
    for (const m of this.meshes.values()) {
      gl.deleteVertexArray(m.vao);
      for (const b of m.buffers) gl.deleteBuffer(b);
      if (m.uv) gl.deleteBuffer(m.uv);
    }
    this.meshes.clear();
    for (const tex of this.textures.values()) gl.deleteTexture(tex.handle);
    this.textures.clear();
    this.prog = this.depthProg = null;
  }

  // levels drawn for a type: the original single mesh when gfx.trees is off
  levels(type) {
    const s = this.r.settings;
    if (!s.trees && LEGACY.includes(type)) return [0];
    return s.treeLod ? [...Array(LODS).keys()] : [0];
  }

  // the generated model for this type, if it is switched on and loaded
  model(type) {
    return this.r.settings.models && this.r.settings.trees ? treeModels()?.[type] : undefined;
  }

  // levels the model does not provide (the farthest) use the procedural mesh
  mesh(type, variant, lod) {
    const model = this.model(type)?.meshes[`${variant}/${lod}`];
    const key = type + variant + lod + (model ? 'm' : '');
    let m = this.meshes.get(key);
    if (!m) {
      const legacy = !this.r.settings.trees && LEGACY.includes(type);
      m = this.r.upload(model || (legacy ? treeMesh(type) : buildTree(type, lod, variant)));
      if (model) m.texture = this.texture(type);
      this.meshes.set(key, m);
    }
    return m;
  }

  texture(type) {
    let tex = this.textures.get(type);
    if (!tex) {
      const gl = this.r.gl, { image, cutoff } = this.model(type);
      const handle = gl.createTexture();
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, handle);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.activeTexture(gl.TEXTURE0);
      this.textures.set(type, (tex = { handle, cutoff }));
    }
    return tex;
  }

  // leaf texture for the mesh about to be drawn; a cutoff of 0 means untextured
  bindTexture(pr, texture) {
    const gl = this.r.gl;
    gl.uniform1f(pr.u.uCutoff, texture ? texture.cutoff : 0);
    if (!texture) return;
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, texture.handle);
    gl.uniform1i(pr.u.uLeafTex, 6);
    gl.activeTexture(gl.TEXTURE0);
  }

  // a VAO over a shared mesh plus its own instance buffer
  instanced(mesh, data, usage) {
    const gl = this.r.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    for (const [loc, size] of [[0, 3], [1, 3], [2, 2]]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers[loc]);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    for (const [loc, off] of [[3, 0], [4, 16]]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, FLOATS * 4, off);
      gl.vertexAttribDivisor(loc, 1);
    }
    if (mesh.uv) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.uv);
      gl.enableVertexAttribArray(5);
      gl.vertexAttribPointer(5, 2, gl.FLOAT, false, 0, 0);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.buffers[3]);
    gl.bindVertexArray(null);
    return { vao, buf, mesh };
  }

  // foliage: per-biome multiplier on the leaf colours
  setHole(hole, foliage = [1, 1, 1]) {
    this.dispose();
    this.foliage = foliage;
    const gl = this.r.gl, seed = hole.spec.terrain.seed | 0, groups = new Map(), cells = new Map();
    for (const t of hole.trees) {
      const type = LOOK[t.type] ? t.type : 'oak';
      const h = hash2(Math.round(t.x * 10), Math.round(t.y * 10), seed + 41);
      const variant = !this.r.settings.trees && LEGACY.includes(type) ? 0 : Math.floor(h * VARIANTS);
      const key = type + variant;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { type, variant, list: [] }));
      const ck = Math.floor(t.x / CELL) + ',' + Math.floor(t.y / CELL);
      let c = cells.get(ck);
      if (!c) cells.set(ck, (c = { min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9], code: 0 }));
      const sink = Math.min(0.15, 0.03 * t.h);
      const reach = Math.max(t.rx, 2) * 1.2;
      for (const [k, v, r] of [[0, t.x, reach], [1, t.z, 0], [2, -t.y, reach]]) {
        c.min[k] = Math.min(c.min[k], v - r);
        c.max[k] = Math.max(c.max[k], v + (k === 1 ? t.h * 1.1 : r));
      }
      // only foliage is stretched; a cactus has none, so its drawn shape equals its capsules
      g.list.push({ cell: c, data: [t.x, t.z - sink, -t.y, t.h, t.rot, t.tint, t.stretch, (h * 17) % 1] });
    }
    this.cells = [...cells.values()];
    this.groups = [...groups.values()].map((g) => {
      const all = new Float32Array(g.list.length * FLOATS);
      g.list.forEach((t, i) => all.set(t.data, i * FLOATS));
      const levels = this.levels(g.type);
      const lods = levels.map((l) => ({ ...this.instanced(this.mesh(g.type, g.variant, l), new Float32Array(all.length), gl.DYNAMIC_DRAW), count: 0, fade: levels.length > 1 ? this.fades[l] : ALWAYS }));
      const shadow = { ...this.instanced(this.mesh(g.type, g.variant, levels.length > 1 ? SHADOW_LOD : 0), all, gl.STATIC_DRAW), count: g.list.length };
      // every tree at the coarsest level, for the water reflection: nothing to cull or re-upload
      const mirror = { ...this.instanced(this.mesh(g.type, g.variant, levels[levels.length - 1]), all, gl.STATIC_DRAW), count: g.list.length };
      return { type: g.type, list: g.list, lods, shadow, mirror, scratch: new Float32Array(all.length) };
    });
    this.dirty = true;
  }

  dispose() {
    const gl = this.r.gl;
    for (const g of this.groups)
      for (const l of [...g.lods, g.shadow, g.mirror]) {
        gl.deleteVertexArray(l.vao);
        gl.deleteBuffer(l.buf);
      }
    this.groups = [];
    this.cells = [];
  }

  // which levels each cell needs; instances are re-listed only when this changes
  select() {
    const eye = this.r.eye, m = this.r.viewProj;
    let changed = this.dirty;
    for (const c of this.cells) {
      let code = 0;
      if (boxVisible(m, c.min[0] - 6, c.min[1] - 2, c.min[2] - 6, c.max[0] + 6, c.max[1] + 2, c.max[2] + 6)) {
        let near = 0, far = 0;
        for (let k = 0; k < 3; k++) {
          near += Math.max(c.min[k] - eye[k], 0, eye[k] - c.max[k]) ** 2;
          far += Math.max(eye[k] - c.min[k], c.max[k] - eye[k]) ** 2;
        }
        near = Math.sqrt(near); far = Math.sqrt(far);
        for (let l = 0; l < LODS; l++) if (far > this.fades[l][0] && near < this.fades[l][3]) code |= 1 << l;
      }
      if (code !== c.code) { c.code = code; changed = true; }
    }
    if (!changed) return;
    this.dirty = false;
    const gl = this.r.gl;
    for (const g of this.groups) {
      g.lods.forEach((lod, l) => {
        const single = g.lods.length === 1;
        let n = 0;
        for (const t of g.list) if (single ? t.cell.code : t.cell.code & (1 << l)) g.scratch.set(t.data, n++ * FLOATS);
        lod.count = n;
        if (!n) return;
        gl.bindBuffer(gl.ARRAY_BUFFER, lod.buf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, g.scratch, 0, n * FLOATS);
      });
    }
  }

  draw(wind) {
    this.select();
    this.paint(wind, (g) => g.lods);
  }

  drawReflection(wind) {
    this.paint(wind, (g) => [g.mirror]);
  }

  paint(wind, sets) {
    const r = this.r, gl = r.gl, pr = this.prog;
    gl.useProgram(pr);
    r.common(pr);
    gl.uniform2fv(pr.u.uWind, windGL(wind));
    for (const g of this.groups) {
      const look = LOOK[g.type];
      const tint = g.type === 'cactus' ? [1, 1, 1] : this.foliage;
      gl.uniform3fv(pr.u.uLeaf, look.leaf[0].map((v, i) => v * tint[i]));
      gl.uniform3fv(pr.u.uLeaf2, look.leaf[1].map((v, i) => v * tint[i]));
      gl.uniform3fv(pr.u.uBark, look.bark);
      gl.uniform1f(pr.u.uSway, look.sway);
      for (const l of sets(g)) {
        if (!l.count) continue;
        gl.uniform4fv(pr.u.uFade, l.fade || ALWAYS);
        this.bindTexture(pr, l.mesh.texture);
        gl.bindVertexArray(l.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, l.mesh.count, l.mesh.type, 0, l.count);
      }
    }
  }

  // all trees, still air: the shadow map is rendered once per hole
  drawShadows(lightVP) {
    const gl = this.r.gl, pr = this.depthProg;
    gl.useProgram(pr);
    gl.uniformMatrix4fv(pr.u.uLightVP, false, lightVP);
    for (const g of this.groups) {
      this.bindTexture(pr, g.shadow.mesh.texture);
      gl.bindVertexArray(g.shadow.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, g.shadow.mesh.count, g.shadow.mesh.type, 0, g.shadow.count);
    }
  }
}
