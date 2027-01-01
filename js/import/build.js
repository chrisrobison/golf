// Turns classified OpenStreetMap features plus an elevation sampler into a Fairway course document. Pure.
// Nothing is invented silently: whatever is missing or made up is listed in hole.geo.notes and the report.
//
// Each hole gets its own frame, as the game expects: [0, 0] on the tee, +y toward the pin, yards.
import { projector, dist, lineDist, lineLength, inPolygon, ringDist, ringNearLine, centroid, simplifyRing, clipRing, seaRings } from './geo.js';

const YD = 0.9144, RAD = Math.PI / 180;
export const ATTRIBUTION = 'Map data © OpenStreetMap contributors (ODbL). Elevation: USGS 3DEP.';
export const GRID_SPACING = 4; // yards
export const MAX_GREEN_SLOPE = 2.8; // percent; much beyond this a ball barely stops
const REACH = 120; // yards of water and woods kept beyond a hole's own features
const SEA_DEPTH = 3; // metres the seabed is set below sea level, whatever the elevation data says there

const r1 = (v) => Math.round(v * 10) / 10 || 0;
const degrees = (v) => Math.round(((v % 360) + 360) % 360);

function refOf(t) {
  const n = parseInt(t.ref, 10);
  return n > 0 && n < 100 ? n : null;
}

// trees given to mapped trees and woods of unknown species, when a landscape was asked for
const BIOME_TREES = { 'sonoran-desert': ['palm', 'shrub', 'cactus'], 'alpine-mountain': ['pine'], 'temperate-parkland': ['oak', 'pine'], 'scottish-links': ['shrub'] };

function treeType(tags, i, fallback = ['pine', 'cypress', 'cypress']) {
  const s = `${tags.genus || ''} ${tags.species || ''} ${tags.taxon || ''}`.toLowerCase();
  if (/cupress|cypress/.test(s)) return { type: 'cypress', known: true };
  if (/pinus|pine|cedr|sequoia/.test(s) || tags.leaf_type === 'needleleaved') return { type: 'pine', known: true };
  if (/palm|phoenix|washingtonia/.test(s) || tags.leaf_type === 'palm') return { type: 'palm', known: true };
  if (/quercus|oak/.test(s) || tags.leaf_type === 'broadleaved') return { type: 'oak', known: true };
  return { type: fallback[i % fallback.length], known: false };
}

// least-squares plane z = a + bx + cy
function fitPlane(pts) {
  let n = 0, sx = 0, sy = 0, sz = 0;
  for (const p of pts) { n++; sx += p[0]; sy += p[1]; sz += p[2]; }
  const mx = sx / n, my = sy / n, mz = sz / n;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (const p of pts) {
    const x = p[0] - mx, y = p[1] - my, z = p[2] - mz;
    xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z;
  }
  const det = xx * yy - xy * xy || 1;
  return { x: mx, y: my, z: mz, bx: (xz * yy - yz * xy) / det, by: (yz * xx - xz * xy) / det };
}

