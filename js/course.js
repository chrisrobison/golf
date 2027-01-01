// course.js — turns a course JSON document into playable, renderable holes.
// Pure JS (no DOM), so it also runs in Node for testing.
//
// Plan coordinates: x = east (right of the tee when the hole plays north), y = north, z = up.
// All JSON distances use the course "units" (yards by default) and are converted to metres here.

import { PRESET_NAMES } from './gfx/atmosphere.js';
import { findBiome, cleanSection, mergeLayers } from './biomes.js';
import { gridSampler } from './terrainGrid.js';
import { clamp, lerp, smoothstep, mulberry32, noise2, fbm, catmullRom, DEG, bearing } from './math.js';

export const UNITS = { yards: 0.9144, yard: 0.9144, yd: 0.9144, meters: 1, metres: 1, m: 1, feet: 0.3048, foot: 0.3048, ft: 0.3048 };
export const MPH = 0.44704;

export const SURF = {
  TEE: 'Tee',
  FAIRWAY: 'Fairway',
  FIRST_CUT: 'First cut',
  ROUGH: 'Rough',
  FRINGE: 'Fringe',
  GREEN: 'Green',
  SAND: 'Bunker',
  WATER: 'Water',
  OB: 'Out of bounds',
};

export class CourseError extends Error {}

export const MAX_ROCK_R = 10; // m; must stay below the 12 m collision cell

// Tree archetypes; dimensions are fractions of total height.
export const TREE_TYPES = {
  oak:    { trunkH: 0.42, trunkR: 0.035, cz: 0.64, rx: 0.36, rz: 0.34, height: [10, 17] },
  pine:   { trunkH: 0.22, trunkR: 0.025, cz: 0.56, rx: 0.21, rz: 0.44, height: [14, 24] },
  poplar: { trunkH: 0.18, trunkR: 0.022, cz: 0.57, rx: 0.13, rz: 0.42, height: [15, 23] },
  cypress: { trunkH: 0.55, trunkR: 0.04, cz: 0.76, rx: 0.45, rz: 0.2, height: [9, 16] },
  willow: { trunkH: 0.3, trunkR: 0.045, cz: 0.58, rx: 0.42, rz: 0.4, height: [8, 14] },
  palm:   { trunkH: 0.86, trunkR: 0.018, cz: 0.88, rx: 0.26, rz: 0.13, height: [9, 16] },
  shrub:  { trunkH: 0, trunkR: 0.05, cz: 0.48, rx: 0.65, rz: 0.5, height: [1, 2.4] },
  // no canopy: the ball collides with these capsules [x0, y0, z0, x1, y1, z1, radius] (y up, unit height)
  cactus: {
    trunkH: 0.95, trunkR: 0.055, cz: 0.5, rx: 0.2, rz: 0.5, height: [4, 8],
    capsules: [
      [0, 0, 0, 0, 0.94, 0, 0.055],
      [0, 0.4, 0, 0.17, 0.44, 0, 0.036], [0.17, 0.44, 0, 0.17, 0.72, 0, 0.036],
      [0, 0.52, 0, -0.15, 0.56, 0, 0.033], [-0.15, 0.56, 0, -0.15, 0.8, 0, 0.033],
    ],
  },
};

// unit capsules → plan coordinates, with the same yaw the renderer applies to the mesh
export function placeCapsules(capsules, x, y, z, h, rot) {
  const c = Math.cos(rot), s = Math.sin(rot);
  const at = (lx, ly, lz) => [x + h * (c * lx + s * lz), y - h * (-s * lx + c * lz), z + h * ly];
  return capsules.map((k) => ({ a: at(k[0], k[1], k[2]), b: at(k[3], k[4], k[5]), r: k[6] * h }));
}

// Mowing patterns (appearance only). Index in each list is the value the shader receives.
export const MOW_PATTERNS = { fairway: ['none', 'stripes', 'checkerboard', 'curved'], green: ['none', 'crosshatch', 'stripes'] };
const MOW_DEFAULTS = { fairway: 'stripes', green: 'crosshatch', width: undefined, angle: 0 };

// ------------------------------------------------------------------ parsing / validation

const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
// display strings from a course file: anything that isn't text or a number is dropped
const text = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const isType = (t) => typeof t === 'string' && Object.hasOwn(TREE_TYPES, t);

export function parseCourse(input) {
  let raw = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch (e) {
      throw new CourseError('Invalid JSON: ' + e.message);
    }
  }
  if (!raw || typeof raw !== 'object') throw new CourseError('Course must be a JSON object.');
  if (!Array.isArray(raw.holes) || raw.holes.length === 0) throw new CourseError('Course needs a non-empty "holes" array.');
  const unitName = String(raw.units || 'yards').toLowerCase();
  const U = UNITS[unitName];
  if (!U) throw new CourseError(`Unknown units "${raw.units}". Use yards, meters or feet.`);

  const warnings = [];
  const clean = {};
  for (const k of ['terrain', 'scenery', 'sky']) clean[k] = cleanSection(k, raw[k], 'Course', warnings);
  const biome = validated(() => findBiome(raw.biome, 'Course'));
  if (!biome && raw.biome !== undefined && raw.biome !== null) warnings.push('Course: "biome" must be a biome name. Ignored.');
  const course = {
    raw,
    name: text(raw.name) || 'Untitled Course',
    author: text(raw.author),
    location: text(raw.location),
    description: text(raw.description),
    attribution: text(raw.attribution),
    units: unitName,
    U,
    greenSpeed: num(raw.greenSpeed, 10.5),
    firmness: clamp(num(raw.firmness, 0.5), 0, 1),
    biome: biome ? raw.biome : null,
    clean, // the sections after unusable values are removed
    wind: raw.wind || biome?.wind || { speed: [0, 10], from: 'random' },
    sky: Object.assign({ sunAzimuth: 215, sunElevation: 38, clouds: 0.35, haze: 0.35 }, clean.sky),
    terrain: mergeTerrain(biome, U, clean.terrain),
    scenery: mergeScenery(biome, U, clean.scenery),
    outOfBoundsMargin: num(raw.outOfBoundsMargin, 50),
    warnings,
  };
  course.mowing = normalizeMowing(raw.mowing, MOW_DEFAULTS, U, 'Course', warnings);
  checkSky(clean.sky, 'Course', warnings);
  course.holes = raw.holes.map((h, i) => normalizeHole(h, i, course, warnings));
  return course;
}

