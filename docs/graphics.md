# Graphics

## Status against the brief

| Section | Status | Notes |
| --- | --- | --- |
| 1 Terrain shaders | Done | |
| 2 Grass geometry | Done | Blades cast no shadows; motion and fades not reviewed by eye |
| 3 Bunkers | Done | Shading only, no added geometry |
| 4 Trees and vegetation | Done, with limits | Faint stipple in LOD bands; foliage up to 10% past collision; no impostors |
| 5 Water | Partial | Planar reflection for one water level at a time; the rest use the stand-in |
| 6 Lighting and atmosphere | Done, with limits | Shaded forest and low-sun ground are very dark |
| 7 Post-processing | Done, with limits | Runs on the tone-mapped image; see below |
| 8 Biomes | Done, with limits | No biome-specific plant models; `temperate-parkland` has no sample course |
| 9 Distant scenery | Partial | Simple silhouettes, no cliff geometry, sea is a thin band from tees |
| 10 Quality and performance | Partial | Everything is built; frame rates on modest hardware are unmeasured |
| 11 Readability | Done, with limits | Checked in still frames only |
| 12 Testing tools | Done, with limits | No separate terrain-material or biome picker in the showcase |

## Phase 6: quality, post-processing, diagnostics

### Quality levels

`js/gfx/quality.js`. Choose in the course menu (stored in `localStorage`) or with `?quality=low|medium|high|auto`.
`auto`, the default, picks a level from the GPU name, memory, core count and pointer type, and always adapts.

| | Low | Medium | High |
| --- | --- | --- | --- |
| Grass | off | half density | full |
| Shadow map | 1024 | 2048 | 4096 |
| Tree detail distances | 0.6x | 1x | 1.35x |
| Water reflections | stand-in | planar, 0.35 size | planar, 0.75 size |
| Ambient occlusion | off | 8 samples | 16 samples |
| Antialiasing | canvas | FXAA | 4x MSAA |
| Post pass and bloom | off | on | on |
| Pixel ratio cap | 1 | 1.5 | 2 |
| Adaptive | yes, 30 fps target | yes, 60 fps target | only via `auto` |

### Adaptive quality

`js/gfx/adaptive.js`. After 1.5 s of frames more than 20% over target it steps down: render scale 0.85, 0.72,
0.6, then post off, reflections off and thinner grass. It steps back up after 6 s on target, waiting longer each
time a step up fails. The swing meter runs on real time (long frames are simulated in 50 ms steps), so its speed
does not depend on frame rate. Gaps over a second count as a pause.

### Post-processing

`js/gfx/post.js`: ambient occlusion, a subtle bloom, FXAA or MSAA. Each surface shader still lights in linear
space and applies exposure, filmic tone mapping, sRGB, grade and dither itself, so post works on the 8-bit
result and needs no float targets. If its framebuffers cannot be created the game draws directly. The HUD is
HTML and is not affected.

### Developer tools

