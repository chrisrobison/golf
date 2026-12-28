// Water surfaces and the splash spray. #else branch is the original water.
import { COMMON, PALETTE } from './common.js';
import { WIND_GLSL } from '../wind.js';

export const WATER_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj;
out vec3 vWorld;
void main() { vWorld = aPos; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

export const WATER_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${WIND_GLSL}
${PALETTE}
in vec3 vWorld;
uniform sampler2D uMaskA;
uniform sampler2D uMaskB;
uniform sampler2D uMaskD;      // water depth / 4 m
uniform sampler2D uReflect;    // mirrored scene, display colours
uniform float uReflectOn;
uniform vec2 uViewport;
uniform vec4 uMaskRect;
uniform vec4 uSplash;          // plan x, y, seconds since impact, strength
out vec4 outColor;

vec2 slopeAt(vec2 p) {         // analytic gradient of value noise
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  float a = hash12(i), b = hash12(i + vec2(1, 0)), c = hash12(i + vec2(0, 1)), d = hash12(i + vec2(1, 1));
  return du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx);
}

vec3 splash(vec3 c, vec2 plan) {
  if (uSplash.w <= 0.0) return c;
  float ds = length(plan - uSplash.xy), age = uSplash.z, rings = 0.0;
  for (int k = 0; k < 5; k++) {
    float r = age * 1.5 - float(k) * 0.4;
    if (r > 0.0) rings += smoothstep(0.10 + r * 0.03, 0.0, abs(ds - r)) * exp(-r * 0.6);
  }
  float foam = smoothstep(0.9, 0.0, ds) * exp(-age * 2.0) * (0.55 + 0.45 * vnoise(plan * 22.0));
  return mix(c, vec3(0.93), clamp((rings * 0.55 + foam) * uSplash.w, 0.0, 1.0));
}

