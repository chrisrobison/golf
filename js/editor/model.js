// Editing operations on a raw course document (the JSON as written, in course units). Pure.
// Only the fields an operation is about are touched, so anything the editor does not know survives.

export const r1 = (v) => Math.round(v * 10) / 10 || 0;

// Deep copy that shares terrain.grid objects: they are large and never edited.
export function cloneCourse(course) {
  const grids = [];
  const text = JSON.stringify(course, (k, v) => (k === 'grid' && v && typeof v === 'object' && v.heights ? `\u0001grid${grids.push(v) - 1}` : v));
  return JSON.parse(text, (k, v) => (k === 'grid' && typeof v === 'string' && v.startsWith('\u0001grid') ? grids[+v.slice(5)] : v));
}

export class History {
  constructor(course, limit = 100) {
    this.course = course;
    this.limit = limit;
    this.past = [];
    this.future = [];
  }
  // call before changing this.course
  remember(snapshot = cloneCourse(this.course)) {
    this.past.push(snapshot);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo() {
    if (!this.past.length) return false;
    this.future.push(this.course);
    this.course = this.past.pop();
    return true;
  }
  redo() {
    if (!this.future.length) return false;
    this.past.push(this.course);
    this.course = this.future.pop();
    return true;
  }
}

// ---------------------------------------------------------------- features
// A ref is { kind, i }. Shape kinds hold an outline; point kinds are a single position.
export const LISTS = { fairway: ['fairways', 'fairway'], bunker: ['bunkers'], water: ['water'], forest: ['forests'], clearing: ['clearings'], tree: ['trees'] };
export const SHAPE_KINDS = ['green', 'fairway', 'bunker', 'water', 'forest', 'clearing'];

export function items(hole, kind) {
  const keys = LISTS[kind];
  const v = hole[keys[0]] ?? (keys[1] ? hole[keys[1]] : undefined);
  return v ? (Array.isArray(v) ? v : [v]) : [];
}

// the list as a real array under its plural name, ready to change
function ownList(hole, kind) {
  const [key, alias] = LISTS[kind];
  const list = items(hole, kind);
  hole[key] = list;
  if (alias) delete hole[alias];
  return list;
}

export function shapeOf(hole, ref) {
  if (ref.kind === 'green') return hole.green.shape || hole.green;
  const it = items(hole, ref.kind)[ref.i];
  return ref.kind === 'forest' ? it?.shape || it : it;
}

export function shapeType(s) {
  if (s.type) return s.type;
  if (s.points) return s.width !== undefined || (Array.isArray(s.points[0]) && s.points[0].length >= 3) ? 'path' : 'polygon';
  if (s.radius !== undefined) return 'circle';
  return 'ellipse';
}

const teeObject = (hole) => (Array.isArray(hole.tee) ? (hole.tee = { position: hole.tee }) : hole.tee);
export const teePosition = (hole) => (Array.isArray(hole.tee) ? hole.tee : hole.tee.position);

export function aims(hole) {
  const a = (Array.isArray(hole.tee) ? undefined : hole.tee.aim) ?? hole.aim;
  if (!Array.isArray(a) || !a.length) return [];
  return Array.isArray(a[0]) ? a : [a];
}

function setAims(hole, list) {
  const tee = teeObject(hole);
  delete hole.aim;
  if (list.length) tee.aim = list;
  else delete tee.aim;
}

export const treePosition = (t) => (Array.isArray(t) ? t : t.position);

// hills, height points and green contours; course supplies terrain lists the hole has not overridden
const groundList = (hole, kind, course) => kind === 'contour' ? hole.green.contours || [] : hole.terrain?.[GROUND[kind]] ?? course?.terrain?.[GROUND[kind]] ?? [];
export const GROUND = { hill: 'hills', height: 'points', contour: 'contours' };

export function pointOf(hole, ref, course) {
  if (GROUND[ref.kind]) {
    const it = groundList(hole, ref.kind, course)[ref.i];
    return it ? (ref.kind === 'height' ? [it[0], it[1]] : it.center) : null;
  }
  if (ref.kind === 'tee') return teePosition(hole);
  if (ref.kind === 'pin') return hole.pin;
  if (ref.kind === 'aim') return aims(hole)[ref.i];
  if (ref.kind === 'tree') return treePosition(items(hole, 'tree')[ref.i]);
  return null;
}

// for hills and height points the hole must own the list first (ground.js ownTerrain)
export function setPoint(hole, ref, [x, y]) {
  const p = [r1(x), r1(y)];
  if (GROUND[ref.kind]) {
    const it = groundList(hole, ref.kind)[ref.i];
    if (ref.kind === 'height') { it[0] = p[0]; it[1] = p[1]; }
    else it.center = p;
  }
  else if (ref.kind === 'tee') teeObject(hole).position = p;
  else if (ref.kind === 'pin') hole.pin = p;
  else if (ref.kind === 'aim') {
    const list = aims(hole).slice();
    list[ref.i] = p;
    setAims(hole, list);
  } else if (ref.kind === 'tree') {
    const list = ownList(hole, 'tree');
    if (Array.isArray(list[ref.i])) list[ref.i] = p;
    else list[ref.i].position = p;
  }
}

function inRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function insideShape(s, p) {
  const t = shapeType(s);
  if (t === 'polygon') return inRing(p, s.points);
  if (t === 'circle') return Math.hypot(p[0] - s.center[0], p[1] - s.center[1]) <= (s.radius ?? 5);
  if (t === 'ellipse') return Math.hypot(p[0] - s.center[0], p[1] - s.center[1]) <= Math.max(...s.size) / 2;
  return false;
}

export function shiftShape(s, dx, dy) {
  if (s.center) s.center = [r1(s.center[0] + dx), r1(s.center[1] + dy)];
  if (s.points) s.points = s.points.map(([x, y, ...w]) => [r1(x + dx), r1(y + dy), ...w]);
}

// move a whole shape; the green takes its contours and the flag along
export function moveShape(hole, ref, dx, dy) {
  if (ref.kind === 'green') {
    const flagOn = insideShape(shapeOf(hole, ref), hole.pin);
    shiftShape(shapeOf(hole, ref), dx, dy);
    for (const c of hole.green.contours || []) c.center = [r1(c.center[0] + dx), r1(c.center[1] + dy)];
    if (flagOn) hole.pin = [r1(hole.pin[0] + dx), r1(hole.pin[1] + dy)];
  } else {
    if (ref.kind !== 'forest') ownList(hole, ref.kind);
    shiftShape(shapeOf(hole, ref), dx, dy);
  }
}

// Draggable handles of a shape: vertices and edge midpoints, or the centre and size grips.
export function handles(s) {
  const t = shapeType(s);
  const out = [];
  if (t === 'polygon' || t === 'path') {
    const p = s.points, n = p.length;
    p.forEach((q, k) => out.push({ type: 'vertex', k, at: [q[0], q[1]] }));
    for (let k = 0; k < (t === 'polygon' ? n : n - 1); k++) {
      const a = p[k], b = p[(k + 1) % n];
      out.push({ type: 'mid', k, at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] });
    }
    return out;
  }
  const [cx, cy] = s.center;
  out.push({ type: 'center', at: [cx, cy] });
  if (t === 'circle') out.push({ type: 'radius', at: [cx + (s.radius ?? 5), cy] });
  else {
    const a = ((s.angle || 0) * Math.PI) / 180, [w, l] = s.size;
    out.push({ type: 'width', at: [cx + (Math.cos(a) * w) / 2, cy - (Math.sin(a) * w) / 2] });
    out.push({ type: 'length', at: [cx + (Math.sin(a) * l) / 2, cy + (Math.cos(a) * l) / 2] });
  }
  return out;
}

