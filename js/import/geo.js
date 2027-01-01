// Small planar geometry for imports: plan metres with x east, y north. Pure.
const R = 6378137, RAD = Math.PI / 180;

export function projector(lat0, lon0) {
  const kx = R * RAD * Math.cos(lat0 * RAD), ky = R * RAD;
  return {
    to: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky],
    from: (x, y) => [lat0 + y / ky, lon0 + x / kx],
  };
}

export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lineLength = (l) => l.reduce((s, p, i) => (i ? s + dist(l[i - 1], p) : 0), 0);

export function segDist(p, a, b) {
  const ex = b[0] - a[0], ey = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / (ex * ex + ey * ey || 1)));
  return Math.hypot(p[0] - a[0] - ex * t, p[1] - a[1] - ey * t);
}

export function lineDist(p, line) {
  if (line.length === 1) return dist(p, line[0]);
  let d = Infinity;
  for (let i = 1; i < line.length; i++) d = Math.min(d, segDist(p, line[i - 1], line[i]));
  return d;
}

export function inPolygon(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

// 0 inside the ring, otherwise the distance to its edge
export const ringDist = (p, ring) => (inPolygon(p, ring) ? 0 : lineDist(p, [...ring, ring[0]]));

// does any part of the ring come within d of the polyline?
export function ringNearLine(ring, line, d) {
  if (ring.some((p) => lineDist(p, line) <= d)) return true;
  return line.some((p) => ringDist(p, ring) <= d);
}

export function centroid(ring) {
  let a = 0, x = 0, y = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f;
    x += (ring[j][0] + ring[i][0]) * f;
    y += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-6) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [x / (3 * a), y / (3 * a)];
}

// Douglas-Peucker
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  let worst = 0, at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = segDist(pts[i], pts[0], pts[pts.length - 1]);
    if (d > worst) { worst = d; at = i; }
  }
  if (worst <= tol) return [pts[0], pts[pts.length - 1]];
  return [...simplify(pts.slice(0, at + 1), tol).slice(0, -1), ...simplify(pts.slice(at), tol)];
}

// closed ring (last point not repeated), split in two so both halves have distinct ends
export function simplifyRing(ring, tol) {
  if (ring.length <= 6) return ring.slice();
  let far = 0, at = 0;
  ring.forEach((p, i) => { const d = dist(p, ring[0]); if (d > far) { far = d; at = i; } });
  const out = [...simplify(ring.slice(0, at + 1), tol).slice(0, -1), ...simplify([...ring.slice(at), ring[0]], tol).slice(0, -1)];
  return out.length >= 3 ? out : ring.slice();
}

// join way fragments (arrays of points) end to end into closed rings; unclosed leftovers are dropped
export function assembleRings(ways) {
  const same = (a, b) => dist(a, b) < 0.05;
  const rest = ways.filter((w) => w.length > 1).map((w) => w.slice());
  const rings = [];
  while (rest.length) {
    let ring = rest.shift();
    for (let grown = true; grown && !same(ring[0], ring[ring.length - 1]); ) {
      grown = false;
      for (let i = 0; i < rest.length; i++) {
        const w = rest[i], end = ring[ring.length - 1];
        if (same(end, w[0])) ring = ring.concat(w.slice(1));
        else if (same(end, w[w.length - 1])) ring = ring.concat(w.slice().reverse().slice(1));
        else continue;
        rest.splice(i, 1);
        grown = true;
        break;
      }
    }
    if (ring.length > 3 && same(ring[0], ring[ring.length - 1])) rings.push(ring.slice(0, -1));
  }
  return rings;
}

