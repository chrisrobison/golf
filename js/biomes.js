// biomes.js — built-in biome presets (biomes/*.json) and validation of the biome-related course keys.
// Pure; imported as JSON modules so parseCourse stays synchronous in the browser and in Node.
// Distances in biome files are metres.
import { gridProblem } from './terrainGrid.js';
import parkland from '../biomes/temperate-parkland.json' with { type: 'json' };
import coastal from '../biomes/california-coastal.json' with { type: 'json' };
import links from '../biomes/scottish-links.json' with { type: 'json' };
import sonoran from '../biomes/sonoran-desert.json' with { type: 'json' };
import alpine from '../biomes/alpine-mountain.json' with { type: 'json' };

export const BIOMES = {
  'temperate-parkland': parkland,
  'california-coastal': coastal,
  'scottish-links': links,
  'sonoran-desert': sonoran,
  'alpine-mountain': alpine,
};

// linear RGB; these are the values used when a course sets no palette
export const DEFAULT_PALETTE = {
  rough: [0.046, 0.084, 0.018], roughAlt: [0.070, 0.110, 0.026], deep: [0.044, 0.064, 0.018], dry: [0.150, 0.125, 0.048],
  firstCut: [0.058, 0.112, 0.024], fairway: [0.072, 0.146, 0.031], tee: [0.064, 0.142, 0.038], fringe: [0.060, 0.130, 0.034], green: [0.092, 0.180, 0.052],
  sand: [0.44, 0.355, 0.215], soil: [0.125, 0.074, 0.034], rock: [0.16, 0.15, 0.13],
  waterShallow: [0.050, 0.120, 0.100], waterDeep: [0.004, 0.040, 0.090],
};
export const PALETTE_KEYS = Object.keys(DEFAULT_PALETTE); // order = shader uPal index
export const DISTANT_TYPES = ['none', 'hills', 'forest', 'mountains', 'desert', 'coast', 'dunes'];

const SECTION_KEYS = {
  terrain: ['points', 'hills', 'undulation', 'surround', 'seed', 'palette', 'bare', 'cliffs', 'grid'],
  scenery: ['treeDensity', 'clearance', 'types', 'understory', 'groundCover', 'grass', 'rocks', 'distant'],
  sky: ['preset', 'sunAzimuth', 'sunElevation', 'sunIntensity', 'sunColor', 'exposure', 'clouds', 'haze', 'overcast', 'cloudShadow', 'shadowStrength', 'fog', 'zenith', 'horizon', 'cloudLit', 'cloudDark', 'fogSky'],
};

const isNum = (v) => typeof v === 'number' && isFinite(v);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

const finite = (v) => typeof v === 'number' && isFinite(v);
const triple = (v) => Array.isArray(v) && v.length === 3 && v.every((c) => finite(c) && c >= 0 && c <= 4);
export const MAX_TREE_DENSITY = 25; // beyond this the placement loop takes minutes
const SKY_COLOURS = ['sunColor', 'zenith', 'horizon', 'cloudLit', 'cloudDark'];

/**
 * Returns a safe copy of a course's "sky", "terrain" or "scenery" section. Anything unusable is left out
 * with a warning, never an error: course files that carried it before these keys existed must still load.
 * The older terrain keys (points, hills, undulation, surround, seed) pass through to course.js untouched.
 */
