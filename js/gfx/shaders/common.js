// Shared GLSL chunks: uniforms, noise, sky, haze, output transform and shadow lookup.
// #ifdef flags come from gfx/settings.js; each #else branch is the original look.

export const NOISE = /* glsl */ `
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y); }
float fbm3(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.07 + 13.7; a *= 0.5; } return s / 0.875; }
float fbm5(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s / 0.97; }
`;

// terrain colours by biome, indexed as PALETTE_KEYS in js/biomes.js:
// 0 rough 1 roughAlt 2 deep 3 dry 4 firstCut 5 fairway 6 tee 7 fringe 8 green 9 sand 10 soil 11 rock 12,13 water
export const PALETTE = /* glsl */ `
uniform vec3 uPal[14];
uniform vec4 uGround;      // bare soil share of rough, dryness, rock on steep slopes, unused
`;

export const COMMON = /* glsl */ `
uniform vec3 uSunDir;      // toward the sun (GL space)
uniform vec3 uSunColor;
uniform vec3 uCamPos;
uniform float uHaze;
uniform float uTime;
uniform vec3 uAmbSky;
uniform vec3 uAmbGround;
uniform float uExposure;
uniform float uWarmth;     // 0 high sun .. 1 low sun
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uHorizonWarm;
uniform float uOvercast;
uniform vec4 uFog;         // density per metre, height falloff (m), start (m), base height
uniform vec4 uFogColor;    // rgb; a = 0 takes the colour from the sky
uniform vec2 uCloud;       // coverage, ground shadow strength
uniform vec2 uCloudOff;    // GL xz drift, moved by the wind
${NOISE}vec3 skyColor(vec3 d) {
  float h = clamp(d.y, 0.0, 1.0);
  float s = max(dot(d, uSunDir), 0.0);
#ifdef LIGHT
  vec3 horizon = mix(uHorizon, uHorizonWarm, uWarmth * (0.35 + 0.65 * s));
  vec3 c = mix(horizon, uZenith, pow(h, 0.46));
  c += mix(vec3(1.0, 0.82, 0.55), vec3(1.0, 0.55, 0.25), uWarmth) * (pow(s, 6.0) * 0.22 + pow(s, 48.0) * 0.35) * (1.0 - uOvercast);
#else
  vec3 zenith = vec3(0.10, 0.25, 0.62);
  vec3 horizon = vec3(0.56, 0.68, 0.84);
  vec3 c = mix(horizon, zenith, pow(h, 0.42));
  c += vec3(1.0, 0.82, 0.55) * (pow(s, 6.0) * 0.22 + pow(s, 48.0) * 0.35);
#endif
  if (d.y < 0.0) c = mix(horizon, vec3(0.42, 0.5, 0.52), clamp(-d.y * 4.0, 0.0, 1.0) * 0.6);
  return c * 1.35;
}
vec3 applyFog(vec3 col, vec3 wp) {
  vec3 d = wp - uCamPos; float dist = length(d);
#ifdef LIGHT
  // clear foreground, haze that thins with height so aerial views keep their contrast
  float thin = exp(-max(0.5 * (wp.y + uCamPos.y) - uFog.w, 0.0) / uFog.y);
  float f = 1.0 - exp(-max(dist - uFog.z, 0.0) * uFog.x * thin);
  vec3 fc = mix(skyColor(normalize(vec3(d.x, max(d.y, 0.0) * 0.2 + 0.02 * dist, d.z))) * 0.82, uFogColor.rgb, uFogColor.a);
#else
  float f = 1.0 - exp(-dist * uHaze * 0.00045);
  f = clamp(f * f * 0.35 + f * 0.65, 0.0, 1.0);
  vec3 fc = skyColor(normalize(vec3(d.x, max(d.y, 0.0) * 0.2, d.z)));
#endif
  return mix(col, fc, f);
}
// cloud density: the first three octaves of the sky's clouds, so shadows drift with what is overhead
float cloudNoise(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s / 0.875; }
// share of direct sun left after the clouds, at a world point
float cloudShade(vec3 wp) {
#ifdef CLOUD_SHADOWS
  vec2 q = wp.xz + uSunDir.xz / max(uSunDir.y, 0.3) * (300.0 - wp.y) - uCloudOff;
  float at = 0.66 - 0.21 * uCloud.x;     // more cloud cover, more ground in shadow
  return 1.0 - uCloud.y * smoothstep(at - 0.06, at + 0.06, cloudNoise(q * 0.0045));
#else
  return 1.0;
#endif
}
// hemisphere ambient: blue sky from above, warm-green bounce from below
vec3 ambient(vec3 N) { return mix(uAmbGround, uAmbSky, N.y * 0.5 + 0.5); }
// linear scene colour → display colour
vec3 tonemap(vec3 x) {
#ifdef GRADE
  x *= 0.9 * uExposure;
  x = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  vec3 c = mix(12.92 * x, 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, x)); // sRGB
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(luma), c, 0.94);                                                          // calmer greens
  c *= mix(vec3(0.975, 0.995, 1.035), vec3(1.025, 1.0, 0.965), smoothstep(0.15, 0.8, luma)); // cool shade, warm light
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.12);                                             // gentle contrast
#ifdef DITHER
  c += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
#endif
  return clamp(c, 0.0, 1.0);
#else
  x *= 0.9 * uExposure;
  x = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return pow(clamp(x, 0.0, 1.0), vec3(1.0 / 2.2));
#endif
}
`;

export const SHADOW_FN = /* glsl */ `
uniform highp sampler2DShadow uShadow;
uniform float uShadowTexel;
uniform float uShadowStrength; // below 1 under diffuse skies
float shadowAt(vec4 sc) {
  vec3 p = sc.xyz / sc.w * 0.5 + 0.5;
  if (p.x <= 0.0 || p.y <= 0.0 || p.x >= 1.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  float s = 0.0;
#ifdef SOFT_SHADOWS
  // 3x3 tent of hardware-filtered comparisons: smooth penumbra with no noise
  float o = uShadowTexel * 1.6;
  for (int j = -1; j <= 1; j++)
    for (int i = -1; i <= 1; i++)
      s += texture(uShadow, vec3(p.xy + vec2(i, j) * o, p.z)) * float((2 - abs(i)) * (2 - abs(j)));
  return mix(1.0, s / 16.0, uShadowStrength);
#else
  float o = uShadowTexel * 1.2;
  s += texture(uShadow, vec3(p.xy, p.z));
  s += texture(uShadow, vec3(p.xy + vec2(o, o), p.z));
  s += texture(uShadow, vec3(p.xy + vec2(-o, o), p.z));
  s += texture(uShadow, vec3(p.xy + vec2(o, -o), p.z));
  s += texture(uShadow, vec3(p.xy + vec2(-o, -o), p.z));
  return mix(1.0, s / 5.0, uShadowStrength);
#endif
}
`;
