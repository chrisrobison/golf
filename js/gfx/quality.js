// Low / Medium / High presets, device auto-detection and the stored choice. Pure except for load/save.
import { parseSettings, DEFAULTS } from './settings.js';

export const LEVELS = ['low', 'medium', 'high'];
const KEY = 'fairway.quality.v1';

export const PRESETS = Object.freeze({
  low: { grass: false, grassDensity: 0, shadowSize: 1024, treeDetail: 0.6, reflections: false, models: false, reflectScale: 0.25, ao: false, ssao: 0, bloom: false, fxaa: false, msaa: 0, post: false, maxDpr: 1, adaptive: true, targetMs: 33.3 },
  medium: { grass: true, grassDensity: 0.5, shadowSize: 2048, treeDetail: 1, reflections: true, reflectScale: 0.35, ao: true, ssao: 1, bloom: true, fxaa: true, msaa: 0, post: true, maxDpr: 1.5, adaptive: true, targetMs: 16.7 },
  high: { grass: true, grassDensity: 1, shadowSize: 4096, treeDetail: 1.35, reflections: true, reflectScale: 0.75, ao: true, ssao: 2, bloom: true, fxaa: false, msaa: 4, post: true, maxDpr: 2, adaptive: false, targetMs: 16.7 },
});

// info: { renderer, coarse, memory, cores } — anything unknown may be left out
export function autoDetect({ renderer = '', coarse = false, memory, cores } = {}) {
  if (/swiftshader|llvmpipe|software|basic render/i.test(renderer)) return 'low';
  if (coarse) return (memory ?? 8) <= 4 || (cores ?? 8) <= 4 ? 'low' : 'medium';
  if (/intel(?!.*arc)|mali|adreno|powervr|videocore/i.test(renderer) || (memory ?? 8) <= 4) return 'medium';
  return 'high';
}

// preset for `level`, then anything the URL asked for, then live overrides (showcase, diagnostics).
// An automatically chosen High stays adaptive; a High picked by hand renders at native resolution.
export function composeSettings(level, { search = '', auto = false, overrides = {} } = {}) {
  const url = parseSettings(search), q = new URLSearchParams(search);
  const s = { ...url, ...PRESETS[level] };
  if (auto) s.adaptive = true;
  if (q.get('gfx') === 'legacy') for (const k in DEFAULTS) if (typeof DEFAULTS[k] === 'boolean') s[k] = false;
  for (const k in DEFAULTS) if (q.has('gfx.' + k)) s[k] = url[k];
  if (q.get('gfx') === 'legacy') { s.ssao = q.has('gfx.ssao') ? url.ssao : 0; s.msaa = 0; s.treeDetail = 1; s.shadowSize = 4096; s.maxDpr = 2; }
  return { ...s, ...overrides };
}

export function loadChoice(search = '') {
  const q = new URLSearchParams(search).get('quality');
  if (q === 'auto' || LEVELS.includes(q)) return q;
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    if (LEVELS.includes(v)) return v;
  } catch {}
  return 'auto';
}

export function saveChoice(choice) {
  try { globalThis.localStorage?.setItem(KEY, choice); } catch {}
}

export function deviceInfo() {
  let renderer = '';
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (gl) renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {}
  return { renderer, coarse: globalThis.matchMedia?.('(pointer: coarse)').matches, memory: navigator.deviceMemory, cores: navigator.hardwareConcurrency };
}