function validated(f) {
  try {
    return f();
  } catch (e) {
    throw new CourseError(e.message);
  }
}

// biome files are in metres; course values are in course units
function inUnits(o, keys, U) {
  const out = { ...o };
  for (const k of keys) if (typeof out[k] === 'number') out[k] /= U;
  return out;
}

// defaults < biome < course < hole
function mergeTerrain(biome, U, ...sections) {
  const base = biome ? inUnits(biome.terrain, ['undulation', 'surround'], U) : null;
  // measured ground gets no invented roll or rim unless the course asks for them
  const grid = sections.some((s) => s?.grid);
  return mergeLayers([{ undulation: grid ? 0 : 1.0, surround: grid ? 0 : 12, seed: 1 }, base, ...sections], ['palette']);
}

function mergeScenery(biome, U, ...sections) {
  let base = biome ? inUnits(biome.scenery, ['clearance'], U) : null;
  if (base?.rocks?.size) base.rocks = { ...base.rocks, size: base.rocks.size.map((v) => v / U) };
  return mergeLayers([{ treeDensity: 1, clearance: 28, types: ['oak', 'pine', 'poplar'] }, base, ...sections], ['grass', 'rocks', 'distant']);
}

function checkSky(sky, where, warnings) {
  if (!sky || typeof sky !== 'object') return null;
  if (sky.preset !== undefined && !PRESET_NAMES.includes(sky.preset)) warnings.push(`${where}: unknown sky preset ${JSON.stringify(sky.preset)}. Use ${PRESET_NAMES.join(', ')}.`);
  return sky;
}

function normalizeMowing(m, base, U, where, warnings) {
  const out = { ...base };
  if (!m || typeof m !== 'object') return out;
  for (const k of ['fairway', 'green']) {
    if (m[k] === undefined) continue;
    if (MOW_PATTERNS[k].includes(m[k])) out[k] = m[k];
    else warnings.push(`${where}: unknown ${k} mowing pattern ${JSON.stringify(m[k])}. Use ${MOW_PATTERNS[k].join(', ')}.`);
  }
  if (num(m.width, 0) > 0) out.width = m.width * U; // metres
  out.angle = num(m.angle, out.angle); // degrees clockwise from the line of play
  return out;
}

function normalizeHole(h, i, course, warnings) {
  if (!h || typeof h !== 'object') throw new CourseError(`Hole ${i + 1} must be an object.`);
  const U = course.U;
  const where = `Hole ${num(h.number, i + 1)}`;
  const P = (p, what) => {
    if (!Array.isArray(p) || p.length < 2 || !isFinite(p[0]) || !isFinite(p[1])) throw new CourseError(`${where}: ${what} must be [x, y].`);
    return [p[0] * U, p[1] * U];
  };

  const teeRaw = Array.isArray(h.tee) ? { position: h.tee } : h.tee;
  if (!teeRaw || !teeRaw.position) throw new CourseError(`${where}: missing "tee": { "position": [x, y] }.`);
  if (!h.pin) throw new CourseError(`${where}: missing "pin": [x, y].`);
  if (!h.green) throw new CourseError(`${where}: missing "green".`);

  const tee = {
    position: P(teeRaw.position, 'tee.position'),
    elevation: teeRaw.elevation !== undefined ? num(teeRaw.elevation, 0) * U : undefined,
    size: Array.isArray(teeRaw.size) ? [teeRaw.size[0] * U, teeRaw.size[1] * U] : [10, 8],
  };
  // aim: one point or a list of points describing the line of play
  let aims = [];
  const aimRaw = teeRaw.aim ?? h.aim;
  if (Array.isArray(aimRaw) && aimRaw.length) {
    aims = Array.isArray(aimRaw[0]) ? aimRaw.map((p) => P(p, 'aim')) : [P(aimRaw, 'aim')];
  }
  const pin = P(h.pin, 'pin');

  const greenShape = normShape(h.green.shape || h.green, U, `${where} green`);
  const g = h.green;
  const green = {
    shape: greenShape,
    elevation: g.elevation !== undefined ? num(g.elevation, 0) * U : undefined,
    slope: g.slope ? { toward: num(g.slope.toward, 0) * DEG, percent: num(g.slope.percent, 0) } : { toward: 0, percent: 0 },
    contours: (g.contours || []).map((c) => ({ c: P(c.center, 'green contour center'), r: num(c.radius, 5) * U, h: num(c.height, 0.2) * U })),
    shaped: g.elevation !== undefined || !!g.slope, // an explicit surface overrides a terrain grid
    speed: num(g.speed, num(h.greenSpeed, course.greenSpeed)),
    fringe: num(g.fringe, 1.7 / U) * U,
  };
  if (greenShape.sdf(pin[0], pin[1]) > -0.5) warnings.push(`${where}: pin is outside or on the edge of the green.`);

  const list = (v) => (v ? (Array.isArray(v) ? v : [v]) : []);
  const fairways = list(h.fairways ?? h.fairway).map((s, k) => normShape(s, U, `${where} fairway ${k + 1}`));
  const bunkers = list(h.bunkers).map((s, k) => {
    const sh = normShape(s, U, `${where} bunker ${k + 1}`);
    sh.depth = num(s.depth, 1.0 / U) * U;
    return sh;
  });
  const water = list(h.water).map((s, k) => {
    const sh = normShape(s, U, `${where} water ${k + 1}`);
    sh.depth = num(s.depth, 1.5 / U) * U;
    sh.level = s.elevation !== undefined ? num(s.elevation, 0) * U : undefined;
    return sh;
  });
  const trees = list(h.trees).map((t) => {
    const tt = Array.isArray(t) ? { position: t } : t;
    const type = isType(tt.type) ? tt.type : 'oak';
    return { p: P(tt.position, 'tree position'), type, h: tt.height !== undefined ? num(tt.height, 14) * U : undefined };
  });
  const forests = list(h.forests).map((f, k) => ({
    shape: normShape(f.shape || f, U, `${where} forest ${k + 1}`),
    spacing: Math.max(3, num(f.spacing, 9 / U) * U),
    types: list(f.types).filter(isType),
    height: Array.isArray(f.height) ? [f.height[0] * U, f.height[1] * U] : null,
    seed: num(f.seed, k + 1),
  }));
  const own = {};
  for (const k of ['terrain', 'scenery', 'sky']) own[k] = cleanSection(k, h[k], where, warnings);
  if (h.biome !== undefined && h.biome !== null && typeof h.biome !== 'string') warnings.push(`${where}: "biome" must be a biome name. Ignored.`);
  const biomeId = typeof h.biome === 'string' ? h.biome : course.biome;
  const biome = validated(() => findBiome(biomeId, where));
  const raw = course.raw;
  const tr = mergeTerrain(biome, U, course.clean.terrain, own.terrain);
  const scenery = mergeScenery(biome, U, course.clean.scenery, own.scenery);
  for (const t of list(scenery.types)) if (!isType(t)) warnings.push(`${where}: unknown tree type ${JSON.stringify(t)} in scenery.types.`);
  const terrain = {
    points: list(tr.points).map((p) => {
      if (!Array.isArray(p) || p.length < 3) throw new CourseError(`${where}: terrain.points entries must be [x, y, elevation].`);
      return [p[0] * U, p[1] * U, p[2] * U];
    }),
    hills: list(tr.hills).map((hl) => ({ c: P(hl.center, 'hill center'), r: num(hl.radius, 40) * U, h: num(hl.height, 3) * U })),
    undulation: num(tr.undulation, 1) * U,
    surround: num(tr.surround, 12) * U,
    seed: num(tr.seed, 1) + i * 17,
    grid: tr.grid ? gridSampler(tr.grid, U) : null,
  };
  // ground inside these shapes gets no automatic scenery trees or rocks
  const clearings = list(h.clearings).map((s, k) => normShape(s, U, `${where} clearing ${k + 1}`));
  let bounds = null;
  if (h.bounds && Array.isArray(h.bounds.points || h.bounds)) {
    bounds = normShape({ type: 'polygon', points: h.bounds.points || h.bounds, smooth: false }, U, `${where} bounds`);
  }
  const margin = num(h.bounds && h.bounds.margin, course.outOfBoundsMargin) * U;

  return {
    index: i,
    number: num(h.number, i + 1),
    name: text(h.name),
    description: text(h.description),
    par: clamp(Math.round(num(h.par, 4)), 3, 6),
    handicap: num(h.handicap, 0),
    tee,
    aims,
    pin,
    green,
    fairways,
    bunkers,
    water,
    trees,
    forests,
    clearings,
    terrain,
    bounds,
    margin,
    biome: biomeId,
    biomeSky: biome?.sky ?? null,
    wind: h.wind || raw.wind || biome?.wind || course.wind,
    firmness: clamp(num(h.firmness, course.firmness), 0, 1),
    scenery,
    // appearance only: terrain colours and how much soil and rock shows
    look: { palette: tr.palette || null, bare: num(tr.bare, 0), cliffs: num(tr.cliffs, 0) },
    mowing: normalizeMowing(h.mowing, course.mowing, U, where, warnings),
    sky: checkSky(own.sky, where, warnings),
  };
}

