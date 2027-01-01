// The course picker: a US map with a pin wherever there are courses, and picture cards for the chosen pin.
// Courses with no place on the earth (the made-up ones) are listed underneath.
import { COURSES } from './courses.js';
import { MAP_WIDTH, MAP_HEIGHT, STATES, project } from './usmap.js';
import { el } from './editor/dom.js';

const NEAR = 22; // map units: courses closer than this share a pin
const APART = 52; // and pins closer than this are pushed apart, so both can be clicked

export function groupCourses(courses) {
  const groups = [];
  for (const c of courses) {
    if (!c.at) continue;
    const [x, y] = project(...c.at);
    let g = groups.find((g) => Math.hypot(g.x - x, g.y - y) < NEAR);
    if (!g) groups.push((g = { x, y, courses: [] }));
    g.courses.push(c);
  }
  for (let i = 0; i < groups.length; i++)
    for (let j = i + 1; j < groups.length; j++) {
      const a = groups[i], b = groups[j], d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d >= APART) continue;
      const push = (APART - d) / 2 / (d || 1), dx = (b.x - a.x) * push, dy = (b.y - a.y) * push;
      a.x -= dx; a.y -= dy; b.x += dx; b.y += dy;
    }
  return groups;
}

export class CourseMap {
  constructor(root, onPick) {
    this.onPick = onPick;
    this.groups = groupCourses(COURSES);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'), states = document.createElementNS(NS, 'path');
    svg.setAttribute('viewBox', `0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`);
    svg.setAttribute('aria-hidden', 'true');
    states.setAttribute('d', STATES);
    svg.append(states);
    for (const g of this.groups) {
      const n = g.courses.length;
      const label = n > 1 ? `${n} courses: ${g.courses.map((c) => c.name).join(', ')}` : `${g.courses[0].name}, ${g.courses[0].place}`;
      g.pin = el('button', { type: 'button', className: 'pin', text: n > 1 ? String(n) : '⚑', title: label, 'aria-label': label, onclick: () => this.select(g) });
      g.pin.style.left = `${(g.x / MAP_WIDTH) * 100}%`;
      g.pin.style.top = `${(g.y / MAP_HEIGHT) * 100}%`;
    }
    this.picked = el('div', { className: 'cards', id: 'm-picked' });
    const others = el('div', { className: 'others' }, el('span', { className: 'muted', text: 'Made-up courses:' }),
      ...COURSES.filter((c) => !c.at).map((c) => el('button', { type: 'button', text: c.name, title: `${c.place} · ${c.holes} holes · par ${c.par}`, 'data-file': c.file, onclick: () => onPick(c.file) })));
    root.replaceChildren(el('div', { className: 'map' }, svg, ...this.groups.map((g) => g.pin)), this.picked, others);
    this.root = root;
  }

  card(c) {
    return el('button', { type: 'button', 'data-file': c.file, onclick: () => this.onPick(c.file) },
      el('img', { src: c.file.replace(/courses\/(.*)\.json$/, 'courses/thumbs/$1.jpeg'), alt: '', loading: 'lazy', width: 480, height: 270 }),
      el('b', { text: c.name }),
      el('small', { text: `${c.place} · ${c.holes} holes · par ${c.par}` }));
  }

  select(group) {
    for (const g of this.groups) g.pin.setAttribute('aria-pressed', String(g === group));
    this.picked.replaceChildren(...group.courses.map((c) => this.card(c)));
    this.picked.scrollLeft = 0;
    this.mark();
  }

  mark() {
    for (const b of this.root.querySelectorAll('[data-file]')) b.toggleAttribute('aria-current', b.dataset.file === this.shown);
  }

  // shown: the file of the course being played, if it is one of these
  show(shown) {
    this.shown = shown;
    const most = this.groups.reduce((a, g) => (g.courses.length > a.courses.length ? g : a));
    this.select(this.groups.find((g) => g.courses.some((c) => c.file === shown)) ?? most);
  }
}
