// Instanced grass: blade clumps bent by wind, thinned by distance and flattened around the ball.
// Albedos match the turf materials in turf.js so blades blend into the ground they grow from.
import { COMMON, NOISE, SHADOW_FN, PALETTE } from './common.js';
import { WIND_GLSL } from '../wind.js';

export const GRASS_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location=0) in vec4 aBlade;   // root offset x, z (clump radius units), t along blade, side -1..1
layout(location=1) in vec3 aLean;    // lean x, z, relative height
layout(location=3) in vec4 iPos;     // GL x, y, z, height
layout(location=4) in vec4 iParam;   // rank, random, kind, width scale
layout(location=5) in vec2 iNormal;  // ground normal x, z
uniform mat4 uViewProj;
uniform mat4 uLightVP;
uniform vec3 uCamPos;
uniform float uTime;
uniform vec4 uRange;                 // near fade-in start, end, far fade-out start, end (m)
uniform vec4 uShape;                 // clump radius, blade half width, min half width per metre, short-turf reach
uniform float uBorn;                 // chunk creation time, for fading in late chunks
uniform vec4 uBall;                  // GL x, z, direction to camera x, z
uniform vec4 uAim;                   // GL x, z of the aim segment's end, length of capsule toward camera, on
uniform float uAimCap;               // blade height allowed on the aim line (m)
uniform vec2 uCup;                   // GL x, z
uniform vec4 uMow;
uniform vec2 uMowDir;
uniform vec2 uStripe;
${NOISE}${WIND_GLSL}${PALETTE}
out vec3 vWorld; out vec3 vNormal; out vec3 vColor; out vec4 vShadow; out float vT;

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 e = b - a;
  return length(p - a - e * clamp(dot(p - a, e) / max(dot(e, e), 1e-4), 0.0, 1.0));
}

