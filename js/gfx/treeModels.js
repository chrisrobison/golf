// Generated tree models (tools/build-trees.mjs, `npm run build`). Until they have loaded, or if they
// cannot be, the procedural meshes in treeMeshes.js are drawn instead.
const DIR = new URL('../../assets/trees/', import.meta.url);

export function parseModels(buffer) {
  const length = new DataView(buffer).getUint32(0, true);
  const { types, meshes } = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
  for (const m of meshes) {
    let at = 4 + length + m.offset;
    for (const [key, size] of [['pos', 3], ['nrm', 3], ['attr', 2], ['uv', 2]]) {
      m[key] = new Float32Array(buffer, at, m.verts * size);
      at += m.verts * size * 4;
    }
    m.idx = new Uint16Array(buffer, at, m.indices);
  }
  for (const m of meshes) types[m.type].meshes = { ...types[m.type].meshes, [`${m.variant}/${m.lod}`]: m };
  return types;
}

async function get(name) {
  const res = await fetch(new URL(name, DIR), { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res;
}

let models = null, loading = null;

export const treeModels = () => models;

export function loadTreeModels() {
  return (loading ??= (async () => {
    const types = parseModels(await (await get('trees.bin')).arrayBuffer());
    await Promise.all(Object.entries(types).map(async ([type, t]) => {
      const blob = await (await get(`${type}-leaves.png`)).blob();
      t.image = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    }));
    models = types;
  })().catch((e) => console.warn(`Tree models unavailable, using procedural trees (${e.message})`)));
}
