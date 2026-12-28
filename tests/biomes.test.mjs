import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCourse, Hole, CourseError } from '../js/course.js';
import { BIOMES, PALETTE_KEYS, DISTANT_TYPES } from '../js/biomes.js';
import { resolveSky } from '../js/gfx/atmosphere.js';
import { buildDistant, seaFor, shoreHeight } from '../js/gfx/distant.js';
import { simulate } from '../js/physics.js';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const SAMPLES = ['pacific-bluff', 'kirk-links', 'saguaro-wash', 'granite-pass'];
const hole = { tee: [0, 0], pin: [0, 300], green: { shape: { type: 'circle', center: [0, 300], radius: 14 } } };
const make = (extra = {}, h = {}) => parseCourse({ ...extra, holes: [{ ...hole, ...h }] });
const spec = (extra, h) => make(extra, h).holes[0];

test('biomes: five definitions, each complete and itself valid', () => {
  assert.deepEqual(Object.keys(BIOMES).sort(), ['alpine-mountain', 'california-coastal', 'scottish-links', 'sonoran-desert', 'temperate-parkland']);
  for (const id in BIOMES) {
    const c = make({ biome: id });
    assert.deepEqual(c.warnings.filter((w) => /unknown/.test(w)), [], id);
    for (const k of Object.keys(BIOMES[id].terrain.palette || {})) assert.ok(k === 'foliage' || PALETTE_KEYS.includes(k), `${id} ${k}`);
    assert.ok(DISTANT_TYPES.includes(c.holes[0].scenery.distant.type));
  }
});

test('biomes: biome < course < hole, with nested groups merged by key', () => {
  const s = spec(
    { biome: 'california-coastal', scenery: { treeDensity: 0.8, grass: { height: 2 } }, terrain: { palette: { sand: [1, 1, 1] } } },
    { scenery: { treeDensity: 0.1 } },
  );
  assert.equal(s.scenery.treeDensity, 0.1);
  assert.equal(s.scenery.groundCover, 0.6);
  assert.deepEqual(s.scenery.grass, { height: 2, density: 0.9, dryness: 1.5 });
  assert.deepEqual(s.look.palette.sand, [1, 1, 1]);
  assert.deepEqual(s.look.palette.rock, BIOMES['california-coastal'].terrain.palette.rock);
  const other = spec({ biome: 'california-coastal' }, { biome: 'sonoran-desert' });
  assert.equal(other.biome, 'sonoran-desert');
  assert.equal(other.scenery.types[0], 'cactus');
  const sky = resolveSky({ sunElevation: 24 }, null, null, 1, BIOMES['california-coastal'].sky);
  assert.equal(sky.sunElevation, 24);
  assert.equal(sky.sunAzimuth, 250);
});

test('biomes: the example from the brief parses; metres convert to course units', () => {
  const c = make({
    name: 'Pacific Bluff Golf Club', biome: 'california-coastal',
    sky: { preset: 'coastal-fog', sunElevation: 24, sunAzimuth: 250 },
    scenery: { treeDensity: 0.45, types: ['cypress', 'pine'], groundCover: 0.6 },
  });
  assert.deepEqual(c.holes[0].scenery.types, ['cypress', 'pine']);
  assert.deepEqual(c.holes[0].wind, BIOMES['california-coastal'].wind);
  assert.ok(Math.abs(c.holes[0].terrain.surround - BIOMES['california-coastal'].terrain.surround) < 1e-9);
});

test('biomes: courses without one are untouched', () => {
  const c = parseCourse(read('courses/lantern-bay.json'));
  for (const s of c.holes) {
    assert.equal(s.biome, null);
    assert.equal(s.biomeSky, null);
    assert.equal(s.look.palette, null);
    assert.equal(s.scenery.distant, undefined);
    assert.equal(s.scenery.rocks, undefined);
  }
  const h = new Hole(c, 0);
  assert.equal(h.rocks.length, 0);
  assert.equal(buildDistant(h).idx.length, 0);
});

