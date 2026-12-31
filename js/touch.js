// Touch devices: the on-screen aim and view buttons, and layout measurements for css/touch.css,
// all of which applies only under html.touch. A mouse-driven page never sees any of it.
import { el } from './editor/dom.js';

export const isTouch = () => new URLSearchParams(location.search).get('touch') === '1' || matchMedia('(pointer: coarse)').matches;

export function setupTouch(game) {
  if (!isTouch()) return false;
  const root = document.documentElement;
  root.classList.add('touch');

  // held buttons act like held arrow keys, so aiming speeds up the same way
  const hold = (id, text, key, label) => {
    const b = el('button', { id, text, 'aria-label': label });
    const stop = () => game.keys.delete(key);
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { b.setPointerCapture(e.pointerId); } catch {}
      game.sfx.init();
      game.keys.add(key);
    });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, stop);
    return b;
  };
  const view = el('button', { id: 't-view', text: 'Overhead', onclick: () => (game.aerial = !game.aerial) });
  document.body.append(el('div', { id: 'touch-controls', className: 'hud' }, hold('t-left', '◀', 'ArrowLeft', 'Aim left'), hold('t-right', '▶', 'ArrowRight', 'Aim right'), view));

  const sound = el('button', { id: 'm-sound', text: 'Sound: on', onclick: () => { game.sfx.on = !game.sfx.on; sound.textContent = `Sound: ${game.sfx.on ? 'on' : 'off'}`; } });
  document.getElementById('m-showcase').after(sound);
  document.querySelector('#banner .skip').textContent = 'Tap to skip the flyover';

  // The bottom panels stack, and their heights change with the club and the screen. The camera also
  // needs to know where they start, so the ball is not framed behind them.
  const measure = () => {
    const meter = document.getElementById('meter-wrap'), shot = document.getElementById('shot-info');
    root.style.setProperty('--meter-h', meter.offsetHeight + 'px');
    root.style.setProperty('--shot-h', shot.offsetHeight + 'px');
    requestAnimationFrame(() => {
      // whichever panels sit across the middle of the screen
      const tops = [meter, shot].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.left < innerWidth / 2 && r.right > innerWidth / 2).map((r) => r.top);
      game.clearTop = tops.length ? Math.min(...tops) / innerHeight : 1;
    });
  };
  if (window.ResizeObserver) {
    const watch = new ResizeObserver(measure);
    for (const id of ['meter-wrap', 'shot-info']) watch.observe(document.getElementById(id), { box: 'border-box' });
  }
  window.addEventListener('resize', measure);
  // iOS ignores user-scalable=no; stop a pinch from zooming the page rather than the course
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  return true;
}
