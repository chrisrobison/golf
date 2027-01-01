#!/usr/bin/env node
// Import a real golf course from OpenStreetMap + USGS 3DEP elevation (United States only).
//   node tools/import-course.mjs --way=30903221 --out=courses/golden-gate-park.json [--name="..."] [--location="..."]
//   node tools/import-course.mjs --relation=2142043 --out=courses/lincoln-park.json
//   --holes=REGEXP picks one course of several (hole or course name); --biome=NAME sets the landscape (see biomes/)
//   node tools/import-course.mjs --search="Lincoln Park"      lists matching courses and their ids
// Downloads are cached in ~/.cache/fairway-import (or $FAIRWAY_CACHE); --fresh ignores the cache.
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { importCourse } from '../js/import/import.js';
import { searchQuery, OVERPASS_URLS } from '../js/import/osm.js';
import { fetchRetry } from '../js/import/fetch.js';
import { courseText } from '../js/import/build.js';
import { parseCourse } from '../js/course.js';

const args = process.argv.slice(2);
const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const dir = process.env.FAIRWAY_CACHE || join(homedir(), '.cache', 'fairway-import');
const file = (key) => join(dir, createHash('sha256').update(key).digest('hex').slice(0, 24));
const cache = {
  get: (key) => (args.includes('--fresh') ? null : readFile(file(key)).then((b) => new Uint8Array(b), () => null)),
  async set(key, bytes) {
    await mkdir(dir, { recursive: true });
    await writeFile(file(key) + '.tmp', bytes);
    await rename(file(key) + '.tmp', file(key));
  },
};
// the map servers ask tools to identify themselves
const fetchFn = (url, init = {}) => fetch(url, { ...init, headers: { ...init.headers, 'user-agent': 'fairway-golf-course-importer/1.0 (+https://github.com/chrisrobison/golf)' } });
const log = (m) => console.error(m);

async function main() {
  if (opt('search')) {
    const q = searchQuery(opt('search'));
    const bytes = await fetchRetry(OVERPASS_URLS, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded' }, key: 'overpass ' + q, cache, log, fetchFn });
    for (const e of JSON.parse(new TextDecoder().decode(bytes)).elements)
      console.log(`--${e.type}=${e.id}  ${e.tags?.name}  (${e.center?.lat?.toFixed(4)}, ${e.center?.lon?.toFixed(4)})`);
    return;
  }
  const ref = opt('way') ? { way: Number(opt('way')) } : opt('relation') ? { relation: Number(opt('relation')) } : null;
  const out = opt('out');
  if (!ref || !out) throw new Error('Give --way=ID or --relation=ID, and --out=file.json (see the top of this file).');
  const { course, report } = await importCourse(ref, { cache, log, fetchFn, name: opt('name'), location: opt('location'), options: { holes: opt('holes'), biome: opt('biome') } });
  const parsed = parseCourse(course);
  const text = courseText(course);
  await writeFile(out, text);
  console.log(`${report.course}: ${report.holes.length} holes, par ${report.holes.reduce((a, h) => a + h.par, 0)}, ${report.holes.reduce((a, h) => a + h.yards, 0)} yards, ${(text.length / 1024).toFixed(0)} KB -> ${out}`);
  for (const h of report.holes) {
    const { number, notes, ...rest } = h;
    console.log(`${String(number).padStart(2)}  ${JSON.stringify(rest)}`);
    for (const n of notes) console.log('      - ' + n);
  }
  for (const n of [...report.notes, ...parsed.warnings]) console.log('* ' + n);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
