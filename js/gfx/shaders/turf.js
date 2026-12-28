import { PALETTE } from './common.js';

// Surface materials for the terrain. turfSurface() is the layered material; legacySurface() the original.
// Boundaries follow the gameplay masks: the 0.5 contour of each mask (0.12 of the fairway blur for the
// first cut), displaced by procedural noise of at most EDGE_WARP metres. Water is never displaced.
export const EDGE_WARP = { turf: 0.141, green: 0.043 };

export const SURFACE_COMMON = /* glsl */ `
${PALETTE}uniform sampler2D uMaskA;   // fairway, green, sand, water
uniform sampler2D uMaskB;   // tee, fringe, fairway blur (first cut), water blur
uniform sampler2D uMaskC;   // distance from the playable corridor / 40 m
uniform vec4 uMaskRect;     // minX, minY, sizeX, sizeY (plan metres)
uniform vec2 uStripe;       // unit vector down the hole (plan)
struct Surf {
  vec3 col;    // linear albedo
  vec3 N;      // shading normal
  float green; // green coverage (putting grid)
  float fringe;
  float sheen; // grazing-angle sheen strength
  float wrap;  // light wrapping through longer grass
  float sun;   // share of direct sunlight reaching the point (bunker lip shade)
  float ao;    // ambient occlusion
};
`;

export const LEGACY_SURFACE = /* glsl */ `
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

Surf surfaceAt(vec2 plan, vec3 N, vec3 V, float fp) {
  vec2 uv = (plan - uMaskRect.xy) / uMaskRect.zw;
  vec4 A = texture(uMaskA, uv);
  vec4 B = texture(uMaskB, uv);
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

  return Surf(col, N, gr, fr, 0.06 * max(fw, gr), 0.0, 1.0, 1.0);
}
`;