export function dragHandle(s, h, [x, y]) {
  if (h.type === 'vertex') {
    const [, , ...w] = s.points[h.k];
    s.points[h.k] = [r1(x), r1(y), ...w];
  } else if (h.type === 'center') s.center = [r1(x), r1(y)];
  else {
    const dx = x - s.center[0], dy = y - s.center[1], d = Math.max(0.5, Math.hypot(dx, dy));
    if (h.type === 'radius') s.radius = r1(d);
    else if (h.type === 'width') s.size = [r1(d * 2), s.size[1]];
    else {
      s.size = [s.size[0], r1(d * 2)];
      s.angle = Math.round((Math.atan2(dx, dy) * 180) / Math.PI);
    }
  }
}

// turns a midpoint into a new vertex and returns its index
export function insertVertex(s, k) {
  const a = s.points[k], b = s.points[(k + 1) % s.points.length];
  const p = [r1((a[0] + b[0]) / 2), r1((a[1] + b[1]) / 2)];
  if (shapeType(s) === 'path' && (a[2] !== undefined || b[2] !== undefined)) p.push(r1(((a[2] ?? s.width ?? 30) + (b[2] ?? s.width ?? 30)) / 2));
  s.points.splice(k + 1, 0, p);
  return k + 1;
}

export function removeVertex(s, k) {
  if (s.points.length <= (shapeType(s) === 'path' ? 2 : 3)) return false;
  s.points.splice(k, 1);
  return true;
}

