// renderer.js — WebGL2 renderer: procedural turf, sky, water, instanced trees, sun shadows, flag, ball, tracer.
// GL space is Y-up; course/plan space is z-up. toGL(x, y, z) = [x, z, -y].

import { m4, clamp, DEG, mulberry32 } from './math.js';
import { BALL_R, CUP_R } from './physics.js';

export const toGL = (x, y, z) => [x, z, -y];

// ---------------------------------------------------------------------------------------------- GLSL
const COMMON = /* glsl */ `
uniform vec3 uSunDir;      // toward the sun (GL space)
uniform vec3 uSunColor;
uniform vec3 uCamPos;
uniform float uHaze;
uniform float uTime;
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y); }
float fbm3(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.07 + 13.7; a *= 0.5; } return s / 0.875; }
float fbm5(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s / 0.97; }
vec3 skyColor(vec3 d) {
  float h = clamp(d.y, 0.0, 1.0);
  vec3 zenith = vec3(0.10, 0.25, 0.62);
  vec3 horizon = vec3(0.56, 0.68, 0.84);
  vec3 c = mix(horizon, zenith, pow(h, 0.42));
  float s = max(dot(d, uSunDir), 0.0);
  c += vec3(1.0, 0.82, 0.55) * (pow(s, 6.0) * 0.22 + pow(s, 48.0) * 0.35);
  if (d.y < 0.0) c = mix(horizon, vec3(0.42, 0.5, 0.52), clamp(-d.y * 4.0, 0.0, 1.0) * 0.6);
  return c * 1.35;
}
vec3 applyFog(vec3 col, vec3 wp) {
  vec3 d = wp - uCamPos; float dist = length(d);
  float f = 1.0 - exp(-dist * uHaze * 0.00045);
  f = clamp(f * f * 0.35 + f * 0.65, 0.0, 1.0);
  vec3 fc = skyColor(normalize(vec3(d.x, max(d.y, 0.0) * 0.2, d.z)));
  return mix(col, fc, f);
}
vec3 tonemap(vec3 x) { x *= 0.9; x = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14); return pow(clamp(x, 0.0, 1.0), vec3(1.0 / 2.2)); }
`;

const SHADOW_FN = /* glsl */ `
uniform highp sampler2DShadow uShadow;
uniform float uShadowTexel;
float shadowAt(vec4 sc) {
  vec3 p = sc.xyz / sc.w * 0.5 + 0.5;
  if (p.x <= 0.0 || p.y <= 0.0 || p.x >= 1.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  float s = 0.0; float o = uShadowTexel * 1.2;
  s += texture(uShadow, vec3(p.xy, p.z));
  s += texture(uShadow, vec3(p.xy + vec2(o, o), p.z));
  s += texture(uShadow, vec3(p.xy + vec2(-o, o), p.z));
  s += texture(uShadow, vec3(p.xy + vec2(o, -o), p.z));
  s += texture(uShadow, vec3(p.xy + vec2(-o, -o), p.z));
  return s / 5.0;
}
`;

