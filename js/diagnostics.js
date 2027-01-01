// Developer diagnostics panel (` key, or ?diag=1): frame timings, draw counts and feature switches.
const TOGGLES = ['grass', 'turf', 'bunkers', 'water', 'reflections', 'shore', 'cloudShadows', 'shadows', 'ao', 'post', 'bloom', 'fxaa', 'treeLod', 'models', 'distant', 'light', 'grade', 'dither', 'adaptive'];

export class Diagnostics {
  constructor(game) {
    this.game = game;
    this.el = null;
    this.interval = this.cpu = null;
    this.since = 0;
    if (new URLSearchParams(location.search).get('diag') === '1') this.toggle(true);
  }

  toggle(on = !this.el) {
    if (!on) {
      this.el?.remove();
      this.el = null;
      this.game.renderer.timer.on = false;
      return;
    }
    if (this.el) return;
    this.el = document.createElement('div');
    this.el.id = 'diag';
    this.el.className = 'devpanel';
    this.el.innerHTML = '<h3>Diagnostics</h3><pre></pre><div></div><button>Close</button>';
    this.el.querySelector('button').onclick = () => this.toggle(false);
    const box = this.el.querySelector('div');
    for (const key of TOGGLES) {
      const label = document.createElement('label');
      label.textContent = key;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.key = key;
      input.checked = !!this.game.renderer.settings[key];
      input.onchange = () => {
        this.game.gfxOverrides[key] = input.checked;
        input.blur();
        this.game.rebuildRenderer();
      };
      label.appendChild(input);
      box.appendChild(label);
    }
    document.body.appendChild(this.el);
    this.report();
  }

  // interval: ms between frames; cpu: ms spent updating and submitting this one
  sample(interval, cpu) {
    if (!this.el) return;
    this.game.renderer.timer.on = true;
    this.interval = this.interval === null ? interval : this.interval + (interval - this.interval) * 0.1;
    this.cpu = this.cpu === null ? cpu : this.cpu + (cpu - this.cpu) * 0.1;
    this.since += interval;
    if (this.since > 250) { this.since = 0; this.report(); }
  }

  report() {
    const g = this.game, r = g.renderer, f = (v, d = 1) => (v === null || v === undefined ? '—' : v.toFixed(d));
    this.el.querySelector('pre').textContent = [
      `quality   ${g.qualityChoice}${g.qualityChoice === 'auto' ? ' → ' + g.level : ''}${g.governor ? ` (step ${g.governor.level})` : ''}`,
      `fps       ${this.interval ? f(1000 / this.interval, 0) : '—'}  (${f(this.interval)} ms)`,
      `cpu       ${f(this.cpu)} ms`,
      `gpu       ${r.timer.ext ? f(r.timer.ms) + ' ms' : 'no timer query'}`,
      `draws     ${r.frameStats.draws}`,
      `triangles ${(r.frameStats.triangles / 1e6).toFixed(2)} M`,
      `canvas    ${r.canvas.width}×${r.canvas.height}`,
      `res scale ${f((r.shed.scale ?? 1) * r.baseDpr, 2)} px per CSS px`,
    ].join('\n');
    for (const input of this.el.querySelectorAll('input')) input.checked = !!r.settings[input.dataset.key];
  }
}
