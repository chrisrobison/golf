// Renderer-only surface data derived from a built hole (never read by physics).
//   R: metres from the playable corridor / 40, for letting far rough grow long and wild
//   G: signed metres to the nearest bunker edge (negative inside), 128 + d * SAND_SCALE
//   B: depth of that bunker, metres / 2
export const SAND_SCALE = 42; // texel units per metre, so +-3 m fits a byte

export function packDistanceMask(hole) {
  const { W, H, minX, minY, res } = hole.grid, d = hole.m.dist;
  const data = new Uint8Array(W * H * 4);
  const sd = new Float32Array(W * H).fill(3), depth = new Float32Array(W * H);
  for (const b of hole.spec.bunkers) {
    const [x0, y0, x1, y1] = b.bbox;
    const i0 = Math.max(0, Math.floor((x0 - 3 - minX) / res)), i1 = Math.min(W - 1, Math.ceil((x1 + 3 - minX) / res));
    const j0 = Math.max(0, Math.floor((y0 - 3 - minY) / res)), j1 = Math.min(H - 1, Math.ceil((y1 + 3 - minY) / res));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = j * W + i, v = b.sdf(minX + (i + 0.5) * res, minY + (j + 0.5) * res);
        if (v < sd[k]) { sd[k] = v; depth[k] = b.depth; }
      }
  }
  for (let k = 0; k < W * H; k++) {
    data[k * 4] = Math.min(255, (d[k] * 255) / 40 + 0.5);
    data[k * 4 + 1] = Math.max(0, Math.min(255, 128 + sd[k] * SAND_SCALE + 0.5));
    data[k * 4 + 2] = Math.min(255, depth[k] * 127.5 + 0.5);
  }
  return data;
}

// R: depth of water over the ground, metres / 4. G: how much sky the tree canopies hide from the ground.
export function packShadeMask(hole) {
  const { W, H, minX, minY, res } = hole.grid, m = hole.m;
  const data = new Uint8Array(W * H * 4);
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const k = j * W + i;
      if (m.waterBlur[k] <= 0.01) continue;
      const x = minX + (i + 0.5) * res, y = minY + (j + 0.5) * res;
      data[k * 4] = Math.max(0, Math.min(255, (m.waterLevel[k] - hole.height(x, y)) * 63.75 + 0.5));
    }
  for (const t of hole.trees) {
    const R = t.rx * 1.15;
    const i0 = Math.max(0, Math.floor((t.x - R - minX) / res)), i1 = Math.min(W - 1, Math.ceil((t.x + R - minX) / res));
    const j0 = Math.max(0, Math.floor((t.y - R - minY) / res)), j1 = Math.min(H - 1, Math.ceil((t.y + R - minY) / res));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(minX + (i + 0.5) * res - t.x, minY + (j + 0.5) * res - t.y) / R;
        if (d >= 1) continue;
        const k = (j * W + i) * 4 + 1;
        data[k] = Math.min(255, data[k] + 210 * (1 - d * d));
      }
  }
  return data;
}