export const TURF_SURFACE = /* glsl */ `
uniform vec4 uMow;          // fairway pattern, band width (m), green pattern, unused
uniform vec2 uMowDir;       // fairway mowing direction (plan)

// value noise with analytic gradient: (value, d/dx, d/dy)
vec3 noised(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  float a = hash12(i), b = hash12(i + vec2(1, 0)), c = hash12(i + vec2(0, 1)), d = hash12(i + vec2(1, 1));
  return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y,
              du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx));
}
// 1 while a feature of the given frequency (per metre) is resolvable, 0 before it can alias
float res(float fp, float freq) { return 1.0 - smoothstep(0.2, 0.7, fp * freq); }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
// anti-aliased coverage of the mask contour at t
float cover(float m, float t) { float w = clamp(fwidth(m) * 0.7, 0.015, 0.45); return smoothstep(t - w, t + w, m); }
// anti-aliased alternating bands of the given width: -1 .. 1
float bands(float x, float width) {
  float s = sin(x * 3.14159265 / width);
  float w = max(fwidth(x) * 3.14159265 / width, 0.12);
  return smoothstep(-w, w, s) * 2.0 - 1.0;
}
// grass blades: stretched noise at a fixed angle. (Never rotate world coordinates by a varying
// angle: far from the origin that shears them into swirls. Vary the grain by cross-fading instead.)
float blades(vec2 p, float angle, float len, float wid) {
  vec2 q = rot(angle) * p;
  return vnoise(vec2(q.x / wid, q.y / len)) - 0.5;
}
// distance-to-random-point clumps: 0 between tufts, 1 at their centre
float tufts(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  float d = 1.0;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(x, y);
      vec2 o = vec2(hash12(i + g), hash12(i + g + 19.19));
      d = min(d, length(g + o - f));
    }
  return 1.0 - clamp(d, 0.0, 1.0);
}

Surf surfaceAt(vec2 plan, vec3 N, vec3 V, float fp) {
  // boundary irregularity: a sample-position offset, so its size in metres is bounded (see EDGE_WARP)
  vec2 lo = vec2(vnoise(plan * 1.9), vnoise(plan * 1.9 + 31.4)) * 2.0 - 1.0;
  vec2 hi = vec2(vnoise(plan * 7.3 + 5.1), vnoise(plan * 7.3 + 47.0)) * 2.0 - 1.0;
  vec2 warp = lo * 0.7 + hi * 0.3 * res(fp, 7.3);
  vec2 uv = (plan - uMaskRect.xy) / uMaskRect.zw;
  vec2 uvT = uv + warp * 0.10 / uMaskRect.zw;
  vec2 uvG = uv + warp * 0.03 / uMaskRect.zw;
  vec4 At = texture(uMaskA, uvT), Ag = texture(uMaskA, uvG);
  vec4 Bt = texture(uMaskB, uvT), Bg = texture(uMaskB, uvG);
  float wb = texture(uMaskB, uv).a;

  float fw = cover(At.r, 0.5);
  float gr = cover(Ag.g, 0.5);
  float sd = cover(At.b, 0.5);
  float te = cover(Bg.r, 0.5);
  float fr = cover(Bg.g, 0.5);
  float fc = cover(Bt.b, 0.12) * (1.0 - fw);
  vec2 beyond = max(-uv, uv - 1.0);
  float dist = max(texture(uMaskC, uv).r * 40.0, step(0.0, max(beyond.x, beyond.y)) * 40.0);
  float deep = smoothstep(5.0, 22.0, dist + (vnoise(plan * 0.09) - 0.5) * 14.0) * (1.0 - max(fc, max(fw, max(fr, te))));

  // ---- shared variation at three scales
  float macro = fbm3(rot(0.6) * plan * 0.016) - 0.5;          // ~60 m: soil and drainage
  float patchy = fbm3(rot(2.1) * plan * 0.07 + 9.0) - 0.5;    // ~15 m: growth
  vec2 wp = plan + lo * 0.10;
  float med = vnoise(wp * 0.55) - 0.5;                        // ~2 m: irregular clumps
  float small = (vnoise(rot(1.1) * wp * 2.3) - 0.5) * res(fp, 2.3);
  float grain = smoothstep(0.3, 0.7, vnoise(plan * 0.45));
  float fineA = res(fp, 14.0);
  float fine = fineA > 0.0 ? mix(blades(plan, 0.5, 0.16, 0.05), blades(plan, 2.1, 0.16, 0.05), grain) * fineA : 0.0;
  float finer = res(fp, 34.0);
  if (finer > 0.0) fine += blades(plan, 1.3, 0.07, 0.022) * 0.6 * finer;

  // At grazing angles the footprint is very long in one direction only; filtering on the longest axis
  // alone would smear the turf, so detail uses a footprint between the two axes.
  float fpx = length(dFdx(plan)), fpy = length(dFdy(plan));
  float fd = max(sqrt(fpx * fpy), 0.35 * max(fpx, fpy));
  float speck = (vnoise(rot(0.9) * plan * 7.0) - 0.5) * res(fd, 7.0) + (vnoise(rot(2.4) * plan * 19.0) - 0.5) * 0.7 * res(fd, 19.0);

  // ---- rough and deep rough
  vec3 col = mix(uPal[0], uPal[1], clamp(0.5 + macro * 1.3 + patchy * 0.9, 0.0, 1.0));
  col = mix(col, uPal[2], deep * 0.75);
  float tuftA = res(fp, 3.4);
  float tuft = tuftA > 0.0 ? (tufts(wp * 2.6) - 0.35) * tuftA : 0.0;
  col *= 1.0 + med * (0.20 + 0.14 * deep) + small * (0.30 + 0.2 * deep) + speck * (0.50 + 0.2 * deep) + fine * 0.40 + tuft * (0.30 + 0.45 * deep);
  // seed heads and sun-bleached tips in the long stuff
  float straw = smoothstep(0.62, 0.88, fbm3(plan * 0.05 + 40.0) + small * 0.25 + max(tuft, 0.0) * 0.2);
  vec3 dry = uPal[3] * (1.0 + fine * 0.7 + small * 0.4);
  col = mix(col, dry, clamp(straw * (0.16 + 0.24 * deep) * uGround.y, 0.0, 0.85));
  if (uGround.x > 0.0) { // open ground between the tufts
    float open_ = fbm3(plan * 0.11 + 61.0) + small * 0.12 + med * 0.10;
    float bare = smoothstep(-0.10, 0.10, open_ - (0.82 - 0.62 * uGround.x));
    col = mix(col, uPal[10] * (1.0 + speck * 0.45 + macro * 0.3 + med * 0.12), bare);
  }

  // ---- first cut: shorter, more even, a clear step between rough and fairway
  vec3 fcCol = uPal[4] * (1.0 + macro * 0.25 + med * 0.10 + small * 0.14 + speck * 0.26 + fine * 0.24);
  col = mix(col, fcCol, fc);

  // ---- fairway
  vec2 vp = normalize(vec2(V.x, -V.z) + 1e-5);
  float along = dot(plan, uMowDir), acrossD = dot(plan, vec2(uMowDir.y, -uMowDir.x));
  float st = 0.0;
#ifdef MOW
  float wdt = uMow.y, soft = 1.0 - smoothstep(0.2, 0.55, fp / wdt);
  if (uMow.x > 0.5 && uMow.x < 1.5) st = bands(along + warp.x * 0.12, wdt);
  else if (uMow.x < 2.5 && uMow.x > 1.5) st = bands(along, wdt) * bands(acrossD, wdt);
  else if (uMow.x > 2.5) st = bands(along + 0.55 * wdt * sin(acrossD * 1.04719755 / wdt), wdt);
  st *= soft;
#endif
  // grain leaning toward the viewer reads darker, away reads lighter
  float lean = dot(vp, uMowDir);
  vec3 fwCol = uPal[5] * (1.0 + st * (0.105 - 0.045 * lean));
  fwCol = mix(fwCol, fwCol * vec3(1.18, 1.03, 0.85), clamp(patchy * 1.6 + macro, 0.0, 1.0) * 0.55);
  fwCol *= 1.0 + macro * 0.16 + med * 0.07 + small * 0.09 + speck * 0.13 + fine * 0.18;
  float thin = smoothstep(0.70, 0.90, fbm3(plan * 0.11 + 77.0) + small * 0.12);
  fwCol = mix(fwCol, vec3(0.120, 0.130, 0.045), thin * 0.30);
  col = mix(col, fwCol, fw);

  // ---- tee box: tight, slightly cooler, narrow passes
  float teeSt = 0.0;
#ifdef MOW
  teeSt = bands(dot(plan, vec2(uStripe.y, -uStripe.x)), 1.6) * (1.0 - smoothstep(0.2, 0.55, fp / 1.6));
#endif
  vec3 teeCol = uPal[6] * (1.0 + teeSt * 0.055 + med * 0.05 + small * 0.07 + speck * 0.11 + fine * 0.16);
  float divot = smoothstep(0.74, 0.86, vnoise(plan * 3.3 + 3.0)) * res(fp, 3.3) * smoothstep(0.5, 0.8, vnoise(plan * 0.45));
  teeCol = mix(teeCol, vec3(0.13, 0.11, 0.05), divot * 0.20);
  col = mix(col, teeCol, te);

  // ---- fringe collar and green
  vec3 frCol = uPal[7] * (1.0 + med * 0.08 + small * 0.10 + fine * 0.28);
  col = mix(col, frCol, fr * (1.0 - gr));
  float gs = 0.0;
#ifdef MOW
  vec2 acr = vec2(uStripe.y, -uStripe.x);
  float gsoft = 1.0 - smoothstep(0.2, 0.55, fp / 2.2);
  float g1 = bands(dot(plan, uStripe + acr) * 0.7071, 2.2), g2 = bands(dot(plan, uStripe - acr) * 0.7071, 2.2);
  if (uMow.z > 0.5 && uMow.z < 1.5) gs = (g1 * (0.030 - 0.012 * dot(vp, uStripe)) + g2 * 0.018) * gsoft;
  else if (uMow.z > 1.5) gs = bands(dot(plan, uStripe), 2.2) * 0.040 * gsoft;
#endif
  vec3 grCol = uPal[8] * (1.0 + gs + macro * 0.07 + med * 0.035 + fine * 0.11);
  col = mix(col, grCol, gr);

  // ---- sand
  vec2 across = vec2(uStripe.y, -uStripe.x);
  float detail = 1.0 - smoothstep(0.08, 0.6, fp);
  vec3 sand = uPal[9] * vec3(0.909, 0.93, 0.93) * (0.86 + 0.14 * vnoise(plan * 9.0) * detail + 0.1 * fbm3(plan * 0.5));
  sand *= 0.93 + 0.07 * sin(dot(plan, across) * 9.0 + vnoise(plan * 0.8) * 4.0) * detail;
  sand *= 0.92 + 0.08 * smoothstep(0.5, 0.9, At.b);
  float sunVis = 1.0, occl = 1.0;
#ifdef BUNKERS
  // shading only: coverage still comes from the physical mask; distances come from the bunker shapes
  vec2 sandUv = uvT;
  vec4 C = texture(uMaskC, sandUv);
  float bd = (C.g * 255.0 - 128.0) / 42.0;          // metres, negative inside
  float depth = C.b * 2.0;
  if (bd < 1.0) {
    float inside = max(-bd, 0.0);
    vec2 grad = vec2(
      texture(uMaskC, sandUv + vec2(0.35, 0.0) / uMaskRect.zw).g - texture(uMaskC, sandUv - vec2(0.35, 0.0) / uMaskRect.zw).g,
      texture(uMaskC, sandUv + vec2(0.0, 0.35) / uMaskRect.zw).g - texture(uMaskC, sandUv - vec2(0.0, 0.35) / uMaskRect.zw).g);
    grad /= max(length(grad), 1e-4);

    // sand: grain, warm/pale patches, damp low spots
    float grainS = (vnoise(plan * 38.0) - 0.5) * res(fd, 38.0) + (vnoise(rot(0.7) * plan * 13.0) - 0.5) * res(fd, 13.0);
    float tone = fbm3(plan * 0.35 + 5.0) - 0.5;
    sand = uPal[9] * (1.0 + grainS * 0.20 + tone * 0.22);
    sand = mix(sand, sand * vec3(1.06, 1.0, 0.88), clamp(vnoise(plan * 1.3) * 1.6 - 0.6, 0.0, 1.0));

    // rake furrows: follow the edge near the lip, run across the line of play in the middle
    float ringW = smoothstep(1.1, 0.7, inside);
    float wob = vnoise(plan * 0.8) * 0.18;
    float k = 6.2831853 / 0.16;
    float ringS = sin((inside + wob * 0.4) * k), flatS = sin((dot(plan, across) + wob) * k);
    float furrowA = res(fp, 6.25);
    float furrow = mix(flatS, ringS, ringW) * furrowA;
    sand *= 1.0 + furrow * 0.055;
    vec2 ridge = mix(across * cos((dot(plan, across) + wob) * k), -grad * cos((inside + wob * 0.4) * k), ringW) * 0.14 * furrowA;
    vec3 sandN = normalize(N + vec3(-ridge.x, 0.0, ridge.y) * sd);

    // damp, shaded foot of the face and a narrow band of exposed soil under the turf lip
    float foot = 1.0 - smoothstep(0.0, 0.55, inside);
    sand *= 1.0 - 0.20 * foot * min(depth, 1.3);
    float ragged = (vnoise(plan * 5.0) - 0.5) * 0.08 + (vnoise(plan * 17.0) - 0.5) * 0.04 * res(fp, 17.0);
    float soil = (1.0 - smoothstep(0.07, 0.13, inside + ragged)) * sd;
    vec3 soilCol = uPal[10] * (0.75 + 0.5 * vnoise(plan * 11.0));
    sand = mix(sand, soilCol, soil);
    N = normalize(mix(N, sandN, sd));

    // turf lip: a slightly raised-looking, paler crest with a darker trim right at the edge
    float out_ = max(bd, 0.0);
    float crest = smoothstep(0.02, 0.14, out_) * (1.0 - smoothstep(0.22, 0.6, out_));
    float trim = 1.0 - smoothstep(0.0, 0.09, out_ + ragged * 0.5);
    col *= 1.0 + (crest * 0.12 - trim * 0.22) * (1.0 - sd) * (1.0 - gr);

    // the lip shades whatever lies just inside it on the sunward side; deeper bunkers cast further
    vec2 sunPlan = vec2(uSunDir.x, -uSunDir.z) / max(length(uSunDir.xz), 1e-4);
    float cast_ = clamp(depth * 0.55 * length(uSunDir.xz) / max(uSunDir.y, 0.1), 0.1, 1.3);
    float toward = (texture(uMaskC, sandUv + sunPlan * cast_ / uMaskRect.zw).g * 255.0 - 128.0) / 42.0;
    sunVis = 1.0 - 0.55 * smoothstep(-0.12, 0.12, toward) * sd;
    occl = 1.0 - 0.30 * foot * min(depth, 1.3) * sd;
  }
#endif
  col = mix(col, sand, sd);

  // ---- under water: dark silt; damp bank near the shore
  col = mix(col, vec3(0.055, 0.05, 0.03), smoothstep(0.35, 0.6, wb));
  col *= 1.0 - 0.25 * smoothstep(0.15, 0.45, wb) * (1.0 - smoothstep(0.45, 0.6, wb));

  float grass = (1.0 - sd) * (1.0 - smoothstep(0.3, 0.5, wb));
  float longGrass = (1.0 - max(fw, max(fr, te))) * grass;
#ifdef NORMALS
  // tilt the shading normal by noise slopes; strength (metres of relief) follows grass length
  float relief = mix(0.003, 0.024, longGrass) * (1.0 + deep * 0.8) * (1.0 - 0.85 * gr) * grass + sd * 0.004;
  vec2 g = noised(wp * 2.1).yz * 2.1 * res(fp, 2.1) * relief;
  g += noised(wp * 8.0 + 3.0).yz * 8.0 * res(fd, 8.0) * relief * 0.40;
  g = clamp(g, -0.5, 0.5);
  N = normalize(N + vec3(-g.x, 0.0, g.y));
#endif
  float rough = 0.7 + 0.6 * vnoise(plan * 0.9);
  float sheen = grass * mix(0.055, 0.020, longGrass) * rough * (1.0 + st * 0.5 * fw);
  return Surf(col, N, gr, fr, sheen, longGrass * 0.3, sunVis, occl);
}
`;
