// Graphics feature switches. Every visual feature can be turned off for comparison:
//   ?gfx=legacy           all new features off (the original look)
//   ?gfx.turf=0           one feature off
//   ?gfx.exposure=1.15    camera exposure multiplier
//   ?sky=golden-hour      force an environment preset
export const DEFAULTS = Object.freeze({
  turf: true,      // layered turf materials and surface differentiation
  mow: true,       // mowing patterns (needs turf)
  normals: true,   // fine surface normal / roughness detail (needs turf)
  light: true,     // warm sun, sky ambient, new sky and distance haze
  shadows: true,   // wider, smoother shadow filtering
  grade: true,     // filmic tone curve, sRGB output and colour grade
  dither: true,    // output dithering (needs grade)
  grass: true,     // instanced grass blades and low plants
  bunkers: true,   // bunker lips, soil, shading and raked sand (needs turf)
  trees: true,     // new tree meshes (off: the original oak, pine and poplar)
  models: true,    // generated oak, pine and cypress models with textured leaves (off: procedural)
  treeLod: true,   // distance levels of detail for trees
  water: true,     // wind waves, depth colour and foam
  reflections: true, // planar water reflections (off: a cheap sky-and-treeline stand-in)
  cloudShadows: true, // drifting cloud shadows
  shore: true,     // small stones at water edges
  ao: true,        // ground occlusion under tree canopies
  distant: true,   // horizon scenery and the sea
  reflectScale: 0.5, // reflection resolution relative to the canvas
  grassDensity: 1, // instance density multiplier
  exposure: 1,
  // set by the quality presets (gfx/quality.js)
  shadowSize: 4096, // shadow map side, clamped to what the device offers
  treeDetail: 1,   // multiplier on the tree level-of-detail distances
  post: true,      // post-processing pass (needed by ssao, bloom and fxaa)
  ssao: 1,         // screen-space ambient occlusion: 0 off, 1 light, 2 enhanced
  bloom: true,     // faint glow around the brightest pixels
  fxaa: true,      // edge antialiasing (used when msaa is 0)
  msaa: 0,         // samples for the post-processing scene buffer
  maxDpr: 2,       // cap on device pixels per CSS pixel
  adaptive: false, // lower resolution and effects when frames stay slow
  targetMs: 16.7,  // frame time adaptive quality aims for
});

export function parseSettings(search = '') {
  const q = new URLSearchParams(search);
  const s = { ...DEFAULTS };
  const legacy = q.get('gfx') === 'legacy';
  for (const k in DEFAULTS) {
    if (typeof DEFAULTS[k] === 'boolean' && legacy) s[k] = false;
    const v = q.get('gfx.' + k);
    if (v === null) continue;
    if (typeof DEFAULTS[k] === 'boolean') s[k] = !/^(0|false|off)$/i.test(v);
    else if (isFinite(parseFloat(v))) s[k] = parseFloat(v);
  }
  if (q.get('sky')) s.sky = q.get('sky');
  return s;
}

const FLAGS = { turf: 'TURF', mow: 'MOW', normals: 'NORMALS', light: 'LIGHT', shadows: 'SOFT_SHADOWS', grade: 'GRADE', dither: 'DITHER', bunkers: 'BUNKERS', water: 'WATER', cloudShadows: 'CLOUD_SHADOWS', ao: 'AO' };

// insert #defines after the #version line, which must stay first
export function withDefines(source, settings) {
  const defs = Object.keys(FLAGS).filter((k) => settings[k]).map((k) => `#define ${FLAGS[k]}\n`).join('');
  return source.replace(/^(#version[^\n]*\n)/, '$1' + defs);
}
