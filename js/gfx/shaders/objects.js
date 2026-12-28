// Lit solids (ball, flag, stakes) and the tracer ribbon.
import { COMMON } from './common.js';

export const BASIC_VS = /* glsl */ `#version 300 es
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

export const BASIC_FS = /* glsl */ `#version 300 es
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
#ifdef LIGHT
  vec3 amb = ambient(N) * 1.25; // the ball and flag must stay bright in shade
#else
  vec3 amb = mix(vec3(0.2, 0.22, 0.16), vec3(0.45, 0.55, 0.75), N.y * 0.5 + 0.5) * 0.6;
#endif
  vec3 V = normalize(uCamPos - vWorld);
  float spec = pow(max(dot(reflect(-uSunDir, N), V), 0.0), 40.0) * 0.4;
  vec3 c = uColor * (uSunColor * ndl + amb) + uSunColor * spec * 0.3;
  c = mix(c, uColor * 1.6, uEmissive);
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