// ------------------------------------------------------------------ shapes → signed distance functions

function sdSegment(px, py, ax, ay, bx, by) {
  const ex = bx - ax, ey = by - ay;
  const wx = px - ax, wy = py - ay;
  const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1), 0, 1);
  return [Math.hypot(wx - ex * t, wy - ey * t), t];
}

function sdPolygon(px, py, pts) {
  const n = pts.length;
  let d = (px - pts[0][0]) ** 2 + (py - pts[0][1]) ** 2;
  let s = 1;
  for (let i = 0, j = n - 1; i < n; j = i, i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    const ex = xj - xi, ey = yj - yi, wx = px - xi, wy = py - yi;
    const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1), 0, 1);
    const bx = wx - ex * t, by = wy - ey * t;
    const dd = bx * bx + by * by;
    if (dd < d) d = dd;
    const c1 = py >= yi, c2 = py < yj, c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
  }
  return s * Math.sqrt(d);
}

function bboxOf(pts, pad = 0) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

export function normShape(s, U, where) {
  if (!s || typeof s !== 'object') throw new CourseError(`${where}: shape must be an object.`);
  let type = s.type;
  if (!type) {
    if (s.points) type = s.width !== undefined || (Array.isArray(s.points[0]) && s.points[0].length >= 3) ? 'path' : 'polygon';
    else if (s.radius !== undefined) type = 'circle';
    else if (s.size) type = 'ellipse';
  }
  const pt = (p) => {
    if (!Array.isArray(p) || p.length < 2 || !isFinite(p[0]) || !isFinite(p[1])) throw new CourseError(`${where}: bad point ${JSON.stringify(p)}.`);
    return p;
  };
  switch (type) {
    case 'circle':
    case 'ellipse': {
      const c = pt(s.center);
      const cx = c[0] * U, cy = c[1] * U;
      let rx, ry;
      if (type === 'circle') rx = ry = num(s.radius, 5) * U;
      else {
        if (!Array.isArray(s.size)) throw new CourseError(`${where}: ellipse needs "size": [width, length].`);
        rx = (num(s.size[0], 10) * U) / 2;
        ry = (num(s.size[1], 10) * U) / 2;
      }
      const ang = num(s.angle, 0) * DEG; // clockwise from north: rotates the length axis
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const sdf = (x, y) => {
        const dx = x - cx, dy = y - cy;
        const lx = dx * ca - dy * sa, ly = dx * sa + dy * ca;
        const k0 = Math.hypot(lx / rx, ly / ry);
        const k1 = Math.hypot(lx / (rx * rx), ly / (ry * ry));
        if (k1 < 1e-9) return -Math.min(rx, ry);
        return (k0 * (k0 - 1)) / k1;
      };
      const outline = [];
      for (let k = 0; k < 48; k++) {
        const t = (k / 48) * Math.PI * 2;
        const lx = Math.cos(t) * rx, ly = Math.sin(t) * ry;
        outline.push([cx + lx * ca + ly * sa, cy - lx * sa + ly * ca]);
      }
      const bbox = bboxOf(outline, 0.5);
      return { type, center: [cx, cy], outline, bbox, sdf, parts: [{ bbox, sdf }] };
    }
    case 'polygon': {
      if (!Array.isArray(s.points) || s.points.length < 3) throw new CourseError(`${where}: polygon needs at least 3 points.`);
      let pts = s.points.map((p) => [pt(p)[0] * U, p[1] * U]);
      if (s.smooth !== false) pts = catmullRom(pts, true, 2.5);
      const sdf = (x, y) => sdPolygon(x, y, pts);
      let cx = 0, cy = 0;
      for (const p of pts) { cx += p[0]; cy += p[1]; }
      const bbox = bboxOf(pts, 0.5);
      return { type, center: [cx / pts.length, cy / pts.length], outline: pts, bbox, sdf, parts: [{ bbox, sdf }] };
    }
    case 'path': {
      if (!Array.isArray(s.points) || s.points.length < 2) throw new CourseError(`${where}: path needs at least 2 points.`);
      const w0 = num(s.width, 30);
      let pts = s.points.map((p) => [pt(p)[0] * U, p[1] * U, (num(p[2], w0) * U) / 2]);
      if (s.smooth !== false && pts.length > 2) pts = catmullRom(pts, false, 3);
      const parts = [];
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k], b = pts[k + 1];
        const r = Math.max(a[2], b[2]);
        const sdf = (x, y) => {
          const [d, t] = sdSegment(x, y, a[0], a[1], b[0], b[1]);
          return d - (a[2] + (b[2] - a[2]) * t);
        };
        parts.push({ bbox: [Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r], sdf });
      }
      const sdf = (x, y) => {
        let d = Infinity;
        for (const p of parts) d = Math.min(d, p.sdf(x, y));
        return d;
      };
      const outlinePts = [];
      for (const p of pts) outlinePts.push([p[0] - p[2], p[1] - p[2]], [p[0] + p[2], p[1] + p[2]]);
      const mid = pts[Math.floor(pts.length / 2)];
      return { type, center: [mid[0], mid[1]], centerline: pts, outline: outlinePts, bbox: bboxOf(outlinePts, 0.5), sdf, parts };
    }
    default:
      throw new CourseError(`${where}: unknown shape type "${type}". Use ellipse, circle, polygon or path.`);
  }
}