test('biomes: an unknown biome name is an error; bad keys and values are warned about and ignored', () => {
  const bad = (extra, re, h) => assert.throws(() => make(extra, h), (e) => e instanceof CourseError && re.test(e.message));
  bad({ biome: 'tundra' }, /unknown biome "tundra".*temperate-parkland/);
  bad({}, /Hole 1.*unknown biome/, { biome: 'mars' });
  const ignored = (extra, re) => {
    const c = make(extra);
    assert.match(c.warnings.join(), re);
    return c.holes[0];
  };
  assert.deepEqual(ignored({ scenery: { rocks: { densty: 1 } } }, /scenery\.rocks\.densty/).scenery.rocks, {});
  assert.deepEqual(ignored({ terrain: { palette: { grass: [0, 0, 0] } } }, /terrain\.palette\.grass/).look.palette, {});
  assert.equal(ignored({ scenery: { distant: { type: 'volcano' } } }, /unknown distant scenery "volcano"/).scenery.distant.type, undefined);
  assert.equal(ignored({ scenery: { groundCover: 4 } }, /groundCover/).scenery.groundCover, undefined);
  assert.equal(ignored({ scenery: { grass: 'long' } }, /scenery\.grass/).scenery.grass, undefined);
  ignored({ scenery: { treeDensty: 1 } }, /unknown scenery key "treeDensty"/);
});

test('biomes: sample courses load, build deterministically, and keep rocks off the line of play', () => {
  for (const name of SAMPLES) {
    const c = parseCourse(read(`courses/${name}.json`));
    assert.deepEqual(c.warnings, [], name);
    for (const s of c.holes) {
      const i = c.holes.indexOf(s), a = new Hole(c, i), b = new Hole(c, i);
      assert.deepEqual(a.rocks, b.rocks);
      assert.deepEqual(buildDistant(a), buildDistant(b));
      for (const r of a.rocks) assert.ok(!['fairway', 'green', 'tee', 'sand', 'water', 'fringe'].includes(a.surface(r.x, r.y)), `${name} rock on ${a.surface(r.x, r.y)}`);
    }
  }
});

test('rocks: decorative unless solid; solid rocks stop a ball in the air and on the ground', () => {
  const soft = make({ scenery: { treeDensity: 0, rocks: { density: 2, size: [1, 3] } } });
  const loose = new Hole(soft, 0);
  assert.ok(loose.rocks.length > 0);
  assert.ok(loose.rocks.every((r) => r.r <= 0.12 && !r.rock));
  assert.ok(!loose.hasRocks);
  const c = make({ terrain: { undulation: 0, surround: 0 }, scenery: { treeDensity: 0, rocks: { density: 1, size: [1, 2], solid: true } } });
  const h = new Hole(c, 0);
  const rock = h.rocks[0];
  assert.ok(h.treesNear(rock.x, rock.y).some((o) => o.rock));
  // due east, straight at the rock: once through the air, once rolling
  for (const launch of [{ putt: false, speed: 20, elev: 0.04 }, { putt: true, speed: 12, elev: 0 }]) {
    const x = rock.x - rock.r - 2;
    const res = simulate(h, { x, y: rock.y, z: h.height(x, rock.y) + 0.03 }, { ...launch, bearing: Math.PI / 2, spin: 0, tilt: 0 }, { seed: 1 });
    assert.ok(res.events.some((e) => e.part === 'rock'), launch.putt ? 'rolling' : 'flying');
  }
});

test('distant: ridges stay outside the hole; the sea starts beyond the trees', () => {
  const c = parseCourse(read('courses/pacific-bluff.json'));
  const h = new Hole(c, 0);
  const G = h.grid, cx = (G.minX + G.maxX) / 2, cy = (G.minY + G.maxY) / 2;
  const reach = Math.hypot(G.maxX - G.minX, G.maxY - G.minY) / 2;
  const sea = seaFor(h), far = buildDistant(h, sea);
  assert.ok(far.idx.length > 0);
  for (let i = 0; i < far.pos.length; i += 3) assert.ok(Math.hypot(far.pos[i] - cx, -far.pos[i + 2] - cy) > reach + 200);
  for (const t of h.trees) assert.equal(shoreHeight(sea, t.x, t.y, 5), 5);
  assert.ok(h.waterBodies.every((w) => w.level > sea.level));
});