// ellipse, circle or path → an outline whose every point can be dragged. outline: from course.js normShape.
export function toPolygon(s, outline) {
  const type = shapeType(s);
  if (type === 'polygon') return;
  let pts = outline;
  if (type === 'path') {
    // the two sides of the ribbon, from its own control points
    const p = s.points.map((q) => [q[0], q[1], (q[2] ?? s.width ?? 30) / 2]);
    const side = (sign) => p.map((q, k) => {
      const a = p[Math.max(0, k - 1)], b = p[Math.min(p.length - 1, k + 1)];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [q[0] - (sign * (b[1] - a[1]) * q[2]) / l, q[1] + (sign * (b[0] - a[0]) * q[2]) / l];
    });
    pts = [...side(1), ...side(-1).reverse()];
  } else pts = outline.filter((_, k) => k % 4 === 0);
  delete s.center; delete s.size; delete s.radius; delete s.angle; delete s.width; delete s.smooth;
  s.type = 'polygon';
  s.points = pts.map((q) => [r1(q[0]), r1(q[1])]);
}

export function addFeature(hole, kind, points) {
  const shape = { type: 'polygon', points: points.map(([x, y]) => [r1(x), r1(y)]) };
  if (kind === 'green') {
    if (hole.green.shape) hole.green.shape = shape;
    else {
      // the green was written as a bare shape: keep its surface settings, swap its outline
      const rest = { ...hole.green };
      for (const k of ['type', 'points', 'center', 'size', 'radius', 'angle', 'width', 'smooth']) delete rest[k];
      hole.green = { ...rest, shape };
    }
    return { kind };
  }
  const list = ownList(hole, kind);
  list.push(kind === 'forest' ? { shape, spacing: 11, seed: list.length + 1 } : kind === 'bunker' ? { ...shape, depth: 0.7 } : shape);
  return { kind, i: list.length - 1 };
}

export function addTree(hole, [x, y], type) {
  const list = ownList(hole, 'tree');
  list.push({ position: [r1(x), r1(y)], type });
  return { kind: 'tree', i: list.length - 1 };
}

// an aim point goes into the segment of the line of play it is closest to
export function addAim(hole, p) {
  const list = aims(hole).slice();
  const line = [teePosition(hole), ...list, hole.pin];
  let best = 0, d = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const extra = Math.hypot(p[0] - a[0], p[1] - a[1]) + Math.hypot(p[0] - b[0], p[1] - b[1]) - Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (extra < d) { d = extra; best = i - 1; }
  }
  list.splice(best, 0, [r1(p[0]), r1(p[1])]);
  setAims(hole, list);
  return { kind: 'aim', i: best };
}

// tee, pin and green are required, so they cannot be removed
export function removeFeature(hole, ref) {
  if (ref.kind === 'aim') {
    setAims(hole, aims(hole).filter((_, i) => i !== ref.i));
    return true;
  }
  if (GROUND[ref.kind]) {
    groundList(hole, ref.kind).splice(ref.i, 1);
    return true;
  }
  if (!LISTS[ref.kind]) return false;
  ownList(hole, ref.kind).splice(ref.i, 1);
  return true;
}

export function clearPlanting(hole) {
  delete hole.trees;
  delete hole.forests;
}

// the game's own trees, scattered around the hole: a density of 0 turns them off for this hole
export function setAutoTrees(hole, on) {
  if (!on) hole.scenery = { ...hole.scenery, treeDensity: 0 };
  else if (hole.scenery) {
    delete hole.scenery.treeDensity;
    if (!Object.keys(hole.scenery).length) delete hole.scenery;
  }
}

export function autoTreesOn(course, hole) {
  return (hole.scenery?.treeDensity ?? course.scenery?.treeDensity ?? 1) > 0;
}

// ---------------------------------------------------------------- holes and courses
export function newHole(number) {
  return {
    number,
    par: 4,
    tee: { position: [0, 0], size: [10, 8] },
    pin: [0, 360],
    green: { shape: { type: 'ellipse', center: [0, 358], size: [26, 30] } },
    fairways: [{ type: 'path', points: [[0, 60, 28], [0, 200, 36], [0, 335, 26]] }],
    bunkers: [],
  };
}

export const newCourse = () => ({ name: 'My course', units: 'yards', holes: [newHole(1)] });

const nextNumber = (course) => course.holes.reduce((m, h, i) => Math.max(m, typeof h.number === 'number' ? h.number : i + 1), 0) + 1;

export function addHole(course, after) {
  course.holes.splice(after + 1, 0, newHole(nextNumber(course)));
  return after + 1;
}

export function duplicateHole(course, i) {
  const copy = cloneCourse({ holes: [course.holes[i]] }).holes[0];
  copy.number = nextNumber(course);
  delete copy.handicap;
  course.holes.splice(i + 1, 0, copy);
  return i + 1;
}

export function removeHole(course, i) {
  if (course.holes.length < 2) return false;
  course.holes.splice(i, 1);
  return true;
}
