import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sqlitePairStamp } from './sqlite_cache.mjs';

const COUNTERS = ['uncached', 'cacheRead', 'cacheWrite', 'output'];
const RECENT_WRITE_MS = 60_000;
const tokensOf = request => COUNTERS.reduce((sum, key) => sum + request[key], 0);
const pad = value => String(value).padStart(2, '0');
const byKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

// Days follow this computer's time zone, the clock the sidebar shows them on.
function localDay(epochMs) {
  const date = new Date(epochMs);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Deterministic tie-breaker when the same response_id/message_id appears in more than one file:
// prefer the fullest token record, then dated over undated, earlier start time, named model, and path.
function preferRequest(candidate, known) {
  const diff = tokensOf(candidate) - tokensOf(known);
  if (diff !== 0) return diff > 0;
  const candidateDated = candidate.at !== null;
  const knownDated = known.at !== null;
  if (candidateDated !== knownDated) return candidateDated;
  if (candidateDated && candidate.at !== known.at) return candidate.at < known.at;
  const candidateModel = candidate.model || '';
  const knownModel = known.model || '';
  if (Boolean(candidateModel) !== Boolean(knownModel)) return Boolean(candidateModel);
  if (candidateModel !== knownModel) return candidateModel < knownModel;
  const a = candidate.source || '';
  const b = known.source || '';
  return a !== b ? a < b : false;
}

// Adds requests up per local day and, within a day, per model. A response stored in more than
// one conversation file is one request and keeps its fullest record; a request without a start
// time counts towards no day.
export function summarizeUsage(requests) {
  const identified = new Map();
  const add = (bucket, request) => {
    bucket.requests++;
    for (const key of COUNTERS) bucket[key] += request[key];
  };
  const days = new Map();
  const undated = emptyBucket();
  function count(request) {
    if (request.at === null) { add(undated, request); return; }
    const date = localDay(request.at);
    const day = days.get(date) ?? days.set(date, { total: emptyBucket(), models: new Map() }).get(date);
    add(day.total, request);
    const model = request.model || '';
    add(day.models.get(model) ?? day.models.set(model, emptyBucket()).get(model), request);
  }
  for (const request of requests) {
    if (!request.id) { count(request); continue; }
    const known = identified.get(request.id);
    if (!known || preferRequest(request, known)) identified.set(request.id, request);
  }
  for (const request of identified.values()) count(request);
  return {
    days: [...days].sort(byKey).map(([date, day]) => ({
      date,
      ...day.total,
      models: [...day.models].sort(byKey).map(([name, bucket]) => ({ name, ...bucket })),
    })),
    undated,
  };
}

function pairStamp(path) {
  // Opening a recently closed WAL DB plain read-only can leave an empty 0-byte -wal;
  // only a non-empty -wal holds frames that affect reads or the snapshot fingerprint.
  return sqlitePairStamp(path, { ignoreEmptyWal: true });
}

// Rows are packed per file; a global ID points to a numeric handle, not a JS object.
// A handle consists of a recyclable file slot and the original row index.
// Only duplicates or hash collisions allocate a candidate array. No-ID rows are counted individually.
const STRIDE = 7;
const ROWS_PER_HANDLE = 2 ** 32;
const AT = 0, UNCACHED = 1, READ = 2, WRITE = 3, OUTPUT = 4, MODEL = 5, DAY = 6;
const emptyBucket = () => ({ requests: 0, uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
const emptyTotals = () => ({ days: [], undated: emptyBucket() });
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function packFile(path, key, requests, slot) {
  const rows = new Float64Array(requests.length * STRIDE);
  // Latin-1 where possible, UTF-16 otherwise: preserve exact JS code units
  // (including lone surrogates). Hashes only accelerate exact comparisons.
  const offsets = new Uint32Array(requests.length + 1);
  let size = 0, wide = false;
  for (let i = 0; i < requests.length; i++) {
    const id = requests[i].id || '';
    if (!wide && /[^\u0000-\u00ff]/.test(id)) wide = true;
    size += id.length;
    if (size > 0xffffffff) throw new RangeError('usage ID storage exceeds 32-bit offsets');
    offsets[i + 1] = size;
  }
  const ids = wide ? new Uint16Array(size) : new Uint8Array(size);
  const hashes = new Uint32Array(requests.length);
  const models = [], days = [];
  const modelIndex = new Map(), dayIndex = new Map(), dateCache = new Map();
  // Most files have one source. Preserve explicit source overrides for tie-breaking.
  let sources;
  const intern = (map, list, value) => {
    let index = map.get(value);
    if (index === undefined) { index = list.length; list.push(value); map.set(value, index); }
    return index;
  };
  for (let i = 0; i < requests.length; i++) {
    const r = requests[i], offset = i * STRIDE;
    const id = r.id || '';
    let hash = 2166136261;
    for (let j = 0; j < id.length; j++) {
      const code = id.charCodeAt(j);
      ids[offsets[i] + j] = code;
      hash = Math.imul(hash ^ code, 16777619);
    }
    hashes[i] = hash >>> 2; // 30 bits: fits a small integer in V8
    rows[offset + AT] = r.at === null ? NaN : r.at;
    rows[offset + UNCACHED] = r.uncached;
    rows[offset + READ] = r.cacheRead;
    rows[offset + WRITE] = r.cacheWrite;
    rows[offset + OUTPUT] = r.output;
    rows[offset + MODEL] = intern(modelIndex, models, r.model || '');
    if (r.at === null) rows[offset + DAY] = -1;
    else {
      let index = dateCache.get(r.at);
      if (index === undefined) {
        index = intern(dayIndex, days, localDay(r.at));
        dateCache.set(r.at, index);
      }
      rows[offset + DAY] = index;
    }
    if (r.source && r.source !== path) (sources ??= [])[i] = r.source;
  }
  return { path, key, slot, rows, ids, offsets, hashes, models, days, sources };
}

function createIndex() {
  const files = new Map(), slots = [], free = [], identified = new Map();
  const days = new Map(), undated = emptyBucket();
  const handle = (file, i) => file.slot * ROWS_PER_HANDLE + i;
  const fileOf = h => slots[Math.floor(h / ROWS_PER_HANDLE)];
  const rowOf = h => h % ROWS_PER_HANDLE;
  const sum = (r, o) => r[o + UNCACHED] + r[o + READ] + r[o + WRITE] + r[o + OUTPUT];
  function wins(a, b) {
    const f = fileOf(a), g = fileOf(b), i = rowOf(a), j = rowOf(b);
    const r = f.rows, s = g.rows, o = i * STRIDE, p = j * STRIDE;
    const diff = sum(r, o) - sum(s, p);
    if (diff !== 0) return diff > 0;
    const ad = !Number.isNaN(r[o + AT]), bd = !Number.isNaN(s[p + AT]);
    if (ad !== bd) return ad;
    if (ad && r[o + AT] !== s[p + AT]) return r[o + AT] < s[p + AT];
    const am = f.models[r[o + MODEL]], bm = g.models[s[p + MODEL]];
    if (Boolean(am) !== Boolean(bm)) return Boolean(am);
    if (am !== bm) return am < bm;
    const as = f.sources?.[i] || f.path, bs = g.sources?.[j] || g.path;
    if (as !== bs) return as < bs;
    // The old full scan kept the first record in sorted file/row order on exact ties.
    return f.path === g.path ? i < j : f.path < g.path;
  }
  function adjustBucket(bucket, rows, offset, delta) {
    bucket.requests += delta;
    bucket.uncached += delta * rows[offset + UNCACHED];
    bucket.cacheRead += delta * rows[offset + READ];
    bucket.cacheWrite += delta * rows[offset + WRITE];
    bucket.output += delta * rows[offset + OUTPUT];
  }
  function adjust(h, delta) {
    const file = fileOf(h), rows = file.rows, offset = rowOf(h) * STRIDE;
    const index = rows[offset + DAY];
    if (index === -1) { adjustBucket(undated, rows, offset, delta); return; }
    const date = file.days[index], name = file.models[rows[offset + MODEL]];
    let day = days.get(date);
    if (!day) days.set(date, day = { total: emptyBucket(), models: new Map() });
    let model = day.models.get(name);
    if (!model) day.models.set(name, model = emptyBucket());
    adjustBucket(day.total, rows, offset, delta);
    adjustBucket(model, rows, offset, delta);
    if (model.requests === 0) day.models.delete(name);
    if (day.total.requests === 0) days.delete(date);
  }
  function sameId(a, b) {
    const f = fileOf(a), g = fileOf(b), i = rowOf(a), j = rowOf(b);
    const start = f.offsets[i], other = g.offsets[j], length = f.offsets[i + 1] - start;
    if (length !== g.offsets[j + 1] - other) return false;
    for (let k = 0; k < length; k++) if (f.ids[start + k] !== g.ids[other + k]) return false;
    return true;
  }
  function hasId(file, i) { return file.offsets[i] !== file.offsets[i + 1]; }
  function add(file, i) {
    const h = handle(file, i);
    if (!hasId(file, i)) { adjust(h, 1); return; }
    const hash = file.hashes[i], entry = identified.get(hash);
    if (entry === undefined) { identified.set(hash, h); adjust(h, 1); return; }
    // Hash collisions share a bucket, but distinct IDs remain independently counted.
    // Within each exact ID, its first handle is always that ID's winner.
    const candidates = Array.isArray(entry) ? entry : [entry];
    const pos = candidates.findIndex(candidate => sameId(h, candidate));
    if (pos < 0) { adjust(h, 1); candidates.push(h); }
    else if (wins(h, candidates[pos])) {
      adjust(candidates[pos], -1); adjust(h, 1);
      candidates.push(candidates[pos]); candidates[pos] = h;
    } else candidates.push(h);
    identified.set(hash, candidates);
  }
  function remove(file, i) {
    const h = handle(file, i);
    if (!hasId(file, i)) { adjust(h, -1); return; }
    const hash = file.hashes[i], entry = identified.get(hash);
    if (!Array.isArray(entry)) { identified.delete(hash); adjust(h, -1); return; }
    const index = entry.indexOf(h);
    const isWinner = entry.findIndex(candidate => sameId(h, candidate)) === index;
    entry.splice(index, 1);
    if (isWinner) {
      adjust(h, -1);
      let first = -1, best = -1;
      for (let j = index; j < entry.length; j++) {
        if (!sameId(h, entry[j])) continue;
        if (first === -1) first = best = j;
        else if (wins(entry[j], entry[best])) best = j;
      }
      if (best !== -1) {
        [entry[first], entry[best]] = [entry[best], entry[first]];
        adjust(entry[first], 1);
      }
    }
    if (entry.length === 1) identified.set(hash, entry[0]);
  }
  function deleteFile(path) {
    const file = files.get(path);
    if (!file) return;
    for (let i = 0; i < file.hashes.length; i++) remove(file, i);
    files.delete(path); slots[file.slot] = null; free.push(file.slot);
  }
  return {
    files, zone: timezone(),
    replace(path, key, requests) {
      // Pack before changing the last good contribution.
      const slot = files.get(path)?.slot ?? free.at(-1) ?? slots.length;
      const file = packFile(path, key, requests, slot);
      deleteFile(path);
      if (free.at(-1) === slot) free.pop();
      slots[slot] = file; files.set(path, file);
      for (let i = 0; i < file.hashes.length; i++) add(file, i);
    },
    deleteFile,
    dispose() { files.clear(); slots.length = free.length = 0; identified.clear(); days.clear(); },
    snapshot() {
      return {
        days: [...days].sort(byKey).map(([date, day]) => ({
          date, ...day.total,
          models: [...day.models].sort(byKey).map(([name, bucket]) => ({ name, ...bucket })),
        })),
        undated: { ...undated },
      };
    },
  };
}

// A database is read again only after it changed. The index updates only its own
// rows and affected duplicate winners; snapshots copy just the aggregate buckets.
export function createUsageHistory({
  directories,
  readRequests,
  getActiveIds = () => [],
  recentMs = RECENT_WRITE_MS,
  now = Date.now,
  pause = () => new Promise(resolve => setImmediate(resolve)),
}) {
  let state = null;
  let totals = null;
  let scanning = null;
  async function scan(index, extraActiveIds = []) {
    const { files } = index;
    const activeIds = new Set([...(getActiveIds() || []), ...extraActiveIds].filter(Boolean));
    const present = new Set();
    let changed = totals === null;
    let unchanged = 0;
    let unread = 0;
    for (const directory of directories) {
      let names = [];
      try { names = readdirSync(directory).sort(); } catch {}
      for (const name of names) {
        if (index !== state) return { ...emptyTotals(), unread: 0 };
        if (!name.endsWith('.db')) continue;
        const path = join(directory, name);
        const before = pairStamp(path);
        if (!before) continue;
        present.add(path);
        const stale = files.get(path)?.key !== before.key;
        if (stale) {
          const conversationId = name.slice(0, -3);
          const recentlyModified = now() - before.mtimeMs < recentMs;
          const immutable = !before.hasWal && !activeIds.has(conversationId) && !recentlyModified;
          try {
            const requests = readRequests(path, { immutable });
            if (index !== state) return { ...emptyTotals(), unread: 0 };
            const after = pairStamp(path);
            if (!after) present.delete(path);
            else if (after.key === before.key) {
              index.replace(path, before.key, requests);
              changed = true;
            } else unread++;
          } catch { unread++; }
        }
        if (stale || ++unchanged % 64 === 0) await pause();
      }
    }
    if (index !== state) return { ...emptyTotals(), unread: 0 };
    for (const path of files.keys()) {
      if (present.has(path)) continue;
      index.deleteFile(path);
      changed = true;
    }
    if (changed) totals = index.snapshot();
    return { ...totals, unread };
  }
  const clear = () => {
    state?.dispose();
    state = totals = scanning = null;
  };
  return {
    clear,
    read(options = {}) {
      if (scanning) return scanning;
      // Rebuild if the OS time zone changes, since the day buckets are local.
      if (state && state.zone !== timezone()) clear();
      state ??= createIndex();
      const extra = options?.activeId ? [options.activeId] : [];
      const promise = scan(state, extra).finally(() => {
        if (scanning === promise) scanning = null;
      });
      scanning = promise;
      return promise;
    },
  };
}
