// The editor's Ground, Green and Weather tabs. They only build controls; every change goes through
// editor.edit, so it can be undone. Course text is put into the page as text.
import { SKY_PRESETS, PRESET_NAMES } from '../gfx/atmosphere.js';
import * as M from './model.js';
import * as G from './ground.js';
import { el } from './dom.js';

export const TABS = [['design', 'Design'], ['ground', 'Ground'], ['green', 'Green'], ['weather', 'Weather']];

export const field = (label, input) => el('label', {}, el('span', { text: label }), input);
const number = (id, value, apply, props = {}) =>
  el('input', { id, type: 'number', step: 'any', value: value ?? '', ...props, onchange: (e) => apply(e.target.value === '' || !isFinite(+e.target.value) ? undefined : +e.target.value) });
const set = (o, k, v) => (v === undefined || v === '' ? delete o[k] : (o[k] = v));
const note = (text, cls = 'muted') => el('p', { className: cls, text });
const toolGrid = (ed, list) => el('div', { className: 'ed-tools' }, ...list.map(([id, label]) =>
  el('button', { text: label, 'data-tool': id, className: ed.tool === id ? 'on' : '', onclick: () => ed.setTool(id) })));

export function groundPanel(ed) {
  const course = ed.course, h = ed.h, grid = G.gridOf(course, h);
  const terrain = (key, label, id, hint) => field(label, number(id, h.terrain?.[key], (v) => ed.edit((x) => {
    x.terrain = { ...x.terrain };
    set(x.terrain, key, v === undefined ? v : Math.max(0, v));
    if (!Object.keys(x.terrain).length) delete x.terrain;
  }), { min: 0, placeholder: String(course.terrain?.[key] ?? hint) }));
  return [
    grid ? toolGrid(ed, [['select', 'Select / move'], ...G.BRUSHES.map((b) => [b, b[0].toUpperCase() + b.slice(1)])]) : null,
    toolGrid(ed, [...(grid ? [] : [['select', 'Select / move']]), ['hill', 'Add hill'], ['hollow', 'Add hollow'], ...(grid ? [] : [['height', 'Add height point']])]),
    field('Size', number('ed-radius', ed.brush.radius, (v) => { ed.brush.radius = Math.max(2, v ?? 15); ed.draw(); }, { min: 2 })),
    field('Amount', number('ed-strength', ed.brush.strength, (v) => { ed.brush.strength = Math.max(0.1, v ?? 1.5); }, { min: 0.1 })),
    ed.selectionPanel(),
    terrain('undulation', 'Roughness', 'ed-undulation', grid ? 0 : 1),
    terrain('surround', 'Rim rise', 'ed-surround', grid ? 0 : 12),
    note(grid
      ? 'This hole has measured ground. Brushes change it: drag over the map. Flatten takes the height where the stroke starts.'
      : 'This hole’s ground comes from hills and height points. Brushes need measured ground (imported courses).'),
    !M.items(h, 'water').length ? null : note('Water stays level; its depth and level are set on the pond in the Design tab.'),
    h.green.slope || h.green.elevation !== undefined ? note('This green has its own height and slope, so ground changes stop at its edge. See the Green tab.') : null,
  ];
}

export function greenPanel(ed) {
  const course = ed.course, h = ed.h, g = h.green, grid = G.gridOf(course, h);
  const slope = (key, v) => ed.edit((x) => {
    const s = { toward: 180, percent: 0, ...x.green.slope };
    if (v !== undefined) s[key] = key === 'percent' ? Math.max(0, v) : ((v % 360) + 360) % 360;
    x.green.slope = s;
  });
  const prop = (key, label, id, placeholder, min) => field(label, number(id, g[key], (v) => ed.edit((x) => set(x.green, key, v === undefined || min === undefined ? v : Math.max(min, v))), { placeholder }));
  const measured = grid ? el('input', { id: 'ed-measured', type: 'checkbox', checked: !g.slope && g.elevation === undefined, onchange: (e) => ed.edit((x) => {
    if (e.target.checked) { delete x.green.slope; delete x.green.elevation; }
    else x.green.slope = { toward: 180, percent: 1.5 };
  }) }) : null;
  const r = ed.preview?.index === ed.hole ? ed.preview.green : null;
  const report = [];
  if (r) {
    report.push(el('div', { id: 'ed-slopes', className: 'muted', text: `Overall tilt ${r.overall.toFixed(1)}% · steepest ${r.max.toFixed(1)}% · at the flag ${r.atPin.toFixed(1)}%` }));
    if (r.over > 0.02) report.push(note(`Too steep: on ${Math.max(1, Math.round(r.over * 100))}% of this green (red arrows, over ${r.limit.toFixed(1)}%) a ball rolling downhill will not stop.`, 'warn'));
    else report.push(note(`A ball can stop on this green (the limit at this speed is ${r.limit.toFixed(1)}%). Real flags are cut where it is under about 3%.`));
    if (r.atPin > 3.5) report.push(note(`The flag is on a ${r.atPin.toFixed(1)}% slope: putting will be very hard.`, 'warn'));
  }
  return [
    measured ? el('label', { className: 'check' }, measured, el('span', { text: 'Follow the measured ground' })) : null,
    field('Slope %', number('ed-slope', g.slope?.percent, (v) => slope('percent', v ?? 0), { min: 0, placeholder: grid ? 'measured' : '0' })),
    field('Downhill °', number('ed-toward', g.slope?.toward, (v) => slope('toward', v), { placeholder: '180 = back to front' })),
    prop('elevation', 'Height', 'ed-elev', grid ? 'measured' : 'from ground'),
    prop('speed', 'Speed (ft)', 'ed-speed', String(h.greenSpeed ?? course.greenSpeed ?? 10.5), 5),
    toolGrid(ed, [['select', 'Select / move'], ['bump', 'Add bump'], ['dip', 'Add dip']]),
    ed.selectionPanel(),
    ...report,
    note('Arrows point downhill. 0° is toward the top of the map, 90° right. Reshape the green in the Design tab.'),
  ];
}