// ------------------------------------------------------------------ raster helpers

function rasterize(G, arr, shape, { expand = 0, value = 1, mode = 'max', scale = 1 } = {}) {
  const { minX, minY, res, W, H } = G;
  const pad = expand + 2 * res;
  for (const part of shape.parts) {
    const i0 = Math.max(0, Math.floor((part.bbox[0] - pad - minX) / res));
    const i1 = Math.min(W - 1, Math.ceil((part.bbox[2] + pad - minX) / res));
    const j0 = Math.max(0, Math.floor((part.bbox[1] - pad - minY) / res));
    const j1 = Math.min(H - 1, Math.ceil((part.bbox[3] + pad - minY) / res));
    for (let j = j0; j <= j1; j++) {
      const y = minY + (j + 0.5) * res;
      for (let i = i0; i <= i1; i++) {
        const x = minX + (i + 0.5) * res;
        const d = part.sdf(x, y) - expand;
        if (d >= 0.5 * res) continue;
        const cov = clamp(0.5 - d / res, 0, 1);
        const k = j * W + i;
        if (mode === 'max') {
          const v = cov * value * scale;
          if (v > arr[k]) arr[k] = v;
        } else if (cov > 0.02) arr[k] = value;
      }
    }
  }
}

function boxPass(src, dst, W, H, r, horizontal) {
  const inv = 1 / (2 * r + 1);
  const n = horizontal ? W : H, lines = horizontal ? H : W;
  const stride = horizontal ? 1 : W;
  for (let l = 0; l < lines; l++) {
    const base = horizontal ? l * W : l;
    let acc = 0;
    for (let k = 0; k <= r && k < n; k++) acc += src[base + k * stride];
    for (let k = 0; k < n; k++) {
      dst[base + k * stride] = acc * inv;
      const ka = k + r + 1, kr = k - r;
      if (ka < n) acc += src[base + ka * stride];
      if (kr >= 0) acc -= src[base + kr * stride];
    }
  }
}

function blur(src, W, H, sigmaPx) {
  const r = Math.max(1, Math.round(sigmaPx));
  const a = Float32Array.from(src);
  const b = new Float32Array(W * H);
  for (let pass = 0; pass < 3; pass++) {
    boxPass(a, b, W, H, r, true);
    boxPass(b, a, W, H, r, false);
  }
  return a;
}

// two-pass chamfer distance transform; returns distance in pixels from cells where mask != 0
function distanceTransform(mask, W, H) {
  const INF = 1e9, D = 1.41421356;
  const d = new Float32Array(W * H);
  for (let k = 0; k < W * H; k++) d[k] = mask[k] ? 0 : INF;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const k = y * W + x;
      let v = d[k];
      if (x > 0 && d[k - 1] + 1 < v) v = d[k - 1] + 1;
      if (y > 0) {
        if (d[k - W] + 1 < v) v = d[k - W] + 1;
        if (x > 0 && d[k - W - 1] + D < v) v = d[k - W - 1] + D;
        if (x < W - 1 && d[k - W + 1] + D < v) v = d[k - W + 1] + D;
      }
      d[k] = v;
    }
  for (let y = H - 1; y >= 0; y--)
    for (let x = W - 1; x >= 0; x--) {
      const k = y * W + x;
      let v = d[k];
      if (x < W - 1 && d[k + 1] + 1 < v) v = d[k + 1] + 1;
      if (y < H - 1) {
        if (d[k + W] + 1 < v) v = d[k + W] + 1;
        if (x < W - 1 && d[k + W + 1] + D < v) v = d[k + W + 1] + D;
        if (x > 0 && d[k + W - 1] + D < v) v = d[k + W - 1] + D;
      }
      d[k] = v;
    }
  return d;
}

// ------------------------------------------------------------------ Hole

export class Hole {
  constructor(course, index, opts = {}) {
    const spec = course.holes[index];
    this.course = course;
    this.spec = spec;
    this.index = index;
    this.number = spec.number;
    this.name = spec.name;
    this.description = spec.description;
    this.par = spec.par;
    this.rng = mulberry32(opts.seed ?? ((Math.random() * 2 ** 31) | 0));
    this.build();
  }

