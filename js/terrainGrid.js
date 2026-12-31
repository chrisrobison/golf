// terrainGrid.js — a regular grid of real ground heights ("terrain.grid" in a course file). Pure JS.
//
//   { "origin": [x0, y0], "spacing": s, "scale": 0.01, "heights": [[...], ...] }
//
// heights[j][i] * scale is the elevation (course units) at [x0 + i * s, y0 + j * s]: rows run toward +y,
// values toward +x. Between samples the surface is Catmull-Rom bicubic, so slopes are continuous and a
// rolling ball sees no creases. Outside the grid the edge values carry on, smoothing out
// with distance.

export const MAX_GRID = 512; // samples per side

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// why a grid is unusable, or null
export function gridProblem(g) {
  if (!g || typeof g !== 'object' || Array.isArray(g)) return 'must be an object';
  if (!Array.isArray(g.origin) || g.origin.length < 2 || !finite(g.origin[0]) || !finite(g.origin[1])) return '"origin" must be [x, y]';
  if (!finite(g.spacing) || g.spacing <= 0) return '"spacing" must be a positive number';
  if (g.scale !== undefined && (!finite(g.scale) || g.scale <= 0)) return '"scale" must be a positive number';
  const h = g.heights;
  if (!Array.isArray(h) || h.length < 2 || h.length > MAX_GRID) return `"heights" must be 2 to ${MAX_GRID} rows`;
  const cols = Array.isArray(h[0]) ? h[0].length : 0;
  if (cols < 2 || cols > MAX_GRID) return `each row needs 2 to ${MAX_GRID} values`;
  for (const row of h) if (!Array.isArray(row) || row.length !== cols || !row.every(finite)) return 'every row must be the same length and all numbers';
  return null;
}

// U: metres per course unit. Returns a height function in metres.
export function gridSampler(g, U) {
  const cols = g.heights[0].length, rows = g.heights.length;
  const k = (g.scale ?? 1) * U;
  const z = new Float64Array(cols * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) z[j * cols + i] = g.heights[j][i] * k;
  const x0 = g.origin[0] * U, y0 = g.origin[1] * U, s = g.spacing * U;
  const cubic = (a, b, c, d, t) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  const at = (i, j) => z[(j < 0 ? 0 : j >= rows ? rows - 1 : j) * cols + (i < 0 ? 0 : i >= cols ? cols - 1 : i)];
  const inside = (fx, fy) => {
    fx = Math.min(cols - 1, Math.max(0, fx));
    fy = Math.min(rows - 1, Math.max(0, fy));
    const i = Math.min(cols - 2, Math.floor(fx)), j = Math.min(rows - 2, Math.floor(fy));
    const tx = fx - i, ty = fy - j;
    const row = (r) => cubic(at(i - 1, r), at(i, r), at(i + 1, r), at(i + 2, r), tx);
    return cubic(row(j - 1), row(j), row(j + 1), row(j + 2), ty);
  };
  return (x, y) => {
    const fx = (x - x0) / s, fy = (y - y0) / s;
    const ox = Math.max(-fx, fx - (cols - 1), 0), oy = Math.max(-fy, fy - (rows - 1), 0);
    if (!ox && !oy) return inside(fx, fy);
    // Outside, the edge carries on, averaged over a span that widens with distance so it does not smear
    // into straight streaks.
    const span = Math.hypot(ox, oy) * 0.8;
    let sum = 0;
    for (let n = -3; n <= 3; n++) sum += inside(fx + (oy ? (n / 3) * span : 0), fy + (ox ? (n / 3) * span : 0));
    return sum / 7;
  };
}
