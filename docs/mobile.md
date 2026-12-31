# Phones and tablets

The touch layout turns on when the main pointer is coarse (or with `?touch=1`). Desktop pages are unaffected:
every rule in `css/touch.css` is under `html.touch`.

| To | Do |
| --- | --- |
| Aim | Drag across the course, or hold ◀ ▶ |
| Club, putter range | ‹ ›, − + |
| Shot shape | Tap the ball icon |
| Swing | Tap **Swing** three times |
| Zoom, look around | Pinch; drag with two fingers |
| View from above | **Overhead** |
| Skip flyover, fast-forward | Tap the course |

In the editor: drag to pan, pinch to zoom, **Panel** hides the side panel, **Finish shape** ends a drawing.
The editor's top bar scrolls sideways.

Graphics default to Low or Medium on touch devices; change it in the course menu. Portrait screens use a wider
lens, and the camera keeps the ball above the controls.

`node tools/mobile-check.mjs [dir]` drives six emulated screen sizes with touch events and saves screenshots.
Emulation in desktop Chrome cannot show how Safari or a real GPU behaves.