  build() {
    const s = this.spec;
    const t0 = Date.now();
    this.line = [s.tee.position, ...s.aims, s.pin];

    // ---- extent of everything that matters
    const pts = [s.tee.position, s.pin, ...s.aims];
    const addBox = (b) => pts.push([b[0], b[1]], [b[2], b[3]]);
    addBox(s.green.shape.bbox);
    for (const sh of [...s.fairways, ...s.bunkers, ...s.water]) addBox(sh.bbox);
    for (const t of s.trees) pts.push(t.p);
    for (const f of s.forests) addBox(f.shape.bbox);
    if (s.bounds) addBox(s.bounds.bbox);
    const fb = bboxOf(pts, 0);
    this.featureBox = fb;
    const pad = s.margin + 40;
    let minX = fb[0] - pad, minY = fb[1] - pad, maxX = fb[2] + pad, maxY = fb[3] + pad;
    const area = (maxX - minX) * (maxY - minY);
    let res = Math.max(0.4, Math.sqrt(area / 750000));
    res = Math.max(res, (maxX - minX) / 2040, (maxY - minY) / 2040);
    const W = Math.ceil((maxX - minX) / res), H = Math.ceil((maxY - minY) / res);
    const G = (this.grid = { minX, minY, res, W, H, maxX: minX + W * res, maxY: minY + H * res });
    const N = W * H;

    // ---- sharp surface masks
    const F = () => new Float32Array(N);
    const fairway = F(), green = F(), fringe = F(), sand = F(), sandDepth = F(), water = F(), tee = F();
    for (const f of s.fairways) rasterize(G, fairway, f);
    rasterize(G, green, s.green.shape);
    rasterize(G, fringe, s.green.shape, { expand: s.green.fringe });
    for (const b of s.bunkers) {
      rasterize(G, sand, b);
      rasterize(G, sandDepth, b, { value: b.depth });
    }
    for (const w of s.water) rasterize(G, water, w);
    // greens (with their collar) and the tee are always land: a pond drawn around a green makes an island
    const island = F();
    rasterize(G, island, s.green.shape, { expand: s.green.fringe + 1.5 });

    // tee box: rectangle facing the first aim point
    const tp = s.tee.position;
    const firstTarget = this.line[1];
    this.teeBearing = bearing(firstTarget[0] - tp[0], firstTarget[1] - tp[1]);
    const fx = Math.sin(this.teeBearing), fy = Math.cos(this.teeBearing);
    const rx = fy, ry = -fx; // right vector
    const hw = s.tee.size[0] / 2, hl = s.tee.size[1] / 2;
    const teeShape = normShape(
      {
        type: 'polygon',
        smooth: false,
        points: [
          [tp[0] - rx * hw - fx * hl * 0.6, tp[1] - ry * hw - fy * hl * 0.6],
          [tp[0] + rx * hw - fx * hl * 0.6, tp[1] + ry * hw - fy * hl * 0.6],
          [tp[0] + rx * hw + fx * hl * 1.4, tp[1] + ry * hw + fy * hl * 1.4],
          [tp[0] - rx * hw + fx * hl * 1.4, tp[1] - ry * hw + fy * hl * 1.4],
        ],
      },
      1,
      'tee'
    );
    rasterize(G, tee, teeShape);
    rasterize(G, island, teeShape, { expand: 2 });
    for (let k = 0; k < N; k++) if (island[k] > 0) water[k] = Math.max(0, water[k] - island[k]);
    this.teeShape = teeShape;

    // ---- smoothed masks that shape the terrain
    const px = (m) => m / res;
    this.m = {
      fairway, green, fringe, sand, water, tee,
      fairwayBlur: blur(fairway, W, H, px(1.6)),
      fairwayWide: blur(fairway, W, H, px(7)),
      greenBlur: blur(green, W, H, px(3.2)),
      teeBlur: blur(tee, W, H, px(1.4)),
      sandDepth: blur(sandDepth, W, H, px(0.75)),
      waterBlur: blur(water, W, H, px(2.2)),
      waterLevel: F(),
      waterDepth: F(),
    };

    // ---- base terrain control points
    const tr = s.terrain;
    this.ctrl = [];
    this.gridGreen = !!tr.grid && !s.green.shaped;
    if (s.tee.elevation !== undefined) this.ctrl.push([tp[0], tp[1], s.tee.elevation]);
    const gc = s.green.shape.center;
    if (s.green.elevation !== undefined) this.ctrl.push([gc[0], gc[1], s.green.elevation]);
    for (const p of tr.points) this.ctrl.push(p);
    this.coreBox = [fb[0] - s.margin, fb[1] - s.margin, fb[2] + s.margin, fb[3] + s.margin];

    this.greenZ = s.green.elevation !== undefined ? s.green.elevation : this.base(gc[0], gc[1]);
    this.teeZ = (s.tee.elevation !== undefined ? s.tee.elevation : this.base(tp[0], tp[1])) + 0.25;
    const sb = s.green.slope.toward;
    this.greenSlope = [Math.sin(sb) * s.green.slope.percent * 0.01, Math.cos(sb) * s.green.slope.percent * 0.01];
    this.greenCenter = gc;

    // ---- water levels (flat surface per body)
    this.waterBodies = [];
    for (const w of s.water) {
      let L = w.level;
      if (L === undefined) {
        L = Infinity;
        for (const p of w.outline) L = Math.min(L, this.base(p[0], p[1]));
        if (w.type === 'path') for (const p of w.centerline) L = Math.min(L, this.base(p[0], p[1]));
        L -= 0.35;
      }
      rasterize(G, this.m.waterLevel, w, { expand: 10, value: L, mode: 'set' });
      rasterize(G, this.m.waterDepth, w, { expand: 10, value: w.depth, mode: 'set' });
      this.waterBodies.push({ level: L, bbox: w.bbox, shape: w });
    }

    // ---- out of bounds: distance from the playable corridor
    const playable = new Uint8Array(N);
    const corridor = F();
    rasterize(G, corridor, normShape({ type: 'path', smooth: false, points: this.line.map((p) => [p[0], p[1], 24]) }, 1, 'corridor'));
    for (let k = 0; k < N; k++)
      playable[k] = fairway[k] > 0.5 || fringe[k] > 0.5 || tee[k] > 0.5 || sand[k] > 0.5 || water[k] > 0.5 || corridor[k] > 0.5 ? 1 : 0;
    const dist = distanceTransform(playable, W, H);
    for (let k = 0; k < N; k++) dist[k] *= res;
    this.m.dist = dist;

    // ---- pin / tee positions in 3D
    this.pin = { x: s.pin[0], y: s.pin[1], z: this.height(s.pin[0], s.pin[1]) };
    this.tee = { x: tp[0], y: tp[1], z: this.height(tp[0], tp[1]) };
    this.yardage = 0;
    for (let k = 1; k < this.line.length; k++) this.yardage += Math.hypot(this.line[k][0] - this.line[k - 1][0], this.line[k][1] - this.line[k - 1][1]);

    this.greenSpeed = s.green.speed;
    this.firmness = s.firmness;
    this.resolveWind();
    this.placeTrees();
    this.placeRocks();
    this.placeStakes();
    this.buildTime = Date.now() - t0;
  }

