import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createUsageHistory, summarizeUsage } from '../agy-capsule/sidecars/agy_capsule/usage_history.mjs';
import { createUsageLifecycle, hasUsageConsumers, hasSidebarUsageConsumer, hasLaunchUsageConsumer, hasDeckUsageConsumers } from '../agy-capsule/sidecars/agy_capsule/usage_lifecycle.mjs';

const date = Date.UTC(2026, 11, 4, 12);
const row = (id, uncached, overrides = {}) => ({
  id, at: date, model: 'Synthetic', uncached, cacheRead: 0, cacheWrite: 0, output: 0, ...overrides,
});
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'agy-usage-index-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dirs = ['z', 'a', 'm'].map(name => join(root, name));
  dirs.forEach(dir => mkdirSync(dir));
  const data = new Map(), reads = [];
  const put = (dir, name, rows) => {
    const path = join(dirs[dir], name + '.db');
    if (data.has(path)) appendFileSync(path, 'x');
    else writeFileSync(path, 'fixture');
    data.set(path, rows);
    return path;
  };
  const remove = path => { rmSync(path); data.delete(path); };
  const readRequests = path => { reads.push(path); return data.get(path); };
  const expected = () => ({
    ...summarizeUsage([...data].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .flatMap(([path, rows]) => rows.map(r => ({ ...r, source: r.source || path })))), unread: 0,
  });
  return { dirs, data, put, remove, reads, readRequests, expected };
}

test('incremental exact-ID index handles hash collisions, Unicode, source/row ties, and winner fallback', async t => {
  const f = fixture(t);
  // FNV-1a 30-bit collision, distinct exact IDs. Keep both, including duplicates of each.
  const a = 'r1:collision-38397', b = 'r1:collision-192821';
  const z = f.put(0, 'first', [
    row(a, 8), row(a, 30), row(b, 20), row('r1:雪\ud800', 7), row('r1:雪\ud801', 9),
    row('tie', 10, { source: 'same' }), row('', 12, { at: null }),
  ]);
  const x = f.put(1, 'first', [
    row(a, 25), row(b, 40), row('r1:雪\ud800', 15), row('tie', 3, { output: 7, source: 'same' }),
    row('tie', 6, { output: 4, source: 'same' }), row('', 12, { at: null }),
    row('big', 2 ** 40), row('r2:collision-38397', 18),
  ]);
  const y = f.put(2, 'first', [
    row(a, 50), row(b, 10), row(a, 49), row('tie', 8, { output: 2, source: 'same' }),
  ]);
  const h = createUsageHistory({ directories: f.dirs, readRequests: f.readRequests });
  const first = await h.read(), old = structuredClone(first);
  assert.deepEqual(first, f.expected());
  f.reads.length = 0;
  assert.deepEqual(await h.read(), first); assert.equal(f.reads.length, 0);
  f.remove(y);
  assert.deepEqual(await h.read(), f.expected()); assert.equal(f.reads.length, 0);
  f.put(1, 'first', [row(a, 60), row(b, 1), row('tie', 10, { source: 'same', at: null })]);
  assert.deepEqual(await h.read(), f.expected()); assert.deepEqual(f.reads, [x]);
  f.remove(z); assert.deepEqual(await h.read(), f.expected());
  f.remove(x); assert.deepEqual(await h.read(), f.expected());
  assert.deepEqual(first, old, 'previous API snapshots are not modified by incremental changes');
  f.put(2, 'reused', [row(a, 100), row(b, 200)]); // recycled slot cannot inherit stale handles
  assert.deepEqual(await h.read(), f.expected());
});

test('incremental index agrees with reference across seeded replacements, deletions and reinsertions', async t => {
  const f = fixture(t);
  const h = createUsageHistory({ directories: f.dirs, readRequests: f.readRequests });
  let seed = 20261205;
  const rnd = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n);
  const ids = ['', 'r1:a', 'r1:b', 'm1:a', 'r2:a', 'r1:collision-38397', 'r1:collision-192821', 'r1:雪'];
  for (let step = 0; step < 100; step++) {
    const dir = rnd(3), name = String(rnd(5)), path = join(f.dirs[dir], name + '.db');
    if (f.data.has(path) && rnd(4) === 0) f.remove(path);
    else f.put(dir, name, Array.from({ length: rnd(15) }, () => row(ids[rnd(ids.length)], rnd(100), {
      at: rnd(4) === 0 ? null : date - rnd(5) * 86400_000,
      model: ['', 'A', 'B'][rnd(3)], cacheRead: rnd(20), cacheWrite: rnd(20), output: rnd(20),
      source: rnd(4) === 0 ? 'override' : undefined,
    })));
    f.reads.length = 0;
    assert.deepEqual(await h.read(), f.expected(), 'step ' + step);
    assert.ok(f.reads.length <= 1, 'only the changed database can be read');
  }
});

