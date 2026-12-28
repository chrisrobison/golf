// Planar water reflection: a reduced-resolution framebuffer and the mirrored camera that fills it.
import { m4 } from '../math.js';

export class Reflection {
  constructor(gl) {
    this.gl = gl;
    this.w = 0; this.h = 0;
    this.ok = true;
  }

  // (re)allocate to match the canvas; false when this device cannot render into it
  resize(w, h) {
    const gl = this.gl;
    if (!this.ok) return false;
    if (w === this.w && h === this.h) return true;
    this.dispose();
    this.w = w; this.h = h;
    this.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    this.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    this.ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!this.ok) this.dispose();
    return this.ok;
  }

  dispose() {
    const gl = this.gl;
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
    if (this.tex) gl.deleteTexture(this.tex);
    if (this.depth) gl.deleteRenderbuffer(this.depth);
    this.fbo = this.tex = this.depth = null;
    this.w = this.h = 0;
  }
}

// view and projections for a camera mirrored in the plane y = level. `clipped` has its near plane on the
// water (Lengyel's oblique frustum), so nothing below the surface appears in the reflection.
export function mirrorCamera(view, proj, eye, level) {
  const mirror = m4.identity();
  mirror[5] = -1;
  mirror[13] = 2 * level;
  const v = m4.mul(view, mirror);
  const p0 = m4.transformPoint(v, [0, level - 0.02, 0]);
  const n = [v[4], v[5], v[6]]; // direction in view space of "above the water" for unmirrored geometry
  const plane = [n[0], n[1], n[2], -(n[0] * p0[0] + n[1] * p0[1] + n[2] * p0[2])];
  const P = proj.slice();
  const q = [(Math.sign(plane[0]) + P[8]) / P[0], (Math.sign(plane[1]) + P[9]) / P[5], -1, (1 + P[10]) / P[14]];
  const s = 2 / (plane[0] * q[0] + plane[1] * q[1] + plane[2] * q[2] + plane[3] * q[3]);
  P[2] = plane[0] * s; P[6] = plane[1] * s; P[10] = plane[2] * s + 1; P[14] = plane[3] * s;
  return { view: v, plain: m4.mul(proj, v), clipped: m4.mul(P, v), eye: [eye[0], 2 * level - eye[1], eye[2]] };
}