- <kbd>`</kbd> or `?diag=1`: diagnostics (frame and CPU time, GPU time where the timer extension exists, draws,
  triangles, resolution) with a switch per feature. A switch you touch stays set until reload.
- <kbd>G</kbd> or `?showcase=1`: showcase with course, hole, lighting, sun, grass, mowing, quality and fixed cameras.
- `node tools/screenshot.mjs out/`: repeatable stills.
- `node tools/smoke.mjs`: plays shots with real key events, changes hole and course, checks context loss and
  GPU object counts, and times the live frame loop. `--only=perf --throttle=4` or `--angle=swiftshader` for proxies.

Context loss rebuilds the renderer and keeps the round. Changing quality also rebuilds it, with a short pause.

### Measurements

Headless Chrome, Apple M4 Pro, 1440x900 at pixel ratio 1.

| | Low | Medium | High |
| --- | --- | --- | --- |
| Still frame, forced to finish (ms) | 2.6 to 5.1 | 3.0 to 4.3 | 4.4 to 6.3 |
| Flyover, 95th percentile (ms) | 6.0 | 7.8 | 9.2 |
| Most draw calls | 103 | 178 | 182 |
| Most triangles (millions) | 0.92 | 2.10 | 2.50 |

The live loop held 60 fps at all three, also with the CPU slowed 4x (Low) and 6x (Medium, High). That only shows
there is CPU headroom: the GPU was not slowed. In software rendering (SwiftShader) Low runs at a few frames per
second and is not playable, even after adapting down; the swing meter stayed on time. **No modest GPU, integrated
graphics or phone was tested, so the 30 fps target there is unverified**, as is what `auto` picks on them.

## Phase 5: biomes, rocks and distant scenery

`biomes/*.json` hold the five definitions (metres); `js/biomes.js` imports them as JSON modules and validates the related course keys. `parseCourse` merges defaults < biome < course < hole, key by key for `palette`, `grass`, `rocks` and `distant`. An unknown biome name is an error. Unknown keys and unusable values in `sky`/`terrain`/`scenery` are warnings and are ignored, so older course files still load. To add a biome, add a JSON file and list it in `js/biomes.js` and `course.schema.json`.

- Colours are shader uniforms (`uPal`); without a biome or palette they hold the previous constants.
- Rocks (`js/course.js`, own random stream, never on fairway, green, tee, sand or water). `solid` rocks collide with flying and rolling balls; the drawn mesh is within about 12% of the collision sphere. Others are capped at 0.12 m radius, and solid ones at 10 m so that collision finds them.
- Horizon scenery (`js/gfx/distant.js`) is one deterministic low-poly mesh per hole, hazed, at least 200 m outside the hole grid, with no collision.
- `coast` and `dunes` add a sea on the `bearing` side. The drawn ground drops away at least 170 m beyond the grid. Physics is not changed there; that area is far out of bounds.
- `?gfx.distant=0` removes horizon scenery and sea. Rocks have no switch, because they collide.
- `sky.shadowStrength` softens cast shadows; misty and overcast presets use low values and `morning-mist` has no cloud shadows. `golden-hour` and `dramatic-cloudy` are brighter than before.

Known limitations:

- From most tees the sea is a thin band or hidden by trees and land; it shows best from high cameras and flyovers.
  Pacific Bluff hole 1 was recomposed (raised tee, lower surrounds, fewer trees) so it shows from the tee.
- Mountains and mesas are simple silhouettes up close to the horizon.
- Grass density only thins long grass (values above 1 have no effect), and there are no biome-specific plant models (gorse is a tinted shrub).

## Phase 3: vegetation

### Archetypes

`oak`, `pine`, `poplar` (placement and collision unchanged) plus `cypress`, `willow`, `palm`, `shrub` and `cactus`,
usable in `trees`, `forests` and `scenery.types`. `scenery.understory` (0 to 1, default 0) adds shrubs along forest
edges from its own random stream, so no other tree moves. Fescue, flowers and reeds are decoration with no collision.

### Generated oak, pine and cypress

`npm install && npm run build` runs `tools/build-trees.mjs`, which grows two each of oak, pine and Monterey cypress with
[EZ-Tree](https://github.com/dgreenheck/ez-tree) (MIT), thins them to two levels of detail, fits them to the collision
shapes and writes `assets/trees/`. The output is committed, so playing the game needs no build. The farthest level and
water reflections still use the procedural meshes. `gfx.models=0` switches the models off, and Low quality does not use
them. Leaf textures come from EZ-Tree; its bark textures are not used.

### Drawn shape and collision

`tests/trees.test.mjs` checks every mesh, level and variant. Foliage reaches at most 1.1 times the collision
ellipsoid and spans at least 85% of its width and 75% of its height. The cactus has no canopy: it collides with the
same capsules it is drawn from (`TREE_TYPES.cactus.capsules`), a new branch in `physics.js` that other types never
enter. Wind sway moves crowns by up to about 2.5% of tree height; collision does not sway.

### Levels of detail

`js/gfx/trees.js` groups instances into 40 m cells and culls them against the view. Three levels cross-fade per
instance with a screen-door pattern at 88 to 96 m and 236 to 252 m. Instance lists are rewritten only when the set
of visible cells or their levels changes. Shadows use the middle level, rendered once per hole in still air.
No impostors: the far meshes are small.

### Wind

`js/gfx/wind.js` is the one wind model: direction, speed capped at 9 m/s and travelling gusts, used by trees and grass.

### Switches

`gfx.trees=0` draws the original oak, pine and poplar meshes; `gfx.treeLod=0` draws the near level at every distance.

### Flyover hitch

The address-view grass is now built a little per frame during the flyover, so ending it no longer stalls.

### Known limitations

- Sway, fades and flutter were not watched in live play.
- A faint stipple can show on trees inside the two cross-fade bands.
- Trees can reach up to 10% past their collision ellipsoid, and gaps inside a crown can still deflect a ball.
- The original pine collision ellipsoid gives the new pine a rounder, narrower base than before.
- Rocks were added later, in Phase 5.
- `understory` is not used by the sample course.

## Phase 2: grass, bunkers, low plants

Rendering only; the gameplay fingerprint is unchanged.

### Grass

`js/gfx/grassField.js` places instances (pure, tested in Node); `js/gfx/grass.js` draws them in three layers:

| Layer | Contents | Reach |
| --- | --- | --- |
| near | individual blades, all turf except greens | full to 9 m, gone by 21 m |
| mid | broader clumps in first cut and rough | 9 to 62 m |
| flora | fescue tufts and flowers, at least 5 m outside the playable corridor | to 105 m |

- Deterministic from the hole's terrain seed and world coordinates. Chunks are built once, cached and culled against the view.
- None in sand, water, on greens or within 0.35 m of the cup. Blades may lean a few centimetres over an edge.
- Blades are cut short around a resting ball, towards the camera, along the first 6 m of the aim line and at the cup.
- Greens get no blades, so the putting grid and roll read cleanly.
- After a camera cut the nearest chunks are built at once (up to about 40 ms); the rest build a little per frame and fade in.

### Bunkers

Shading only. Coverage still comes from the sand mask physics uses (edge irregularity at most 0.141 m).
Distances for shading come from the bunker shapes: exposed soil in the outer 0.07 to 0.13 m of sand, a pale turf
crest and dark trim up to 0.6 m outside it, rake furrows, a shaded foot and a sunward lip shadow scaled by depth.
No geometry or collision was added.

## Phase 1: terrain materials, lighting, colour

Rendering only. Physics, surfaces, trees and scoring are unchanged (checked by `tests/gameplay.test.mjs`).

### Feature switches

Add to the page URL. `?gfx=legacy` draws the original look.

| Parameter | Turns off |
| --- | --- |
| `gfx.turf=0` | Layered turf materials and surface differentiation |
| `gfx.mow=0` | Mowing patterns |
| `gfx.normals=0` | Fine surface normal and roughness detail |
| `gfx.light=0` | Warm sun, sky ambient, new sky and height-aware haze |
| `gfx.shadows=0` | Smoother shadow filtering |
| `gfx.grade=0` | Filmic sRGB output and colour grade |
| `gfx.dither=0` | Output dithering |
| `gfx.grass=0` | Grass blades, clumps, fescue and flowers |
| `gfx.bunkers=0` | Bunker lips, soil, shading and raked sand |

`gfx.exposure=1.2` scales exposure; `gfx.grassDensity=0.5` scales grass instance density.

### Course options (all optional)

```json
"sky": { "sunElevation": 24, "sunAzimuth": 250, "sunIntensity": 1, "sunColor": [1, 0.95, 0.9], "exposure": 1 },
"mowing": { "fairway": "checkerboard", "green": "stripes", "width": 10, "angle": 30 }
```

`mowing` can also be set per hole. `fairway` is `none`, `stripes` (default), `checkerboard` or `curved`;
`green` is `none`, `crosshatch` (default) or `stripes`.

### Surface boundaries

Drawn on the same contours of the same masks that physics samples, then made irregular by shifting the
sample position by at most 0.141 m (fairway, sand, first cut) or 0.043 m (green, fringe, tee). The edge is
anti-aliased over about one pixel. Water edges are not shifted. The sample course's "deep rough" is a
look only (rough far from the line of play); it plays like any other rough.

### Code

`js/renderer.js` drives the frame. Under `js/gfx/`: `settings.js`, `lighting.js`, `mowing.js`, `masks.js`,
`geometry.js`, and `shaders/` (`turf.js` holds the surface materials).

## Water, atmosphere and weather (Phase 4)

**Water.** Waves and foam follow the hole's wind (`js/gfx/wind.js`), colour and opacity follow the real depth
over the terrain, and the surface is drawn at exactly the level physics uses. The nearest water body on screen
gets a planar reflection (sky, terrain and coarse trees) in a reduced-size buffer (0.35 of the canvas on Medium, 0.75 on High); other bodies, and
`?gfx.reflections=0`, use a cheap sky-and-treeline stand-in. Small stones stand just inside the water mask, so
a ball that reaches one is already in the hazard. A ball in the water throws spray and rings.

**Sky settings.** `sky` can be set on the course and overridden per hole. Order: defaults, course preset,
course values, hole preset, hole values. `?sky=<preset>` forces a preset on top for testing.

```json
"sky": { "preset": "coastal-fog", "sunElevation": 24, "cloudShadow": 0.3,
         "fog": { "color": [0.5, 0.55, 0.6], "density": 0.004, "height": 50, "start": 40 } }
```

Presets: `clear-midday`, `golden-hour`, `overcast`, `morning-mist`, `coastal-fog`, `dramatic-cloudy`.
`fog.density` is per metre; `height` and `start` are in course units. Courses without a preset keep the
previous sky, sun and haze, and gain drifting cloud shadows.

**Shading.** Cloud shadows drift with the wind. Ground under tree canopies gets less sky light.

Switches: `gfx.water`, `gfx.reflections`, `gfx.reflectScale`, `gfx.cloudShadows`, `gfx.shore`, `gfx.ao`.

### Screenshots and timing

    node --test
    node tools/screenshot.mjs out/ [--query=gfx=legacy] [--dpr=2] [--only=tee-1,aerial]

Needs Chrome with a GPU. Add `--query=quality=low` for a preset. Frame time is a median of 40 frames, each forced to finish with `readPixels`.

### Known limitations

- Grass does not cast shadows, and it receives the ground's shadow from its root.
- Grass motion, fades and shimmer were checked in stills and a timed flyover, not by eye in live play.
- Balls in long rough sit in a small trimmed patch, which shows up as slightly barer ground.
- Fescue and flowers are sparse and read mainly as straw patches at distance.
- At low sun (near 10°) shaded ground is dark, though boundaries and the ball stay visible.
- Reflections cover one water level at a time and leave out grass, flag, ball and stones.
- The reflection stand-in's treeline is generic, not the real scenery.
- Cloud shadows use a coarser version of the sky's cloud noise, so they match only approximately.
- Water, cloud and splash motion were checked in still frames only.
- Water is blended after tone mapping, as before.
