// Full-screen passes: ambient occlusion from depth, bloom, and the final composite.
export const POST_VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// normal-aware occlusion: flat ground seen at a grazing angle does not darken itself
export const AO_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform highp sampler2D uDepth;
uniform vec4 uProj;          // P[0], P[5], near, far
uniform float uPx;           // device pixels per radian
out vec4 outColor;
float dist(vec2 uv) {
  float z = texture(uDepth, uv).r * 2.0 - 1.0;
  return 2.0 * uProj.z * uProj.w / (uProj.w + uProj.z - z * (uProj.w - uProj.z));
}
// snapped to a depth texel centre: a half-resolution pixel sits on the corner of four, and position and
// depth must come from the same one or flat ground picks up stripes
vec3 viewPos(vec2 uv) {
  vec2 size = vec2(textureSize(uDepth, 0));
  uv = (floor(uv * size) + 0.5) / size;
  float d = dist(uv); return vec3((uv * 2.0 - 1.0) / uProj.xy * d, -d);
}
void main() {
  vec2 size = vec2(textureSize(uDepth, 0)), t = 1.0 / size;
  // centre of the lower-left of the four texels under this pixel; neighbours are stepped from here
  vec2 at = (floor(vUv * size - 0.5) + 0.5) * t;
  vec3 P = viewPos(at);
  float d = -P.z, ao = 1.0;
  if (d < 70.0) {
    vec3 r = viewPos(at + vec2(t.x, 0)) - P, l = P - viewPos(at - vec2(t.x, 0));
    vec3 u = viewPos(at + vec2(0, t.y)) - P, b = P - viewPos(at - vec2(0, t.y));
    vec3 N = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(b.z) ? u : b));
    const float R = 0.7;
    float radius = clamp(R * uPx / d, 4.0, 80.0);
    float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
    float occ = 0.0;
    for (int i = 0; i < SAMPLES; i++) {
      float k = (float(i) + 0.5) / float(SAMPLES), a = turn + float(i) * 2.399963;
      vec3 v = viewPos(at + vec2(cos(a), sin(a)) * radius * sqrt(k) * t) - P;
      float len = length(v);
      occ += max(dot(N, v / max(len, 1e-4)) - 0.2, 0.0) * (1.0 - smoothstep(R, R * 2.0, len));
    }
    ao = 1.0 - clamp(occ / float(SAMPLES) * 1.5, 0.0, 0.6) * (1.0 - smoothstep(40.0, 70.0, d));
  }
  outColor = vec4(ao, fract(d / 4.0), floor(d / 4.0) / 255.0, 1.0);   // distance rides along for the blur
}`;

export const BRIGHT_FS = /* glsl */ `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uColor;
out vec4 outColor;
void main() {
  vec3 c = texture(uColor, vUv).rgb;
  outColor = vec4(c * smoothstep(0.9, 1.0, dot(c, vec3(0.2126, 0.7152, 0.0722))), 1.0);
}`;

export const BLUR_FS = /* glsl */ `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uColor;
uniform vec2 uStep;
out vec4 outColor;
void main() {
  vec3 c = texture(uColor, vUv).rgb * 0.227;
  c += (texture(uColor, vUv + uStep * 1.385).rgb + texture(uColor, vUv - uStep * 1.385).rgb) * 0.316;
  c += (texture(uColor, vUv + uStep * 3.231).rgb + texture(uColor, vUv - uStep * 3.231).rgb) * 0.070;
  outColor = vec4(c, 1.0);
}`;

export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uColor;
#ifdef SSAO
uniform sampler2D uAO;
// depth-aware 4x4 blur of the half-resolution occlusion, which also hides its sampling noise
float occlusion() {
  vec2 t = 1.0 / vec2(textureSize(uAO, 0));
  vec3 c = texture(uAO, vUv).rgb;
  float d0 = (c.b * 255.0 + c.g) * 4.0, sum = 0.0, total = 0.0;
  for (int j = -2; j < 2; j++)
    for (int i = -2; i < 2; i++) {
      vec3 s = texture(uAO, vUv + (vec2(i, j) + 0.5) * t).rgb;
      float w = exp(-abs((s.b * 255.0 + s.g) * 4.0 - d0) / (0.03 * d0 + 0.05));
      sum += s.r * w; total += w;
    }
  return total > 1e-4 ? sum / total : c.r;
}
#endif
#ifdef BLOOM
uniform sampler2D uGlow;
#endif
uniform vec2 uTexel;
out vec4 outColor;
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
void main() {
  vec3 c = texture(uColor, vUv).rgb;
#ifdef FXAA
  float nw = luma(texture(uColor, vUv + vec2(-1, -1) * uTexel).rgb), ne = luma(texture(uColor, vUv + vec2(1, -1) * uTexel).rgb);
  float sw = luma(texture(uColor, vUv + vec2(-1, 1) * uTexel).rgb), se = luma(texture(uColor, vUv + vec2(1, 1) * uTexel).rgb);
  float m = luma(c), lo = min(m, min(min(nw, ne), min(sw, se))), hi = max(m, max(max(nw, ne), max(sw, se)));
  if (hi - lo > max(0.05, hi * 0.125)) {
    vec2 dir = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
    float reduce = max((nw + ne + sw + se) * 0.03125, 0.0078);
    dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), -8.0, 8.0) * uTexel;
    vec3 a = 0.5 * (texture(uColor, vUv - dir / 6.0).rgb + texture(uColor, vUv + dir / 6.0).rgb);
    vec3 b = a * 0.5 + 0.25 * (texture(uColor, vUv - dir * 0.5).rgb + texture(uColor, vUv + dir * 0.5).rgb);
    float lb = luma(b);
    c = lb < lo || lb > hi ? a : b;
  }
#endif
#ifdef SSAO
  c *= occlusion();
#endif
#ifdef BLOOM
  c += texture(uGlow, vUv).rgb * 0.14 * (1.0 - c);
#endif
  outColor = vec4(c, 1.0);
}`;