  // ---------------------------------------------------------------- sampling
  sample(arr, x, y) {
    const G = this.grid;
    const fx = (x - G.minX) / G.res - 0.5, fy = (y - G.minY) / G.res - 0.5;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    if (ix < 0 || iy < 0 || ix >= G.W - 1 || iy >= G.H - 1) return 0;
    const tx = fx - ix, ty = fy - iy, k = iy * G.W + ix;
    const a = arr[k], b = arr[k + 1], c = arr[k + G.W], d = arr[k + G.W + 1];
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  }

  inGrid(x, y) {
    const G = this.grid;
    return x > G.minX + G.res && y > G.minY + G.res && x < G.maxX - G.res && y < G.maxY - G.res;
  }

  // smooth rolling ground before features are carved in
  base(x, y) {
    const tr = this.spec.terrain;
    let h = 0;
    if (tr.grid) h = tr.grid(x, y); // measured ground replaces the control points
    else if (this.ctrl.length) {
      let ws = 0, hs = 0;
      for (const c of this.ctrl) {
        const w = 1 / ((x - c[0]) ** 2 + (y - c[1]) ** 2 + 900);
        ws += w;
        hs += w * c[2];
      }
      h = hs / ws;
    }
    for (const hl of tr.hills) h += hl.h * Math.exp((-((x - hl.c[0]) ** 2 + (y - hl.c[1]) ** 2) / (hl.r * hl.r)) * 1.6);
    const fw = Math.min(1, this.sample(this.m.fairwayWide, x, y) * 1.5);
    const und = tr.undulation;
    h += und * fbm(x / 60, y / 60, tr.seed, 4) * (1 - 0.55 * fw);
    h += und * 0.18 * noise2(x / 9, y / 9, tr.seed + 7) * (1 - 0.85 * fw);
    // rising land around the hole frames the view
    const cb = this.coreBox;
    const ox = Math.max(cb[0] - x, 0, x - cb[2]), oy = Math.max(cb[1] - y, 0, y - cb[3]);
    const o = Math.hypot(ox, oy);
    if (o > 0) {
      const s = smoothstep(0, 220, o);
      h += s * tr.surround * (0.55 + 0.45 * fbm(x / 180, y / 180, tr.seed + 3, 3)) + s * s * 18 * Math.max(0, fbm(x / 400, y / 400, tr.seed + 9, 2));
    }
    return h;
  }

  greenTarget(x, y) {
    const gc = this.greenCenter;
    let h = this.greenZ - (this.greenSlope[0] * (x - gc[0]) + this.greenSlope[1] * (y - gc[1]));
    for (const c of this.spec.green.contours) h += c.h * Math.exp(-((x - c.c[0]) ** 2 + (y - c.c[1]) ** 2) / (c.r * c.r));
    return h;
  }

  // greenTarget without its contours
  greenTarget0(x, y) {
    const gc = this.greenCenter;
    return this.greenZ - (this.greenSlope[0] * (x - gc[0]) + this.greenSlope[1] * (y - gc[1]));
  }

  height(x, y) {
    const m = this.m;
    let h = this.base(x, y);
    const wb = this.sample(m.waterBlur, x, y);
    if (wb > 1e-3) {
      const L = this.sample(m.waterLevel, x, y), D = this.sample(m.waterDepth, x, y);
      const target = L + 0.12 - (D + 0.12) * smoothstep(0.5, 0.85, wb);
      h = lerp(h, target, smoothstep(0, 0.5, wb));
    }
    const gb = this.sample(m.greenBlur, x, y);
    if (gb > 1e-3) {
      // over a terrain grid an unshaped green keeps the real ground, plus any contours
      const target = this.gridGreen ? h + this.greenTarget(x, y) - this.greenTarget0(x, y) : this.greenTarget(x, y);
      h = lerp(h, target, smoothstep(0.02, 0.62, gb));
    }
    const tb = this.sample(m.teeBlur, x, y);
    if (tb > 1e-3) h = lerp(h, this.teeZ, smoothstep(0.03, 0.55, tb));
    const sd = this.sample(m.sandDepth, x, y);
    if (sd > 1e-4) h -= sd + 0.04 * noise2(x * 0.7, y * 0.7, 3) * Math.min(1, sd * 3);
    return h;
  }

  normal(x, y, e = 0.2) {
    const dx = (this.height(x + e, y) - this.height(x - e, y)) / (2 * e);
    const dy = (this.height(x, y + e) - this.height(x, y - e)) / (2 * e);
    const l = Math.hypot(dx, dy, 1);
    return [-dx / l, -dy / l, 1 / l];
  }

  waterLevelAt(x, y) {
    return this.sample(this.m.waterLevel, x, y);
  }

  isOB(x, y) {
    if (this.spec.bounds) return this.spec.bounds.sdf(x, y) > 0;
    if (!this.inGrid(x, y)) return true;
    return this.sample(this.m.dist, x, y) > this.spec.margin;
  }

  surface(x, y, z) {
    if (this.isOB(x, y)) return SURF.OB;
    const m = this.m;
    if (this.sample(m.water, x, y) > 0.5) {
      const ground = z !== undefined ? z : this.height(x, y);
      if (ground < this.waterLevelAt(x, y) + 0.03) return SURF.WATER;
    }
    if (this.sample(m.sand, x, y) > 0.5) return SURF.SAND;
    if (this.sample(m.green, x, y) > 0.5) return SURF.GREEN;
    if (this.sample(m.fringe, x, y) > 0.5) return SURF.FRINGE;
    if (this.sample(m.tee, x, y) > 0.5) return SURF.TEE;
    if (this.sample(m.fairway, x, y) > 0.5) return SURF.FAIRWAY;
    if (this.sample(m.fairwayBlur, x, y) > 0.12) return SURF.FIRST_CUT;
    return SURF.ROUGH;
  }

