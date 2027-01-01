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
