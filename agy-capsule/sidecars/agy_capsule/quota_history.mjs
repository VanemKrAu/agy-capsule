import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const QUOTA_HISTORY_VERSION = 1;
export const QUOTA_WINDOW_SPECS = Object.freeze({
  '5h': Object.freeze({ bucketSec: 1800, retentionSec: 14 * 86400, pageSlots: 48 }),
  weekly: Object.freeze({ bucketSec: 43200, retentionSec: 90 * 86400, pageSlots: 48 }),
});
const WRITE_LOCK_TIMEOUT_MS = 150;
const FLUSH_INTERVAL_MS = 5 * 60_000;
const RESET_DEDUP_SEC = 120;

export const quotaHistoryPath = () => join(homedir(), '.gemini', 'config', 'agy-capsule', 'quota-history.json');

export function hashAccountKey(identity) {
  if (typeof identity !== 'string') return 'default';
  const normalized = identity.trim().toLowerCase();
  if (!normalized) return 'default';
  return 'acct_' + createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

function parseResetSec(value) {
  const ms = typeof value === 'string' ? Date.parse(value)
    : value && typeof value === 'object' ? Number(value.seconds) * 1000 : NaN;
  return Number.isFinite(ms) && ms > 0 && ms < 4e12 ? Math.floor(ms / 1000) : 0;
}

// Local calendar alignment so daily/half-day bars match the user's clock,
// while storing UTC epoch seconds on each bucket.
export function bucketStartSec(epochSec, window) {
  const spec = QUOTA_WINDOW_SPECS[window];
  if (!spec || !Number.isFinite(epochSec) || epochSec <= 0) return 0;
  if (window === '5h') {
    const d = new Date(epochSec * 1000);
    const min = d.getMinutes() < 30 ? 0 : 30;
    return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), min, 0, 0).getTime() / 1000);
  }
  const d = new Date(epochSec * 1000);
  const hour = d.getHours() < 12 ? 0 : 12;
  return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, 0, 0, 0).getTime() / 1000);
}

const GEMINI_ELEMENT_VERSION_RE = /^(gemini)([\s._-]+)4([\s._-]+)(neon|carbon|hydrogen|helium|argon)(?=$|[\s._(-])/i;

export function canonicalizePoolId(raw) {
  return String(raw || '').trim().replace(GEMINI_ELEMENT_VERSION_RE, '$1$2$4');
}

export function extractQuotaSample(groups, observedAtMs, { cloudPaygo = false } = {}) {
  if (cloudPaygo === true || !Array.isArray(groups) || groups.length === 0) return null;
  if (!Number.isFinite(observedAtMs) || observedAtMs <= 0) return null;
  const observedAtSec = Math.floor(observedAtMs / 1000);
  const pools = [];
  for (const group of groups) {
    const id = typeof group?.displayName === 'string' ? canonicalizePoolId(group.displayName) : '';
    if (!id || !Array.isArray(group.buckets)) continue;
    const buckets = [];
    for (const bucket of group.buckets) {
      const window = bucket?.window === '5h' || bucket?.window === 'weekly' ? bucket.window : null;
      const fraction = bucket?.remaining?.case === 'remainingFraction' ? bucket.remaining.value : bucket?.remainingFraction;
      if (!window || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
      buckets.push({
        window,
        fraction,
        pct: Math.round(fraction * 1000),
        resetAtSec: parseResetSec(bucket.resetTime),
      });
    }
    if (buckets.length) pools.push({ id, buckets });
  }
  return pools.length ? { observedAtSec, pools } : null;
}

function emptyStore() {
  return { version: QUOTA_HISTORY_VERSION, accounts: {}, clearTokens: {} };
}

function validNum(n, min = 0, max = Infinity) {
  return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
}

function sanitizeBucket(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!validNum(raw.t, 1) || !validNum(raw.at, 1) || !validNum(raw.pct, 0, 1000)) return null;
  const pct = Math.round(raw.pct);
  const first = validNum(raw.first, 0, 1000) ? Math.round(raw.first) : pct;
  const min = validNum(raw.min, 0, 1000) ? Math.round(raw.min) : pct;
  const reset = validNum(raw.reset, 0) ? Math.floor(raw.reset) : 0;
  const n = validNum(raw.n, 1) ? Math.floor(raw.n) : 1;
  return {
    t: Math.floor(raw.t),
    first,
    last: pct,
    min: Math.min(min, pct, first),
    at: Math.floor(raw.at),
    reset,
    n,
  };
}

function normalizeBucket(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!validNum(raw.t, 1) || !validNum(raw.at, 1) || !validNum(raw.last, 0, 1000)) return null;
  const last = Math.round(raw.last);
  const first = validNum(raw.first, 0, 1000) ? Math.round(raw.first) : last;
  const min = validNum(raw.min, 0, 1000) ? Math.round(raw.min) : Math.min(first, last);
  return {
    t: Math.floor(raw.t),
    first,
    last,
    min: Math.min(min, first, last),
    at: Math.floor(raw.at),
    reset: validNum(raw.reset, 0) ? Math.floor(raw.reset) : 0,
    n: validNum(raw.n, 1) ? Math.floor(raw.n) : 1,
  };
}

