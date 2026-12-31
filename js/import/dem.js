// USGS 3DEP elevation: request URL, a reader for the plain GeoTIFF it returns, and a sampler. Pure.
export const DEM_URL = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage';

// bbox = [south, west, north, east]; res = metres per pixel
export function demRequest(bbox, res = 2) {
  const [s, w, n, e] = bbox;
  const width = Math.min(4000, Math.ceil(((e - w) * 111320 * Math.cos((s * Math.PI) / 180)) / res));
  const height = Math.min(4000, Math.ceil(((n - s) * 111320) / res));
  const q = new URLSearchParams({ bbox: [w, s, e, n].map((v) => v.toFixed(6)).join(','), bboxSR: '4326', imageSR: '4326', size: `${width},${height}`, format: 'tiff', pixelType: 'F32', interpolation: 'RSP_BilinearInterpolation', f: 'image' });
  return `${DEM_URL}?${q}`;
}

// uncompressed, single-band Float32 GeoTIFF, tiled or in strips (what exportImage sends)
export function parseTiff(buffer) {
  const bytes = new Uint8Array(buffer);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || (bytes[0] !== 0x49 && bytes[0] !== 0x4d) || bytes[0] !== bytes[1]) throw new Error('not a TIFF');
  const le = bytes[0] === 0x49;
  const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 11: 4, 12: 8 };
  const read = { 1: (o) => v.getUint8(o), 2: (o) => v.getUint8(o), 3: (o) => v.getUint16(o, le), 4: (o) => v.getUint32(o, le), 11: (o) => v.getFloat32(o, le), 12: (o) => v.getFloat64(o, le) };
  const tags = {};
  const ifd = v.getUint32(4, le), n = v.getUint16(ifd, le);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + 12 * i, tag = v.getUint16(e, le), type = v.getUint16(e + 2, le), count = v.getUint32(e + 4, le);
    if (!SIZE[type]) continue;
    const at = SIZE[type] * count <= 4 ? e + 8 : v.getUint32(e + 8, le);
    tags[tag] = Array.from({ length: count }, (_, k) => read[type](at + k * SIZE[type]));
  }
  const width = tags[256]?.[0], height = tags[257]?.[0];
  if (!width || !height) throw new Error('TIFF has no size');
  if ((tags[259]?.[0] ?? 1) !== 1 || tags[258]?.[0] !== 32 || tags[339]?.[0] !== 3 || (tags[277]?.[0] ?? 1) !== 1) throw new Error('TIFF is not uncompressed single-band Float32');
  const data = new Float32Array(width * height);
  const tiled = !!tags[324];
  const tw = tiled ? tags[322][0] : width, th = tiled ? tags[323][0] : (tags[278]?.[0] ?? height);
  const offsets = tags[tiled ? 324 : 273], across = Math.ceil(width / tw);
  for (let t = 0; t < offsets.length; t++) {
    const x0 = (t % across) * tw, y0 = Math.floor(t / across) * th;
    for (let y = 0; y < th && y0 + y < height; y++)
      for (let x = 0; x < tw && x0 + x < width; x++) data[(y0 + y) * width + x0 + x] = v.getFloat32(offsets[t] + (y * tw + x) * 4, le);
  }
  const scale = tags[33550], tie = tags[33922];
  if (!scale || !tie) throw new Error('TIFF has no georeference');
  return { width, height, data, west: tie[3] - tie[0] * scale[0], north: tie[4] + tie[1] * scale[1], dx: scale[0], dy: scale[1] };
}

// metres above the vertical datum at (lat, lon), or null outside the raster or where there is no data
export function demSampler(d) {
  const at = (i, j) => {
    const v = d.data[j * d.width + i];
    return v > -500 && v < 9000 ? v : null;
  };
  return (lat, lon) => {
    const fx = (lon - d.west) / d.dx - 0.5, fy = (d.north - lat) / d.dy - 0.5;
    if (fx < -0.5 || fy < -0.5 || fx > d.width - 0.5 || fy > d.height - 0.5) return null;
    const i = Math.max(0, Math.min(d.width - 2, Math.floor(fx))), j = Math.max(0, Math.min(d.height - 2, Math.floor(fy)));
    const tx = Math.max(0, Math.min(1, fx - i)), ty = Math.max(0, Math.min(1, fy - j));
    const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), e = at(i + 1, j + 1);
    if (a === null || b === null || c === null || e === null) return null;
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
  };
}
