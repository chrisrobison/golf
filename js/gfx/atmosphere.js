// Resolves a course's "sky" settings (plus hole overrides and presets) into everything the renderer needs.
// Pure; colours are linear RGB, distances metres.
import { clamp } from '../math.js';

export const SKY_PRESETS = {
  'clear-midday': { sunElevation: 62, sunAzimuth: 190, clouds: 0.18, haze: 0.2, zenith: [0.05, 0.16, 0.56], horizon: [0.45, 0.63, 0.87] },
  'golden-hour': { sunElevation: 17, sunAzimuth: 255, exposure: 1.5, shadowStrength: 0.62, clouds: 0.4, haze: 0.45, sunColor: [1.1, 0.9, 0.66], zenith: [0.09, 0.16, 0.40], horizon: [0.90, 0.58, 0.33], cloudLit: [1.5, 1.0, 0.62], cloudDark: [0.45, 0.36, 0.46] },
  'overcast': { sunElevation: 42, shadowStrength: 0.3, clouds: 0.97, haze: 0.5, overcast: 0.85, zenith: [0.34, 0.39, 0.46], horizon: [0.54, 0.58, 0.63], cloudLit: [0.76, 0.79, 0.83], cloudDark: [0.33, 0.36, 0.42], cloudShadow: 0.08 },
  'morning-mist': { sunElevation: 22, sunAzimuth: 110, exposure: 1.2, shadowStrength: 0.25, clouds: 0.2, haze: 0.4, overcast: 0.25, zenith: [0.16, 0.28, 0.52], horizon: [0.74, 0.68, 0.60], cloudShadow: 0,
    fog: { color: [0.60, 0.63, 0.66], density: 0.0048, height: 8, start: 25 }, fogSky: [0.85, 0.12] },
  'coastal-fog': { sunElevation: 30, shadowStrength: 0.4, clouds: 0.75, haze: 0.5, overcast: 0.6, zenith: [0.24, 0.34, 0.50], horizon: [0.52, 0.58, 0.63], cloudShadow: 0.12,
    fog: { color: [0.47, 0.53, 0.59], density: 0.0042, height: 45, start: 35 }, fogSky: [0.95, 0.3] },
  'dramatic-cloudy': { sunElevation: 30, exposure: 1.5, shadowStrength: 0.75, clouds: 0.68, haze: 0.25, zenith: [0.045, 0.10, 0.28], horizon: [0.46, 0.50, 0.58], cloudLit: [1.4, 1.3, 1.18], cloudDark: [0.12, 0.15, 0.23], cloudShadow: 0.45 },
};
export const PRESET_NAMES = Object.keys(SKY_PRESETS);

const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
const rgb = (v, d) => (Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === 'number' && isFinite(c)) ? v.map((c) => clamp(c, 0, 4)) : d);
const has = (n) => typeof n === 'string' && Object.hasOwn(SKY_PRESETS, n);

// fog given in a course file uses course units for height and start; presets are already metres
function courseSky(sky, U) {
  if (!sky || typeof sky !== 'object') return {};
  if (!sky.fog) return sky;
  const f = { ...sky.fog };
  for (const k of ['height', 'start']) if (typeof f[k] === 'number') f[k] *= U;
  return { ...sky, fog: f };
}

// order: defaults < biome < course preset < course values < hole preset < hole values < forced preset
// (biome is already in metres)
export function resolveSky(course, hole, forced, U = 1, biome = null) {
  const layers = [{ sunAzimuth: 215, sunElevation: 38, clouds: 0.35, haze: 0.35 }];
  for (const s of [courseSky(biome, 1), courseSky(course, U), courseSky(hole, U)]) {
    if (has(s.preset)) layers.push(SKY_PRESETS[s.preset]);
    layers.push(s);
  }
  if (has(forced)) layers.push(SKY_PRESETS[forced]);
  const s = {};
  for (const l of layers) {
    for (const k in l) if (k !== 'fog') s[k] = l[k];
    if (l.fog) s.fog = { ...s.fog, ...l.fog };
  }
  const haze = 0.6 + 1.6 * clamp(num(s.haze, 0.35), 0, 1);
  const horizon = rgb(s.horizon, null);
  const clouds = clamp(num(s.clouds, 0.35), 0, 1), overcast = clamp(num(s.overcast, 0), 0, 1);
  const fog = s.fog || {}, color = rgb(fog.color, null);
  return {
    ...s,
    sunAzimuth: num(s.sunAzimuth, 215),
    sunElevation: num(s.sunElevation, 38),
    clouds,
    overcast,
    zenith: rgb(s.zenith, [0.07, 0.19, 0.56]),
    horizon: horizon || [0.50, 0.64, 0.83],
    horizonWarm: horizon || [0.78, 0.60, 0.45],
    cloudLit: rgb(s.cloudLit, [1.25, 1.22, 1.15]),
    cloudDark: rgb(s.cloudDark, [0.62, 0.66, 0.74]),
    cloudShadow: clamp(num(s.cloudShadow, 0.28), 0, 0.8),
    fogDensity: clamp(num(fog.density, haze * 0.00042), 0, 0.05),
    fogHeight: Math.max(1, num(fog.height, 110)),
    fogStart: Math.max(0, num(fog.start, 60)),
    shadowStrength: clamp(num(s.shadowStrength, 1 - 0.7 * overcast), 0, 1),
    fogColor: color,
    fogSky: color ? (Array.isArray(s.fogSky) && s.fogSky.length === 2 && s.fogSky.every(Number.isFinite) ? s.fogSky : [0.9, 0.2]) : [0, 0.1],
    haze,
  };
}
