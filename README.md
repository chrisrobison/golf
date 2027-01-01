# Fairway: 3D Golf in the Browser

A 3D golf game written in plain JavaScript and WebGL2, with a physics-based ball flight model and courses defined entirely in JSON. There are no dependencies and no build step.

![Tee shot over Heron Pond, with the HUD, swing meter and minimap](docs/screenshots/tee-shot.jpeg)

| Aerial view of the island green | Reading a putt |
| --- | --- |
| ![Aerial view of the island green on hole 5](docs/screenshots/island-green.jpeg) | ![Putting view with the slope grid on hole 1](docs/screenshots/putting.jpeg) |

## Course editor

Open **☰ Course → Course editor** to draw or adjust holes on a top-down map with elevation shading, try them, and
shape the ground and greens, set wind and sky, and save or export the result. It can also import a mapped United
States course by name. See
[docs/course-editor.md](docs/course-editor.md).

## Features

- **Nine-hole sample course**, Lantern Bay Golf Club (par 36), plus two-hole samples for other landscapes
- **Five biomes** (parkland, California coast, Scottish links, Sonoran desert, alpine) with their own turf, plants, rocks, skies and horizons
- **Ball flight** with drag, Magnus lift, spin decay and wind that strengthens with height, with club launch data based on TrackMan tour averages
- **Bounce and roll** that respond to spin, turf firmness, slope and green speed (stimpmeter)
- **Three-click swing meter** with draw/fade and high/low shot shaping
- **Putting** with a slope grid and animated downhill flow
- **Procedural rendering** of turf, grass, sky, water, trees, sun shadows and the ball tracer
- **Low, Medium and High quality**, chosen automatically or in the course menu, with adaptive resolution
- **Hole flyovers, minimap and scorecard**, with sound effects synthesized through the Web Audio API
- **Built-in course editor**: edit JSON in the game, or drag and drop a course file onto the page
- **My courses**: keep several courses in the browser and load, rename or delete them
- **Phones and tablets**: touch controls and layouts for portrait and landscape ([docs/mobile.md](docs/mobile.md))

## Getting started

You need a browser with WebGL2 and JSON modules (Chrome or Edge 123+, or another current browser). Running the tests needs Node 20.10 or later.

```sh
git clone https://github.com/chrisrobison/golf.git
cd golf
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

Any static file server works. Opening `index.html` directly from disk does not, because browsers block the ES module and course file requests from `file://` pages.

## Real courses

Real courses are included, chosen from a US map in the course menu:

- **San Francisco area:** Presidio, TPC Harding Park, Jack Fleming 9, Olympic Club Lake, Lincoln Park, Golden Gate
  Park, Gleneagles and Sharp Park
- **Elsewhere:** Pebble Beach, Chambers Bay, TPC Scottsdale, Edgewood Tahoe, Augusta National and TPC Sawgrass

They are built from OpenStreetMap outlines and USGS elevation data, so routing, shapes
and slopes are close but approximate. `tools/import-course.mjs` imports other US courses; see
[docs/real-courses.md](docs/real-courses.md).

## How to play

Each full swing takes three presses of <kbd>Space</kbd> (or clicks on the meter):

1. Start the swing.
2. Set the power. Going past 100% is an overswing and costs accuracy.
3. Stop the marker on the gold sweet spot. Early pushes or slices the ball, and late pulls or hooks it.

