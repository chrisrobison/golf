# Fairway: 3D Golf in the Browser

A 3D golf game written in plain JavaScript and WebGL2, with a physics-based ball flight model and courses defined entirely in JSON. There are no dependencies and no build step.

![Tee shot over Heron Pond, with the HUD, swing meter and minimap](docs/screenshots/tee-shot.jpeg)

| Aerial view of the island green | Reading a putt |
| --- | --- |
| ![Aerial view of the island green on hole 5](docs/screenshots/island-green.jpeg) | ![Putting view with the slope grid on hole 1](docs/screenshots/putting.jpeg) |

## Features

- **Nine-hole sample course**, Lantern Bay Golf Club (par 36)
- **Ball flight** with drag, Magnus lift, spin decay and wind that strengthens with height, with club launch data based on TrackMan tour averages
- **Bounce and roll** that respond to spin, turf firmness, slope and green speed (stimpmeter)
- **Three-click swing meter** with draw/fade and high/low shot shaping
- **Putting** with a slope grid and animated downhill flow
- **Procedural rendering** of turf, sky, water, trees, sun shadows and the ball tracer
- **Hole flyovers, minimap and scorecard**, with sound effects synthesized through the Web Audio API
- **Built-in course editor**: edit JSON in the game, or drag and drop a course file onto the page

## Getting started

You need a browser with WebGL2 support.

```sh
git clone https://github.com/chrisrobison/golf.git
cd golf
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

Any static file server works. Opening `index.html` directly from disk does not, because browsers block the ES module and course file requests from `file://` pages.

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

On touch devices, drag to aim and tap the **Swing** button.

Scoring includes penalty strokes for water and out of bounds. A hole is picked up at five over par.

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

### Loading a course

- Drag a `.json` file onto the page.
- Open the course menu (<kbd>Esc</kbd>) and choose **Load course JSON…**
- Pass a URL in the query string: `http://localhost:8000/?course=courses/my-course.json`

A course that you load from a file or change in the editor is saved in `localStorage` and restored on your next visit. Use **Reset to sample course** in the menu to return to Lantern Bay.

## Project structure

```
.
├── index.html            # Page layout, HUD and styles
├── course.schema.json    # JSON Schema for course files
├── courses/
│   └── lantern-bay.json  # Sample nine-hole course
└── js/
    ├── game.js           # Game state, controls, cameras, shot flow and sound
    ├── course.js         # Course parsing, validation and hole generation
    ├── physics.js        # Ball flight, bounce and roll
    ├── renderer.js       # WebGL2 renderer and shaders
    ├── ui.js             # HUD, swing meter, minimap, scorecard and editor
    └── math.js           # Vector and matrix helpers, seeded RNG and noise
```

## Development

The code uses native ES modules, so you can edit a file and reload the page.

- `course.js` and `physics.js` have no DOM dependencies.
- The running game is available as `window.game` in the browser console. Set `game.paused = true` and call `game.step()` to advance it frame by frame.

## Contributing

Issues and pull requests are welcome. For larger changes, please open an issue first to discuss the approach.

## License

Released under the [MIT License](LICENSE).
