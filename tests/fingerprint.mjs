// Gameplay fingerprint of the sample course: everything physics and scoring can observe.
// Regenerate (only after a deliberate gameplay change) with: node tests/fingerprint.mjs --write
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseCourse, Hole, SURF } from '../js/course.js';
import { simulate, launchFromSwing, CLUBS, BALL_R } from '../js/physics.js';
import { mulberry32 } from '../js/math.js';

export const COURSE_URL = new URL('../courses/lantern-bay.json', import.meta.url);
export const FIXTURE_URL = new URL('./fixtures/lantern-bay.fingerprint.json', import.meta.url);
export const SEED = 12345;

const r = (v) => Math.round(v * 1e5) / 1e5;
const hash = (v) => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, 16);

export function holePrint(hole) {
  const G = hole.grid;
  const heights = [], surfaces = [], normals = [];
  const N = 90;
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const x = G.minX + ((i + 0.37) / N) * (G.maxX - G.minX), y = G.minY + ((j + 0.61) / N) * (G.maxY - G.minY);
      heights.push(r(hole.height(x, y)));
      surfaces.push(hole.surface(x, y));
      if ((i + j) % 7 === 0) normals.push(hole.normal(x, y).map(r));
    }
  const trees = hole.trees.map((t) => [t.type, ...[t.x, t.y, t.z, t.h, t.rot, t.tint, t.stretch, t.trunkR, t.trunkH, t.cz, t.rx, t.rz].map(r)]);
  const counts = {};
  for (const s of surfaces) counts[s] = (counts[s] || 0) + 1;

  const shots = [];
  const aim = Math.atan2(hole.line[1][0] - hole.tee.x, hole.line[1][1] - hole.tee.y);
  const start = { x: hole.tee.x, y: hole.tee.y, z: hole.tee.z + BALL_R + 0.03 };
  for (const [ci, power, da, acc] of [[0, 1, 0, 0], [4, 0.95, 0.08, 0.3], [7, 1, -0.2, -0.5], [10, 0.7, 0.35, 0]]) {
    const L = launchFromSwing({ club: CLUBS[ci], power, accuracy: acc, aim: aim + da, lie: SURF.TEE, rng: () => 0.5 });
    const res = simulate(hole, start, L, { wind: hole.wind, rng: mulberry32(SEED + ci) });
    shots.push({ club: CLUBS[ci].id, outcome: res.outcome, surface: res.surface, rest: [r(res.rest.x), r(res.rest.y), r(res.rest.z)], apex: r(res.apex), events: res.events.map((e) => e.type).join(',') });
  }
  // one putt from 3 m short of the pin
  const px = hole.pin.x - 3 * Math.sin(aim), py = hole.pin.y - 3 * Math.cos(aim);
  const putt = simulate(hole, { x: px, y: py, z: hole.height(px, py) + BALL_R }, { putt: true, speed: 2.1, bearing: Math.atan2(hole.pin.x - px, hole.pin.y - py), elev: 0, spin: 0, tilt: 0 }, { rng: mulberry32(SEED) });
  shots.push({ club: 'PT', outcome: putt.outcome, rest: [r(putt.rest.x), r(putt.rest.y), r(putt.rest.z)] });

  return {
    number: hole.number,
    grid: [G.W, G.H, r(G.res), r(G.minX), r(G.minY)],
    tee: [r(hole.tee.x), r(hole.tee.y), r(hole.tee.z)],
    pin: [r(hole.pin.x), r(hole.pin.y), r(hole.pin.z)],
    yardage: r(hole.yardage),
    wind: [r(hole.wind.mph), r(hole.wind.from)],
    waterLevels: hole.waterBodies.map((w) => r(w.level)),
    heights: hash(heights),
    heightSamples: heights.filter((_, i) => i % 331 === 0),
    normals: hash(normals),
    surfaces: hash(surfaces),
    surfaceCounts: counts,
    treeCount: trees.length,
    trees: hash(trees),
    stakeCount: hole.stakes.length,
    stakes: hash(hole.stakes.map((s) => [r(s.x), r(s.y), r(s.z)])),
    shots,
  };
}

export function coursePrint() {
  const course = parseCourse(readFileSync(COURSE_URL, 'utf8'));
  return { seed: SEED, holes: course.holes.map((_, i) => holePrint(new Hole(course, i, { seed: SEED }))) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes('--write')) {
  writeFileSync(FIXTURE_URL, JSON.stringify(coursePrint(), null, 1) + '\n');
  console.log('wrote', FIXTURE_URL.pathname);
}
