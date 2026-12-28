// Optional post-processing: the scene is drawn into an offscreen buffer, then composited with ambient
// occlusion, a faint bloom and FXAA. It works on the already tone-mapped 8-bit image (the materials
// tone-map from linear light themselves), so no floating-point render targets are needed.
import { POST_VS, AO_FS, BRIGHT_FS, BLUR_FS, COMPOSITE_FS } from './shaders/post.js';

export class Post {
  constructor(renderer) {
    this.r = renderer;
    const s = renderer.settings;
    const defs = (src, list) => src.replace(/^(#version[^\n]*\n)/, '$1' + list.map((d) => `#define ${d}\n`).join(''));
    this.ssao = s.ssao > 0 ? renderer.program(POST_VS, defs(AO_FS, [`SAMPLES ${s.ssao > 1 ? 16 : 8}`])) : null;
    this.bright = s.bloom ? renderer.program(POST_VS, BRIGHT_FS) : null;
    this.blur = s.bloom ? renderer.program(POST_VS, BLUR_FS) : null;
    const flags = [...(this.ssao ? ['SSAO'] : []), ...(s.bloom ? ['BLOOM'] : []), ...(s.fxaa && !s.msaa ? ['FXAA'] : [])];
    this.composite = renderer.program(POST_VS, defs(COMPOSITE_FS, flags));
    this.w = this.h = 0;
    this.ok = true;
    this.targets = [];
  }

  texture(w, h, format, filter) {
    const gl = this.r.gl, t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.targets.push({ t });
    return t;
  }

  framebuffer(color, depth, samples = 0) {
    const gl = this.r.gl, fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    this.targets.push({ f: fbo });
    for (const [at, a, format] of [[gl.COLOR_ATTACHMENT0, color, gl.RGBA8], [gl.DEPTH_ATTACHMENT, depth, gl.DEPTH_COMPONENT24]]) {
      if (a === null) continue;
      if (a === 'buffer') {
        const rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, this.w, this.h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, rb);
        this.targets.push({ rb });
      } else gl.framebufferTexture2D(gl.FRAMEBUFFER, at, gl.TEXTURE_2D, a, 0);
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) this.ok = false;
    return fbo;
  }

  resize(w, h) {
    const gl = this.r.gl;
    if (!this.ok) return false;
    if (w === this.w && h === this.h) return true;
    this.free();
    this.w = w; this.h = h;
    const samples = Math.min(this.r.settings.msaa, gl.getParameter(gl.MAX_SAMPLES));
    this.color = this.texture(w, h, gl.RGBA8, gl.LINEAR);
    this.depth = this.texture(w, h, gl.DEPTH_COMPONENT24, gl.NEAREST);
    this.resolve = this.framebuffer(this.color, this.depth);
    this.scene = samples > 1 ? this.framebuffer('buffer', 'buffer', samples) : this.resolve;
    const hw = Math.max(1, w >> 1), hh = Math.max(1, h >> 1), qw = Math.max(1, w >> 2), qh = Math.max(1, h >> 2);
    if (this.ssao) {
      this.aoTex = this.texture(hw, hh, gl.RGBA8, gl.NEAREST);
      this.ao = { f: this.framebuffer(this.aoTex, null), w: hw, h: hh };
    }
    if (this.bright) {
      this.glow = [0, 1].map(() => {
        const t = this.texture(qw, qh, gl.RGBA8, gl.LINEAR);
        return { t, f: this.framebuffer(t, null), w: qw, h: qh };
      });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!this.ok) {
      console.info('Post-processing is not supported here; drawing without it.');
      this.free();
    }
    return this.ok;
  }

  // the framebuffer the scene should be drawn into, or null to draw straight to the canvas
  begin(w, h) {
    return this.resize(w, h) ? this.scene : null;
  }

  pass(prog, target, textures, set) {
    const gl = this.r.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.f : null);
    gl.viewport(0, 0, target ? target.w : this.w, target ? target.h : this.h);
    gl.useProgram(prog);
    textures.forEach(([name, tex], i) => {
      gl.activeTexture(gl.TEXTURE6 + i);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(prog.u[name], 6 + i);
    });
    set?.(gl, prog);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    textures.forEach((_, i) => { gl.activeTexture(gl.TEXTURE6 + i); gl.bindTexture(gl.TEXTURE_2D, null); });
  }

  end() {
    const gl = this.r.gl, { w, h } = this;
    if (this.scene !== this.resolve) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.scene);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.resolve);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.r.skyVao);
    const P = this.r.proj, near = P[14] / (P[10] - 1), far = P[14] / (P[10] + 1);
    if (this.ssao) this.pass(this.ssao, this.ao, [['uDepth', this.depth]], (g, p) => {
      g.uniform4f(p.u.uProj, P[0], P[5], near, far);
      g.uniform1f(p.u.uPx, this.r.pxPerRad);
    });
    if (this.bright) {
      const [a, b] = this.glow;
      this.pass(this.bright, a, [['uColor', this.color]]);
      this.pass(this.blur, b, [['uColor', a.t]], (g, p) => g.uniform2f(p.u.uStep, 1.5 / a.w, 0));
      this.pass(this.blur, a, [['uColor', b.t]], (g, p) => g.uniform2f(p.u.uStep, 0, 1.5 / a.h));
    }
    const inputs = [['uColor', this.color]];
    if (this.ssao) inputs.push(['uAO', this.aoTex]);
    if (this.bright) inputs.push(['uGlow', this.glow[0].t]);
    this.pass(this.composite, null, inputs, (g, p) => { if (p.u.uTexel) g.uniform2f(p.u.uTexel, 1 / w, 1 / h); });
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
  }

  free() {
    const gl = this.r.gl;
    for (const x of this.targets) {
      if (x.t) gl.deleteTexture(x.t);
      if (x.f) gl.deleteFramebuffer(x.f);
      if (x.rb) gl.deleteRenderbuffer(x.rb);
    }
    this.targets = [];
    this.w = this.h = 0;
  }
}