function sanitizeWindowState(raw) {
  if (!raw || typeof raw !== 'object') return { last: null, buckets: [], resets: [] };
  const lastRaw = raw.last;
  const last = lastRaw && typeof lastRaw === 'object' && validNum(lastRaw.at, 1) && validNum(lastRaw.pct, 0, 1000)
    ? { at: Math.floor(lastRaw.at), pct: Math.round(lastRaw.pct), reset: validNum(lastRaw.reset, 0) ? Math.floor(lastRaw.reset) : 0 }
    : null;
  const buckets = Array.isArray(raw.buckets)
    ? raw.buckets.map(item => ('last' in (item || {}) ? normalizeBucket(item) : sanitizeBucket(item))).filter(Boolean)
    : [];
  const resets = Array.isArray(raw.resets)
    ? raw.resets.filter(ts => validNum(ts, 1)).map(ts => Math.floor(ts))
    : [];
  return { last, buckets, resets };
}

function normalizeStore(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== QUOTA_HISTORY_VERSION || !raw.accounts || typeof raw.accounts !== 'object') {
    return emptyStore();
  }
  const accounts = {};
  for (const [acctKey, acctVal] of Object.entries(raw.accounts)) {
    if (!acctKey || !acctVal || typeof acctVal !== 'object' || !acctVal.pools || typeof acctVal.pools !== 'object') continue;
    const pools = {};
    for (const [poolId, poolVal] of Object.entries(acctVal.pools)) {
      const canonicalId = canonicalizePoolId(poolId);
      if (!canonicalId || !poolVal || typeof poolVal !== 'object') continue;
      const winMap = {};
      for (const win of ['5h', 'weekly']) {
        if (poolVal[win]) winMap[win] = sanitizeWindowState(poolVal[win]);
      }
      if (!Object.keys(winMap).length) continue;
      if (!pools[canonicalId]) {
        pools[canonicalId] = winMap;
      } else {
        for (const win of ['5h', 'weekly']) {
          if (!winMap[win]) continue;
          pools[canonicalId][win] = pools[canonicalId][win]
            ? mergeWindowStates(pools[canonicalId][win], winMap[win], 0)
            : winMap[win];
        }
      }
    }
    if (Object.keys(pools).length) accounts[acctKey] = { pools };
  }
  const clearTokens = Object.fromEntries(Object.entries(raw.clearTokens || {})
    .filter(([, token]) => typeof token === 'string' && /^[0-9a-f-]{36}$/.test(token)));
  return { version: QUOTA_HISTORY_VERSION, accounts, clearTokens };
}

