// Lit solids (ball, flag, stakes) and the tracer ribbon.
import { COMMON } from './common.js';

export const BASIC_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
uniform mat4 uViewProj;
uniform mat4 uModel;
uniform float uWave;
uniform float uTime;
out vec3 vWorld; out vec3 vNormal; out vec3 vLocal;
void main() {
  vec3 p = aPos; vec3 n = aNormal;
  if (uWave > 0.0) {
    float w = sin(p.x * 7.0 - uTime * 9.0 * uWave) * 0.09 * p.x * min(uWave, 1.5) + sin(p.x * 13.0 - uTime * 14.0) * 0.02 * p.x;
    p.z += w;
    p.y -= (1.0 - min(uWave, 1.0)) * p.x * 0.35;
    n = normalize(vec3(-cos(p.x * 7.0 - uTime * 9.0) * 0.5 * p.x, 0.0, 1.0));
  }
  vLocal = p;
  vec4 wp = uModel * vec4(p, 1.0);
  vWorld = wp.xyz;
  vNormal = mat3(uModel) * n;
  gl_Position = uViewProj * wp;
}`;

export const BASIC_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
in vec3 vWorld; in vec3 vNormal; in vec3 vLocal;
uniform float uDimples;                  // 1 for the golf ball
uniform vec3 uColor;
uniform float uEmissive;
uniform float uAlpha;
out vec4 outColor;

// 336 dimples on a Fibonacci spiral. Returns the offset from this point of the unit sphere to the nearest
// dimple centre; only the turns of the spiral at about the same height need searching.
const int DIMPLES = 336;
vec3 nearestDimple(vec3 p) {
  int mid = int((1.0 - p.y) * 0.5 * float(DIMPLES));
  vec3 best = vec3(2.0);
  for (int i = max(mid - 22, 0); i < min(mid + 23, DIMPLES); i++) {
    float y = 1.0 - (2.0 * float(i) + 1.0) / float(DIMPLES);
    float a = 2.3999632 * float(i);
    vec3 d = vec3(cos(a) * sqrt(1.0 - y * y), y, sin(a) * sqrt(1.0 - y * y)) - p;
    if (dot(d, d) < dot(best, best)) best = d;
  }
  return best;
}

void main() {
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;
  float cavity = 1.0;
  if (uDimples > 0.0) {
    vec3 p = normalize(vLocal);
    // fade out as dimples approach the size of a pixel, where they would only shimmer
    float fade = 1.0 - smoothstep(0.06, 0.16, length(fwidth(p)));
    if (fade > 0.0) {
      vec3 d = nearestDimple(p);
      d -= p * dot(d, p);
      float x = length(d) / 0.092;              // 0 at the centre of the dimple, 1 at its rim
      float inside = (1.0 - smoothstep(0.85, 1.05, x)) * fade;
      // the bowl's walls face its centre (the ball is never rotated or unevenly scaled)
      N = normalize(N + d / 0.092 * inside * 0.85);
      cavity = 1.0 - 0.14 * inside * (1.0 - 0.5 * x * x);
    }
  }
  float ndl = max(dot(N, uSunDir), 0.0);
#ifdef LIGHT
  vec3 amb = ambient(N) * 1.25; // the ball and flag must stay bright in shade
#else
  vec3 amb = mix(vec3(0.2, 0.22, 0.16), vec3(0.45, 0.55, 0.75), N.y * 0.5 + 0.5) * 0.6;
#endif
  vec3 V = normalize(uCamPos - vWorld);
  float spec = pow(max(dot(reflect(-uSunDir, N), V), 0.0), 40.0) * 0.4;
  vec3 c = (uColor * (uSunColor * ndl + amb) + uSunColor * spec * 0.3) * cavity;
  c = mix(c, uColor * 1.6 * cavity, uEmissive);
  c = mix(c, applyFog(c, vWorld), 1.0 - 0.85 * uFogColor.a); // ball, flag and stakes stay readable in fog
  outColor = vec4(tonemap(c), uAlpha);
}`;

export const RIBBON_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in float aAlpha;
uniform mat4 uViewProj;
out float vAlpha;
void main() { vAlpha = aAlpha; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

export const RIBBON_FS = /* glsl */ `#version 300 es
precision mediump float;
in float vAlpha;
uniform vec3 uColor;
out vec4 outColor;
void main() { outColor = vec4(uColor, vAlpha); }`;
