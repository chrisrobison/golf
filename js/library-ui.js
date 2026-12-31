// The "My courses" dialog, shared by the game and the editor. Course names are put in as text.
import { el } from './editor/dom.js';
import { storageProblem } from './library.js';
import { courseText } from './import/build.js';

const fileName = (name) => (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'course') + '.json';

export function download(text, name) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: fileName(name) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export class LibraryDialog {
  constructor(game) {
    this.game = game;
    this.box = el('div', { className: 'box' });
    this.root = el('div', { className: 'modal', id: 'library' }, this.box);
    this.root.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') this.close();
    });
    document.body.append(this.root);
  }

  get library() { return this.game.library; }
  get isOpen() { return this.root.classList.contains('open'); }

  // host: { current() → { raw, id } | null, onLoad(rec), onSaved(rec), onRenamed(rec), onDeleted(id) }
  async open(host) {
    this.host = host;
    this.pending = null;
    const doc = host.current();
    this.name = String(doc?.raw?.name ?? 'Untitled course');
    this.message = '';
    this.bad = false;
    this.game.ui.openModal('library');
    await this.render();
  }

  close() { this.game.ui.closeModal('library'); }

  say(text, bad) {
    this.message = text;
    this.bad = !!bad;
  }

  async act(fn) {
    if (this.busy) return;
    this.busy = true;
    try {
      await fn();
    } catch (e) {
      this.say(`That did not work: ${storageProblem(e)}. Export a file to keep your course.`, true);
    }
    this.busy = false;
    await this.render();
  }

  // asks in the dialog itself before doing something that loses a course
  ask(text, yes, fn) {
    this.pending = { text, yes, fn };
    this.render();
  }

  async save(asNew) {
    const doc = this.host.current();
    if (!doc) return;
    const name = this.name.trim() || 'Untitled course';
    const id = asNew ? null : doc.id;
    const clash = (await this.library.list()).find((r) => r.name === name && r.id !== doc.id);
    const write = async (to) => {
      const rec = await this.library.save({ ...doc.raw, name }, to);
      this.host.onSaved(rec);
      this.say(`Saved “${name}”.`);
    };
    if (clash && (asNew || !id || name !== String(doc.raw.name))) return this.ask(`There is already a course called “${name}”. Replace it?`, 'Replace', () => write(clash.id));
    // a new name typed over an old one is as likely meant as a copy, so ask
    const was = id && (await this.library.get(id))?.name;
    if (was && was !== name) return this.ask(`Write over “${was}” and call it “${name}”? To keep both, cancel and use “Save as new”.`, 'Write over', () => write(id));
    await this.act(() => write(id));
  }

  async render() {
    let list = [];
    try {
      list = await this.library.list();
    } catch (e) {
      this.say(`Your saved courses could not be read: ${storageProblem(e)}.`, true);
    }
    if (!this.isOpen) return;
    const host = this.host, doc = host.current(), lib = this.library;
    const button = (text, fn, props = {}) => el('button', { text, onclick: fn, ...props });
    const nameInput = el('input', { id: 'lib-name', value: this.name, maxLength: 120, 'aria-label': 'Name to save under', oninput: (e) => (this.name = e.target.value) });
    nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && this.save(false));
    const rows = list.map((r) => {
      const current = doc?.id === r.id;
      const date = new Date(r.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      const about = el('div', { className: 'about' },
        el('b', { text: r.name }),
        el('small', { text: r.broken ? `Cannot be read · ${date}` : `${r.holes} hole${r.holes === 1 ? '' : 's'} · par ${r.par} · ${date}${current ? ' · open now' : ''}` }));
      if (this.renaming?.id === r.id) {
        const input = el('input', { id: 'lib-rename', value: this.renaming.name, maxLength: 120, oninput: (e) => (this.renaming.name = e.target.value) });
        const done = () => this.act(async () => {
          const to = this.renaming.name.trim();
          this.renaming = null;
          if (!to || to === r.name) return;
          const rec = await lib.rename(r.id, to);
          if (rec) host.onRenamed(rec);
          if (current) this.name = to;
        });
        input.addEventListener('keydown', (e) => e.key === 'Enter' && done());
        return el('li', {}, input, el('div', { className: 'do' }, button('OK', done, { className: 'primary' }), button('Cancel', () => { this.renaming = null; this.render(); })));
      }
      return el('li', { className: current ? 'on' : '' }, about, el('div', { className: 'do' },
        button('Load', () => { this.close(); host.onLoad(r); }, { className: 'primary load', disabled: r.broken }),
        button('Rename', () => { this.renaming = { id: r.id, name: r.name }; this.render(); }, { className: 'rename', disabled: r.broken }),
        button('Export', () => {
          let text = r.text;
          try { text = courseText(JSON.parse(r.text)); } catch {}
          download(text, r.name);
        }, { className: 'export' }),
        button('Delete', () => this.ask(`Delete “${r.name}”? This cannot be undone.`, 'Delete', async () => {
          await lib.remove(r.id);
          host.onDeleted(r.id);
          this.say(`Deleted “${r.name}”.`);
        }), { className: 'delete' })));
    });
    const warn = lib.kind === 'memory' ? `Courses saved now will be lost when the page closes: ${lib.problem}.`
      : lib.kind === 'local' ? `Using the browser’s smaller backup storage because ${lib.problem}. Export courses you care about.` : '';
    const confirm = this.pending && el('div', { id: 'lib-ask', role: 'alertdialog' },
      el('p', { text: this.pending.text }),
      button('Cancel', () => { this.pending = null; this.render(); }, { id: 'lib-no' }),
      button(this.pending.yes, () => { const { fn } = this.pending; this.pending = null; this.act(fn); }, { id: 'lib-yes', className: 'primary' }));
    this.box.replaceChildren(...[
      el('div', { className: 'head' }, el('h2', { text: 'My courses' }), button('Close', () => this.close(), { id: 'lib-close' })),
      el('div', { className: 'sub', text: 'Kept in this browser only. Clearing site data removes them.' }),
      warn && el('p', { className: 'warn', text: warn }),
      doc && el('div', { className: 'savebar' }, nameInput,
        button('Save', () => this.save(false), { id: 'lib-save', className: 'primary', title: doc.id ? 'Write over this course' : 'Add to the list' }),
        doc.id && button('Save as new', () => this.save(true), { id: 'lib-saveas', title: 'Keep the old one too' })),
      el('p', { id: 'lib-msg', className: this.bad ? 'warn' : 'muted', role: 'status', text: this.message }),
      confirm,
      list.length ? el('ul', {}, ...rows) : el('p', { className: 'muted', text: 'No saved courses yet.' }),
    ].filter(Boolean));
    if (this.renaming) this.box.querySelector('#lib-rename')?.focus();
    if (confirm) confirm.scrollIntoView({ block: 'nearest' });
  }
}