// the part of a ring inside the box [x0, y0, x1, y1] (Sutherland-Hodgman); empty if none of it is
export function clipRing(ring, box) {
  let out = ring;
  for (const [axis, limit, sign] of [[0, box[0], 1], [1, box[1], 1], [0, box[2], -1], [1, box[3], -1]]) {
    const src = out;
    out = [];
    src.forEach((b, i) => {
      const a = src[(i + src.length - 1) % src.length];
      const ina = (a[axis] - limit) * sign >= 0, inb = (b[axis] - limit) * sign >= 0;
      if (ina !== inb) {
        const t = (limit - a[axis]) / (b[axis] - a[axis]);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
      if (inb) out.push(b);
    });
  }
  return out.length >= 3 ? out : [];
}

// Join lines that share end points, keeping their direction (a coastline's direction says which side is sea).
export function chainLines(lines) {
  const same = (a, b) => dist(a, b) < 0.05;
  const rest = lines.filter((l) => l.length > 1).map((l) => l.slice());
  const out = [];
  while (rest.length) {
    let chain = rest.shift();
    for (let grown = true; grown; ) {
      grown = false;
      for (let i = 0; i < rest.length; i++) {
        const l = rest[i];
        if (same(chain[chain.length - 1], l[0])) chain = chain.concat(l.slice(1));
        else if (same(l[l.length - 1], chain[0])) chain = l.concat(chain.slice(1));
        else continue;
        rest.splice(i, 1);
        grown = true;
        break;
      }
    }
    out.push(chain);
  }
  return out;
}

// the parts of segment chain inside the box that run from edge to edge
function clipChain(chain, [x0, y0, x1, y1]) {
  const pieces = [];
  let piece = null;
  for (let i = 1; i < chain.length; i++) {
    const a = chain[i - 1], dx = chain[i][0] - a[0], dy = chain[i][1] - a[1];
    let t0 = 0, t1 = 1;
    for (const [p, q] of [[-dx, a[0] - x0], [dx, x1 - a[0]], [-dy, a[1] - y0], [dy, y1 - a[1]]]) {
      if (p === 0) { if (q < 0) t1 = -1; }
      else if (p < 0) t0 = Math.max(t0, q / p);
      else t1 = Math.min(t1, q / p);
    }
    if (t0 > t1) continue;
    const at = (t) => [a[0] + dx * t, a[1] + dy * t];
    if (t0 > 0) piece = { pts: [at(t0)], entered: true };
    else piece ??= { pts: [a], entered: false };
    piece.pts.push(at(t1));
    if (t1 < 1) { if (piece.entered) pieces.push(piece.pts); piece = null; }
  }
  return pieces;
}

// The sea inside box [x0, y0, x1, y1], as rings. Coastlines follow OpenStreetMap: land on the left, water on
// the right (x east, y north, or any rotation of that). Islands wholly inside the box are not cut out.
export function seaRings(coast, box) {
  const [x0, y0, x1, y1] = box, w = x1 - x0, h = y1 - y0, round = 2 * (w + h);
  // distance clockwise round the box edge from its south-west corner
  const along = ([x, y]) => {
    const d = [Math.abs(x - x0), Math.abs(y - y1), Math.abs(x - x1), Math.abs(y - y0)];
    const side = d.indexOf(Math.min(...d));
    return [y - y0, h + (x - x0), h + w + (y1 - y), 2 * h + w + (x1 - x)][side];
  };
  const corners = [[0, [x0, y0]], [h, [x0, y1]], [h + w, [x1, y1]], [2 * h + w, [x1, y0]]];
  const pieces = chainLines(coast).flatMap((c) => clipChain(c, box)).map((pts) => ({ pts, from: along(pts[0]), to: along(pts[pts.length - 1]) }));
  const used = new Set(), rings = [];
  for (const first of pieces) {
    if (used.has(first)) continue;
    const ring = [];
    for (let p = first; p && !used.has(p); ) {
      used.add(p);
      ring.push(...p.pts);
      const ahead = (t) => (t - p.to + round) % round;
      const next = pieces.reduce((a, b) => (ahead(b.from) < ahead(a.from) ? b : a));
      ring.push(...corners.filter(([t]) => ahead(t) > 0 && ahead(t) < ahead(next.from)).sort((a, b) => ahead(a[0]) - ahead(b[0])).map((c) => c[1]));
      p = next;
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}
