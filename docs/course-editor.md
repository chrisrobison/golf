# Course editor

**☰ Course → Course editor.** It opens on the hole you are playing. The backdrop is the ground the game itself
builds (surfaces, hill shading, contour lines and trees), redrawn a moment after each change.
The side panel has four tabs: **Design**, **Ground**, **Green** and **Weather**.

## Design

| To | Do |
| --- | --- |
| Pan, zoom | Drag empty ground, mouse wheel (touch: drag, pinch). **Fit** frames the hole |
| Move a feature | Click it, then drag it. Trees, tee, pin and aim points drag straight away |
| Reshape | With a shape selected, drag a round handle; drag a small mid-edge handle to add a point |
| Delete | **Delete** key or button removes the selected point, or the feature if no point is selected |
| Draw | Pick **Draw …**, click the corners, then double-click or **Enter** (Escape cancels). Touch: **Finish shape** |
| Trees | **Add tree** plants one; **Draw woods** fills an area |
| Invented trees | Untick **Automatic scenery trees**, or **Draw clearing** to keep them out of one area |
| Line of play | **Add aim point** for doglegs; it goes into the nearest part of the line |
| Undo, redo | Ctrl/⌘+Z, Ctrl/⌘+Shift+Z |

Small shapes are easier to reshape zoomed in. Ellipses, circles and paths can be turned into free outlines.

## Ground

- On measured ground (imported courses) **Raise**, **Lower**, **Smooth** and **Flatten** brush the height grid.
  **Size** is the brush radius, **Amount** how far one stroke raises or lowers. A stroke counts once however
  slowly it is drawn; repeat it to go further.
- **Add hill** and **Add hollow** work on any hole. A new one stays selected: set its radius and height, or drag it.
- Without measured ground there is nothing to brush: use hills, hollows and **Add height point**, which pins
  the ground level at a spot.
- **Roughness** is the random roll of the ground, **Rim rise** the land rising around the hole.
- A hole that changes a course-wide list of hills takes its own copy of it first.

## Green

- **Slope %** and **Downhill °** tilt the green; **Height** sets its level. On measured ground these replace the
  measured surface until **Follow the measured ground** is ticked again.
- **Add bump** and **Add dip** add contours. **Speed** is this green's stimpmeter reading.
- Arrows point downhill; yellow is over 3%, red is where a ball rolling downhill will not stop at this speed.
  The limit comes from the game's own rolling physics (about 8% at 9.5 ft), which is far steeper than the
  3% or so a real course would cut a flag on.

## Weather

Wind (fixed or a range, and where it blows from) and sky (a preset plus sun height, bearing, clouds, haze and
brightness), for the whole course or one hole. A hole's own setting wins. Imported courses give every hole its
own wind and sun bearing, so the tab offers to remove those when you set the course's. The map is a plan view:
press **▶ Play this hole** to see the sky.

## My courses

**My courses** (in the editor bar and the ☰ Course menu) lists the courses saved in this browser: **Load**,
**Rename**, **Export**, **Delete**, and **Save** or **Save as new** for the course in front of you.

- **Save** writes over this course's own entry, or adds one. Other entries are left alone; taking another
  entry's name asks first. There is no undo for delete or overwrite, so **Export** what you care about.
- The game opens with the course you last saved or loaded. **Reset to sample course** stops that without
  deleting anything.
- Courses are kept in IndexedDB. A course, backup or unsaved draft from an earlier version is moved there on
  first run, and the old copy is removed only after the new one reads back identical.
- If IndexedDB is unavailable, localStorage is used and the dialog says so. If storage is full, saving fails
  with a message and nothing already saved changes.
- Storage belongs to one browser and address. Clearing site data removes it.

## Other ways to keep work

- Unsaved edits are kept in the browser and come back after a reload. Anything that would discard them asks first.
- **▶ Play this hole** tries the draft. Nothing is saved, and **Close** returns you to the round you were in.
- **Play course** saves and starts a round. **Export JSON** downloads a file that **Open file…**, or the
  game's **Load course JSON**, reads.

## Importing a real course

**Import real course…** searches OpenStreetMap by name and builds the course in the browser, using the same code
as `tools/import-course.mjs` (see [real courses](real-courses.md)). Elevation is **United States only**. The free
map server is often busy; the import retries. Keep the OpenStreetMap credit (ODbL) with any file you share.
Unlike the command line tool, the browser does not cache downloads.

## Limits

- One hole at a time.
- Brushes cannot create a height grid for a hole that has none, and a grid's spacing limits how fine a brush can be.
- A green with its own slope or height ignores ground changes inside it. Water stays level.
- Moving features does not move the ground. A green or pond moved onto a hillside is levelled where it now sits.
- A new hole added to an imported course has no measured ground; **Duplicate** keeps it.
- Mowing patterns and biomes have no controls (use the game's JSON editor).
- Two tabs editing at once share one draft; the last change wins.