void main() {
  int kind = int(iParam.z + 0.5);
  vec3 root = iPos.xyz;
  float dist = length(root - uCamPos);
  float reach = kind < 3 ? uShape.w : 1.0;
  float vis = smoothstep(uRange.x, uRange.y, dist) * (1.0 - smoothstep(uRange.z * reach, uRange.w * reach, dist));
  vis *= clamp((uTime - uBorn) / 0.5, 0.0, 1.0);
  float grow = clamp((vis * 1.2 - iParam.x) * 5.0, 0.0, 1.0);
  if (grow <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }

  float yaw = iParam.y * 6.2831853;
  mat2 R = mat2(cos(yaw), sin(yaw), -sin(yaw), cos(yaw));
  vec2 offset = R * aBlade.xy * uShape.x;
  vec2 lean = R * aLean.xy;
  // mown turf lies along the mowing direction
  if (kind < 3) lean = lean * 0.35 + vec2(uMowDir.x, -uMowDir.y) * 0.45;
  float h = iPos.w * aLean.z * grow;
  float w = kind == 6 ? 0.45 : kind == 8 ? 0.8 : kind == 9 ? 2.2 : 1.0;
  vec2 base = root.xz + offset;

  // keep the ball, its sight line, the aim line and the cup clear
  float cap = 1e3;
  vec2 ball = uBall.xy;
  float db = segDist(base, ball, ball + uBall.zw * uAim.z);
  cap = min(cap, 0.012 + max(db - 0.14, 0.0) * 0.26);
  if (uAim.w > 0.0) cap = min(cap, uAimCap + max(segDist(base, ball, uAim.xy) - 0.12, 0.0) * 0.6);
  cap = min(cap, 0.008 + max(length(base - uCup) - 0.5, 0.0) * 0.05);
  h = min(h, cap);

  float t = aBlade.z;
  float windy = windSpeed();
  vec2 wdir = windDir();
  float gust = windGust(base, uTime);
  float flutter = sin(uTime * (2.2 + iParam.y * 1.5) + base.x * 1.7 + base.y * 2.3);
  vec2 bend = lean * 0.55 + wdir * windy * (0.02 + 0.07 * gust) + vec2(flutter, -flutter) * 0.02 * min(windy, 6.0) * 0.4;
  vec3 spine = vec3(base.x, root.y, base.y);
  spine.xz += bend * h * t * t;
  spine.y += h * t * (1.0 - 0.18 * dot(bend, bend) * t);
  // blades stay at least a pixel or so wide at any distance
  vec2 across = normalize(vec2(-(uCamPos.z - root.z), uCamPos.x - root.x) + 1e-5);
  float half_ = max(uShape.y * iParam.w * w, dist * uShape.z) * (1.0 - t * 0.85) * min(grow * 2.0, 1.0);
  if (kind == 8 && t > 0.9) half_ = max(0.012, dist * 0.0011);
  vec3 p = spine;
  p.xz += across * aBlade.w * half_;
  vec3 N = normalize(vec3(iNormal.x, sqrt(max(1.0 - dot(iNormal, iNormal), 0.0)), iNormal.y));

  // colour
  vec2 plan = vec2(root.x, -root.z);
  float macro = fbm3(mat2(0.825, 0.565, -0.565, 0.825) * plan * 0.016) - 0.5;
  float patchy = fbm3(mat2(-0.505, 0.863, -0.863, -0.505) * plan * 0.07 + 9.0) - 0.5;
  float med = vnoise(plan * 0.55) - 0.5;
  vec3 col;
  if (kind == 0) col = uPal[7] * (1.0 + med * 0.08);
  else if (kind == 1) col = uPal[6] * (1.0 + med * 0.05);
  else if (kind == 2) {
    float st = 0.0;
#ifdef MOW
    float a = dot(plan, uMowDir), b = dot(plan, vec2(uMowDir.y, -uMowDir.x)), k = 3.14159265 / uMow.y;
    if (uMow.x > 0.5 && uMow.x < 1.5) st = clamp(sin(a * k) * 8.0, -1.0, 1.0);
    else if (uMow.x > 1.5 && uMow.x < 2.5) st = clamp(sin(a * k) * 8.0, -1.0, 1.0) * clamp(sin(b * k) * 8.0, -1.0, 1.0);
    else if (uMow.x > 2.5) st = clamp(sin((a + 0.55 * uMow.y * sin(b * k / 3.0)) * k) * 8.0, -1.0, 1.0);
#endif
    vec2 vp = normalize(vec2(uCamPos.x - root.x, root.z - uCamPos.z) + 1e-5);
    col = uPal[5] * (1.0 + st * (0.105 - 0.045 * dot(vp, uMowDir)));
    col = mix(col, col * vec3(1.18, 1.03, 0.85), clamp(patchy * 1.6 + macro, 0.0, 1.0) * 0.55) * (1.0 + macro * 0.16 + med * 0.07);
  } else if (kind == 3) col = uPal[4] * (1.0 + macro * 0.25 + med * 0.10);
  else {
    col = mix(uPal[0], uPal[1], clamp(0.5 + macro * 1.3 + patchy * 0.9, 0.0, 1.0));
    if (kind >= 5) col = mix(col, uPal[2] * vec3(1.136, 1.188, 1.222), 0.6);
    col *= 1.0 + med * 0.2;
    float straw = smoothstep(0.62, 0.88, fbm3(plan * 0.05 + 40.0));
    float dry = (straw * 0.35 + step(0.86, fract(iParam.y * 7.13 + aLean.z * 3.7)) * 0.45) * uGround.y;
    col = mix(col, uPal[3], clamp(dry, 0.0, 1.0));
    if (kind == 6) col = mix(uPal[1] * vec3(1.214, 0.836, 1.154), uPal[3] * vec3(1.467, 1.36, 1.458), t);
    if (kind == 7) col = mix(uPal[1] * vec3(1.071, 0.773, 1.077), uPal[3] * vec3(1.533, 1.44, 1.563), clamp(t * 0.9 + iParam.y * 0.35 - 0.2, 0.0, 1.0));
    if (kind == 9) col = mix(vec3(0.050, 0.080, 0.026), t > 0.8 && iParam.y > 0.55 ? vec3(0.20, 0.10, 0.04) : vec3(0.16, 0.17, 0.060), t);
    if (kind == 8 && t > 0.9) col = iParam.y > 0.5 ? vec3(0.75, 0.72, 0.62) : vec3(0.70, 0.45, 0.03);
  }
  col *= mix(0.72, 1.30, t) * (0.9 + 0.2 * fract(iParam.y * 13.7 + aBlade.x));

  vWorld = p; vNormal = N; vColor = col; vT = t;
  vShadow = uLightVP * vec4(root + N * 0.14, 1.0);
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

export const GRASS_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${SHADOW_FN}
in vec3 vWorld; in vec3 vNormal; in vec3 vColor; in vec4 vShadow; in float vT;
uniform vec4 uBallShadow;   // plan x, y, radius, strength
out vec4 outColor;
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCamPos - vWorld);
  float sh = shadowAt(vShadow) * cloudShade(vWorld);
  float bd = length(vec2(vWorld.x, -vWorld.z) - uBallShadow.xy);
  sh *= 1.0 - uBallShadow.w * smoothstep(uBallShadow.z, uBallShadow.z * 0.35, bd);
  float ndl = max(dot(N, uSunDir), 0.0);
  float trans = pow(max(dot(-V, uSunDir), 0.0), 3.0) * 0.45 * vT;
  vec3 lit = vColor * (uSunColor * (ndl + trans) * sh + ambient(N) * (0.8 + 0.2 * sh));
  lit = applyFog(lit, vWorld);
  outColor = vec4(tonemap(lit), 1.0);
}`;
