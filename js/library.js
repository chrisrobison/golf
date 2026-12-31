// The courses kept in this browser: IndexedDB, with localStorage (or memory) standing in when it is
// not there. The store underneath is a plain key/value one, so all of this also runs under Node.
//
//   "course:<id>" → { id, name, holes, par, updated, text, broken? }   text is the course JSON
//   "current"     → id the game opens with
//   "draft"       → the editor's unsaved work

export const LEGACY_COURSE = 'fairway.course.v1';
export const LEGACY_DRAFT = 'fairway.editor.v1';
const PREFIX = 'fairway.db.'; // keys of the localStorage stand-in
const DB = 'fairway', STORE = 'kv';

export function memoryStore() {
  const m = new Map();
  return {
    get: async (k) => (m.has(k) ? structuredClone(m.get(k)) : undefined),
    set: async (k, v) => void m.set(k, structuredClone(v)),
    del: async (k) => void m.delete(k),
    keys: async () => [...m.keys()],
  };
}

export function localStore(storage) {
  return {
    get: async (k) => { const v = storage.getItem(PREFIX + k); return v === null ? undefined : JSON.parse(v); },
    set: async (k, v) => storage.setItem(PREFIX + k, JSON.stringify(v)),
    del: async (k) => storage.removeItem(PREFIX + k),
    keys: async () => Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length)),
  };
}

function idbStore(db) {
  // resolve on completion of the transaction, not the request: a full disk aborts afterwards
  const run = (mode, op) => new Promise((ok, no) => {
    const tx = db.transaction(STORE, mode);
    const req = op(tx.objectStore(STORE));
    tx.oncomplete = () => ok(req.result);
    tx.onabort = tx.onerror = () => no(tx.error ?? req.error ?? new Error('storage error'));
  });
  return {
    get: (k) => run('readonly', (s) => s.get(k)),
    set: (k, v) => run('readwrite', (s) => s.put(v, k)).then(() => {}),
    del: (k) => run('readwrite', (s) => s.delete(k)).then(() => {}),
    keys: () => run('readonly', (s) => s.getAllKeys()),
  };
}

function openDb(factory, ms) {
  return new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error('the database did not open')), ms);
    const req = factory.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => { clearTimeout(timer); req.result.onversionchange = () => req.result.close(); ok(req.result); };
    req.onerror = () => { clearTimeout(timer); no(req.error ?? new Error('the database could not be opened')); };
  });
}

export const storageProblem = (e) => (/quota/i.test(`${e?.name} ${e?.message}`) ? 'this browser is out of storage space' : e?.message || String(e));

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// what the list shows; course text is only ever displayed as text
function describe(text, name) {
  let raw = null;
  try { raw = JSON.parse(text); } catch {}
  const holes = Array.isArray(raw?.holes) ? raw.holes : [];
  const own = typeof raw?.name === 'string' || typeof raw?.name === 'number' ? String(raw.name) : '';
  return {
    name: name ?? (own || 'Untitled course'),
    holes: holes.length,
    par: holes.reduce((a, h) => a + (+h?.par || 4), 0),
    broken: !holes.length,
  };
}

export class Library {
  constructor(store, kind = 'memory', problem = '') {
    this.store = store;
    this.kind = kind; // 'idb' | 'local' | 'memory'
    this.problem = problem; // why it is not IndexedDB
  }

  static async open({ indexedDB = globalThis.indexedDB, localStorage = null, timeout = 4000 } = {}) {
    let problem = 'this browser has no IndexedDB';
    if (localStorage === null) try { localStorage = globalThis.localStorage; } catch {}
    if (indexedDB) {
      try {
        const lib = new Library(idbStore(await openDb(indexedDB, timeout)), 'idb');
        if (localStorage) await lib.adopt(localStore(localStorage));
        return lib;
      } catch (e) {
        problem = storageProblem(e);
      }
    }
    if (localStorage) return new Library(localStore(localStorage), 'local', problem);
    return new Library(memoryStore(), 'memory', problem);
  }