test('clear cancels a paused scan, forces a fresh read, and cannot overwrite the new cache', async t => {
  const f = fixture(t);
  const path = f.put(0, 'a', [row('r1:a', 1)]);
  f.put(1, 'b', [row('r1:b', 2)]);
  let resume, paused = false;
  const h = createUsageHistory({ directories: f.dirs, readRequests: f.readRequests, pause() {
    if (paused) return Promise.resolve();
    paused = true;
    return new Promise(resolve => { resume = resolve; });
  } });
  const initial = h.read(); assert.equal(h.read(), initial);
  h.clear();
  f.put(0, 'a', [row('r1:a', 99)]);
  const current = h.read();
  assert.notEqual(current, initial);
  assert.deepEqual(await current, f.expected());
  resume();
  assert.deepEqual(await initial, { ...summarizeUsage([]), unread: 0 });
  f.reads.length = 0;
  assert.deepEqual(await h.read(), f.expected()); assert.equal(f.reads.length, 0);
  h.clear();
  assert.deepEqual(await h.read(), f.expected());
  assert.ok(f.reads.includes(path));
});

test('all and only historical usage consumers keep the shared cache alive', () => {
  const off = { launchPanel: false, launchShowUsage: true, launchShowHeatmap: true, launchShowModels: true };
  assert.equal(hasUsageConsumers(off), false);
  assert.equal(hasUsageConsumers({ ...off, showConversationUsage: true }), false);
  for (const key of ['showUsageCapsule', 'showUsageActivity', 'showModelUsage']) {
    assert.equal(hasUsageConsumers({ ...off, [key]: true }), true);
  }
  const launchOff = { launchPanel: true, launchShowUsage: false, launchShowHeatmap: false, launchShowModels: false };
  assert.equal(hasUsageConsumers(launchOff), false);
  for (const key of ['launchShowUsage', 'launchShowHeatmap', 'launchShowModels']) {
    assert.equal(hasUsageConsumers({ ...launchOff, [key]: true }), true);
  }
});

test('consumer predicates preserve sidebar demand loading and deck startup prewarm', () => {
  const off = { launchPanel: false, launchShowUsage: true, launchShowHeatmap: true, launchShowModels: true };
  const launchOff = { launchPanel: true, launchShowUsage: false, launchShowHeatmap: false, launchShowModels: false };
  const cases = [
    [off, false, false, false],
    [launchOff, false, false, false],
    [{ ...off, showUsageActivity: true }, true, false, false],
    [{ ...off, showModelUsage: true }, true, false, false],
    [{ ...launchOff, showUsageCapsule: true }, false, false, true],
    [{ launchPanel: true }, false, true, true], // unspecified launch toggles default on
    ...['launchShowUsage', 'launchShowHeatmap', 'launchShowModels'].map(key =>
      [{ ...launchOff, [key]: true }, false, true, true]),
    [{ ...launchOff, showModelUsage: true, launchShowModels: true }, true, true, true],
  ];
  for (const [prefs, sidebar, launch, deck] of cases) {
    assert.equal(hasSidebarUsageConsumer(prefs), sidebar);
    assert.equal(hasLaunchUsageConsumer(prefs), launch);
    assert.equal(hasDeckUsageConsumers(prefs), deck);
    assert.equal(hasUsageConsumers(prefs), sidebar || deck);
  }
});

test('disabling the final consumer clears launch snapshot and invalidates pending refresh', async () => {
  let cleared = 0, first = 0, now = 100_000;
  const pending = [];
  const lifecycle = createUsageLifecycle({
    history: { clear() { cleared++; }, read() { return new Promise(resolve => pending.push(resolve)); } },
    now: () => now, onFirstScan: () => first++,
  });
  lifecycle.sync({ showUsageCapsule: true, showModelUsage: true });
  lifecycle.refresh(); lifecycle.refresh(); assert.equal(pending.length, 1);
  lifecycle.sync({ showModelUsage: true }); assert.equal(cleared, 0);
  lifecycle.sync({}); assert.equal(cleared, 1);
  assert.deepEqual(lifecycle.launch, { at: 0, data: null, sig: '', scanning: false });
  lifecycle.refresh(); assert.equal(pending.length, 1);
  lifecycle.sync({ showUsageCapsule: true }); lifecycle.refresh(); assert.equal(pending.length, 2);
  pending[0]({ stale: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lifecycle.launch.data, null); assert.equal(lifecycle.launch.scanning, true); assert.equal(first, 0);
  pending[1]({ fresh: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(lifecycle.launch.data, { fresh: true }); assert.equal(first, 1);
  lifecycle.refresh(); assert.equal(pending.length, 2);
  now += 30_000; lifecycle.refresh(); assert.equal(pending.length, 3);
  pending[2]({ updated: true }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(first, 1);
  lifecycle.sync({}); lifecycle.sync({});
  assert.equal(cleared, 2);
  assert.deepEqual(lifecycle.launch, { at: 0, data: null, sig: '', scanning: false });
});