export function weatherPanel(ed) {
  const course = ed.course, h = ed.h, forHole = ed.scope === 'hole';
  const target = forHole ? h : course;
  const change = (fn) => ed.edit((x, c) => fn(forHole ? x : c));
  const scope = el('select', { id: 'ed-scope', onchange: (e) => { ed.scope = e.target.value; ed.refresh(); } });
  scope.add(new Option('Whole course', 'course'));
  scope.add(new Option('This hole only', 'hole'));
  scope.value = ed.scope;

  const w = target.wind;
  const mode = !w ? '' : Array.isArray(w.speed) ? 'range' : 'fixed';
  const speed = Array.isArray(w?.speed) ? w.speed : [w?.speed ?? 0, w?.speed ?? 10];
  const windMode = el('select', { id: 'ed-wind', onchange: (e) => change((o) => {
    const v = e.target.value;
    if (!v) delete o.wind;
    else o.wind = { from: o.wind?.from ?? 'random', speed: v === 'range' ? [speed[0], Math.max(speed[1], speed[0])] : speed[0] || 8 };
  }) });
  for (const [v, t] of [['', forHole ? 'Same as course' : 'Default (0–10 mph)'], ['fixed', 'Fixed speed'], ['range', 'Varies']]) windMode.add(new Option(t, v));
  windMode.value = mode;
  const from = el('select', { id: 'ed-from', onchange: (e) => change((o) => (o.wind.from = e.target.value === 'random' ? 'random' : +e.target.value)) });
  const points = [['random', 'Random'], ...['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].map((n, i) => [String(i * 45), `${n} (${i * 45}°)`])];
  const current = String(w?.from ?? 'random');
  if (!points.some(([v]) => v === current)) points.push([current, `${current}°`]);
  for (const [v, t] of points) from.add(new Option(t, v));
  from.value = current;
  const speedBox = (k, id) => number(id, speed[k], (v) => change((o) => {
    const n = Math.max(0, v ?? 0);
    if (mode === 'fixed') o.wind.speed = n;
    else {
      const next = [...speed];
      next[k] = n;
      o.wind.speed = k ? [Math.min(next[0], n), n] : [n, Math.max(n, next[1])];
    }
  }), { min: 0 });

  const sky = target.sky || {};
  const editSky = (key, v) => change((o) => {
    const next = { ...o.sky };
    set(next, key, v);
    if (Object.keys(next).length) o.sky = next;
    else delete o.sky;
  });
  const preset = el('select', { id: 'ed-preset', onchange: (e) => editSky('preset', e.target.value) });
  preset.add(new Option(forHole ? 'Same as course' : 'Default', ''));
  for (const p of PRESET_NAMES) preset.add(new Option(p.replace(/-/g, ' '), p));
  preset.value = Object.hasOwn(SKY_PRESETS, sky.preset) ? sky.preset : '';
  const now = ed.preview?.index === ed.hole ? ed.preview.sky : null;
  const skyNumber = (key, label, id, min, max) => field(label, number(id, sky[key], (v) => editSky(key, v === undefined ? v : Math.min(max, Math.max(min, v))), { placeholder: now?.[key] !== undefined ? String(+Number(now[key]).toFixed(2)) : 'auto' }));
  const overrides = Object.keys(sky).length;
  // a hole's own setting wins over the course, so say when that would hide a change made here
  const own = forHole ? [] : ['wind', 'sky'].map((key) => [key, course.holes.filter((x) => x[key]).length]).filter(([, n]) => n);
  return [
    field('Applies to', scope),
    ...own.flatMap(([key, n]) => [
      note(`${n} hole${n > 1 ? 's have their' : ' has its'} own ${key} settings, which win over the course’s.`, 'warn'),
      el('button', { id: `ed-unown-${key}`, text: `Use the course ${key} on every hole`, onclick: () => ed.edit((x, c) => c.holes.forEach((h) => delete h[key])) }),
    ]),
    el('b', { text: 'Wind' }),
    field('Wind', windMode),
    mode ? field(mode === 'range' ? 'From mph' : 'Speed mph', speedBox(0, 'ed-speed0')) : null,
    mode === 'range' ? field('To mph', speedBox(1, 'ed-speed1')) : null,
    mode ? field('Blows from', from) : null,
    el('b', { text: 'Sky and light' }),
    field('Preset', preset),
    skyNumber('sunElevation', 'Sun height °', 'ed-sunel', 8, 80),
    skyNumber('sunAzimuth', 'Sun bearing °', 'ed-sunaz', 0, 360),
    skyNumber('clouds', 'Clouds 0–1', 'ed-clouds', 0, 1),
    skyNumber('haze', 'Haze 0–1', 'ed-haze', 0, 1),
    skyNumber('exposure', 'Brightness', 'ed-exposure', 0.25, 3),
    el('button', { id: 'ed-skyreset', text: 'Clear sky settings', disabled: !overrides, onclick: () => change((o) => delete o.sky) }),
    note('Empty boxes use the value shown in grey. A setting made for a single hole wins over the course. Press “Play this hole” to see the sky.'),
  ];
}
