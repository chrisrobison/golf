// Sky dome and clouds.
import { COMMON } from './common.js';

export const SKY_VS = /* glsl */ `#version 300 es
out vec2 vNdc;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0;
  vNdc = p; gl_Position = vec4(p, 0.9999, 1.0);
}`;

export const SKY_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
in vec2 vNdc;
uniform mat4 uInvViewProj;
uniform float uClouds;
uniform vec3 uCloudLit;
uniform vec3 uCloudDark;
uniform vec2 uFogSky;       // how much fog hides the lower sky, and up to what elevation
out vec4 outColor;
void main() {
  vec4 a = uInvViewProj * vec4(vNdc, -1.0, 1.0);
  vec4 b = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 d = normalize(b.xyz / b.w - a.xyz / a.w);
  vec3 c = skyColor(d);
  float s = max(dot(d, uSunDir), 0.0);
  c += vec3(1.0, 0.92, 0.8) * smoothstep(0.99955, 0.99975, s) * 18.0 * (1.0 - uOvercast);
  if (d.y > 0.0) {
    vec2 p = d.xz / (d.y + 0.08) * 900.0 - uCloudOff;
    float n = fbm5(p * 0.0011);
    float cov = uClouds;
    float cl = smoothstep(1.0 - cov - 0.05, 1.0 - cov + 0.35, n) * smoothstep(0.0, 0.18, d.y);
    float light = 0.75 + 0.25 * fbm3(p * 0.004 + 3.0) + 0.3 * pow(s, 4.0);
    float thick = smoothstep(1.05 - cov, 1.5 - cov, n);
    vec3 cc = mix(uCloudDark, uCloudLit, clamp(light - thick * 0.35 * (1.0 - uOvercast), 0.0, 1.3)) * 1.25;
    c = mix(c, cc, cl * 0.9);
  }
  c = mix(c, uFogColor.rgb, uFogSky.x * uFogColor.a * (1.0 - smoothstep(0.0, uFogSky.y, d.y)));
  outColor = vec4(tonemap(c), 1.0);
}`;