| Action | Control |
| --- | --- |
| Aim | <kbd>←</kbd> <kbd>→</kbd> or <kbd>A</kbd> <kbd>D</kbd> (hold <kbd>Shift</kbd> for fine aim), or drag on the course |
| Change club | <kbd>↑</kbd> <kbd>↓</kbd> or <kbd>W</kbd> <kbd>S</kbd> |
| Swing / skip flyover / fast-forward | <kbd>Space</kbd> |
| Draw / fade | <kbd>Q</kbd> / <kbd>E</kbd> |
| High / low | <kbd>R</kbd> / <kbd>F</kbd> |
| Putter range | <kbd>[</kbd> <kbd>]</kbd> |
| Zoom / look around | Mouse wheel / right-drag |
| Aerial view | <kbd>M</kbd> |
| Scorecard | <kbd>C</kbd> |
| Course menu and editor | <kbd>Esc</kbd> |
| Sound on/off | <kbd>N</kbd> |
| Help | <kbd>H</kbd> |
| Graphics showcase | <kbd>G</kbd> |
| Diagnostics panel | <kbd>`</kbd> |

On touch devices there are on-screen controls; see [docs/mobile.md](docs/mobile.md).

Scoring includes penalty strokes for water and out of bounds. A hole is picked up at five over par.

## Graphics quality

Pick **Graphics quality** in the course menu, or add `?quality=low`, `medium`, `high` or `auto` to the URL. [docs/graphics.md](docs/graphics.md) lists what each level does, the measurements and the known limitations. Performance has only been measured on an Apple M4 Pro.

## Creating courses

A course is a single JSON file. [`course.schema.json`](course.schema.json) documents the format, and [`courses/lantern-bay.json`](courses/lantern-bay.json) is a full example.

Here is a minimal one-hole course:

```json
{
  "name": "My Course",
  "units": "yards",
  "holes": [
    {
      "number": 1,
      "par": 3,
      "tee": [0, 0],
      "pin": [0, 150],
      "green": { "shape": { "type": "circle", "center": [0, 150], "radius": 14 } },
      "bunkers": [{ "type": "circle", "center": [18, 145], "radius": 6 }]
    }
  ]
}
```

- Each hole requires `tee`, `pin` and `green`.
- Positions are `[x, y]`, where `+x` is to the right of the tee and `+y` is toward the green.
- `units` can be `yards` (default), `meters` or `feet`.
- Bearings, such as wind direction and green slope, are in degrees clockwise from `+y`.
- Shapes can be an `ellipse`, `circle`, `polygon` or `path`.
- Holes can also define fairways, water, trees, forests, terrain, bounds and wind.

### Biomes

Set `"biome"` on the course, or on one hole, to get a whole landscape:

```json
{
  "name": "Pacific Bluff Golf Club",
  "biome": "california-coastal",
  "sky": { "preset": "coastal-fog", "sunElevation": 24, "sunAzimuth": 250 },
  "scenery": { "treeDensity": 0.45, "types": ["cypress", "pine"], "groundCover": 0.6 },
  "holes": []
}
```

(Add at least one hole.) The built-in biomes are `temperate-parkland`, `california-coastal`, `scottish-links`, `sonoran-desert` and `alpine-mountain`, each defined in [`biomes/`](biomes). Samples: [`pacific-bluff`](courses/pacific-bluff.json), [`kirk-links`](courses/kirk-links.json), [`saguaro-wash`](courses/saguaro-wash.json) and [`granite-pass`](courses/granite-pass.json), for example `?course=courses/kirk-links.json`.

A biome only supplies defaults. Precedence is biome, then the course's `terrain`, `scenery`, `sky` and `wind`, then the hole's. A biome can change play, not just appearance: undulation, surrounding elevation, wind, trees and solid rocks all come with it. Courses without a biome are unaffected.

| Key | Meaning |
| --- | --- |
| `terrain.palette` | Linear RGB colours (`rough`, `fairway`, `green`, `sand`, `rock`, `waterDeep`, …) and a `foliage` multiplier |
| `terrain.bare`, `terrain.cliffs` | Open soil in the rough, exposed rock on steep slopes (0–1) |
| `scenery.groundCover` | Tufts and flowers, 0–1 (0.5 is the default look) |
| `scenery.grass` | `height`, `density`, `dryness` multipliers for long grass |
| `scenery.rocks` | `density`, `size` (radius range), `solid`; without `solid` they are pebbles |
| `scenery.distant` | `type`: `none`, `hills`, `forest`, `mountains`, `desert`, `coast`, `dunes`; `bearing`: direction of the sea |

### Loading a course

- Drag a `.json` file onto the page.
- Open the course menu (<kbd>Esc</kbd>) and choose **Load course JSON…**
- Pass a URL in the query string: `http://localhost:8000/?course=courses/my-course.json`

A course that you load from a file or save in the editor is kept in the browser (IndexedDB) under **My courses**, and the last one is restored on your next visit. **Reset to sample course** in the menu returns to Lantern Bay without deleting anything.

## Tree models

The oak, pine and Monterey cypress models in `assets/trees/` are generated with [EZ-Tree](https://github.com/dgreenheck/ez-tree)
(MIT, © Daniel Greenheck). They are committed, so you only need to rebuild after changing `tools/build-trees.mjs` or
the tree shapes in `js/course.js`: `npm install && npm run build`.

## Project structure

```
.
├── index.html            # Page layout, HUD and styles
├── course.schema.json    # JSON Schema for course files
├── biomes/               # Built-in landscape definitions
├── courses/
│   ├── lantern-bay.json  # Sample nine-hole course
│   └── *.json            # Short biome samples
└── js/
    ├── game.js           # Game state, controls, cameras, shot flow and sound
    ├── course.js         # Course parsing, validation and hole generation
    ├── biomes.js         # Biome loading and validation
    ├── physics.js        # Ball flight, bounce and roll
    ├── renderer.js       # WebGL2 renderer
    ├── gfx/              # Shaders, lighting, meshes and graphics settings
    ├── ui.js             # HUD, swing meter, minimap, scorecard and editor
    └── math.js           # Vector and matrix helpers, seeded RNG and noise
```

## Development

The code uses native ES modules, so you can edit a file and reload the page.

- `course.js` and `physics.js` have no DOM dependencies.
- Run the tests with `node --test`; see [docs/graphics.md](docs/graphics.md) for renderer options, the screenshot tool and the end-to-end check (`node tools/smoke.mjs`).
- The running game is available as `window.game` in the browser console. Set `game.paused = true` and call `game.step()` to advance it frame by frame.

## Contributing

Issues and pull requests are welcome. For larger changes, please open an issue first to discuss the approach.

## License

Released under the [MIT License](LICENSE), except the imported course data (every file in `courses/` with an `attribution` field):
map data © OpenStreetMap contributors, under the
[ODbL](https://opendatacommons.org/licenses/odbl/) (see [docs/real-courses.md](docs/real-courses.md)).
