// The whole import, for the command line tool and (later) the in-browser editor:
//   importCourse({ way: 30903221 }) -> { course, report }
import { outlineQuery, featureQuery, ringsOf, classify, OVERPASS_URLS } from './osm.js';
import { demRequest, parseTiff, demSampler } from './dem.js';
import { fetchRetry } from './fetch.js';
import { buildCourse } from './build.js';

async function overpass(query, opts) {
  const valid = (b) => {
    try {
      const j = JSON.parse(new TextDecoder().decode(b));
      return Array.isArray(j.elements) && !/runtime error|timed out/i.test(j.remark || '');
    } catch {
      return false;
    }
  };
  const bytes = await fetchRetry(OVERPASS_URLS, { ...opts, method: 'POST', body: 'data=' + encodeURIComponent(query), headers: { 'content-type': 'application/x-www-form-urlencoded' }, key: 'overpass ' + query, valid });
  return JSON.parse(new TextDecoder().decode(bytes)).elements;
}

export async function importCourse(ref, { cache, log = () => {}, fetchFn, name, location, options } = {}) {
  const net = { cache, log, ...(fetchFn ? { fetchFn } : {}) };
  log('Reading the course outline…');
  const [el] = await overpass(outlineQuery(ref), net);
  if (!el) throw new Error('OpenStreetMap has no such course.');
  const outlines = ringsOf(el);
  if (!outlines.length) throw new Error('The course outline is not a closed shape.');
  const lats = outlines.flat().map((p) => p[0]), lons = outlines.flat().map((p) => p[1]);
  const bbox = [Math.min(...lats), Math.min(...lons), Math.max(...lats), Math.max(...lons)];
  log('Reading the map…');
  const features = classify(await overpass(featureQuery(bbox), net));
  log('Reading elevation…');
  const pad = 0.004;
  const isTiff = (b) => b.length > 1000 && (b[0] === 0x49 || b[0] === 0x4d) && b[0] === b[1];
  const tiff = await fetchRetry(demRequest([bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad]), { ...net, valid: isTiff });
  const elevation = demSampler(parseTiff(tiff));
  return buildCourse({ name: name || String(el.tags?.name || 'Imported course'), location, outlines, features, elevation, options });
}