function dedupResets(resets, cutoffSec) {
  const sorted = resets.filter(ts => ts >= cutoffSec).sort((a, b) => a - b);
  const out = [];
  for (const ts of sorted) {
    if (!out.length || ts - out[out.length - 1] > RESET_DEDUP_SEC) out.push(ts);
  }
  return out;
}

function mergeWindowStates(a, b, cutoffSec) {
  const byT = new Map();
  for (const src of [a, b]) {
    if (!src) continue;
    for (const bkt of src.buckets || []) {
      if (bkt.t < cutoffSec) continue;
      const existing = byT.get(bkt.t);
      if (!existing) {
        byT.set(bkt.t, { ...bkt });
      } else {
        const newer = bkt.at >= existing.at ? bkt : existing;
        const older = bkt.at >= existing.at ? existing : bkt;
        byT.set(bkt.t, {
          t: bkt.t,
          first: older.first,
          last: newer.last,
          min: Math.min(existing.min, bkt.min),
          at: newer.at,
          reset: newer.reset || older.reset,
          n: Math.max(existing.n, bkt.n),
        });
      }
    }
  }
  const buckets = [...byT.values()].sort((x, y) => x.t - y.t);
  const resets = dedupResets([...(a?.resets || []), ...(b?.resets || [])], cutoffSec);
  const lastA = a?.last, lastB = b?.last;
  const last = !lastA ? lastB : !lastB ? lastA : (lastB.at >= lastA.at ? lastB : lastA);
  return { last: last ? { ...last } : null, buckets, resets };
}

function collectPoolsByCanonicalId(rawPools = {}) {
  const out = {};
  for (const [poolId, poolVal] of Object.entries(rawPools)) {
    const canonicalId = canonicalizePoolId(poolId);
    if (!canonicalId || !poolVal || typeof poolVal !== 'object') continue;
    const target = out[canonicalId] ??= {};
    for (const win of ['5h', 'weekly']) {
      if (!poolVal[win]) continue;
      target[win] = target[win] ? mergeWindowStates(target[win], poolVal[win], 0) : poolVal[win];
    }
  }
  return out;
}

export function mergeStores(base, incoming, nowSec) {
  const merged = emptyStore();
  merged.clearTokens = { ...base?.clearTokens, ...incoming?.clearTokens };
  const acctKeys = new Set([...Object.keys(base?.accounts || {}), ...Object.keys(incoming?.accounts || {})]);
  for (const acctKey of acctKeys) {
    const poolsA = collectPoolsByCanonicalId(base?.accounts?.[acctKey]?.pools);
    const poolsB = collectPoolsByCanonicalId(incoming?.accounts?.[acctKey]?.pools);
    const poolIds = new Set([...Object.keys(poolsA), ...Object.keys(poolsB)]);
    const pools = {};
    for (const poolId of poolIds) {
      const winMap = {};
      for (const win of ['5h', 'weekly']) {
        const wa = poolsA[poolId]?.[win];
        const wb = poolsB[poolId]?.[win];
        if (!wa && !wb) continue;
        const cutoffSec = nowSec - QUOTA_WINDOW_SPECS[win].retentionSec;
        const mw = mergeWindowStates(wa, wb, cutoffSec);
        if (mw.buckets.length || mw.resets.length || mw.last) winMap[win] = mw;
      }
      if (Object.keys(winMap).length) pools[poolId] = winMap;
    }
    if (Object.keys(pools).length) merged.accounts[acctKey] = { pools };
  }
  return merged;
}

export function detectResetEvent(prev, curr) {
  if (!prev || !curr || curr.at <= prev.at) return 0;
  // Crossed an expected reset boundary (including across offline gaps).
  if (prev.reset > 0 && prev.at < prev.reset && curr.at >= prev.reset) {
    if (curr.reset > prev.reset || curr.pct > prev.pct) return prev.reset;
  }
  // Early / global reset to 100% before the scheduled reset time.
  if (prev.pct < 1000 && curr.pct === 1000 && (prev.reset > curr.at + 60 || prev.reset === 0)) {
    return curr.at;
  }
  return 0;
}

