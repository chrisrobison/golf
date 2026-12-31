// OpenStreetMap side of the importer: the Overpass query, and its JSON turned into golf features. Pure.
import { assembleRings } from './geo.js';

export const OVERPASS_URLS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

const int = (v) => (Number.isInteger(v) && v > 0 ? v : null);

// the course outline itself: ref is { way: id } or { relation: id }
export function outlineQuery(ref) {
  const id = int(ref.way) ?? int(ref.relation);
  if (!id) throw new Error('outlineQuery needs { way } or { relation } with a numeric id');
  return `[out:json][timeout:60];${ref.way ? 'way' : 'rel'}(${id});out geom;`;
}

// courses whose name matches, for a search box; plain text only goes into the query
export function searchQuery(name) {
  const safe = String(name).replace(/[^\p{L}\p{N} '&-]/gu, '').trim();
  if (!safe) throw new Error('searchQuery needs a course name');
  return `[out:json][timeout:60];nwr["leisure"="golf_course"]["name"~"${safe}",i];out tags center 25;`;
}

// everything usable around the course. bbox = [south, west, north, east]
export function featureQuery(bbox, pad = 0.003) {
  const b = [bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad].map((v) => v.toFixed(5)).join(',');
  const wide = [bbox[0] - 0.008, bbox[1] - 0.008, bbox[2] + 0.008, bbox[3] + 0.008].map((v) => v.toFixed(5)).join(',');
  return `[out:json][timeout:90];(nwr["golf"](${b});nwr["natural"~"^(water|wood|tree_row|scrub)$"](${b});nwr["landuse"="forest"](${b});node["natural"="tree"](${b});way["natural"="coastline"](${wide}););out geom;`;
}

const ll = (g) => g.filter(Boolean).map((p) => [p.lat, p.lon]);

// rings ([[lat, lon], ...], not repeated at the end) of an element; inner rings of relations are ignored
export function ringsOf(el) {
  if (el.type === 'way' && el.geometry?.length > 3) {
    const g = ll(el.geometry);
    const a = g[0], b = g[g.length - 1];
    return a[0] === b[0] && a[1] === b[1] ? [g.slice(0, -1)] : [];
  }
  if (el.type === 'relation') {
    const ways = (el.members || []).filter((m) => m.role !== 'inner' && m.geometry).map((m) => ll(m.geometry));
    return assembleRings(ways.map((w) => w.map(([lat, lon]) => [lon * 88000, lat * 111000]))).map((r) => r.map(([x, y]) => [y / 111000, x / 88000]));
  }
  return [];
}

const lineOf = (el) => (el.type === 'way' && el.geometry ? ll(el.geometry) : null);

export function classify(elements) {
  const out = { holes: [], greens: [], fairways: [], tees: [], bunkers: [], pins: [], water: [], woods: [], treeRows: [], trees: [], coast: [] };
  const seen = new Set();
  for (const el of elements || []) {
    const key = el.type + el.id;
    if (seen.has(key)) continue;
    seen.add(key);
    const t = el.tags || {};
    const areas = (list, extra) => { for (const ring of ringsOf(el)) list.push({ id: key, ring, tags: t, ...extra }); };
    const golf = t.golf || '';
    if (golf === 'hole') {
      const line = lineOf(el);
      if (line?.length > 1) out.holes.push({ id: key, line, tags: t });
    } else if (golf === 'pin') {
      if (el.type === 'node') out.pins.push({ id: key, at: [el.lat, el.lon] });
    } else if (golf.includes('green')) areas(out.greens);
    else if (golf.includes('fairway')) areas(out.fairways);
    else if (golf === 'tee') areas(out.tees);
    else if (golf === 'bunker') areas(out.bunkers);
    else if (golf.includes('water_hazard') || t.natural === 'water') areas(out.water);
    else if (t.natural === 'wood' || t.natural === 'scrub' || t.landuse === 'forest') areas(out.woods, { scrub: t.natural === 'scrub' });
    else if (t.natural === 'tree' && el.type === 'node') out.trees.push({ id: key, at: [el.lat, el.lon], tags: t });
    else if (t.natural === 'tree_row') { const line = lineOf(el); if (line) out.treeRows.push({ id: key, line, tags: t }); }
    else if (t.natural === 'coastline') { const line = lineOf(el); if (line) out.coast.push({ id: key, line }); }
  }
  return out;
}
