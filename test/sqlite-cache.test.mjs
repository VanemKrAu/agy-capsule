import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteSnapshotCache } from '../agy-capsule/sidecars/agy_capsule/sqlite_cache.mjs';

test('unchanged SQLite is reused; WAL-only writes and checkpoints refresh it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-wal-'));
  const path = join(dir, 'test.db');
  const writer = new DatabaseSync(path);
  try {
    writer.exec('PRAGMA journal_mode=WAL; CREATE TABLE stats(value INTEGER); INSERT INTO stats VALUES(1)');
    let reads = 0;
    const cache = createSqliteSnapshotCache(file => {
      reads++;
      const db = new DatabaseSync(file, { readOnly: true });
      try { return db.prepare('SELECT value FROM stats').get().value; }
      finally { db.close(); }
    });
    assert.equal(cache.read(path), 1);
    assert.equal(cache.read(path), 1);
    assert.equal(reads, 1);
    const mainBefore = statSync(path).mtimeMs;
    writer.exec('UPDATE stats SET value=2');
    assert.equal(statSync(path).mtimeMs, mainBefore, 'This update lives in WAL, not the main DB');
    assert.equal(cache.read(path), 2);
    assert.equal(reads, 2);
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    assert.equal(cache.read(path), 2);
    assert.equal(reads, 3);
  } finally { writer.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('unready files do not read; failed refresh retries its own snapshot without leaking another conversation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-unready-'));
  try {
    const a = join(dir, 'a.db'), b = join(dir, 'b.db');
    let fail = false, reads = 0;
    const cache = createSqliteSnapshotCache(file => { reads++; if (fail) throw new Error('busy'); return statSync(file).size; });
    assert.equal(cache.read(a), null);
    writeFileSync(a, ''); assert.equal(cache.read(a), null); assert.equal(reads, 0);
    writeFileSync(a, 'a'); assert.equal(cache.read(a), 1);
    fail = true; writeFileSync(a, 'changed'); assert.equal(cache.read(a), 1);
    writeFileSync(b, 'b'); assert.equal(cache.read(b), null);
    for (let count = 2; count <= 10; count++) {
      assert.equal(cache.read(a), 1, 'busy DB returns its last good snapshot');
      assert.deepEqual(cache.health(a), count < 10 ? null : { code: 'S4' });
    }
    fail = false; assert.equal(cache.read(a), 7);
    assert.equal(cache.health(a), null, 'successful fresh read clears S4');
    rmSync(a); assert.equal(cache.read(a), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('turn metrics can be enabled and disabled on an unchanged database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-metric-mode-'));
  const path = join(dir, 'test.db');
  try {
    writeFileSync(path, 'fixture');
    let reads = 0;
    const cache = createSqliteSnapshotCache((_, includeTurnMetrics) => ({ turnMetrics: includeTurnMetrics ? { requestCount: 2 } : null, read: ++reads }));
    assert.deepEqual(cache.read(path, false), { turnMetrics: null, read: 1 });
    assert.deepEqual(cache.read(path, true), { turnMetrics: { requestCount: 2 }, read: 2 });
    assert.deepEqual(cache.read(path, true), { turnMetrics: { requestCount: 2 }, read: 2 });
    assert.deepEqual(cache.read(path, false), { turnMetrics: null, read: 3 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a write during a read is detected by the next poll rather than frozen under a later stamp', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-race-'));
  const file = join(dir, 'test.db'); writeFileSync(file, 'a');
  try {
    let reads = 0;
    const cache = createSqliteSnapshotCache(path => {
      const result = statSync(path).size;
      if (++reads === 1) writeFileSync(path, 'updated');
      return result;
    });
    assert.equal(cache.read(file), 1);
    assert.equal(cache.read(file), 7);
    assert.equal(reads, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('metadata-only ctime changes on WAL or DB do not invalidate the cache', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ctime-'));
  const path = join(dir, 'test.db');
  const wal = path + '-wal';
  const writer = new DatabaseSync(path);
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  const bumpCtimeOnly = (file, baseline) => {
    const mode = Number(baseline.mode & 0o777n);
    const deadline = Date.now() + 1000;
    try {
      do {
        chmodSync(file, 0o444);
        chmodSync(file, mode);
        if (statSync(file, { bigint: true }).ctimeNs !== baseline.ctimeNs) break;
        Atomics.wait(sleep, 0, 0, 20);
      } while (Date.now() < deadline);
    } finally {
      chmodSync(file, mode);
    }
    const after = statSync(file, { bigint: true });
    assert.equal(after.ino, baseline.ino);
    assert.equal(after.size, baseline.size);
    assert.equal(after.mtimeNs, baseline.mtimeNs);
    assert.notEqual(after.ctimeNs, baseline.ctimeNs, 'Expected a ctime-only metadata update');
  };
  let dbMode = 0o666, walMode = 0o666;
  try {
    writer.exec('PRAGMA journal_mode=WAL; CREATE TABLE stats(value INTEGER); INSERT INTO stats VALUES(1)');
    const dbBefore = statSync(path, { bigint: true });
    const walBefore = statSync(wal, { bigint: true });
    dbMode = Number(dbBefore.mode & 0o777n);
    walMode = Number(walBefore.mode & 0o777n);
    let reads = 0;
    const cache = createSqliteSnapshotCache(file => {
      reads++;
      const db = new DatabaseSync(file, { readOnly: true });
      let value;
      try { value = db.prepare('SELECT value FROM stats').get().value; }
      finally { db.close(); }
      if (reads === 1) bumpCtimeOnly(wal, walBefore);
      return value;
    });
    assert.equal(cache.read(path), 1);
    assert.equal(cache.read(path), 1);
    assert.equal(reads, 1);
    bumpCtimeOnly(path, dbBefore);
    assert.equal(cache.read(path), 1);
    assert.equal(reads, 1);
    writer.exec('UPDATE stats SET value=2');
    assert.equal(cache.read(path), 2);
    assert.equal(reads, 2);
  } finally {
    try { chmodSync(wal, walMode); } catch {}
    try { chmodSync(path, dbMode); } catch {}
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rollback-journal write with identical file size and mtime still invalidates the cache', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-same-tick-db-'));
  const path = join(dir, 'test.db');
  const fixed = new Date('2026-01-01T00:00:00.000Z');
  const writer = new DatabaseSync(path);
  try {
    writer.exec('CREATE TABLE stats(id INTEGER PRIMARY KEY, value INTEGER); INSERT INTO stats VALUES(0, 99)');
    utimesSync(path, fixed, fixed);
    const before = statSync(path, { bigint: true });
    let reads = 0;
    const cache = createSqliteSnapshotCache(file => {
      reads++;
      const db = new DatabaseSync(file, { readOnly: true });
      try { return db.prepare('SELECT value FROM stats ORDER BY id DESC LIMIT 1').get().value; }
      finally { db.close(); }
    });
    assert.equal(cache.read(path), 99);
    assert.equal(cache.read(path), 99);
    assert.equal(reads, 1);

    writer.exec('INSERT INTO stats VALUES(1, 28)');
    utimesSync(path, fixed, fixed);
    const after = statSync(path, { bigint: true });
    assert.equal(after.ino, before.ino);
    assert.equal(after.size, before.size, 'small row fits in the existing SQLite page');
    assert.equal(after.mtimeNs, before.mtimeNs, 'simulated same coarse-clock tick');

    assert.equal(cache.read(path), 28);
    assert.equal(reads, 2);
    assert.equal(cache.read(path), 28);
    assert.equal(reads, 2);
  } finally {
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WAL overwrite after PASSIVE checkpoint with identical size, salt, and mtime still invalidates via -shm', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-same-tick-wal-'));
  const path = join(dir, 'test.db');
  const wal = path + '-wal';
  const fixed = new Date('2026-01-01T00:00:00.000Z');
  const writer = new DatabaseSync(path);
  try {
    writer.exec('PRAGMA journal_mode=WAL; CREATE TABLE stats(value INTEGER); INSERT INTO stats VALUES(1); UPDATE stats SET value=2; UPDATE stats SET value=3;');
    writer.exec('PRAGMA wal_checkpoint(PASSIVE);');

    let reads = 0;
    const cache = createSqliteSnapshotCache(file => {
      reads++;
      const db = new DatabaseSync(file, { readOnly: true });
      try { return db.prepare('SELECT value FROM stats').get().value; }
      finally { db.close(); }
    });

    // First commit after PASSIVE checkpoint resets WAL header salt.
    writer.exec('UPDATE stats SET value=4');
    utimesSync(wal, fixed, fixed);
    const walBefore = statSync(wal, { bigint: true });
    const saltBefore = readFileSync(wal).subarray(16, 24);
    assert.equal(cache.read(path), 4);
    assert.equal(cache.read(path), 4);
    assert.equal(reads, 1);

    // Second commit overwrites an older frame inside the existing -wal without growing it or changing salt.
    writer.exec('UPDATE stats SET value=5');
    utimesSync(wal, fixed, fixed);
    const walAfter = statSync(wal, { bigint: true });
    const saltAfter = readFileSync(wal).subarray(16, 24);
    assert.equal(walAfter.size, walBefore.size, '-wal did not grow during overwrite');
    assert.equal(walAfter.mtimeNs, walBefore.mtimeNs, 'simulated same coarse-clock tick on -wal');
    assert.deepEqual(saltAfter, saltBefore, '-wal header salt stayed identical within the same WAL cycle');

    assert.equal(cache.read(path), 5);
    assert.equal(reads, 2);
    assert.equal(cache.read(path), 5);
    assert.equal(reads, 2, 'read-only query must not mutate -shm WalIndexHdr');
  } finally {
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