// outlines: rings of [lat, lon]; features: classify() output; elevation(lat, lon) -> metres or null
export function buildCourse({ name, location, outlines, features, elevation, options = {} }) {
  const all = outlines.flat();
  if (!all.length) throw new Error('The course has no outline in OpenStreetMap.');
  const P = projector(all.reduce((s, p) => s + p[0], 0) / all.length, all.reduce((s, p) => s + p[1], 0) / all.length);
  const xy = (ll) => P.to(ll[0], ll[1]);
  const bounds = outlines.map((r) => r.map(xy));
  const onCourse = (p) => bounds.some((r) => ringDist(p, r) < 40);
  const rings = (list) => list.map((f) => ({ ...f, pts: f.ring.map(xy) })).map((f) => ({ ...f, c: centroid(f.pts) }));
  const greens = rings(features.greens), fairways = rings(features.fairways), tees = rings(features.tees);
  const bunkers = rings(features.bunkers), water = rings(features.water), woods = rings(features.woods);
  const pins = features.pins.map((p) => xy(p.at));
  const trees = features.trees.map((t) => ({ p: xy(t.at), tags: t.tags }));
  for (const row of features.treeRows) {
    const l = row.line.map(xy);
    for (let i = 1; i < l.length; i++) {
      const d = dist(l[i - 1], l[i]);
      for (let s = 0; s < d; s += 8) trees.push({ p: [l[i - 1][0] + ((l[i][0] - l[i - 1][0]) * s) / d, l[i - 1][1] + ((l[i][1] - l[i - 1][1]) * s) / d], tags: row.tags });
    }
  }
  const coastLines = features.coast.map((c) => c.line.map(xy));
  const coast = coastLines.flat();
  const ground = (p) => elevation(...P.from(p[0], p[1]));
  const courseNotes = [];

  // ---- holes, one per ref
  const byRef = new Map();
  // one course of several on the same ground: match on the hole's name and course name
  const wanted = options.holes ? new RegExp(options.holes, 'i') : null;
  for (const h of features.holes) {
    if (wanted && !wanted.test(`${h.tags.name ?? ''} ${h.tags['golf:course:name'] ?? ''}`)) continue;
    const ref = refOf(h.tags), line = h.line.map(xy);
    if (!onCourse(line[Math.floor(line.length / 2)])) continue;
    if (!ref) { courseNotes.push(`A hole line without a number was skipped (${h.id}).`); continue; }
    if (byRef.has(ref)) { courseNotes.push(`More than one line is numbered ${ref}; only the first was used.`); continue; }
    byRef.set(ref, { ref, tags: h.tags, line });
  }
  const holes = [...byRef.values()].sort((a, b) => a.ref - b.ref);
  if (!holes.length) throw new Error('No numbered golf holes are mapped on this course.');
  const gap = holes.filter((h, i) => h.ref !== i + 1);
  if (gap.length) courseNotes.push(`Hole numbering has gaps: mapped holes are ${holes.map((h) => h.ref).join(', ')}.`);

  // ---- each hole's own features
  const nearest = (list, p, max) => {
    let best = null, d = max;
    for (const f of list) {
      const v = ringDist(p, f.pts) + dist(p, f.c) * 1e-3;
      if (v < d) { d = v; best = f; }
    }
    return best;
  };
  for (const h of holes) {
    h.notes = [];
    const end = () => h.line[h.line.length - 1];
    const toGreen = (p) => Math.min(Infinity, ...greens.map((g) => ringDist(p, g.pts)));
    if (toGreen(h.line[0]) + 5 < toGreen(end())) {
      h.line.reverse();
      h.notes.push('The mapped line ran green to tee; it was reversed.');
    }
    h.green = nearest(greens, end(), 30);
    if (!h.green) {
      const [x, y] = end();
      h.green = { id: 'made-up' + h.ref, pts: Array.from({ length: 16 }, (_, i) => [x + 11 * Math.cos(i * Math.PI / 8), y + 11 * Math.sin(i * Math.PI / 8)]), c: [x, y] };
      h.notes.push('No green is mapped: a 12-yard circle was made up at the end of the hole line.');
    }
    const pin = pins.find((p) => inPolygon(p, h.green.pts));
    h.pin = pin || (inPolygon(end(), h.green.pts) ? end() : h.green.c);
    if (!pin) h.notes.push('No pin is mapped: the flag is at the end of the hole line or the middle of the green.');
    // keep the flag a yard inside the edge
    for (let i = 0; i < 20 && (!inPolygon(h.pin, h.green.pts) || lineDist(h.pin, [...h.green.pts, h.green.pts[0]]) < 1.5); i++)
      h.pin = [h.pin[0] + (h.green.c[0] - h.pin[0]) * 0.2, h.pin[1] + (h.green.c[1] - h.pin[1]) * 0.2];
    h.teeAt = h.line[0];
    h.tees = tees.filter((t) => ringDist(h.teeAt, t.pts) < 30);
    if (!h.tees.length) h.notes.push('No tee box is mapped: a standard one was placed at the start of the hole line.');
    h.teeBox = nearest(h.tees, h.teeAt, 30);
    // doglegs: interior vertices where the line really turns
    const inner = h.line.slice(1, -1).filter((p, i) => {
      const a = h.line[i], b = h.line[i + 2];
      let turn = Math.abs(Math.atan2(b[0] - p[0], b[1] - p[1]) - Math.atan2(p[0] - a[0], p[1] - a[1])) / RAD;
      if (turn > 180) turn = 360 - turn;
      return turn > 8 && dist(p, h.teeAt) > 35 && dist(p, h.pin) > 35;
    });
    h.route = [h.teeAt, ...inner, h.pin];
  }

  const coastDist = (p) => coast.reduce((m, c) => Math.min(m, dist(p, c)), Infinity);
  let unknownTrees = 0;

  // ---- frames, elevation grids and heights
  for (const h of holes) {
    const bearing = Math.atan2(h.pin[0] - h.teeAt[0], h.pin[1] - h.teeAt[1]);
    const s = Math.sin(bearing), c = Math.cos(bearing);
    h.bearing = bearing / RAD;
    h.local = (p) => {
      const dx = p[0] - h.teeAt[0], dy = p[1] - h.teeAt[1];
      return [(dx * c - dy * s) / YD, (dx * s + dy * c) / YD];
    };
    h.world = ([x, y]) => [h.teeAt[0] + (x * c + y * s) * YD, h.teeAt[1] + (-x * s + y * c) * YD];

    const line = h.route;
    const nearLine = (f, d) => ringNearLine(f.pts, line, d) || ringDist(f.c, h.green.pts) < d;
    const samples = [];
    for (let i = 1; i < line.length; i++)
      for (let t = 0; t <= 1; t += 0.05) samples.push([line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t]);
    // the hole's own: crossed by the line, or around its green (mapped lines often miss the fairway itself)
    const ownFairways = fairways.filter((f) => samples.some((p) => inPolygon(p, f.pts)) || inPolygon(h.green.c, f.pts));
    // neighbours' fairways and greens are drawn as fairway so they show (and stay clear of trees)
    const neighbours = [...fairways.filter((f) => !ownFairways.includes(f)), ...greens.filter((g) => g !== h.green)].filter((f) => ringNearLine(f.pts, line, 45));
    h.shapes = {
      own: ownFairways.length,
      fairways: [...ownFairways, ...neighbours],
      bunkers: bunkers.filter((b) => nearLine(b, 45)),
      water: water.filter((w) => nearLine(w, 90)),
      woods: woods.filter((w) => nearLine(w, 90)),
    };
    h.trees = trees.filter((t) => lineDist(t.p, line) < 90 && !inPolygon(t.p, h.green.pts));
    h.clear = holes.filter((o) => o !== h && o.route.some((p, i) => i && (lineDist(p, line) < 120 || lineDist(o.route[i - 1], line) < 120)));
    if (!ownFairways.length) h.notes.push(fairways.some((f) => ringNearLine(f.pts, line, 20))
      ? 'No fairway is crossed by the hole line: one close by is drawn, check that it belongs to this hole.'
      : h.tags.par === '3' ? 'No fairway is mapped (common for a par 3): rough runs from tee to green.' : 'No fairway is mapped: rough runs from tee to green.');
    if (!h.shapes.bunkers.length) h.notes.push('No bunkers are mapped here.');

    // a lake or a canal can run for miles: keep what is near the hole, or the grids grow without limit
    const core = [...line, ...h.green.pts, ...h.shapes.fairways.flatMap((f) => f.pts), ...h.shapes.bunkers.flatMap((f) => f.pts)].map(h.local);
    const window = [Math.min(...core.map((p) => p[0])) - REACH, Math.min(...core.map((p) => p[1])) - REACH, Math.max(...core.map((p) => p[0])) + REACH, Math.max(...core.map((p) => p[1])) + REACH];
    const clip = (list) => list.map((f) => ({ ...f, local: clipRing(f.pts.map(h.local), window) })).filter((f) => f.local.length);
    h.shapes.water = clip(h.shapes.water);
    h.shapes.woods = clip(h.shapes.woods);

    // grid extent: everything drawn for this hole, with room around it
    const pts = [...core, ...h.shapes.water.flatMap((f) => f.local)];
    const pad = 70;
    const x0 = Math.floor((Math.min(...pts.map((p) => p[0])) - pad) / GRID_SPACING) * GRID_SPACING;
    const y0 = Math.floor((Math.min(...pts.map((p) => p[1])) - pad) / GRID_SPACING) * GRID_SPACING;
    const cols = Math.ceil((Math.max(...pts.map((p) => p[0])) + pad - x0) / GRID_SPACING) + 1;
    const rows = Math.ceil((Math.max(...pts.map((p) => p[1])) + pad - y0) / GRID_SPACING) + 1;
    let holesInData = 0;
    const z = [];
    for (let j = 0; j < rows; j++) {
      const row = [];
      for (let i = 0; i < cols; i++) {
        // average of four points, to take the grain out of the 2 m raster
        let sum = 0, n = 0;
        for (const [ox, oy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const v = ground(h.world([x0 + i * GRID_SPACING + ox * 0.8, y0 + j * GRID_SPACING + oy * 0.8]));
          if (v !== null) { sum += v; n++; }
        }
        if (!n) holesInData++;
        row.push(n ? sum / n : null);
      }
      z.push(row);
    }
    if (holesInData === rows * cols) throw new Error(`Hole ${h.ref}: there is no elevation data here.`);
    for (let pass = 0; z.some((row) => row.includes(null)); pass++)
      for (let j = 0; j < rows; j++)
        for (let i = 0; i < cols; i++) {
          if (z[j][i] !== null) continue;
          const near = [z[j - 1]?.[i], z[j + 1]?.[i], z[j][i - 1], z[j][i + 1]].filter((v) => v !== null && v !== undefined);
          if (near.length) z[j][i] = near.reduce((a, b) => a + b, 0) / near.length;
        }
    if (holesInData) h.notes.push(`${holesInData} of ${rows * cols} elevation samples were missing and filled from their neighbours.`);
    // the ocean is not mapped as an area, only as a coastline: make the area, and sink the ground under it
    // (a yard past the grid, so its outermost samples count as inside)
    h.sea = seaRings(coastLines.map((l) => l.map(h.local)), [x0 - 1, y0 - 1, x0 + (cols - 1) * GRID_SPACING + 1, y0 + (rows - 1) * GRID_SPACING + 1]);
    if (h.sea.length) {
      const wet = [];
      for (let j = 0; j < rows; j++)
        for (let i = 0; i < cols; i++)
          if (h.sea.some((r) => inPolygon([x0 + i * GRID_SPACING, y0 + j * GRID_SPACING], r))) wet.push([j, i]);
      if (wet.length) {
        const heights = wet.map(([j, i]) => z[j][i]).sort((a, b) => a - b);
        h.seaLevel = heights[Math.floor(heights.length / 2)] + 0.3;
        for (const [j, i] of wet) z[j][i] = h.seaLevel - SEA_DEPTH;
      } else h.sea = [];
    }
    h.grid = { x0, y0, z };
  }
  const datum = Math.floor(Math.min(...holes.flatMap((h) => h.grid.z.map((r) => Math.min(...r)))));

  // ---- write out
  const report = { course: name, holes: [], notes: courseNotes };
  const out = holes.map((h) => {
    const pt = (p) => h.local(p).map(r1);
    const poly = (f) => ({ type: 'polygon', points: simplifyRing(f.pts, 0.6).map(pt) });
    const clipped = (f) => ({ type: 'polygon', points: simplifyRing(f.local, 0.6).map((p) => p.map(r1)) });

    // green surface: the measured ground, unless it is too steep for a ball to stop on
    const gp = [];
    const bx = h.green.pts.map((p) => p[0]), by = h.green.pts.map((p) => p[1]);
    for (let y = Math.min(...by); y <= Math.max(...by); y += 1.5)
      for (let x = Math.min(...bx); x <= Math.max(...bx); x += 1.5) {
        // stay off the rim: outlines often take in the banks around the putting surface
        if (!inPolygon([x, y], h.green.pts) || lineDist([x, y], [...h.green.pts, h.green.pts[0]]) < 2.5) continue;
        const v = ground([x, y]);
        if (v !== null) gp.push([...h.local([x, y]).map((u) => u * YD), v]);
      }
    const green = { shape: poly(h.green) };
    let slope = 0;
    const z = h.grid.z.map((row) => row.slice());
    if (gp.length > 5) {
      const plane = fitPlane(gp);
      slope = Math.hypot(plane.bx, plane.by) * 100;
      const local = gp.map((p) => { const w = h.world([p[0] / YD, p[1] / YD]); const g = (dx, dy) => ground([w[0] + dx, w[1] + dy]); const a = g(2, 0), b = g(-2, 0), c = g(0, 2), d = g(0, -2); return a === null || b === null || c === null || d === null ? 0 : Math.hypot(a - b, c - d) * 25; }).sort((a, b) => a - b);
      const steep = local[Math.floor(local.length * 0.85)];
      if (slope > MAX_GREEN_SLOPE || steep > 5) {
        // ease the ground itself toward an even tilt, on the green and fading out over a few yards around it
        const k = Math.min(1, MAX_GREEN_SLOPE / (slope || 1));
        const ring = h.green.pts.map(h.local);
        for (let j = 0; j < z.length; j++)
          for (let i = 0; i < z[j].length; i++) {
            const at = [h.grid.x0 + i * GRID_SPACING, h.grid.y0 + j * GRID_SPACING];
            const d = ringDist(at, ring);
            if (d >= 14) continue;
            const t = Math.min(1, Math.max(0, (d - 4) / 10));
            const w = 1 - t * t * (3 - 2 * t);
            const flat = plane.z + k * (plane.bx * (at[0] * YD - plane.x) + plane.by * (at[1] * YD - plane.y));
            z[j][i] += (flat - z[j][i]) * w;
          }
        h.notes.push(`The measured green is too steep to putt on (${slope.toFixed(1)}% overall, ${steep.toFixed(1)}% in places): the ground there was smoothed to an even ${(slope * k).toFixed(1)}% tilt the same way.`);
      }
    }

    // tee box size from the mapped outline, measured along and across the line of play
    const tee = { position: [0, 0] };
    const aimAt = h.local(h.route[1]);
    if (h.teeBox) {
      const a = Math.atan2(aimAt[0], aimAt[1]);
      const across = h.teeBox.pts.map((p) => { const [x, y] = h.local(p); return x * Math.cos(a) - y * Math.sin(a); });
      const along = h.teeBox.pts.map((p) => { const [x, y] = h.local(p); return x * Math.sin(a) + y * Math.cos(a); });
      const clampSize = (v) => r1(Math.max(4, Math.min(14, v)));
      tee.size = [clampSize(Math.max(...across) - Math.min(...across)), clampSize(Math.max(...along) - Math.min(...along))];
    } else tee.size = [7, 8];
    if (h.route.length > 2) tee.aim = h.route.slice(1, -1).map(pt);

    const yards = Math.round(lineLength(h.route) / YD);
    let par = parseInt(h.tags.par, 10);
    if (!(par >= 3 && par <= 6)) {
      par = yards < 260 ? 3 : yards < 470 ? 4 : 5;
      h.notes.push(`Par is not mapped: ${par} was guessed from the length.`);
    }
    const handicap = parseInt(h.tags.handicap, 10);
    if (!(handicap > 0)) h.notes.push('Handicap is not mapped.');
    const tagged = parseFloat(h.tags.dist ?? h.tags.distance);
    if (tagged > 0) h.notes.push(`OpenStreetMap also gives a distance of ${tagged} (units unstated); the game shows the drawn line, ${yards} yards.`);

    const own = h.trees.map((t, i) => {
      const k = treeType(t.tags, i, BIOME_TREES[options.biome]);
      if (!k.known) unknownTrees++;
      return { position: pt(t.p), type: k.type };
    });

    const mid = h.route[Math.floor(h.route.length / 2)];
    const seaward = coast.length ? coast.reduce((a, c) => (dist(c, mid) < dist(a, mid) ? c : a)) : null;
    // with a landscape asked for, its own horizon stands unless the sea is near
    let distant = options.biome ? null : { type: 'forest' };
    if (seaward && coastDist(mid) < 700) {
      const [x, y] = h.local(seaward), [mx, my] = h.local(mid);
      distant = { type: 'coast', bearing: degrees(Math.atan2(x - mx, y - my) / RAD) };
    }

    const level = h.sea.length ? r1((h.seaLevel - datum) / YD) : null;
    if (level !== null) {
      const [x, y] = seaward ? h.local(seaward) : [1, 0], [mx, my] = h.local(mid);
      distant = { type: 'coast', bearing: degrees(Math.atan2(x - mx, y - my) / RAD), level };
    }
    const water = [
      // the level comes from the ground around the shore, since a lake can reach past the hole's grid
      ...h.shapes.water.map((w) => {
        const shore = w.pts.map(ground).filter((v) => v !== null).sort((a, b) => a - b);
        return { ...clipped(w), ...(shore.length ? { elevation: r1((shore[Math.floor(shore.length * 0.1)] - datum - 0.3) / YD) } : {}) };
      }),
      ...h.sea.map((ring) => ({ type: 'polygon', smooth: false, points: simplifyRing(ring, 1).map((p) => p.map(r1)), elevation: level })),
    ];

    const hole = {
      number: h.ref,
      // a name that only counts the hole ("Stadium 4") adds nothing
      ...(h.tags.name && !new RegExp(`^\\D*\\b${h.ref}$`).test(h.tags.name) ? { name: String(h.tags.name) } : {}),
      par,
      ...(handicap > 0 ? { handicap } : {}),
      tee,
      pin: pt(h.pin),
      green,
      fairways: h.shapes.fairways.map(poly),
      bunkers: h.shapes.bunkers.map((b) => ({ ...poly(b), depth: 0.7 })),
      ...(water.length ? { water } : {}),
      ...(own.length ? { trees: own } : {}),
      ...(h.shapes.woods.length ? { forests: h.shapes.woods.map((w, i) => ({ shape: clipped(w), spacing: 11, ...(w.scrub ? { types: ['shrub'] } : options.biome ? {} : { types: ['cypress', 'pine'] }), seed: i + 1 })) } : {}),
      // other holes' lines stay free of the made-up scenery trees
      ...(h.clear.length ? { clearings: h.clear.map((o) => ({ type: 'path', points: o.route.map(pt), width: 34 })) } : {}),
      wind: { speed: options.windSpeed || [5, 14], from: degrees((options.windFrom ?? 270) - h.bearing) },
      sky: { sunAzimuth: degrees((options.sunAzimuth ?? 235) - h.bearing) },
      ...(distant ? { scenery: { distant } } : {}),
      terrain: {
        grid: { origin: [h.grid.x0, h.grid.y0], spacing: GRID_SPACING, scale: 0.01, heights: z.map((row) => row.map((v) => Math.round(((v - datum) / YD) * 100))) },
      },
      geo: { origin: P.from(...h.teeAt).map((v) => +v.toFixed(7)), bearing: +h.bearing.toFixed(2), datum, notes: h.notes },
    };
    const rise = (ground(h.pin) ?? 0) - (ground(h.teeAt) ?? 0);
    report.holes.push({ number: h.ref, par, yards, rise: Math.round(rise), greenSlope: +slope.toFixed(1), fairways: h.shapes.own, neighbouring: h.shapes.fairways.length - h.shapes.own, bunkers: h.shapes.bunkers.length, water: water.length, mappedTrees: own.length, grid: `${h.grid.z[0].length}x${h.grid.z.length}`, notes: h.notes });
    return hole;
  });

  courseNotes.push('Wind, sun direction, mowing, sand depth and most trees are made up: OpenStreetMap does not record them.');
  if (unknownTrees) courseNotes.push(`${unknownTrees} mapped trees have no species; cypress and pine were assigned.`);
  courseNotes.push('Buildings, paths, roads and fences are not imported. Lengths follow the mapped hole lines, not a scorecard.');

  const course = {
    $schema: '../course.schema.json',
    name,
    ...(location ? { location } : {}),
    description: options.description || 'Imported from OpenStreetMap and USGS elevation data. Approximate: see each hole\'s geo.notes.',
    attribution: ATTRIBUTION,
    license: 'ODbL-1.0',
    units: 'yards',
    greenSpeed: 9.5,
    biome: options.biome || 'temperate-parkland',
    outOfBoundsMargin: 40,
    // the defaults suit San Francisco; a named landscape brings its own trees and grass
    scenery: options.biome ? { clearance: 26, ...(options.treeDensity !== undefined ? { treeDensity: options.treeDensity } : {}) } : {
      types: ['cypress', 'cypress', 'pine'],
      treeDensity: options.treeDensity ?? 0.7,
      clearance: 26,
      grass: { height: 0.7, density: 0.9, dryness: 1 },
    },
    holes: out,
  };
  return { course, report };
}

// JSON with number lists (points, grid rows) on one line each
export function courseText(course) {
  const marks = [];
  const flat = (v) => Array.isArray(v) && v.every((c) => typeof c === 'number');
  const s = JSON.stringify(course, (k, v) => (flat(v) && v.length ? `\u0001${marks.push(v) - 1}` : v), 1);
  return s.replace(/"\\u0001(\d+)"/g, (_, i) => `[${marks[+i].join(',')}]`) + '\n';
}
