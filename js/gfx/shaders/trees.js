// Instanced trees and their shadow pass.
import { COMMON, NOISE, SHADOW_FN } from './common.js';
import { WIND_GLSL } from '../wind.js';

export const TREE_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aAttr;        // part (0 trunk, 1 foliage), ambient occlusion
layout(location=3) in vec4 iPos;         // GL x, y, z, height
layout(location=4) in vec4 iParam;       // yaw, tint, stretch, age 0..1
layout(location=5) in vec2 aUV;          // leaf texture (generated models only)
uniform highp float uCutoff;                   // leaf alpha cutoff, 0 when untextured
uniform mat4 uViewProj;
uniform mat4 uLightVP;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uSway;                     // flexibility of this plant
uniform vec4 uFade;                      // LOD fade in start/end, fade out start/end (m)
${NOISE}${WIND_GLSL}
out vec3 vWorld; out vec3 vNormal; out vec3 vLocal; out vec2 vAttr; out float vTint; out vec4 vShadow;
out float vAge; out vec2 vFade; out vec2 vUV;
void main() {
  float dist = length(iPos.xyz - uCamPos);
  vFade = vec2(smoothstep(uFade.x, uFade.y, dist), smoothstep(uFade.z, uFade.w, dist));
  if (vFade.x <= 0.0 || vFade.y >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 p = aPos;
  p.xz *= mix(1.0, iParam.z, uCutoff > 0.0 ? max(aAttr.x, smoothstep(0.12, 0.35, p.y)) : aAttr.x);
  vUV = aUV;
  float c = cos(iParam.x), s = sin(iParam.x);
  vec3 r = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  vec3 n = vec3(c * aNormal.x + s * aNormal.z, aNormal.y, -s * aNormal.x + c * aNormal.z);
  float phase = iParam.w * 6.2831853, wind = windSpeed() * uSway, k = p.y * p.y;
  float gust = windGust(iPos.xz, uTime);
  float swing = sin(uTime * 1.3 + phase);
  r.xz += windDir() * wind * k * (0.0007 + 0.0016 * gust + 0.0005 * swing);
  // leaves and twigs flutter
  float f = sin(uTime * (4.0 + gust * 3.0) + dot(aPos, vec3(41.0, 29.0, 53.0)) + phase);
  r += vec3(f, f * 0.5, -f) * aAttr.x * wind * 0.00045 * (0.4 + gust);
  vec3 wp = iPos.xyz + r * iPos.w;
  vWorld = wp; vNormal = n; vLocal = aPos; vAttr = aAttr; vTint = iParam.y; vAge = iParam.w;
  vShadow = uLightVP * vec4(wp + n * 0.35, 1.0);
  gl_Position = uViewProj * vec4(wp, 1.0);
}`;

export const TREE_DEPTH_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=2) in vec2 aAttr;
layout(location=3) in vec4 iPos;
layout(location=4) in vec4 iParam;
layout(location=5) in vec2 aUV;
uniform highp float uCutoff;
uniform mat4 uLightVP;
out vec2 vUV; out float vPart;
void main() {
  vUV = aUV; vPart = aAttr.x;
  vec3 p = aPos; p.xz *= mix(1.0, iParam.z, uCutoff > 0.0 ? max(aAttr.x, smoothstep(0.12, 0.35, p.y)) : aAttr.x);
  float c = cos(iParam.x), s = sin(iParam.x);
  vec3 r = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  gl_Position = uLightVP * vec4(iPos.xyz + r * iPos.w, 1.0);
}`;

const LEAF_GLSL = /* glsl */ `
uniform sampler2D uLeafTex;
uniform highp float uCutoff;
in vec2 vUV;
vec4 leafTexel() {
  vec4 t = texture(uLeafTex, vUV);
  vec2 d = fwidth(vUV) * 512.0;
  t.a *= 1.0 + max(log2(max(d.x, d.y)), 0.0) * 0.25;
  return t;
}`;

export const TREE_DEPTH_FS = /* glsl */ `#version 300 es
precision mediump float;
${LEAF_GLSL}
in float vPart;
void main() {
  if (uCutoff > 0.0 && vPart > 0.5 && leafTexel().a < uCutoff) discard;
}`;

export const TREE_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${SHADOW_FN}
in vec3 vWorld; in vec3 vNormal; in vec3 vLocal; in vec2 vAttr; in float vTint; in vec4 vShadow;
in float vAge; in vec2 vFade;
uniform vec3 uBark;
uniform vec3 uLeaf;
uniform vec3 uLeaf2;
${LEAF_GLSL}
out vec4 outColor;
void main() {
  // complementary screen-door cross-fade between levels of detail
  // interleaved gradient noise: a finer, more even pattern than white noise
  float cut = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (cut >= vFade.x || cut < vFade.y) discard;
  bool card = uCutoff > 0.0 && vAttr.x > 0.5;
  vec4 leaf = vec4(0.5);
  if (card) { leaf = leafTexel(); if (leaf.a < uCutoff) discard; }
  vec3 N = normalize(vNormal);
  // leaf cards carry rounded crown normals, which must not be flipped per side
  if (!card && vAttr.x > 0.5 && !gl_FrontFacing && dot(N, uCamPos - vWorld) < 0.0) N = reflect(N, normalize(uCamPos - vWorld));
  vec3 col;
  float ao = vAttr.y;
  if (vAttr.x < 0.5) {
    col = uBark * (0.8 + 0.4 * vnoise(vLocal.xy * vec2(40.0, 6.0)));
  } else {
    col = mix(uLeaf, uLeaf2, vTint);
    float clump = vnoise(vLocal.xz * 22.0 + vLocal.y * 17.0) * 0.6 + vnoise(vLocal.xy * 55.0) * 0.4;
    col *= card ? leaf.rgb * 2.0 : vec3(0.7 + 0.6 * clump);
    col *= mix(vec3(1.12, 1.08, 0.9), vec3(0.88, 0.92, 0.98), vAge);  // young growth is brighter
    if (!card) ao *= 0.8 + 0.2 * clump;
  }
  float sh = shadowAt(vShadow) * cloudShade(vWorld);
  float wrap = vAttr.x > 0.5 ? 0.45 : 0.1;
  float ndl = max((dot(N, uSunDir) + wrap) / (1.0 + wrap), 0.0);
  vec3 V = normalize(uCamPos - vWorld);
  float trans = vAttr.x * pow(max(dot(-V, uSunDir), 0.0), 3.0) * 0.35;
#ifdef LIGHT
  vec3 amb = ambient(N) * (vAttr.x > 0.5 ? 1.9 : 2.6) + uAmbGround * 0.7; // sky light filtering through the canopy
  ao = mix(ao, 1.0, 0.18);
#else
  vec3 amb = mix(vec3(0.15, 0.17, 0.1), vec3(0.4, 0.52, 0.75), N.y * 0.5 + 0.5) * 0.6;
#endif
#ifdef LIGHT
  sh = mix(sh, 1.0, 0.15 * vAttr.x);  // some sun leaks through neighbouring crowns
#endif
  vec3 lit = col * (uSunColor * (ndl * sh + trans) + amb) * ao;
  lit = applyFog(lit, vWorld);
  outColor = vec4(tonemap(lit), 1.0);
}`;