  inWaterMask(x, y) {
    return this.sample(this.m.water, x, y) > 0.5;
  }

  // The ground for drawing and planting on a hole with a mapped sea (level in metres). Past the grid the edge
  // heights carry on, which would run every rock and low spit out to the horizon: where that stretch of
  // edge is partly water, it is sea from there on. Solid land keeps going.
  seaGround(level, x, y, h = this.height(x, y)) {
    const G = this.grid;
    const ex = clamp(x, G.minX + G.res, G.maxX - G.res), ey = clamp(y, G.minY + G.res, G.maxY - G.res);
    const out = Math.hypot(x - ex, y - ey);
    if (!out) return h;
    let wet = 0;
    const step = Math.max(12, out * 0.15); // the carried-on heights average over a wider stretch farther out
    for (let n = -6; n <= 6; n++) {
      const px = ex !== x ? ex : clamp(ex + n * step, G.minX + G.res, G.maxX - G.res);
      const py = ex !== x ? clamp(ey + n * step, G.minY + G.res, G.maxY - G.res) : ey;
      if (this.height(px, py) < level) wet++;
    }
    return wet > 2 ? lerp(h, level - 3, smoothstep(0, 25, out)) : h;
  }

  // ---------------------------------------------------------------- wind
  resolveWind() {
    const w = this.spec.wind || {};
    const r = this.rng;
    let mph = Array.isArray(w.speed) ? lerp(num(w.speed[0], 0), num(w.speed[1], 10), r()) : num(w.speed, 0);
    let from = w.from === 'random' || w.from === undefined ? r() * 360 : num(w.from, 0);
    const toward = (from + 180) * DEG;
    const ms = mph * MPH;
    this.wind = { mph, from, ms, x: Math.sin(toward) * ms, y: Math.cos(toward) * ms };
  }

  // ---------------------------------------------------------------- trees
  makeTree(x, y, type, h, r) {
    const T = TREE_TYPES[type];
    const stretch = 0.85 + r() * 0.35;
    const z = this.height(x, y);
    const tree = {
      x, y, z, h, type,
      rot: r() * Math.PI * 2,
      tint: r(),
      stretch,
      trunkR: Math.max(0.15, T.trunkR * h),
      trunkH: T.trunkH * h,
      cz: z + T.cz * h,
      rx: T.rx * h * stretch,
      rz: T.rz * h,
    };
    if (T.capsules) tree.capsules = placeCapsules(T.capsules, x, y, z, h, tree.rot);
    return tree;
  }

  treeClear(x, y, buffer = 2) {
    const m = this.m;
    if (this.sample(m.green, x, y) > 0.01 || this.sample(m.fringe, x, y) > 0.01) return false;
    if (this.sample(m.tee, x, y) > 0.01 || this.sample(m.water, x, y) > 0.01 || this.sample(m.sand, x, y) > 0.01) return false;
    if (this.sample(m.fairway, x, y) > 0.01) return false;
    if (this.inGrid(x, y) && this.sample(m.dist, x, y) < buffer) return false;
    return true;
  }

  placeTrees() {
    const s = this.spec;
    const r = mulberry32(s.terrain.seed * 7919 + 13);
    let trees = [];
    const pickH = (type, range) => {
      const R = range || TREE_TYPES[type].height;
      return lerp(R[0], R[1], r());
    };
    for (const t of s.trees) trees.push(this.makeTree(t.p[0], t.p[1], t.type, t.h ?? pickH(t.type), r));
    for (const f of s.forests) {
      const types = f.types.length ? f.types : s.scenery.types;
      const bb = f.shape.bbox, sp = f.spacing;
      const fr = mulberry32(f.seed * 104729);
      for (let y = bb[1]; y <= bb[3]; y += sp)
        for (let x = bb[0]; x <= bb[2]; x += sp) {
          const px = x + (fr() - 0.5) * sp * 0.9, py = y + (fr() - 0.5) * sp * 0.9;
          if (f.shape.sdf(px, py) > 0 || !this.treeClear(px, py, 0)) continue;
          const type = types[Math.floor(fr() * types.length) % types.length];
          trees.push(this.makeTree(px, py, type, pickH(type, f.height), fr));
        }
    }
    // scenery: natural tree lines away from the playing corridor
    const sc = s.scenery;
    const dens = num(sc.treeDensity, 1);
    if (dens > 0) {
      const types = (sc.types || ['oak', 'pine']).filter(isType);
      const clearance = num(sc.clearance, 28) * this.course.U;
      const G = this.grid;
      const ext = 140;
      const sp = 11 / Math.sqrt(dens);
      const seed = s.terrain.seed;
      let count = 0;
      outer: for (let y = G.minY - ext; y < G.maxY + ext; y += sp)
        for (let x = G.minX - ext; x < G.maxX + ext; x += sp) {
          const px = x + (r() - 0.5) * sp * 0.95, py = y + (r() - 0.5) * sp * 0.95;
          const d = this.inGrid(px, py) ? this.sample(this.m.dist, px, py) : 1e9;
          if (d < clearance) continue;
          const clump = fbm(px / 85, py / 85, seed + 31, 3) + smoothstep(clearance, clearance + 70, d) * 0.25;
          if (clump < 0.02 - 0.1 * (dens - 1)) continue;
          if (!this.treeClear(px, py, clearance) || this.cleared(px, py)) continue;
          // type varies in patches
          const tsel = (fbm(px / 140, py / 140, seed + 77, 2) * 0.5 + 0.5 + r() * 0.25) * types.length;
          const type = types[Math.min(types.length - 1, Math.floor(tsel))];
          trees.push(this.makeTree(px, py, type, pickH(type) * (0.85 + 0.3 * r()), r));
          if (++count > 2600) break outer;
        }
    }
    this.placeUnderstory(trees);
    // nothing grows in a mapped sea, including the part of it beyond the hole's masks
    const sea = s.scenery.distant?.level;
    const level = sea * this.course.U;
    this.trees = Number.isFinite(sea) ? trees.filter((t) => this.seaGround(level, t.x, t.y, t.z) > level + 1) : trees; // none on rocks awash
    trees = this.trees;
    // spatial hash for collisions
    const cell = 12;
    const map = new Map();
    for (const t of trees) {
      if (!this.inGrid(t.x, t.y)) continue;
      const k = Math.floor(t.x / cell) + ',' + Math.floor(t.y / cell);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(t);
    }
    this.treeCell = cell;
    this.treeMap = map;
  }