export function cleanSection(section, value, where, warnings) {
  if (value === undefined || value === null) return undefined;
  if (!isObj(value)) {
    warnings.push(`${where}: "${section}" is not an object, so it is ignored.`);
    return undefined;
  }
  const drop = (what) => { warnings.push(`${where}: ${what} Ignored.`); };
  const out = {};
  for (const k of Object.keys(value)) {
    if (SECTION_KEYS[section].includes(k)) out[k] = value[k];
    else drop(`unknown ${section} key ${JSON.stringify(k)}. Known keys: ${SECTION_KEYS[section].join(', ')}.`);
  }
  // keep out[k] only when ok(out[k]); o may be a nested group
  const check = (o, k, ok, what) => {
    if (o[k] !== undefined && !ok(o[k])) { delete o[k]; drop(`${what}.`); }
  };
  const range = (max) => (v) => finite(v) && v >= 0 && v <= max;
  const group = (name, keys) => {
    check(out, name, isObj, `"${section}.${name}" must be an object`);
    if (out[name] === undefined) return null;
    const o = {};
    for (const k of Object.keys(out[name])) {
      if (keys.includes(k)) o[k] = out[name][k];
      else drop(`unknown key ${JSON.stringify(`${section}.${name}.${k}`)}. Use ${keys.join(', ')}.`);
    }
    return (out[name] = o);
  };
  if (section === 'terrain') {
    const bad = out.grid === undefined ? null : gridProblem(out.grid);
    if (bad) { delete out.grid; drop(`"terrain.grid" ${bad}.`); }
    check(out, 'bare', range(1), '"terrain.bare" must be a number from 0 to 1');
    check(out, 'cliffs', range(1), '"terrain.cliffs" must be a number from 0 to 1');
    const p = group('palette', [...PALETTE_KEYS, 'foliage']);
    for (const k in p || {}) check(p, k, triple, `"terrain.palette.${k}" must be [r, g, b] in linear 0–4`);
  } else if (section === 'scenery') {
    check(out, 'types', Array.isArray, '"scenery.types" must be a list');
    if (finite(out.treeDensity) && out.treeDensity > MAX_TREE_DENSITY) {
      warnings.push(`${where}: "scenery.treeDensity" is limited to ${MAX_TREE_DENSITY}.`);
      out.treeDensity = MAX_TREE_DENSITY;
    }
    check(out, 'understory', finite, '"scenery.understory" must be a number from 0 to 1');
    check(out, 'groundCover', range(1), '"scenery.groundCover" must be a number from 0 to 1');
    const g = group('grass', ['height', 'density', 'dryness']);
    if (g) for (const [k, max] of [['height', 3], ['density', 2], ['dryness', 3]]) check(g, k, range(max), `"scenery.grass.${k}" must be a number from 0 to ${max}`);
    const r = group('rocks', ['density', 'size', 'solid']);
    if (r) {
      check(r, 'density', range(3), '"scenery.rocks.density" must be a number from 0 to 3');
      check(r, 'size', (v) => Array.isArray(v) && v.length === 2 && v.every((c) => finite(c) && c > 0) && v[0] <= v[1], '"scenery.rocks.size" must be [smallest, largest] radius');
      check(r, 'solid', (v) => typeof v === 'boolean', '"scenery.rocks.solid" must be true or false');
    }
    const d = group('distant', ['type', 'bearing', 'level']);
    if (d) {
      check(d, 'type', (v) => DISTANT_TYPES.includes(v), `unknown distant scenery ${JSON.stringify(d.type)}. Use ${DISTANT_TYPES.join(', ')}`);
      check(d, 'bearing', finite, '"scenery.distant.bearing" must be degrees');
      check(d, 'level', finite, '"scenery.distant.level" must be a number');
    }
  } else {
    // sky: numbers may be written as strings, as the renderer has always accepted them
    for (const k of Object.keys(out)) {
      if (k === 'preset') check(out, k, (v) => typeof v === 'string', '"sky.preset" must be a name');
      else if (SKY_COLOURS.includes(k)) check(out, k, triple, `"sky.${k}" must be [r, g, b] in linear 0–4`);
      else if (k === 'fogSky') check(out, k, (v) => Array.isArray(v) && v.length === 2 && v.every(finite), '"sky.fogSky" must be two numbers');
      else if (k === 'fog') {
        const f = group('fog', ['color', 'density', 'height', 'start']);
        if (f) for (const j in f) check(f, j, j === 'color' ? triple : finite, `"sky.fog.${j}" is not valid`);
      } else {
        if (typeof out[k] === 'string' && out[k].trim()) out[k] = Number(out[k]);
        check(out, k, finite, `"sky.${k}" must be a number`);
      }
    }
  }
  return out;
}

/** The biome name, or null. A name that isn't built in is an error; any other kind of value is ignored. */
export function findBiome(id, where) {
  if (typeof id !== 'string') return null;
  if (!Object.hasOwn(BIOMES, id)) throw new Error(`${where}: unknown biome "${id}". Use ${Object.keys(BIOMES).join(', ')}.`);
  return BIOMES[id];
}

// later layers win; the listed keys are merged one level deeper instead of replaced
export function mergeLayers(layers, deep) {
  const out = {};
  for (const l of layers) {
    if (!l) continue;
    for (const k in l) out[k] = deep.includes(k) ? { ...out[k], ...l[k] } : l[k];
  }
  return out;
}
