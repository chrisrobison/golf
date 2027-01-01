#!/usr/bin/env node
// Make js/usmap.js, the outline behind the course picker, from Natural Earth's public-domain US states:
//   node tools/usmap.mjs states.geojson
//   (https://github.com/nvkelso/natural-earth-vector, geojson/ne_110m_admin_1_states_provinces.geojson)
import { readFile, writeFile } from 'node:fs/promises';

// Albers equal-area conic for the lower 48; this function is copied into the output
function albers(lat, lon) {
  const R = Math.PI / 180, n = (Math.sin(29.5 * R) + Math.sin(45.5 * R)) / 2;
  const C = Math.cos(29.5 * R) ** 2 + 2 * n * Math.sin(29.5 * R);
  const rho = (p) => Math.sqrt(C - 2 * n * Math.sin(p * R)) / n;
  const t = n * (lon + 96) * R;
  return [rho(lat) * Math.sin(t), rho(lat) * Math.cos(t) - rho(37.5)];
}

const WIDTH = 960, PAD = 12;
const geo = JSON.parse(await readFile(process.argv[2], 'utf8'));
const states = geo.features.filter((f) => !['US-AK', 'US-HI'].includes(f.properties.iso_3166_2))
  .map((f) => (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).map((p) => p[0].map(([lon, lat]) => albers(lat, lon))));
const all = states.flat(2);
const x0 = Math.min(...all.map((p) => p[0])), x1 = Math.max(...all.map((p) => p[0]));
const y0 = Math.min(...all.map((p) => p[1])), y1 = Math.max(...all.map((p) => p[1]));
const k = (WIDTH - 2 * PAD) / (x1 - x0), height = Math.ceil((y1 - y0) * k + 2 * PAD);
const at = ([x, y]) => [((x - x0) * k + PAD).toFixed(1), ((y - y0) * k + PAD).toFixed(1)];
const path = states.flat().map((ring) => 'M' + ring.map((p) => at(p).join(' ')).join('L') + 'Z').join('');

await writeFile(new URL('../js/usmap.js', import.meta.url), `// Made by tools/usmap.mjs from Natural Earth (public domain). Do not edit.
export const MAP_WIDTH = ${WIDTH}, MAP_HEIGHT = ${height};
export const STATES = '${path}';

${albers}

// (lat, lon) -> [x, y] on the map
export function project(lat, lon) {
  const [x, y] = albers(lat, lon);
  return [(x - ${x0}) * ${k} + ${PAD}, (y - ${y0}) * ${k} + ${PAD}];
}
`);