  cleared(x, y) {
    for (const c of this.spec.clearings) if (x >= c.bbox[0] && x <= c.bbox[2] && y >= c.bbox[1] && y <= c.bbox[3] && c.sdf(x, y) < 0) return true;
    return false;
  }

  // optional shrubs along forest edges (scenery.understory 0..1); own RNG, so other trees never move
  placeUnderstory(trees) {
    const sc = this.spec.scenery;
    const amount = clamp(num(sc.understory, 0), 0, 1);
    if (!amount) return;
    const r = mulberry32(this.spec.terrain.seed * 6007 + 29);
    const clearance = num(sc.clearance, 28) * this.course.U;
    const R = TREE_TYPES.shrub.height;
    for (let i = 0, n = trees.length; i < n; i++) {
      const t = trees[i];
      const pick = r(), a = r() * Math.PI * 2, d = t.rx + 0.5 + r() * 4, h = lerp(R[0], R[1], r());
      if (pick >= amount || t.type === 'shrub') continue;
      const x = t.x + Math.cos(a) * d, y = t.y + Math.sin(a) * d;
      if (this.treeClear(x, y, clearance)) trees.push(this.makeTree(x, y, 'shrub', h, r));
    }
  }

  // Boulders (scenery.rocks). Solid ones collide as the sphere that is drawn; without "solid" they are
  // kept to pebbles. Own RNG, so trees never move.
  placeRocks() {
    const sc = this.spec.scenery, opt = sc.rocks || {};
    const density = num(opt.density, 0);
    this.rocks = [];
    this.hasRocks = false;
    if (density <= 0) return;
    const solid = opt.solid === true, U = this.course.U;
    let [lo, hi] = Array.isArray(opt.size) ? [opt.size[0] * U, opt.size[1] * U] : [0.1, solid ? 1 : 0.12];
    // collision only searches the neighbouring 12 m cells, so a bigger rock would be drawn but not hit
    hi = Math.min(hi, solid ? MAX_ROCK_R : 0.12);
    lo = Math.min(lo, hi);
    const clear = solid ? Math.max(12, num(sc.clearance, 28) * U * 0.6) : 4;
    const seed = this.spec.terrain.seed, r = mulberry32(seed * 3571 + 101);
    const G = this.grid, sp = 12 / Math.sqrt(density);
    outer: for (let y = G.minY; y < G.maxY; y += sp)
      for (let x = G.minX; x < G.maxX; x += sp) {
        const px = x + (r() - 0.5) * sp, py = y + (r() - 0.5) * sp, size = r(), yaw = r() * Math.PI * 2, tone = r();
        if (!this.inGrid(px, py) || fbm(px / 45, py / 45, seed + 53, 3) < 0.08) continue;
        const radius = lo + (hi - lo) * size * size;
        if (!this.treeClear(px, py, clear + radius) || this.cleared(px, py) || this.sample(this.m.fairwayBlur, px, py) > 0.02) continue;
        const rock = { x: px, y: py, z: this.height(px, py) + radius * 0.35, r: radius, yaw, tone, rock: solid };
        this.rocks.push(rock);
        if (solid) this.addCollider({ ...rock, rx: radius, capsules: [{ a: [px, py, rock.z], b: [px, py, rock.z], r: radius, part: 'rock' }] });
        if (this.rocks.length >= 500) break outer;
      }
  }

  addCollider(o) {
    const k = Math.floor(o.x / this.treeCell) + ',' + Math.floor(o.y / this.treeCell);
    if (!this.treeMap.has(k)) this.treeMap.set(k, []);
    this.treeMap.get(k).push(o);
    this.hasRocks = true;
  }

  treesNear(x, y) {
    const c = this.treeCell, cx = Math.floor(x / c), cy = Math.floor(y / c);
    const out = [];
    for (let j = -1; j <= 1; j++)
      for (let i = -1; i <= 1; i++) {
        const l = this.treeMap.get(cx + i + ',' + (cy + j));
        if (l) for (const t of l) out.push(t);
      }
    return out;
  }

  // ---------------------------------------------------------------- OB stakes
  placeStakes() {
    const stakes = [];
    const spacing = 20;
    if (this.spec.bounds) {
      const pts = this.spec.bounds.outline;
      for (let k = 0; k < pts.length; k++) {
        const a = pts[k], b = pts[(k + 1) % pts.length];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (let t = 0; t < L; t += spacing) stakes.push([lerp(a[0], b[0], t / L), lerp(a[1], b[1], t / L)]);
      }
    } else {
      const G = this.grid, d = this.m.dist, M = this.spec.margin;
      const cand = [];
      for (let j = 1; j < G.H - 1; j += 2)
        for (let i = 1; i < G.W - 1; i += 2) {
          const v = d[j * G.W + i];
          if (Math.abs(v - M) < G.res * 1.5) cand.push([G.minX + (i + 0.5) * G.res, G.minY + (j + 0.5) * G.res]);
        }
      for (const c of cand) {
        let ok = true;
        for (const s of stakes) if ((s[0] - c[0]) ** 2 + (s[1] - c[1]) ** 2 < spacing * spacing) { ok = false; break; }
        if (ok) stakes.push(c);
      }
    }
    this.stakes = stakes.map(([x, y]) => ({ x, y, z: this.height(x, y) }));
  }

  // ---------------------------------------------------------------- packed textures for the renderer
  packTextures() {
    const { W, H } = this.grid, m = this.m;
    const A = new Uint8Array(W * H * 4), B = new Uint8Array(W * H * 4);
    const q = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0);
    for (let k = 0; k < W * H; k++) {
      A[k * 4] = q(m.fairway[k]);
      A[k * 4 + 1] = q(m.green[k]);
      A[k * 4 + 2] = q(m.sand[k]);
      A[k * 4 + 3] = q(m.water[k]);
      B[k * 4] = q(m.tee[k]);
      B[k * 4 + 1] = q(m.fringe[k]);
      B[k * 4 + 2] = q(m.fairwayBlur[k]);
      B[k * 4 + 3] = q(m.waterBlur[k]);
    }
    return { W, H, A, B };
  }
}

export function buildHole(course, index, opts) {
  return new Hole(course, index, opts);
}