const TERRAIN_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
uniform mat4 uViewProj;
uniform mat4 uLightVP;
out vec3 vWorld; out vec3 vNormal; out vec4 vShadow;
void main() {
  vWorld = aPos; vNormal = aNormal;
  vShadow = uLightVP * vec4(aPos + aNormal * 0.12, 1.0);
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

const TERRAIN_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${SHADOW_FN}
in vec3 vWorld; in vec3 vNormal; in vec4 vShadow;
uniform sampler2D uMaskA;   // fairway, green, sand, water
uniform sampler2D uMaskB;   // tee, fringe, fairway blur (first cut), water blur
uniform vec4 uMaskRect;     // minX, minY, sizeX, sizeY (plan metres)
uniform vec2 uPin;          // plan
uniform vec2 uStripe;       // unit vector down the hole (plan)
uniform float uGrid;        // putting grid opacity
uniform vec4 uBallShadow;   // plan x, y, radius, strength
uniform vec4 uTarget;       // plan x, y, radius, alpha
out vec4 outColor;

vec3 grassBase(vec2 p, float lushness, float detailFade) {
  float n1 = fbm3(p * 0.045);
  float n2 = vnoise(p * 0.6);
  float n3 = vnoise(p * 4.0);
  vec3 a = vec3(0.040, 0.078, 0.016);
  vec3 b = vec3(0.066, 0.112, 0.022);
  vec3 c = mix(a, b, n1);
  c *= 0.9 + 0.2 * mix(0.5, n2, detailFade);
  c *= 0.93 + 0.14 * mix(0.5, n3, detailFade * detailFade);
  return c * lushness;
}

void main() {
  vec2 plan = vec2(vWorld.x, -vWorld.z);
  vec2 uv = (plan - uMaskRect.xy) / uMaskRect.zw;
  vec4 A = texture(uMaskA, uv);
  vec4 B = texture(uMaskB, uv);
  vec3 N = normalize(vNormal);
  float fp = length(fwidth(plan));                 // metres per pixel
  float detail = 1.0 - smoothstep(0.08, 0.6, fp);
  float edgeN = (vnoise(plan * 0.7) - 0.5) * 0.22 + (vnoise(plan * 3.1) - 0.5) * 0.08 * detail;

  float fw = smoothstep(0.40, 0.60, A.r + edgeN * 0.35);
  float gr = smoothstep(0.45, 0.55, A.g);
  float sd = smoothstep(0.38, 0.62, A.b + edgeN);
  float te = smoothstep(0.45, 0.55, B.r);
  float fr = smoothstep(0.45, 0.55, B.g + edgeN * 0.2);
  float fc = smoothstep(0.06, 0.2, B.b) * (1.0 - fw);
  float wb = B.a;

  // rough with long-grass clumps, browner far outside the hole
  vec3 col = grassBase(plan, 1.0, detail);
  float wild = smoothstep(0.0, 1.0, 1.0 - max(max(A.r, B.b), max(A.g, B.g)) * 3.0);
  float outside = clamp(max(max(-uv.x, uv.x - 1.0), max(-uv.y, uv.y - 1.0)) * 6.0, 0.0, 1.0);
  col = mix(col, col * vec3(1.25, 1.05, 0.75), (fbm3(plan * 0.012) - 0.35) * 0.9 * max(wild * 0.5, outside));
  col *= 0.92 + 0.16 * vnoise(plan * 1.6) * detail;

  // first cut
  col = mix(col, vec3(0.052, 0.108, 0.022), fc * 0.85);

  // mowing stripes: brightness flips with the lean of the grass relative to the viewer
  vec3 V = normalize(uCamPos - vWorld);
  vec2 vp = normalize(vec2(V.x, -V.z) + 1e-5);
  vec2 across = vec2(uStripe.y, -uStripe.x);
  float lean = dot(vp, uStripe);
  float sw = 1.0 - smoothstep(0.25, 1.2, fp / 4.0);
  // bands run across the fairway; alternate mowing passes lean toward / away from the viewer
  float band = sin(dot(plan, uStripe) * 3.14159 / 8.0);
  float st = smoothstep(-0.25, 0.25, band) * 2.0 - 1.0;
  float flip = 0.55 + 0.45 * abs(lean);
  vec3 fwCol = vec3(0.066, 0.150, 0.028) * (1.0 + st * 0.13 * flip * sw);
  fwCol *= 0.95 + 0.1 * fbm3(plan * 0.08) * (0.6 + 0.4 * detail);
  fwCol *= 0.97 + 0.06 * vnoise(plan * 2.3) * detail;
  col = mix(col, fwCol, max(fw, te));

  // fringe & green (fine crosshatch)
  vec3 frCol = vec3(0.072, 0.160, 0.032) * (0.97 + 0.06 * vnoise(plan * 3.0));
  col = mix(col, frCol, fr * (1.0 - gr));
  float g1 = smoothstep(-0.3, 0.3, sin(dot(plan, uStripe) * 3.14159 / 4.0));
  float g2 = smoothstep(-0.3, 0.3, sin(dot(plan, across) * 3.14159 / 4.0));
  float gsw = 1.0 - smoothstep(0.1, 0.8, fp);
  vec3 grCol = vec3(0.078, 0.178, 0.036) * (1.0 + ((g1 - 0.5) * 0.05 + (g2 - 0.5) * 0.04 * lean) * gsw);
  grCol *= 0.985 + 0.03 * vnoise(plan * 6.0) * detail;
  col = mix(col, grCol, gr);

  // sand: raked texture & darker damp edges
  vec3 sand = vec3(0.40, 0.33, 0.20) * (0.86 + 0.14 * vnoise(plan * 9.0) * detail + 0.1 * fbm3(plan * 0.5));
  sand *= 0.93 + 0.07 * sin(dot(plan, across) * 9.0 + vnoise(plan * 0.8) * 4.0) * detail; // rake lines
  sand *= 0.92 + 0.08 * smoothstep(0.5, 0.9, A.b);
  col = mix(col, sand, sd);

  // under water: dark silt; damp bank near shore
  col = mix(col, vec3(0.055, 0.05, 0.03), smoothstep(0.35, 0.6, wb));
  col *= 1.0 - 0.25 * smoothstep(0.15, 0.45, wb) * (1.0 - smoothstep(0.45, 0.6, wb));

  // lighting
  float sh = shadowAt(vShadow);
  // ball shadow (soft blob, follows the ground)
  float bd = length(plan - uBallShadow.xy);
  sh *= 1.0 - uBallShadow.w * smoothstep(uBallShadow.z, uBallShadow.z * 0.35, bd);
  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 amb = mix(vec3(0.16, 0.19, 0.11), vec3(0.42, 0.55, 0.78), N.y * 0.5 + 0.5) * 0.55;
  vec3 lit = col * (uSunColor * ndl * sh + amb * (0.65 + 0.35 * sh));
  // soft sheen on short grass at grazing angles
  float sheen = pow(1.0 - max(dot(N, V), 0.0), 4.0) * 0.06 * (max(fw, gr));
  lit += sheen * uSunColor * sh * col * 4.0;

  // cup: dark hole with a thin worn ring of turf around it
  float dc = length(plan - uPin);
  float aa = max(fp, 0.002);
  float cupR = CUP_R * 1.08;
  float cup = 1.0 - smoothstep(cupR - aa, cupR + aa, dc);
  float rim = (1.0 - smoothstep(cupR + 0.012 - aa, cupR + 0.012 + aa, dc)) * (1.0 - cup);
  lit *= 1.0 - 0.35 * rim;
  lit = mix(lit, vec3(0.004), cup);

  // putting grid + slope flow dots
  if (uGrid > 0.0) {
    float onGreen = max(gr, fr * 0.6);
    vec2 g = plan / 0.9144;
    vec2 w2 = fwidth(g) * 1.2;
    vec2 l = abs(fract(g - 0.5) - 0.5) / max(w2, vec2(1e-4));
    float line = 1.0 - min(min(l.x, l.y), 1.0);
    vec3 pn = vec3(N.x, -N.z, N.y);
    float slope = length(pn.xy) / max(pn.z, 0.3);
    vec3 gc = mix(vec3(0.95, 1.0, 1.0), vec3(1.0, 0.86, 0.25), smoothstep(0.008, 0.025, slope));
    gc = mix(gc, vec3(1.0, 0.3, 0.15), smoothstep(0.03, 0.06, slope));
    vec2 down = pn.xy / max(length(pn.xy), 1e-5);
    vec2 cell = floor(g);
    vec2 loc = fract(g) - 0.5;
    float ph = fract(uTime * (0.25 + slope * 10.0) + hash12(cell));
    vec2 off = down * (ph - 0.5) * 0.9;
    float dr = max(0.035, length(w2) * 0.9);
    float dotm = smoothstep(dr, dr * 0.55, length(loc - off)) * smoothstep(0.004, 0.012, slope) * sin(ph * 3.14159);
    float a = (line * 0.5 + dotm * 0.5) * onGreen * uGrid;
    lit = mix(lit, gc * 0.9, a);
  }

  // target ring
  if (uTarget.w > 0.0) {
    float dt = length(plan - uTarget.xy);
    float ring = smoothstep(uTarget.z * 0.12 + aa, uTarget.z * 0.12 - aa, abs(dt - uTarget.z));
    float dotc = smoothstep(uTarget.z * 0.16 + aa, uTarget.z * 0.16 - aa, dt);
    lit = mix(lit, vec3(1.4, 1.25, 0.6), max(ring, dotc) * uTarget.w);
  }

  lit = applyFog(lit, vWorld);
  outColor = vec4(tonemap(lit), 1.0);
}`.replace(/CUP_R/g, CUP_R.toFixed(4));

const DEPTH_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uLightVP;
void main() { gl_Position = uLightVP * vec4(aPos, 1.0); }`;

const DEPTH_FS = /* glsl */ `#version 300 es
precision mediump float;
void main() {}`;

const SKY_VS = /* glsl */ `#version 300 es
out vec2 vNdc;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0;
  vNdc = p; gl_Position = vec4(p, 0.9999, 1.0);
}`;

const SKY_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
in vec2 vNdc;
uniform mat4 uInvViewProj;
uniform float uClouds;
out vec4 outColor;
void main() {
  vec4 a = uInvViewProj * vec4(vNdc, -1.0, 1.0);
  vec4 b = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 d = normalize(b.xyz / b.w - a.xyz / a.w);
  vec3 c = skyColor(d);
  float s = max(dot(d, uSunDir), 0.0);
  c += vec3(1.0, 0.92, 0.8) * smoothstep(0.99955, 0.99975, s) * 18.0;
  if (d.y > 0.0) {
    vec2 p = d.xz / (d.y + 0.08) * 900.0 + vec2(uTime * 3.0, uTime * 1.2);
    float n = fbm5(p * 0.0011);
    float cov = uClouds;
    float cl = smoothstep(1.0 - cov - 0.05, 1.0 - cov + 0.35, n) * smoothstep(0.0, 0.18, d.y);
    float light = 0.75 + 0.25 * fbm3(p * 0.004 + 3.0) + 0.3 * pow(s, 4.0);
    vec3 cc = mix(vec3(0.62, 0.66, 0.74), vec3(1.25, 1.22, 1.15), light) * 1.25;
    c = mix(c, cc, cl * 0.9);
  }
  outColor = vec4(tonemap(c), 1.0);
}`;

const TREE_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aAttr;        // part (0 trunk, 1 foliage), ambient occlusion
layout(location=3) in vec4 iPos;         // GL x, y, z, height
layout(location=4) in vec4 iParam;       // yaw, tint, stretch, phase
uniform mat4 uViewProj;
uniform mat4 uLightVP;
uniform float uTime;
uniform vec2 uWind;                      // GL xz, m/s
out vec3 vWorld; out vec3 vNormal; out vec3 vLocal; out vec2 vAttr; out float vTint; out vec4 vShadow;
void main() {
  vec3 p = aPos;
  p.xz *= mix(1.0, iParam.z, aAttr.x);
  float c = cos(iParam.x), s = sin(iParam.x);
  vec3 r = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  vec3 n = vec3(c * aNormal.x + s * aNormal.z, aNormal.y, -s * aNormal.x + c * aNormal.z);
  float sway = aAttr.x * p.y * p.y * (0.012 + 0.004 * length(uWind)) * sin(uTime * 1.4 + iParam.w + p.y * 2.0);
  r.xz += (normalize(uWind + vec2(1e-4)) * (0.4 + 0.1 * length(uWind)) * 0.05 * p.y * p.y * aAttr.x) + vec2(sway, sway * 0.6);
  vec3 wp = iPos.xyz + r * iPos.w;
  vWorld = wp; vNormal = n; vLocal = aPos; vAttr = aAttr; vTint = iParam.y;
  vShadow = uLightVP * vec4(wp + n * 0.35, 1.0);
  gl_Position = uViewProj * vec4(wp, 1.0);
}`;

const TREE_DEPTH_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=2) in vec2 aAttr;
layout(location=3) in vec4 iPos;
layout(location=4) in vec4 iParam;
uniform mat4 uLightVP;
void main() {
  vec3 p = aPos; p.xz *= mix(1.0, iParam.z, aAttr.x);
  float c = cos(iParam.x), s = sin(iParam.x);
  vec3 r = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  gl_Position = uLightVP * vec4(iPos.xyz + r * iPos.w, 1.0);
}`;

const TREE_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${SHADOW_FN}
in vec3 vWorld; in vec3 vNormal; in vec3 vLocal; in vec2 vAttr; in float vTint; in vec4 vShadow;
uniform vec3 uLeaf;
uniform vec3 uLeaf2;
out vec4 outColor;
void main() {
  vec3 N = normalize(vNormal);
  vec3 col;
  float ao = vAttr.y;
  if (vAttr.x < 0.5) {
    col = vec3(0.075, 0.052, 0.034) * (0.8 + 0.4 * vnoise(vLocal.xy * vec2(40.0, 6.0)));
  } else {
    col = mix(uLeaf, uLeaf2, vTint);
    float clump = vnoise(vLocal.xz * 22.0 + vLocal.y * 17.0) * 0.6 + vnoise(vLocal.xy * 55.0) * 0.4;
    col *= 0.7 + 0.6 * clump;
    ao *= 0.8 + 0.2 * clump;
  }
  float sh = shadowAt(vShadow);
  float wrap = vAttr.x > 0.5 ? 0.45 : 0.1;
  float ndl = max((dot(N, uSunDir) + wrap) / (1.0 + wrap), 0.0);
  vec3 V = normalize(uCamPos - vWorld);
  float trans = vAttr.x * pow(max(dot(-V, uSunDir), 0.0), 3.0) * 0.35;
  vec3 amb = mix(vec3(0.15, 0.17, 0.1), vec3(0.4, 0.52, 0.75), N.y * 0.5 + 0.5) * 0.6;
  vec3 lit = col * (uSunColor * (ndl * sh + trans) + amb) * ao;
  lit = applyFog(lit, vWorld);
  outColor = vec4(tonemap(lit), 1.0);
}`;