  // courses saved to the stand-in while IndexedDB was unavailable come across
  async adopt(other) {
    for (const k of await other.keys()) {
      try {
        const v = await other.get(k);
        if (k !== 'current' || (await this.store.get(k)) === undefined) await this.store.set(k, v);
        await other.del(k);
      } catch (e) {
        console.warn('A course stayed in localStorage:', e.message);
      }
    }
  }

  async list() {
    const out = [];
    for (const k of await this.store.keys()) if (k.startsWith('course:')) out.push(await this.store.get(k));
    return out.filter(Boolean).sort((a, b) => b.updated - a.updated || a.name.localeCompare(b.name));
  }

  get(id) { return id ? this.store.get('course:' + id) : Promise.resolve(undefined); }

  async put(id, text, name) {
    const rec = { id: id || newId(), ...describe(text, name), updated: Date.now(), text };
    await this.store.set('course:' + rec.id, rec);
    return rec;
  }

  // save under an existing id (overwriting it) or as a new entry
  save(raw, id = null) { return this.put(id, JSON.stringify(raw)); }

  // the same course loaded twice should not be listed twice
  async addUnique(raw) {
    const text = JSON.stringify(raw);
    return (await this.list()).find((r) => r.text === text) ?? this.put(null, text);
  }

  async rename(id, name) {
    const rec = await this.get(id);
    if (!rec) return null;
    let text = rec.text;
    try { text = JSON.stringify({ ...JSON.parse(text), name }); } catch {}
    return this.put(id, text, name);
  }

  async remove(id) {
    await this.store.del('course:' + id);
    if ((await this.current()) === id) await this.setCurrent(null);
  }

  current() { return this.store.get('current'); }
  setCurrent(id) { return id ? this.store.set('current', id) : this.store.del('current'); }

  // ---------------------------------------------------------------- the editor's draft
  draftSave(draft) { return this.store.set('draft', draft); }

  // storage: a copy written synchronously while the page was closing may be the newer one
  async draftLoad(storage) {
    let local = null, unreadable = false;
    const text = storage?.getItem(LEGACY_DRAFT);
    if (text) {
      try { local = JSON.parse(text); } catch { unreadable = true; }
      if (unreadable) {
        await this.store.set('draft.unreadable', text);
        storage.removeItem(LEGACY_DRAFT);
      }
    }
    const kept = await this.store.get('draft');
    if (local && !(kept && (kept.ts ?? 0) >= (local.ts ?? 0))) {
      await this.draftSave(local);
      if (JSON.stringify(await this.store.get('draft')) !== JSON.stringify(local)) return { draft: local };
      storage.removeItem(LEGACY_DRAFT);
      return { draft: local };
    }
    if (local) storage.removeItem(LEGACY_DRAFT);
    return { draft: kept ?? null, unreadable };
  }

  // ---------------------------------------------------------------- the single slot of earlier versions
  // Each old value is removed only after its copy has been read back. Returns what could not be moved.
  async migrate(storage) {
    if (!storage) return [];
    const failed = [];
    const slots = [[LEGACY_COURSE, null], [LEGACY_COURSE + '.previous', ' (backup)'], [LEGACY_COURSE + '.unreadable', ' (unreadable)']];
    for (const [key, suffix] of slots) {
      try {
        const text = storage.getItem(key);
        if (!text) continue;
        let rec = (await this.list()).find((r) => r.text === text);
        if (!rec) {
          const about = describe(text);
          rec = await this.put(null, text, about.name + (suffix && !(about.broken && suffix === ' (backup)') ? suffix : ''));
        }
        if ((await this.get(rec.id))?.text !== text) throw new Error('the copy did not match');
        if (!suffix) await this.setCurrent(rec.id);
        storage.removeItem(key);
      } catch (e) {
        failed.push(`${key}: ${storageProblem(e)}`);
      }
    }
    return failed;
  }
}
