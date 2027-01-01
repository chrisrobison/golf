# Real courses

`tools/import-course.mjs` turns a golf course mapped in OpenStreetMap into a playable course file, with ground
heights from the USGS 3DEP elevation service (**United States only**).

```sh
node tools/import-course.mjs --search="Lincoln Park"      # find the id
node tools/import-course.mjs --relation=2142043 --out=courses/lincoln-park.json --location="San Francisco, California"
node tools/import-course.mjs --way=30903221    --out=courses/golden-gate-park.json --location="San Francisco, California"
node tools/import-course.mjs --way=16650363    --out=courses/presidio.json --location="San Francisco, California"
node tools/import-course.mjs --way=309007558   --out=courses/sharp-park.json --location="Pacifica, California"
```

Downloads are cached in `~/.cache/fairway-import` (`--fresh` re-downloads); 504s and rate limits are retried.
Re-importing overwrites the output file, including any hand edits. To offer a new course in the game's picker,
add it to `js/courses.js` and make its card picture with
`node tools/thumbnails.mjs <file name without .json>`. The logic is in `js/import/` (plain modules; the [course editor](course-editor.md) uses them to import by name in the browser).

## Licence and attribution

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the
[Open Database License](https://opendatacommons.org/licenses/odbl/). The imported course files (every file in
`courses/` with an `attribution` field) are derived databases and are **ODbL 1.0, not MIT**: keep the `attribution` and
`license` fields, and share changed versions under the same licence.
Elevation: USGS 3D Elevation Program (public domain). Course names belong to their owners; this project is not
affiliated with them.

## What comes from data, and what does not

| From the map and elevation data | Made up or approximated |
| --- | --- |
| Hole lines, par, green / fairway / tee / bunker outlines | Wind (westerly), sun direction, mowing stripes, bunker depth |
| Ground height, on a 4-yard grid | Nearly all trees (scattered away from play); species of mapped trees |
| Water, woods and single trees where mapped | Hill backdrop (generic silhouettes) |
| The ocean, from the mapped coastline | Seabed depth; coast beyond the terrain of a hole |
| Lengths, measured along the mapped line | Handicaps (absent), buildings, paths, roads, fences (not imported) |

Greens steeper than about 3% are smoothed, because a ball would not stop on them; the 4-yard grid and map
outlines that take in surrounding banks cannot show a putting surface faithfully. Fine green contours are lost.
Each hole records what was missing or changed in `geo.notes`.

## Several courses on one property, and landscapes

`--holes=REGEXP` keeps only holes whose name or `golf:course:name` matches, and `--biome=NAME` picks a landscape from
`biomes/`. Water and woods are trimmed to 120 yards around each hole, so a long canal or lake stays manageable.

```sh
node tools/import-course.mjs --way=16753068 --holes='^(?!.*fleming)' --name="TPC Harding Park" --out=courses/harding-park.json
node tools/import-course.mjs --way=16753068 --holes=fleming --name="Jack Fleming 9" --out=courses/fleming-9.json
node tools/import-course.mjs --way=1417078425 --holes='^lakes' --out=courses/olympic-lake.json
node tools/import-course.mjs --way=24569234 --out=courses/gleneagles.json
node tools/import-course.mjs --relation=3741806 --biome=california-coastal --out=courses/pebble-beach.json
node tools/import-course.mjs --way=26787026 --biome=scottish-links --out=courses/chambers-bay.json
node tools/import-course.mjs --way=78388948 --biome=sonoran-desert --out=courses/tpc-scottsdale.json
node tools/import-course.mjs --way=63521167 --biome=alpine-mountain --out=courses/edgewood-tahoe.json
node tools/import-course.mjs --way=871993734 --holes='augusta national' --biome=temperate-parkland --out=courses/augusta-national.json
node tools/import-course.mjs --relation=1783123 --holes=stadium --biome=temperate-parkland --out=courses/tpc-sawgrass.json
```

A course shows on the map when its entry in `js/courses.js` has `at: [latitude, longitude]`.

## The included courses

- **Presidio** (par 72, 6,496 yards): most of the steeper greens were smoothed. Few trees are mapped on most
  holes, so the forest is largely made up. Hole 5 has no mapped bunkers.
- **Sharp Park** (par 72, 6,344 yards): no individual trees are mapped. Hole 18 has no mapped tee, so a standard one
  was placed. Holes within 700 m of the shore show a generic ocean to the west; holes farther inland show forest.

- **Lincoln Park** (par 69, 5,101 yards): no trees are mapped at all. Hole 8 is mapped as a 167-yard par 4,
  which looks like a mapping mistake. Several hole lines run beside their fairway rather than down it, so the
  default aim can point at rough. The Golden Gate Bridge and Legion of Honor are not there.
- **Golden Gate Park** (par 27, 1,177 yards): a par-3 course with nine short holes packed closely, so each shows
  its neighbours' fairways and greens. Some mapped trees have no species (cypress and pine were assigned).

## The `terrain.grid` field

See `course.schema.json` and `js/terrainGrid.js`. In a hole's `terrain`:

```json
"grid": { "origin": [-40, -40], "spacing": 4, "scale": 0.01, "heights": [[120, 124], [131, 137]] }
```

`heights[j][i] * scale` is the elevation at `origin + [i, j] * spacing`, in course units. The surface is bicubic
between samples and drives both physics and rendering. It replaces `points`; `undulation` and `surround` default
to 0. A green with no `elevation` or `slope` of its own follows the grid.
