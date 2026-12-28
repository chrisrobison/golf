// Terrain and shadow-depth shaders. Materials live in turf.js.
import { CUP_R } from '../../physics.js';
import { COMMON, SHADOW_FN } from './common.js';
import { SURFACE_COMMON, LEGACY_SURFACE, TURF_SURFACE } from './turf.js';

export const TERRAIN_VS = /* glsl */ `#version 300 es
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

export const TERRAIN_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${SHADOW_FN}
${SURFACE_COMMON}
#ifdef TURF
${TURF_SURFACE}
#else
${LEGACY_SURFACE}
#endif
in vec3 vWorld; in vec3 vNormal; in vec4 vShadow;
uniform vec2 uPin;          // plan
uniform float uGrid;        // putting grid opacity
uniform vec4 uBallShadow;   // plan x, y, radius, strength
uniform vec4 uTarget;       // plan x, y, radius, alpha
uniform sampler2D uMaskD;    // canopy occlusion in g
out vec4 outColor;

void main() {
  vec2 plan = vec2(vWorld.x, -vWorld.z);
  vec3 N = normalize(vNormal);             // true ground normal
  vec3 V = normalize(uCamPos - vWorld);
  float fp = length(fwidth(plan));         // metres per pixel
  Surf s = surfaceAt(plan, N, V, fp);

#ifdef TURF
  if (uGround.z > 0.0) { // exposed rock on cliffs and steep banks
    float steep = smoothstep(0.16, 0.34, 1.0 - N.y + (vnoise(plan * 0.35) - 0.5) * 0.1) * uGround.z * (1.0 - s.green);
    s.col = mix(s.col, uPal[11] * (0.65 + 0.5 * vnoise(vec2(plan.x + plan.y, vWorld.y * 5.0) * 0.4) + 0.3 * vnoise(plan * 2.0)), steep);
  }
#endif

#ifdef AO
  float canopy = texture(uMaskD, (plan - uMaskRect.xy) / uMaskRect.zw).g * (1.0 - s.green);
  s.ao *= 1.0 - 0.45 * canopy;
  s.col *= 1.0 - 0.16 * canopy;
#endif

  // lighting
  float sh = shadowAt(vShadow) * cloudShade(vWorld);
  // ball shadow (soft blob, follows the ground)
  float bd = length(plan - uBallShadow.xy);
  sh *= 1.0 - uBallShadow.w * smoothstep(uBallShadow.z, uBallShadow.z * 0.35, bd);
#ifdef LIGHT
  float ndl = max((dot(s.N, uSunDir) + s.wrap) / (1.0 + s.wrap), 0.0);
  vec3 lit = s.col * (uSunColor * ndl * sh * s.sun + ambient(N) * (0.8 + 0.2 * sh) * s.ao);
  // turf sheen: stronger at grazing angles and looking into the sun
  float into = 0.6 + 1.4 * pow(max(dot(-V, uSunDir), 0.0), 3.0);
  lit += pow(1.0 - max(dot(N, V), 0.0), 4.0) * s.sheen * into * uSunColor * (0.35 + 0.65 * sh) * s.col * 4.0;
#else
  float ndl = max(dot(s.N, uSunDir), 0.0);
  vec3 amb = mix(vec3(0.16, 0.19, 0.11), vec3(0.42, 0.55, 0.78), N.y * 0.5 + 0.5) * 0.55;
  vec3 lit = s.col * (uSunColor * ndl * sh * s.sun + amb * (0.65 + 0.35 * sh) * s.ao);
  // soft sheen on short grass at grazing angles
  float sheen = pow(1.0 - max(dot(N, V), 0.0), 4.0) * s.sheen;
  lit += sheen * uSunColor * sh * s.col * 4.0;
#endif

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
    float onGreen = max(s.green, s.fringe * 0.6);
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

export const DEPTH_VS = /* glsl */ `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uLightVP;
void main() { gl_Position = uLightVP * vec4(aPos, 1.0); }`;

export const DEPTH_FS = /* glsl */ `#version 300 es
precision mediump float;
void main() {}`;