const WATER_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj;
out vec3 vWorld;
void main() { vWorld = aPos; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

const WATER_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
in vec3 vWorld;
uniform sampler2D uMaskA;
uniform sampler2D uMaskB;
uniform vec4 uMaskRect;
uniform vec4 uSplash;      // plan x, y, seconds since impact, strength
out vec4 outColor;
void main() {
  vec2 plan = vec2(vWorld.x, -vWorld.z);
  vec2 uv = (plan - uMaskRect.xy) / uMaskRect.zw;
  float wm = texture(uMaskA, uv).a;
  float deep = texture(uMaskB, uv).a;
  float edge = smoothstep(0.3, 0.55, wm);
  if (edge < 0.01) discard;
  // animated ripples via noise gradient
  vec2 p = plan * 0.9;
  float e = 0.15;
  float t = uTime * 0.6;
  float h0 = vnoise(p + vec2(t, t * 0.7)) + 0.5 * vnoise(p * 2.3 - vec2(t * 1.3, 0.0));
  float hx = vnoise(p + vec2(e, 0) + vec2(t, t * 0.7)) + 0.5 * vnoise((p + vec2(e, 0)) * 2.3 - vec2(t * 1.3, 0.0));
  float hy = vnoise(p + vec2(0, e) + vec2(t, t * 0.7)) + 0.5 * vnoise((p + vec2(0, e)) * 2.3 - vec2(t * 1.3, 0.0));
  vec3 N = normalize(vec3(-(hx - h0) * 0.35, 1.0, (hy - h0) * 0.35));
  vec3 V = normalize(uCamPos - vWorld);
  vec3 R = reflect(-V, N);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  vec3 refl = skyColor(normalize(vec3(R.x, max(R.y, 0.02), R.z)));
  vec3 body = mix(vec3(0.03, 0.07, 0.06), vec3(0.008, 0.03, 0.045), smoothstep(0.5, 0.95, deep));
  vec3 c = mix(body, refl, clamp(fres, 0.0, 1.0));
  c += uSunColor * pow(max(dot(R, uSunDir), 0.0), 350.0) * 2.5;
  if (uSplash.w > 0.0) {
    // expanding rings + white water where the ball went in
    float ds = length(plan - uSplash.xy);
    float age = uSplash.z;
    float rings = 0.0;
    for (int k = 0; k < 3; k++) {
      float r = age * 1.6 - float(k) * 0.45;
      if (r > 0.0) rings += smoothstep(0.12, 0.0, abs(ds - r)) * exp(-r * 0.7);
    }
    float foam = smoothstep(0.6, 0.0, ds) * exp(-age * 2.5) * (0.6 + 0.4 * vnoise(plan * 30.0));
    c = mix(c, vec3(1.1), clamp((rings * 0.5 + foam) * uSplash.w, 0.0, 1.0));
  }
  c = applyFog(c, vWorld);
  float alpha = edge * mix(0.75, 0.96, smoothstep(0.5, 0.9, deep));
  outColor = vec4(tonemap(c), alpha);
}`;

const BASIC_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
uniform mat4 uViewProj;
uniform mat4 uModel;
uniform float uWave;
uniform float uTime;
out vec3 vWorld; out vec3 vNormal;
void main() {
  vec3 p = aPos; vec3 n = aNormal;
  if (uWave > 0.0) {
    float w = sin(p.x * 7.0 - uTime * 9.0 * uWave) * 0.09 * p.x * min(uWave, 1.5) + sin(p.x * 13.0 - uTime * 14.0) * 0.02 * p.x;
    p.z += w;
    p.y -= (1.0 - min(uWave, 1.0)) * p.x * 0.35;
    n = normalize(vec3(-cos(p.x * 7.0 - uTime * 9.0) * 0.5 * p.x, 0.0, 1.0));
  }
  vec4 wp = uModel * vec4(p, 1.0);
  vWorld = wp.xyz;
  vNormal = mat3(uModel) * n;
  gl_Position = uViewProj * wp;
}`;

const BASIC_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
in vec3 vWorld; in vec3 vNormal;
uniform vec3 uColor;
uniform float uEmissive;
uniform float uAlpha;
out vec4 outColor;
void main() {
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;
  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 amb = mix(vec3(0.2, 0.22, 0.16), vec3(0.45, 0.55, 0.75), N.y * 0.5 + 0.5) * 0.6;
  vec3 V = normalize(uCamPos - vWorld);
  float spec = pow(max(dot(reflect(-uSunDir, N), V), 0.0), 40.0) * 0.4;
  vec3 c = uColor * (uSunColor * ndl + amb) + uSunColor * spec * 0.3;
  c = mix(c, uColor * 1.6, uEmissive);
  c = applyFog(c, vWorld);
  outColor = vec4(tonemap(c), uAlpha);
}`;

const RIBBON_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in float aAlpha;
uniform mat4 uViewProj;
out float vAlpha;
void main() { vAlpha = aAlpha; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

const RIBBON_FS = /* glsl */ `#version 300 es
precision mediump float;
in float vAlpha;
uniform vec3 uColor;
out vec4 outColor;
void main() { outColor = vec4(uColor, vAlpha); }`;

// ---------------------------------------------------------------------------------------------- geometry
function icosphere(sub) {
  const t = (1 + Math.sqrt(5)) / 2;
  let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => {
    const l = Math.hypot(...p);
    return p.map((c) => c / l);
  });
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < sub; s++) {
    const cache = new Map();
    const mid = (a, b) => {
      const k = a < b ? a + '_' + b : b + '_' + a;
      if (cache.has(k)) return cache.get(k);
      const p = [(v[a][0] + v[b][0]) / 2, (v[a][1] + v[b][1]) / 2, (v[a][2] + v[b][2]) / 2];
      const l = Math.hypot(...p);
      v.push(p.map((c) => c / l));
      cache.set(k, v.length - 1);
      return v.length - 1;
    };
    const nf = [];
    for (const [a, b, c] of f) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    f = nf;
  }
  return { v, f };
}

class MeshBuilder {
  constructor() { this.pos = []; this.nrm = []; this.attr = []; this.idx = []; }
  vert(p, n, part = 0, ao = 1) {
    this.pos.push(p[0], p[1], p[2]);
    this.nrm.push(n[0], n[1], n[2]);
    this.attr.push(part, ao);
    return this.pos.length / 3 - 1;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  cylinder(r0, r1, y0, y1, sides, part = 0, ao0 = 0.6, ao1 = 1) {
    const base = this.pos.length / 3;
    for (let i = 0; i <= sides; i++) {
      const a = (i / sides) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      this.vert([c * r0, y0, s * r0], [c, 0.15, s], part, ao0);
      this.vert([c * r1, y1, s * r1], [c, 0.15, s], part, ao1);
    }
    for (let i = 0; i < sides; i++) {
      const a = base + i * 2;
      this.tri(a, a + 1, a + 2);
      this.tri(a + 1, a + 3, a + 2);
    }
  }
  blob(center, rx, ry, rz, seed, ico, canopyCenter, aoFn) {
    const rnd = mulberry32(seed);
    const bumps = [rnd(), rnd(), rnd(), rnd()].map((x) => x * 6.28);
    const base = this.pos.length / 3;
    for (const u of ico.v) {
      const d = 1 + 0.13 * Math.sin(u[0] * 5 + bumps[0]) * Math.sin(u[1] * 4 + bumps[1]) + 0.08 * Math.sin(u[2] * 7 + bumps[2]);
      const p = [center[0] + u[0] * rx * d, center[1] + u[1] * ry * d, center[2] + u[2] * rz * d];
      const cc = [p[0] - canopyCenter[0], (p[1] - canopyCenter[1]) * 1.1, p[2] - canopyCenter[2]];
      const cl = Math.hypot(...cc) || 1;
      const n = [u[0] * 0.45 + (cc[0] / cl) * 0.55, u[1] * 0.45 + (cc[1] / cl) * 0.55, u[2] * 0.45 + (cc[2] / cl) * 0.55];
      const nl = Math.hypot(...n);
      this.vert(p, [n[0] / nl, n[1] / nl, n[2] / nl], 1, aoFn(p, cl));
    }
    for (const [a, b, c] of ico.f) this.tri(base + a, base + c, base + b);
  }
}

function treeMesh(type) {
  const mb = new MeshBuilder();
  const ico = icosphere(1);
  if (type === 'pine') {
    mb.cylinder(0.022, 0.012, 0, 0.5, 6, 0, 0.5, 0.8);
    const cones = 6;
    for (let k = 0; k < cones; k++) {
      const y0 = 0.16 + k * 0.135, h = 0.27 - k * 0.012;
      const r = 0.22 * (1 - k * 0.15);
      const seg = 11;
      const base = mb.pos.length / 3;
      const ao = 0.45 + 0.55 * (k / (cones - 1));
      for (let i = 0; i < seg; i++) {
        const a = (i / seg) * Math.PI * 2 + k * 0.7, rr = r * (i % 2 ? 0.72 : 1);
        const c = Math.cos(a), s = Math.sin(a);
        mb.vert([c * rr, y0 - (i % 2 ? 0 : 0.035), s * rr], [c * 0.8, 0.55, s * 0.8], 1, ao * 0.85);
      }
      const apex = mb.vert([0, y0 + h, 0], [0, 1, 0], 1, Math.min(1, ao + 0.2));
      const under = mb.vert([0, y0 + 0.03, 0], [0, -1, 0], 1, ao * 0.5);
      for (let i = 0; i < seg; i++) {
        const a = base + i, b = base + ((i + 1) % seg);
        mb.tri(a, apex, b);
        mb.tri(a, b, under);
      }
    }
  } else if (type === 'poplar') {
    mb.cylinder(0.02, 0.012, 0, 0.4, 6, 0, 0.5, 0.8);
    const cc = [0, 0.57, 0];
    const aoFn = (p, cl) => clamp(0.5 + 0.6 * ((p[1] - 0.15) / 0.85), 0.4, 1) * (0.75 + 0.25 * clamp(cl / 0.13, 0, 1));
    mb.blob([0, 0.38, 0], 0.12, 0.2, 0.12, 11, ico, cc, aoFn);
    mb.blob([0.02, 0.6, -0.01], 0.13, 0.24, 0.13, 12, ico, cc, aoFn);
    mb.blob([-0.01, 0.82, 0.01], 0.09, 0.17, 0.09, 13, ico, cc, aoFn);
  } else {
    // oak / broadleaf
    mb.cylinder(0.04, 0.022, 0, 0.5, 7, 0, 0.45, 0.75);
    mb.cylinder(0.018, 0.008, 0.42, 0.62, 5, 0, 0.5, 0.6);
    const cc = [0, 0.64, 0];
    const aoFn = (p, cl) => clamp(0.45 + 0.65 * ((p[1] - 0.34) / 0.6), 0.35, 1) * (0.7 + 0.3 * clamp(cl / 0.34, 0, 1));
    mb.blob([0, 0.66, 0], 0.26, 0.22, 0.26, 1, ico, cc, aoFn);
    const n = 5;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + 0.4;
      mb.blob([Math.cos(a) * 0.19, 0.6 + (k % 2) * 0.07, Math.sin(a) * 0.19], 0.17, 0.15, 0.17, 2 + k, ico, cc, aoFn);
    }
    mb.blob([0.03, 0.84, -0.02], 0.17, 0.13, 0.17, 9, ico, cc, aoFn);
  }
  return mb;
}

function sphereMesh(lat = 14, lon = 20) {
  const mb = new MeshBuilder();
  for (let i = 0; i <= lat; i++) {
    const th = (i / lat) * Math.PI;
    for (let j = 0; j <= lon; j++) {
      const ph = (j / lon) * Math.PI * 2;
      const n = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      mb.vert(n, n);
    }
  }
  for (let i = 0; i < lat; i++)
    for (let j = 0; j < lon; j++) {
      const a = i * (lon + 1) + j, b = a + lon + 1;
      mb.tri(a, a + 1, b);
      mb.tri(b, a + 1, b + 1);
    }
  return mb;
}

function cylinderMesh(sides = 12) {
  const mb = new MeshBuilder();
  mb.cylinder(1, 1, 0, 1, sides);
  const top = mb.vert([0, 1, 0], [0, 1, 0]);
  const base = mb.pos.length / 3;
  for (let i = 0; i <= sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    mb.vert([Math.cos(a), 1, Math.sin(a)], [0, 1, 0]);
  }
  for (let i = 0; i < sides; i++) mb.tri(top, base + i + 1, base + i);
  return mb;
}

function flagMesh() {
  const mb = new MeshBuilder();
  const nx = 10, ny = 4;
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) mb.vert([i / nx, j / ny, 0], [0, 0, 1]);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      mb.tri(a, a + 1, a + nx + 1);
      mb.tri(a + 1, a + nx + 2, a + nx + 1);
    }
  return mb;
}

// ---------------------------------------------------------------------------------------------- renderer
export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('This game needs WebGL2, which your browser does not provide.');
    this.gl = gl;
    this.canvas = canvas;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.progs = {
      terrain: this.program(TERRAIN_VS, TERRAIN_FS),
      depth: this.program(DEPTH_VS, DEPTH_FS),
      sky: this.program(SKY_VS, SKY_FS),
      tree: this.program(TREE_VS, TREE_FS),
      treeDepth: this.program(TREE_DEPTH_VS, DEPTH_FS),
      water: this.program(WATER_VS, WATER_FS),
      basic: this.program(BASIC_VS, BASIC_FS),
      ribbon: this.program(RIBBON_VS, RIBBON_FS),
    };
    this.meshes = {
      sphere: this.upload(sphereMesh()),
      cylinder: this.upload(cylinderMesh()),
      flag: this.upload(flagMesh()),
    };
    this.treeTypes = {};
    for (const t of ['oak', 'pine', 'poplar']) this.treeTypes[t] = { mesh: this.upload(treeMesh(t)), inst: null, count: 0, vao: null };
    this.leafColors = {
      oak: [[0.038, 0.072, 0.016], [0.07, 0.085, 0.02]],
      pine: [[0.018, 0.042, 0.02], [0.03, 0.058, 0.026]],
      poplar: [[0.048, 0.088, 0.02], [0.062, 0.1, 0.024]],
    };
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
      gl.shaderSource(s, src);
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
    gl.bindVertexArray(null);
    return { vao, count: mb.idx.length, type: big ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, buffers: [pos, nrm, attr, ib] };
  }

  initShadows() {
    const gl = this.gl;
    this.shadowSize = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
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
    const T = this.terrain;
    if (T) {
      gl.deleteVertexArray(T.vao);
      for (const b of T.buffers) gl.deleteBuffer(b);
    }
    for (const w of this.waters || []) {
      gl.deleteVertexArray(w.vao);
      gl.deleteBuffer(w.buf);
    }
    for (const k in this.treeTypes) {
      const tt = this.treeTypes[k];
      if (tt.inst) gl.deleteBuffer(tt.inst);
      if (tt.vao) gl.deleteVertexArray(tt.vao);
      tt.inst = null; tt.vao = null; tt.count = 0;
    }
  }

  // ---------------------------------------------------------------- per-hole setup
  setHole(hole, course) {
    const gl = this.gl;
    this.disposeHole();
    this.hole = hole;
    const sky = course.sky;
    const az = sky.sunAzimuth * DEG, el = clamp(sky.sunElevation, 8, 80) * DEG;
    const sun = toGL(Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el));
    this.sunDir = sun;
    const warm = clamp((el / DEG - 8) / 30, 0, 1);
    this.sunColor = [3.0, 2.75 + 0.15 * warm, 2.3 + 0.35 * warm];
    this.clouds = clamp(sky.clouds ?? 0.35, 0, 1);
    this.haze = 0.6 + 1.6 * clamp(sky.haze ?? 0.35, 0, 1);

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
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) hgt[j * nx + i] = hole.height(xs[i], ys[j]);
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

    // ---- masks
    const pk = hole.packTextures();
    this.maskA = this.maskTexture(pk.A, pk.W, pk.H, this.maskA);
    this.maskB = this.maskTexture(pk.B, pk.W, pk.H, this.maskB);
    this.maskRect = [G.minX, G.minY, pk.W * G.res, pk.H * G.res];
    const tb = hole.line[1], ta = hole.line[0];
    const pinFrom = hole.line[hole.line.length - 2];
    const sd = [hole.pin.x - pinFrom[0], hole.pin.y - pinFrom[1]];
    const sl = Math.hypot(sd[0], sd[1]) || 1;
    this.stripe = [sd[0] / sl, sd[1] / sl];
    void ta; void tb;

    // ---- water planes
    this.waters = [];
    for (const wb of hole.waterBodies) {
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
      this.waters.push({ vao, buf });
    }

    // ---- trees (instanced per type)
    const groups = { oak: [], pine: [], poplar: [] };
    for (const t of hole.trees) (groups[t.type] || groups.oak).push(t);
    for (const k in groups) {
      const list = groups[k];
      const tt = this.treeTypes[k];
      if (!list.length) continue;
      const data = new Float32Array(list.length * 8);
      list.forEach((t, i) => {
        const g = toGL(t.x, t.y, t.z - 0.15);
        data.set([g[0], g[1], g[2], t.h, t.rot, t.tint, t.stretch, t.rot * 7.3], i * 8);
      });
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const m = tt.mesh;
      gl.bindBuffer(gl.ARRAY_BUFFER, m.buffers[0]);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, m.buffers[1]);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, m.buffers[2]);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
      const ibuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, ibuf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 32, 0); gl.vertexAttribDivisor(3, 1);
      gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 32, 16); gl.vertexAttribDivisor(4, 1);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.buffers[3]);
      gl.bindVertexArray(null);
      tt.vao = vao; tt.inst = ibuf; tt.count = list.length;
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
    pr = this.progs.treeDepth;
    gl.useProgram(pr);
    gl.uniformMatrix4fv(pr.u.uLightVP, false, this.lightVP);
    for (const k in this.treeTypes) {
      const tt = this.treeTypes[k];
      if (!tt.count) continue;
      gl.bindVertexArray(tt.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, tt.mesh.count, tt.mesh.type, 0, tt.count);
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
    }
  }

  drawBasic(mesh, model, color, { emissive = 0, alpha = 1, wave = 0 } = {}) {
    const gl = this.gl, pr = this.progs.basic;
    gl.uniformMatrix4fv(pr.u.uModel, false, model);
    gl.uniform3fv(pr.u.uColor, color);
    gl.uniform1f(pr.u.uEmissive, emissive);
    gl.uniform1f(pr.u.uAlpha, alpha);
    gl.uniform1f(pr.u.uWave, wave);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, mesh.type, 0);
  }

  // state: { ball:{x,y,z}|null, ballVisible, ballShadow:{x,y,h}, tracer:[[x,y,z],...], target:{x,y,r}|null, grid:0..1, time }
  render(state) {
    const gl = this.gl, hole = this.hole;
    if (!hole) return;
    this.time = state.time;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.6, 0.7, 0.85, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // sky
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    let pr = this.progs.sky;
    gl.useProgram(pr);
    this.common(pr);
    gl.uniformMatrix4fv(pr.u.uInvViewProj, false, m4.invert(this.viewProj));
    gl.uniform1f(pr.u.uClouds, this.clouds);
    gl.bindVertexArray(this.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);

    // terrain
    pr = this.progs.terrain;
    gl.useProgram(pr);
    this.common(pr);
    gl.uniform2f(pr.u.uPin, hole.pin.x, hole.pin.y);
    gl.uniform2fv(pr.u.uStripe, this.stripe);
    gl.uniform1f(pr.u.uGrid, state.grid || 0);
    const bs = state.ballShadow;
    if (bs && state.ballVisible) {
      const strength = clamp(1 - bs.h / 30, 0.15, 0.75);
      const r = Math.max(BALL_R * 1.4, this.pixelSize(bs.x, bs.y, bs.z, 3)) * (1 + bs.h * 0.02);
      gl.uniform4f(pr.u.uBallShadow, bs.x, bs.y, r, strength);
    } else gl.uniform4f(pr.u.uBallShadow, 0, 0, 0, 0);
    const tg = state.target;
    if (tg) {
      const r = Math.max(tg.r || 2, this.pixelSize(tg.x, tg.y, tg.z, 14));
      gl.uniform4f(pr.u.uTarget, tg.x, tg.y, r, tg.alpha ?? 0.85);
    } else gl.uniform4f(pr.u.uTarget, 0, 0, 0, 0);
    gl.bindVertexArray(this.terrain.vao);
    gl.drawElements(gl.TRIANGLES, this.terrain.count, gl.UNSIGNED_INT, 0);

    // trees
    gl.disable(gl.CULL_FACE);
    pr = this.progs.tree;
    gl.useProgram(pr);
    this.common(pr);
    const w = hole.wind;
    gl.uniform2f(pr.u.uWind, w.x, -w.y);
    for (const k in this.treeTypes) {
      const tt = this.treeTypes[k];
      if (!tt.count) continue;
      gl.uniform3fv(pr.u.uLeaf, this.leafColors[k][0]);
      gl.uniform3fv(pr.u.uLeaf2, this.leafColors[k][1]);
      gl.bindVertexArray(tt.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, tt.mesh.count, tt.mesh.type, 0, tt.count);
    }

    // objects
    pr = this.progs.basic;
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
      this.drawBasic(this.meshes.sphere, m4.trs(g[0], g[1] + (r - BALL_R), g[2], 0, r, r, r), [0.9, 0.9, 0.88], { emissive: r > BALL_R * 3 ? 0.35 : 0.05 });
    }

    // water (blended)
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (this.waters.length) {
      pr = this.progs.water;
      gl.useProgram(pr);
      this.common(pr);
      const sp = state.splash;
      if (sp && this.time - sp.t < 6) gl.uniform4f(pr.u.uSplash, sp.x, sp.y, this.time - sp.t, 1);
      else gl.uniform4f(pr.u.uSplash, 0, 0, 0, 0);
      for (const wv of this.waters) {
        gl.bindVertexArray(wv.vao);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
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
  }
}
