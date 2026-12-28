// Boulders, distant ridges and the sea.
import { COMMON, SHADOW_FN, PALETTE } from './common.js';

export const LAND_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
uniform mat4 uViewProj;
uniform mat4 uLightVP;
out vec3 vWorld; out vec3 vNormal; out vec3 vColor; out vec4 vShadow;
void main() {
  vWorld = aPos; vNormal = aNormal; vColor = aColor;
  vShadow = uLightVP * vec4(aPos + aNormal * 0.08, 1.0);
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

export const LAND_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${SHADOW_FN}
in vec3 vWorld; in vec3 vNormal; in vec3 vColor; in vec4 vShadow;
uniform float uFar;          // 1: distant scenery, 0: boulders near the hole
out vec4 outColor;
void main() {
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing && uFar < 0.5) N = -N;
  float speck = vnoise(vWorld.xz * mix(9.0, 0.035, uFar) + vWorld.y * mix(7.0, 0.05, uFar));
  float grit = vnoise(vWorld.xz * mix(31.0, 0.14, uFar) + vWorld.y * mix(23.0, 0.11, uFar));
  vec3 col = vColor * (0.62 + 0.5 * speck + 0.26 * grit);
  float sh = uFar > 0.5 ? 1.0 : shadowAt(vShadow) * cloudShade(vWorld);
  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 lit = col * (uSunColor * ndl * sh + ambient(N) * (uFar > 0.5 ? 1.25 : 1.0));
  // distant ridges keep a silhouette: haze them as if closer than they are
  vec3 p = mix(vWorld, uCamPos + (vWorld - uCamPos) * 0.55, uFar);
  lit = applyFog(lit, p);
  outColor = vec4(tonemap(lit), 1.0);
}`;

export const SEA_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj;
out vec3 vWorld;
void main() { vWorld = aPos; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

export const SEA_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${PALETTE}
in vec3 vWorld;
uniform vec3 uShore;         // seaward direction (plan) and offset of the cliff top
out vec4 outColor;
void main() {
  vec3 V = normalize(uCamPos - vWorld);
  float dist = length(uCamPos - vWorld), t = uTime;
  vec2 p = vWorld.xz;
  vec2 g = vec2(vnoise(p * 0.11 + vec2(t * 0.35, 0.0)) - 0.5, vnoise(p * 0.09 - vec2(0.0, t * 0.28)) - 0.5) * 0.22
         + vec2(vnoise(p * 0.45 - t * 0.7) - 0.5, vnoise(p * 0.5 + t * 0.6) - 0.5) * 0.14 * (1.0 - smoothstep(150.0, 700.0, dist));
  vec3 N = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  vec3 body = uPal[13] * (ambient(vec3(0, 1, 0)) * 2.2 + uSunColor * max(uSunDir.y, 0.0) * 0.5);
  vec3 c = mix(body, skyColor(normalize(vec3(R.x, max(R.y, 0.08), R.z))) * vec3(0.55, 0.72, 0.92), clamp(fres + 0.06, 0.0, 0.6));
  c += uSunColor * pow(max(dot(R, uSunDir), 0.0), 120.0) * 0.5;
  // surf breaking along the foot of the cliff
  float s = vWorld.x * uShore.x - vWorld.z * uShore.y - uShore.z;
  float surf = (1.0 - smoothstep(55.0, 120.0, s)) * smoothstep(0.48, 0.72, vnoise(p * 0.12 + vec2(sin(t * 0.5), t * 0.2)) * 0.7 + vnoise(p * 0.5) * 0.4);
  c = mix(c, vec3(0.62, 0.66, 0.68), surf);
  c = applyFog(c, uCamPos + (vWorld - uCamPos) * 0.7);
  outColor = vec4(tonemap(c), 1.0);
}`;