void main() {
  vec2 plan = vec2(vWorld.x, -vWorld.z);
  vec2 uv = (plan - uMaskRect.xy) / uMaskRect.zw;
  float wm = texture(uMaskA, uv).a;
  float edge = smoothstep(0.3, 0.55, wm);
  if (edge < 0.01) discard;
  vec3 V = normalize(uCamPos - vWorld);
#ifdef WATER
  float depth = texture(uMaskD, uv).r * 4.0;
  float fp = length(fwidth(vWorld.xz));
  float spd = windSpeed();
  vec2 w = windDir(), side = vec2(-w.y, w.x);
  vec2 q = vec2(dot(vWorld.xz, w), dot(vWorld.xz, side));   // wave crests lie across the wind
  float t = uTime;
  float chop = 0.010 + 0.0065 * spd;
  vec2 g = slopeAt(q * vec2(0.55, 0.3) - vec2(t * (0.25 + spd * 0.09), 0.0)) * 1.0;
  g += slopeAt(q * vec2(1.7, 1.0) - vec2(t * (0.8 + spd * 0.2), t * 0.2)) * 0.6 * (1.0 - smoothstep(0.2, 0.9, fp));
  g += slopeAt(q * vec2(4.6, 3.3) + vec2(-t * 1.9, t * 0.7)) * 0.35 * (1.0 - smoothstep(0.06, 0.3, fp));
  g *= chop;
  vec2 gw = w * g.x + side * g.y;
  vec3 N = normalize(vec3(-gw.x, 1.0, -gw.y));
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  float shade = cloudShade(vWorld);

  vec3 light = ambient(vec3(0, 1, 0)) * 1.6 + uSunColor * max(uSunDir.y, 0.0) * 0.35 * shade;
  vec3 body = mix(uPal[12], uPal[13], smoothstep(0.05, 1.1, depth)) * light;
  vec3 c = tonemap(applyFog(body, vWorld));

  vec3 mirror;
  if (uReflectOn > 0.5) {
    vec2 at = gl_FragCoord.xy / uViewport + N.xz * vec2(0.5, 0.9) / (1.0 + length(uCamPos - vWorld) * 0.04);
    mirror = texture(uReflect, clamp(at, 0.001, 0.999)).rgb;
  } else {
    // cheap stand-in: sky above a ragged dark treeline
    float line = 0.025 + 0.05 * vnoise(vec2(atan(R.z, R.x) * 40.0, 3.0));
    vec3 sky = skyColor(normalize(vec3(R.x, max(R.y, 0.14), R.z)));
    vec3 bank = vec3(0.020, 0.038, 0.022) * light * 1.5;
    mirror = tonemap(applyFog(mix(bank, sky, smoothstep(line - 0.015, line + 0.04, R.y)), vWorld));
  }
  // capped and tinted so a hazard still reads as water at grazing angles
  c = mix(c, mirror * vec3(0.72, 0.86, 1.0), clamp(fres + 0.10, 0.0, 0.66));
  c += uSunColor * pow(max(dot(R, uSunDir), 0.0), 260.0) * 0.35 * shade;

  // broken foam where the water is only a few centimetres deep
  float shore = (1.0 - smoothstep(0.015, 0.11, depth)) * smoothstep(0.35, 0.6, wm);
  float froth = smoothstep(0.45, 0.75, vnoise(plan * 4.0 - vec2(w.x, -w.y) * t * 0.5) + 0.15 * sin(t * 1.3 + plan.x * 0.7 + plan.y * 0.9));
  c = mix(c, vec3(0.78, 0.82, 0.80) * (0.55 + 0.45 * shade), shore * froth * clamp(spd / 5.0, 0.25, 0.75));
  float alpha = edge * mix(0.62, 0.98, smoothstep(0.02, 0.45, depth));
  outColor = vec4(splash(c, plan), alpha);
#else
  float deep = texture(uMaskB, uv).a;
  vec2 p = plan * 0.9;
  float e = 0.15;
  float t = uTime * 0.6;
  float h0 = vnoise(p + vec2(t, t * 0.7)) + 0.5 * vnoise(p * 2.3 - vec2(t * 1.3, 0.0));
  float hx = vnoise(p + vec2(e, 0) + vec2(t, t * 0.7)) + 0.5 * vnoise((p + vec2(e, 0)) * 2.3 - vec2(t * 1.3, 0.0));
  float hy = vnoise(p + vec2(0, e) + vec2(t, t * 0.7)) + 0.5 * vnoise((p + vec2(0, e)) * 2.3 - vec2(t * 1.3, 0.0));
  vec3 N = normalize(vec3(-(hx - h0) * 0.35, 1.0, (hy - h0) * 0.35));
  vec3 R = reflect(-V, N);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  vec3 refl = skyColor(normalize(vec3(R.x, max(R.y, 0.02), R.z)));
  vec3 body = mix(vec3(0.03, 0.07, 0.06), vec3(0.008, 0.03, 0.045), smoothstep(0.5, 0.95, deep));
  vec3 c = mix(body, refl, clamp(fres, 0.0, 1.0));
  c += uSunColor * pow(max(dot(R, uSunDir), 0.0), 350.0) * 2.5;
  c = applyFog(c, vWorld);
  float alpha = edge * mix(0.75, 0.96, smoothstep(0.5, 0.9, deep));
  outColor = vec4(splash(tonemap(c), plan), alpha);
#endif
}`;

// droplets thrown up by a ball hitting water: ballistic points computed from the impact age
export const SPRAY_VS = /* glsl */ `#version 300 es
uniform mat4 uViewProj;
uniform vec3 uOrigin;        // GL
uniform float uAge;
uniform float uPx;           // device pixels per radian
uniform vec3 uCamPos;
out float vFade;
float h(float n) { return fract(sin(n * 91.345) * 47453.21); }
void main() {
  float i = float(gl_VertexID);
  float a = h(i) * 6.2831853, out_ = 0.15 + h(i + 0.3) * 1.3, up = 1.2 + h(i + 0.7) * 3.4;
  float age = max(uAge - h(i + 0.9) * 0.08, 0.0);
  vec3 p = uOrigin + vec3(cos(a) * out_ * age, up * age - 4.9 * age * age, sin(a) * out_ * age);
  if (p.y < uOrigin.y || age <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  vFade = 1.0 - smoothstep(0.5, 1.2, uAge);
  gl_Position = uViewProj * vec4(p, 1.0);
  gl_PointSize = clamp((0.035 + 0.05 * h(i + 0.5)) * uPx / length(p - uCamPos), 1.5, 24.0);
}`;

export const SPRAY_FS = /* glsl */ `#version 300 es
precision mediump float;
in float vFade;
out vec4 outColor;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  outColor = vec4(0.92, 0.95, 0.97, vFade * (1.0 - smoothstep(0.3, 0.5, d)) * 0.85);
}`;
