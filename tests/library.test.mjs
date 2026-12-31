import test from 'node:test';
import assert from 'node:assert/strict';
import { Library, memoryStore, localStore, LEGACY_COURSE, LEGACY_DRAFT, storageProblem } from '../js/library.js';

const storage = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i], get length() { return m.size; }, m };
};
const course = (name, holes = 1) => ({ name, holes: Array.from({ length: holes }, () => ({ par: 3 })) });
const lib = () => new Library(memoryStore());

test('save, overwrite, rename, delete and current', async () => {
  const l = lib();
  const a = await l.save(course('A', 2));
  const b = await l.save(course('B'));
  assert.deepEqual([a.holes, a.par, a.broken], [2, 6, false]);
  await l.save(course('A2', 3), a.id);
  assert.equal((await l.list()).length, 2);
  assert.equal((await l.get(a.id)).holes, 3);
  await l.rename(b.id, 'Renamed');
  assert.equal(JSON.parse((await l.get(b.id)).text).name, 'Renamed');
  await l.setCurrent(b.id);
  await l.remove(b.id);
  assert.equal(await l.current(), undefined);
  assert.equal((await l.addUnique(course('A2', 3))).id, a.id);
});

test('the old saved course, backups and draft move over and are removed only after that', async () => {
  const main = JSON.stringify(course('Mine', 9)), old = JSON.stringify(course('Older'));
  const s = storage({ [LEGACY_COURSE]: main, [LEGACY_COURSE + '.previous']: old, [LEGACY_COURSE + '.unreadable']: '{oops', [LEGACY_DRAFT]: JSON.stringify({ v: 1, dirty: true, hole: 0, course: course('Draft') }) });
  const l = lib();
  assert.deepEqual(await l.migrate(s), []);
  const list = await l.list();
  assert.deepEqual(list.map((r) => r.name).sort(), ['Mine', 'Older (backup)', 'Untitled course (unreadable)']);
  const current = await l.get(await l.current());
  assert.equal(current.text, main);
  assert.equal(list.find((r) => r.broken).text, '{oops');
  const { draft } = await l.draftLoad(s);
  assert.equal(draft.course.name, 'Draft');
  assert.equal(s.length, 0);
  assert.deepEqual(await l.migrate(s), []);
  assert.equal((await l.list()).length, 3);
});

test('a full store leaves the originals where they were', async () => {
  const main = JSON.stringify(course('Mine'));
  const s = storage({ [LEGACY_COURSE]: main });
  const store = memoryStore();
  store.set = async () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); };
  const failed = await new Library(store).migrate(s);
  assert.equal(failed.length, 1);
  assert.match(failed[0], /out of storage/);
  assert.equal(s.getItem(LEGACY_COURSE), main);
  assert.match(storageProblem({ name: 'QuotaExceededError' }), /out of storage/);
});

test('the newer of the two drafts wins', async () => {
  const l = lib();
  await l.draftSave({ ts: 5, course: course('db') });
  assert.equal((await l.draftLoad(storage({ [LEGACY_DRAFT]: JSON.stringify({ ts: 9, course: course('closing') }) }))).draft.course.name, 'closing');
  assert.equal((await l.draftLoad(storage({ [LEGACY_DRAFT]: JSON.stringify({ ts: 1, course: course('stale') }) }))).draft.course.name, 'closing');
  const s = storage({ [LEGACY_DRAFT]: 'not json' });
  assert.equal((await l.draftLoad(s)).unreadable, true);
  assert.equal(await l.store.get('draft.unreadable'), 'not json');
});

test('without IndexedDB it falls back, says why, and hands the courses back later', async () => {
  const s = storage();
  const broken = { open() { throw new Error('blocked by the browser'); } };
  const l = await Library.open({ indexedDB: broken, localStorage: s });
  assert.equal(l.kind, 'local');
  assert.match(l.problem, /blocked/);
  const rec = await l.save(course('Kept'));
  assert.equal((await new Library(localStore(s)).get(rec.id)).name, 'Kept');
  const later = lib();
  await later.adopt(localStore(s));
  assert.equal((await later.get(rec.id)).name, 'Kept');
  assert.equal(s.length, 0);
  assert.equal((await Library.open({ indexedDB: null, localStorage: false })).kind, 'memory');
});