function statKey(filePath) {
  try {
    const s = statSync(filePath, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch (error) {
    if (error?.code === 'ENOENT') return '';
    return null;
  }
}

export function createQuotaHistory({ filePath = quotaHistoryPath(), now = Date.now } = {}) {
  let store = null;
  let lastDiskKey = '';
  const dirtyAccounts = new Set();
  let lastFlushMs = 0;

  function syncFromDisk(nowSec) {
    const key = statKey(filePath);
    if (key === null) return false;
    if (store && key === lastDiskKey) return true;
    let disk;
    try {
      disk = key === '' ? emptyStore() : normalizeStore(JSON.parse(readFileSync(filePath, 'utf8')));
    } catch {
      return false;
    }
    if (key === '' && lastDiskKey !== '') dirtyAccounts.clear();
    const dirtyOnly = emptyStore();
    for (const acctKey of dirtyAccounts) {
      // Clearing changes the token even when another window has since
      // recorded again. Never merge an older copy of that account.
      if (store?.clearTokens[acctKey] !== disk.clearTokens[acctKey]) {
        dirtyAccounts.delete(acctKey);
      } else if (store?.accounts[acctKey]) {
        dirtyOnly.accounts[acctKey] = store.accounts[acctKey];
      }
    }
    store = dirtyAccounts.size ? mergeStores(disk, dirtyOnly, nowSec) : disk;
    lastDiskKey = key;
    return true;
  }

  function withWriteLock(operation) {
    let db;
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      // SQLite acquires a cross-process OS file lock and releases it on exit,
      // even if a writer crashes. No quota data is stored in this database.
      db = new DatabaseSync(filePath + '.lock.sqlite');
      db.exec('PRAGMA busy_timeout = ' + WRITE_LOCK_TIMEOUT_MS);
      db.exec('BEGIN IMMEDIATE');
      return operation();
    } catch {
      return false;
    } finally {
      // No SQL data is changed; closing rolls back the lock-only transaction.
      try { db?.close(); } catch {}
    }
  }

  // Called only with the SQLite write lock, including the disk read before it.
  function writeStore(nextStore) {
    const tmp = filePath + '.tmp';
    try {
      // A killed writer may have left this behind. All writers use the same
      // locked path, so a successful clear also removes an abandoned snapshot.
      try { unlinkSync(tmp); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
      writeFileSync(tmp, JSON.stringify(nextStore) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      const writtenKey = statKey(tmp);
      if (!writtenKey || statKey(filePath) !== lastDiskKey) return false;
      renameSync(tmp, filePath);
      store = nextStore;
      lastDiskKey = writtenKey;
      dirtyAccounts.clear();
      lastFlushMs = now();
      return true;
    } catch {
      return false;
    } finally {
      try { unlinkSync(tmp); } catch {}
    }
  }

  function flush() {
    if (!dirtyAccounts.size) return true;
    return withWriteLock(() => {
      const nowSec = Math.floor(now() / 1000);
      if (!syncFromDisk(nowSec)) return false;
      return !dirtyAccounts.size || writeStore(mergeStores(null, store, nowSec));
    });
  }

  function record(groups, observedAtMs = now(), { accountId = 'default', cloudPaygo = false } = {}) {
    const sample = extractQuotaSample(groups, observedAtMs, { cloudPaygo });
    if (!sample) return false;
    const acctKey = accountId || 'default';
    syncFromDisk(sample.observedAtSec);
    const current = store ??= emptyStore();
    const acct = current.accounts[acctKey] ??= { pools: {} };
    let shouldFlush = lastFlushMs === 0 || (now() - lastFlushMs >= FLUSH_INTERVAL_MS);

    for (const pool of sample.pools) {
      const poolObj = acct.pools[pool.id] ??= {};
      for (const b of pool.buckets) {
        const winState = poolObj[b.window] ??= { last: null, buckets: [], resets: [] };
        const spec = QUOTA_WINDOW_SPECS[b.window];
        const cutoffSec = sample.observedAtSec - spec.retentionSec;
        const currPoint = { at: sample.observedAtSec, pct: b.pct, reset: b.resetAtSec };
        const resetAt = detectResetEvent(winState.last, currPoint);
        if (resetAt > 0) {
          winState.resets.push(resetAt);
          winState.resets = dedupResets(winState.resets, cutoffSec);
          shouldFlush = true;
        }
        if (winState.last) {
          if (Math.round(winState.last.pct / 10) !== Math.round(b.pct / 10)) shouldFlush = true;
          if (Math.abs((winState.last.reset || 0) - (b.resetAtSec || 0)) > 60) shouldFlush = true;
        } else {
          shouldFlush = true;
        }
        if (!winState.last || sample.observedAtSec >= winState.last.at) {
          winState.last = currPoint;
        }
        const t = bucketStartSec(sample.observedAtSec, b.window);
        let bucket = winState.buckets.find(item => item.t === t);
        if (!bucket) {
          bucket = { t, first: b.pct, last: b.pct, min: b.pct, at: sample.observedAtSec, reset: b.resetAtSec, n: 1 };
          winState.buckets.push(bucket);
          winState.buckets.sort((x, y) => x.t - y.t);
          shouldFlush = true;
        } else {
          if (sample.observedAtSec >= bucket.at) {
            bucket.last = b.pct;
            bucket.at = sample.observedAtSec;
            if (b.resetAtSec > 0) bucket.reset = b.resetAtSec;
          }
          bucket.min = Math.min(bucket.min, b.pct);
          bucket.n += 1;
        }
        if (winState.buckets.length && winState.buckets[0].t < cutoffSec) {
          winState.buckets = winState.buckets.filter(item => item.t >= cutoffSec);
        }
      }
    }
    dirtyAccounts.add(acctKey);
    if (shouldFlush) flush();
    return true;
  }

  function read({ accountId = 'default', currentGroups = [] } = {}) {
    const acctKey = accountId || 'default';
    const nowSec = Math.floor(now() / 1000);
    syncFromDisk(nowSec);
    const acct = store?.accounts[acctKey];
    const poolIds = new Set(Object.keys(acct?.pools || {}));
    const pools = [];
    for (const id of poolIds) {
      const p = acct?.pools?.[id];
      const windows = {};
      for (const win of ['5h', 'weekly']) {
        const ws = p?.[win];
        const cutoffSec = nowSec - QUOTA_WINDOW_SPECS[win].retentionSec;
        const buckets = (ws?.buckets || []).filter(b => b.t >= cutoffSec).map(b => ({ ...b }));
        const resets = dedupResets(ws?.resets || [], cutoffSec);
        const curGroup = Array.isArray(currentGroups) ? currentGroups.find(g => canonicalizePoolId(g?.displayName) === id) : null;
        const hasLiveWindow = Boolean(curGroup?.buckets?.some(b => b?.window === win));
        if (buckets.length || resets.length || (p && hasLiveWindow && Object.keys(p).length)) {
          windows[win] = {
            last: ws?.last ? { ...ws.last } : null,
            buckets,
            resets,
          };
        }
      }
      if (Object.keys(windows).length) pools.push({ id, windows });
    }
    return {
      version: QUOTA_HISTORY_VERSION,
      nowSec,
      pools,
    };
  }

  function clear(accountId = 'default') {
    const acctKey = accountId || 'default';
    return withWriteLock(() => {
      const nowSec = Math.floor(now() / 1000);
      if (!syncFromDisk(nowSec)) return false;
      const next = mergeStores(null, store, nowSec);
      delete next.accounts[acctKey];
      // Keep the marker even when there are no samples left on disk.
      next.clearTokens[acctKey] = randomUUID();
      return writeStore(next);
    });
  }

  function releaseMemory() {
    if (dirtyAccounts.size) flush();
    store = null;
    lastDiskKey = '';
    dirtyAccounts.clear();
  }

  return { record, read, flush, clear, releaseMemory };
}
