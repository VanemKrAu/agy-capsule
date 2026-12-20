import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bucketStartSec,
  canonicalizePoolId,
  createQuotaHistory,
  detectResetEvent,
  extractQuotaSample,
  hashAccountKey,
  mergeStores,
} from '../agy-capsule/sidecars/agy_capsule/quota_history.mjs';
import { createQuotaHistoryPresentation } from '../agy-capsule/sidecars/agy_capsule/quota_history_ui.mjs';
import { createUsagePresentation } from '../agy-capsule/sidecars/agy_capsule/usage_ui.mjs';
import { createPresentation } from '../agy-capsule/sidecars/agy_capsule/ui.mjs';
import { DEFAULT_SETTINGS } from '../agy-capsule/sidecars/agy_capsule/settings.mjs';
import { UI_HTML } from '../agy-capsule/sidecars/agy_capsule/server.mjs';

const BASE_MS = Date.UTC(2026, 11, 13, 12, 10, 0);

const makeGroups = (frac5h = 0.64, fracWk = 0.72, reset5h = '2026-12-13T17:00:00Z', resetWk = '2026-12-20T00:00:00Z') => ([
  {
    displayName: 'Gemini Models',
    buckets: [
      { window: '5h', remainingFraction: frac5h, resetTime: reset5h },
      { window: 'weekly', remainingFraction: fracWk, resetTime: resetWk },
    ],
  },
  {
    displayName: 'Claude and GPT models',
    buckets: [
      { window: '5h', remaining: { case: 'remainingFraction', value: 0.9 }, resetTime: reset5h },
      { window: 'weekly', remainingFraction: 0.55, resetTime: resetWk },
    ],
  },
]);

test('extractQuotaSample validates official pools and excludes PayGo, empty lists, and non-subscription buckets', () => {
  assert.equal(extractQuotaSample([], BASE_MS), null);
  assert.equal(extractQuotaSample(makeGroups(), BASE_MS, { cloudPaygo: true }), null);
  assert.equal(extractQuotaSample([{ displayName: 'Custom', buckets: [{ window: 'daily', remainingFraction: 0.5 }] }], BASE_MS), null);
  assert.equal(extractQuotaSample([{ displayName: 'Bad', buckets: [{ window: '5h', remainingFraction: -0.1 }] }], BASE_MS), null);

  const sample = extractQuotaSample(makeGroups(0, 0.5), BASE_MS);
  assert.equal(sample.pools.length, 2);
  assert.deepEqual(sample.pools[0].buckets[0], {
    window: '5h',
    fraction: 0,
    pct: 0,
    resetAtSec: Math.floor(Date.parse('2026-12-13T17:00:00Z') / 1000),
  });
  assert.equal(sample.pools[1].buckets[0].pct, 900);
});

test('hashAccountKey produces deterministic non-reversible account keys', () => {
  assert.equal(hashAccountKey(''), 'default');
  assert.equal(hashAccountKey(null), 'default');
  const a1 = hashAccountKey('Alice@Example.com');
  const a2 = hashAccountKey('  alice@example.com  ');
  const b = hashAccountKey('bob@example.com');
  assert.equal(a1, a2);
  assert.notEqual(a1, b);
  assert.match(a1, /^acct_[0-9a-f]{12}$/);
  assert.ok(!a1.includes('alice'));
});

test('detectResetEvent handles scheduled resets across offline gaps and early resets', () => {
  const prev = { at: 1000, pct: 200, reset: 2000 };
  assert.equal(detectResetEvent(prev, { at: 1500, pct: 150, reset: 2000 }), 0);
  // Crossed expected reset during offline gap -> places marker at prev.reset (2000)
  assert.equal(detectResetEvent(prev, { at: 5000, pct: 1000, reset: 20000 }), 2000);
  // Early / global reset to 100% -> places marker at curr.at
  assert.equal(detectResetEvent({ at: 1000, pct: 400, reset: 5000 }, { at: 1200, pct: 1000, reset: 19200 }), 1200);
  // Already at 100% is not a reset
  assert.equal(detectResetEvent({ at: 1000, pct: 1000, reset: 5000 }, { at: 1200, pct: 1000, reset: 5000 }), 0);
});

test('createQuotaHistory buckets snapshots, merges concurrent writers, isolates accounts, prunes old data, and clears cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-quota-hist-'));
  try {
    const file = join(dir, 'quota-history.json');
    let now = BASE_MS;
    const h1 = createQuotaHistory({ filePath: file, now: () => now });
    const h2 = createQuotaHistory({ filePath: file, now: () => now });
    const acctA = hashAccountKey('a@example.com');
    const acctB = hashAccountKey('b@example.com');

    assert.equal(h1.record(makeGroups(0.8, 0.9), now, { accountId: acctA }), true);
    now += 5 * 60_000;
    assert.equal(h1.record(makeGroups(0.6, 0.85), now, { accountId: acctA }), true);
    // Second writer records inside the same bucket for account B without clobbering A
    now += 60_000;
    assert.equal(h2.record(makeGroups(0.4, 0.5), now, { accountId: acctB }), true);
    h2.flush();

    const readA = h1.read({ accountId: acctA });
    const readB = h1.read({ accountId: acctB });
    const gemA = readA.pools.find(p => p.id === 'Gemini Models');
    const gemB = readB.pools.find(p => p.id === 'Gemini Models');
    assert.equal(gemA.windows['5h'].buckets.length, 1);
    assert.equal(gemA.windows['5h'].buckets[0].first, 800);
    assert.equal(gemA.windows['5h'].buckets[0].last, 600);
    assert.equal(gemA.windows['5h'].buckets[0].min, 600);
    assert.equal(gemA.windows['5h'].buckets[0].n, 2);
    assert.equal(gemB.windows['5h'].buckets[0].last, 400);

    // Zero-percent observation stays distinct from absent buckets
    now += 35 * 60_000;
    assert.equal(h1.record(makeGroups(0, 0.8), now, { accountId: acctA }), true);
    const afterZero = h1.read({ accountId: acctA }).pools.find(p => p.id === 'Gemini Models');
    assert.equal(afterZero.windows['5h'].buckets.length, 2);
    assert.equal(afterZero.windows['5h'].buckets[1].last, 0);

    // Crossing reset time after an offline gap records a reset marker inside 14d retention
    now += 6 * 3600_000;
    assert.equal(h1.record(makeGroups(1, 0.78, '2026-12-14T01:00:00Z'), now, { accountId: acctA }), true);
    const afterReset = h1.read({ accountId: acctA }).pools.find(p => p.id === 'Gemini Models');
    assert.ok(afterReset.windows['5h'].resets.length >= 1, 'crossed reset time recorded');

    // Retention pruning after 16 days drops expired 5h buckets while keeping 90d weekly buckets
    now += 16 * 86400 * 1000;
    assert.equal(h1.record(makeGroups(1, 0.7, '2026-12-30T01:00:00Z'), now, { accountId: acctA }), true);
    h1.flush();
    const afterPrune = h1.read({ accountId: acctA }).pools.find(p => p.id === 'Gemini Models');
    assert.equal(afterPrune.windows['5h'].buckets.length, 1);
    assert.ok(afterPrune.windows.weekly.buckets.length >= 2);

    // Clear only affects target account; second reader instance invalidates its cache cleanly
    assert.equal(h2.read({ accountId: acctA }).pools.length, 2);
    assert.equal(h1.clear(acctA), true);
    assert.equal(h1.read({ accountId: acctA }).pools.length, 0);
    assert.equal(h2.read({ accountId: acctA }).pools.length, 0, 'reader cache drops cleared account when file stays for another account');
    assert.equal(h2.read({ accountId: acctB }).pools.length, 2);
    assert.equal(h1.clear(acctB), true);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).accounts, {}, 'only clear markers remain after the last account is cleared');
    assert.equal(h2.read({ accountId: acctB }).pools.length, 0, 'reader cache drops the last cleared account');

    // Replace the storage file with a directory to force an I/O failure.
    rmSync(file);
    mkdirSync(file);
    assert.equal(h1.record(makeGroups(0.5, 0.5), now, { accountId: acctA }), true);
    assert.equal(h1.flush(), false);
    assert.deepEqual(readdirSync(dir).sort(), ['quota-history.json', 'quota-history.json.lock.sqlite']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quotaHistoryUi distinguishes 0% from gaps, renders reset lines, handles missing pool windows and tooltips', () => {
  const ui = createPresentation();
  const usageUi = createUsagePresentation(ui.formatTokens, ui.escapeHtml);
  const qhUi = createQuotaHistoryPresentation(ui.formatGroupTitle, ui.escapeHtml);
  const nowSec = Math.floor(BASE_MS / 1000) + 7200;
  const slotNow = bucketStartSec(nowSec, '5h');
  const slotZero = slotNow - 3600;
  const slotStart = slotNow - 7200;

  const data = {
    version: 1,
    nowSec,
    pools: [
      {
        id: 'Gemini Models',
        windows: {
          '5h': {
            last: { at: nowSec - 60, pct: 540, reset: nowSec + 7200 },
            buckets: [
              { t: slotStart, first: 900, last: 800, min: 800, at: slotStart + 600, reset: nowSec + 7200, n: 2 },
              { t: slotZero, first: 200, last: 0, min: 0, at: slotZero + 600, reset: slotNow - 1200, n: 3 },
              { t: slotNow, first: 1000, last: 540, min: 540, at: nowSec - 60, reset: nowSec + 7200, n: 4 },
            ],
            resets: [slotNow - 1200],
          },
          weekly: {
            last: { at: nowSec - 60, pct: 700, reset: nowSec + 400000 },
            buckets: [{ t: bucketStartSec(nowSec, 'weekly'), first: 750, last: 700, min: 700, at: nowSec - 60, reset: nowSec + 400000, n: 1 }],
            resets: [],
          },
        },
      },
      {
        id: 'Argon',
        windows: {
          weekly: {
            last: { at: nowSec - 60, pct: 850, reset: nowSec + 400000 },
            buckets: [{ t: bucketStartSec(nowSec, 'weekly'), first: 850, last: 850, min: 850, at: nowSec - 60, reset: nowSec + 400000, n: 1 }],
            resets: [],
          },
        },
      },
    ],
  };

  const html = qhUi.quotaHistoryHtml(data, { pool: 'Gemini Models', window: '5h', language: 'zh-CN', nowSec });
  assert.match(html, /套餐额度历史/);
  assert.match(html, /54%/);
  assert.match(html, /data-qh-state="zero"/);
  assert.match(html, /data-qh-state="gap"/);
  assert.match(html, /data-qh-state="untracked"/);
  assert.match(html, /class="qh-reset-line"/);
  assert.match(html, /重置/);

  const tips = [...html.matchAll(/data-usage-tip="([^"]+)"/g)].map(m => m[1]
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&#39;', "'"));
  assert.ok(tips.length >= 49);
  const parsedTips = tips.map(raw => usageUi.tooltipHtml(raw));
  assert.ok(parsedTips.some(t => t.includes('已耗尽 (0%)')));
  assert.ok(parsedTips.some(t => t.includes('未采集到数据')));
  assert.ok(parsedTips.some(t => t.includes('剩余 54%')));

  const argon5h = qhUi.quotaHistoryHtml(data, { pool: 'Argon', window: '5h', language: 'en', nowSec });
  assert.match(argon5h, /does not report a 5 Hours window/);
  const argonWeeklyView = qhUi.buildQuotaHistoryView(data, { pool: 'Argon', window: 'weekly', nowSec });
  assert.equal(argonWeeklyView.slots.length, 60);
  const argonWeekly = qhUi.quotaHistoryHtml(data, { pool: 'Argon', window: 'weekly', language: 'en', nowSec });
  assert.match(argonWeekly, /85%/);
  const clearErrHtml = qhUi.quotaHistoryHtml(data, { pool: 'Gemini Models', window: '5h', language: 'zh-CN', clearError: true, nowSec });
  assert.match(clearErrHtml, /role="alert"[^>]*>清空历史失败/);
});

test('server records quota history incrementally only when enabled and exposes POST /api/quota-history', async t => {
  const home = mkdtempSync(join(tmpdir(), 'agy-qh-server-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = {
    HOME: home,
    USERPROFILE: home,
    ANTIGRAVITY_EXECUTABLE_DATA_DIR: home,
    ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:55829',
    ANTIGRAVITY_CSRF_TOKEN: 'fixture-csrf',
  };
  const old = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

  let now = BASE_MS;
  let groups = makeGroups(0.65, 0.8);
  let quotaCalls = 0;
  let userStatusCalls = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/RetrieveUserQuotaSummary')) {
      quotaCalls++;
      return { ok: true, json: async () => ({ groups }) };
    }
    if (url.endsWith('/GetUserStatus')) {
      userStatusCalls++;
      return { ok: true, json: async () => ({ userStatus: { email: 'user@example.com', userTier: { id: 'g1-pro-tier' } } }) };
    }
    throw new Error('unexpected url: ' + url);
  });

  const { startPanel, inspectConversation, readUsageData } = await import('../agy-capsule/sidecars/agy_capsule/server.mjs?quota-history-test');
  const routes = new Map();
  class SidecarApp {
    api(path, fn, method = 'POST') { routes.set(method + ' ' + path, fn); }
    page() {}
    run() {}
  }
  await startPanel(() => ({ SidecarApp }), { ANTIGRAVITY_SIDECAR_UI_TOKEN: 'fixture' });

  assert.equal(DEFAULT_SETTINGS.showQuotaHistory, false);
  assert.ok(routes.has('POST /api/quota-history'));
  assert.equal(routes.has('GET /api/quota-history'), false);
  assert.ok(UI_HTML.includes('id="usage-quota-history"'));
  assert.ok(UI_HTML.includes('data-setting-card="showQuotaHistory"'));

  const historyFile = join(home, '.gemini', 'config', 'agy-capsule', 'quota-history.json');
  const settingsRoute = routes.get('POST /api/settings');
  const historyRoute = routes.get('POST /api/quota-history');

  assert.deepEqual(historyRoute({}), { enabled: false });
  await inspectConversation();
  assert.equal(quotaCalls, 1);
  assert.equal(userStatusCalls, 0);
  assert.equal(existsSync(historyFile), false, 'disabled feature writes nothing');

  const updated = settingsRoute({ showQuotaHistory: true });
  assert.equal(updated.showQuotaHistory, true);
  assert.equal(updated.showUsageSidebar, true);
  assert.equal(quotaCalls, 1, 'enabling does not make an extra quota request');
  assert.equal(existsSync(historyFile), false, 'waits for account identity lookup before writing first bucket');

  now += 180_000;
  groups = makeGroups(0.54, 0.78);
  await inspectConversation();
  assert.equal(quotaCalls, 2);
  assert.equal(userStatusCalls, 1, 'probes user status at most once when enabled');
  assert.equal(existsSync(historyFile), true);
  const res = historyRoute({});
  assert.equal(res.enabled, true);
  const gem = res.pools.find(p => p.id === 'Gemini Models');
  assert.equal(gem.windows['5h'].last.pct, 540);
  assert.equal(JSON.stringify(res).includes('user@example.com'), false, 'never leaks email to frontend');
  assert.equal(readUsageData({ quotaHistoryVisible: true }), null, 'capsule disabled');
  settingsRoute({ showUsageCapsule: true });
  const folded = readUsageData();
  assert.equal(folded.quotaEnabled, true);
  assert.equal(folded.quotaData, null, 'do not copy history into the renderer until requested');
  const unfolded = readUsageData({ quotaHistoryVisible: true });
  assert.notEqual(unfolded.sig, folded.sig);
  assert.deepEqual(unfolded.quotaData.pools, res.pools);

  // Clear action wipes persisted history for current account
  const cleared = historyRoute({ action: 'clear' });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.pools.length, 0);
  const afterClear = readFileSync(historyFile, 'utf8');
  assert.deepEqual(JSON.parse(afterClear).accounts, {});

  // Turning off stops recording; warm re-enable after account identity is known records cached sample without new fetch
  settingsRoute({ showQuotaHistory: false });
  assert.deepEqual(historyRoute({}), { enabled: false });
  assert.equal(readUsageData({ quotaHistoryVisible: true }).quotaEnabled, false);
  assert.equal(readUsageData({ quotaHistoryVisible: true }).quotaData, null);
  now += 180_000;
  groups = makeGroups(0.4, 0.7);
  await inspectConversation();
  assert.equal(readFileSync(historyFile, 'utf8'), afterClear, 'disabled feature does not write more samples');
  settingsRoute({ showQuotaHistory: true });
  assert.equal(quotaCalls, 3);
  assert.equal(existsSync(historyFile), true);
  assert.equal(historyRoute({}).pools.find(p => p.id === 'Gemini Models').windows['5h'].last.pct, 400);

  // Clear failure propagates ok: false, cleared: false and retains existing cached history
  rmSync(historyFile);
  mkdirSync(historyFile);
  const failedClear = historyRoute({ action: 'clear' });
  assert.equal(failedClear.ok, false);
  assert.equal(failedClear.cleared, false);
  assert.equal(failedClear.error, 'clear_failed');
  assert.equal(failedClear.pools.find(p => p.id === 'Gemini Models').windows['5h'].last.pct, 400);
});

for (const keepOther of [false, true]) {
  test(`clear cannot be undone by a buffered writer (other account: ${keepOther})`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-qh-buffered-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const filePath = join(dir, 'history.json');
    let now = BASE_MS;
    const open = () => createQuotaHistory({ filePath, now: () => now });
    const a = open(), b = open(), c = open();
    b.record(makeGroups(), now, { accountId: 'target' });
    if (keepOther) a.record(makeGroups(), now, { accountId: 'other' });
    c.record(makeGroups(), now, { accountId: 'target' });
    now += 1000;
    b.record(makeGroups(), now, { accountId: 'target' });
    c.record(makeGroups(), now, { accountId: 'target' });
    if (keepOther) b.record(makeGroups(), now, { accountId: 'other' });

    const count = (h, accountId) => h.read({ accountId }).pools[0]?.windows['5h'].buckets[0].n ?? 0;
    const persisted = JSON.parse(readFileSync(filePath, 'utf8'));
    assert.equal(persisted.accounts.target.pools['Gemini Models']['5h'].buckets[0].n, 2, 'the later sample is still buffered');
    assert.equal(a.clear('target'), true);
    assert.equal(b.flush(), true, 'stale writer flushes before reading again');
    assert.equal(count(open(), 'target'), 0);
    assert.equal(count(open(), 'other'), keepOther ? 2 : 0, 'another account keeps its pending sample');

    now += 1000;
    a.record(makeGroups(0.4), now, { accountId: 'target' });
    assert.equal(count(c, 'target'), 1, 'stale writer only sees post-clear samples even after the account reappears');
    c.releaseMemory();
    assert.equal(count(open(), 'target'), 1);
    assert.equal(open().read({ accountId: 'target' }).pools[0].windows['5h'].buckets[0].first, 400);
  });
}

test('canonicalizePoolId and quota history merge renamed Gemini element pools losslessly', () => {
  assert.equal(canonicalizePoolId('Gemini 4 Carbon'), 'Gemini Carbon');
  assert.equal(canonicalizePoolId('Gemini 4 Argon'), 'Gemini Argon');
  assert.equal(canonicalizePoolId('Gemini Carbon'), 'Gemini Carbon');
  assert.equal(canonicalizePoolId('Gemini 4 Pro'), 'Gemini 4 Pro');
  assert.equal(canonicalizePoolId('Gemini Models'), 'Gemini Models');
  assert.equal(canonicalizePoolId('Claude and GPT models'), 'Claude and GPT models');

  const sample = extractQuotaSample([
    { displayName: 'Gemini 4 Carbon', buckets: [{ window: '5h', remainingFraction: 0.75, resetTime: '2026-12-13T17:00:00Z' }] },
  ], BASE_MS);
  assert.equal(sample.pools[0].id, 'Gemini Carbon');

  const dir = mkdtempSync(join(tmpdir(), 'agy-qh-canon-'));
  try {
    const file = join(dir, 'quota-history.json');
    const nowSec = Math.floor(BASE_MS / 1000) + 3600;
    const oldSlot = bucketStartSec(nowSec - 3600, '5h');
    const newSlot = bucketStartSec(nowSec, '5h');
    writeFileSync(file, JSON.stringify({
      version: 1,
      accounts: {
        acctA: {
          pools: {
            'Gemini 4 Carbon': {
              '5h': {
                last: { at: oldSlot + 300, pct: 800, reset: newSlot + 18000 },
                buckets: [{ t: oldSlot, first: 900, last: 800, min: 800, at: oldSlot + 300, reset: newSlot + 18000, n: 2 }],
                resets: [oldSlot - 600],
              },
            },
            'Gemini Carbon': {
              '5h': {
                last: { at: newSlot + 300, pct: 600, reset: newSlot + 18000 },
                buckets: [{ t: newSlot, first: 700, last: 600, min: 600, at: newSlot + 300, reset: newSlot + 18000, n: 1 }],
                resets: [newSlot - 300],
              },
            },
          },
        },
      },
      clearTokens: {},
    }));

    const history = createQuotaHistory({ filePath: file, now: () => nowSec * 1000 });
    const data = history.read({
      accountId: 'acctA',
      currentGroups: [{ displayName: 'Gemini 4 Carbon', buckets: [{ window: 'weekly', remainingFraction: 0.9 }] }],
    });
    assert.deepEqual(data.pools.map(p => p.id), ['Gemini Carbon']);
    const win5h = data.pools[0].windows['5h'];
    assert.equal(win5h.buckets.length, 2, 'keeps buckets from both old and new pool names');
    assert.deepEqual(win5h.buckets.map(b => b.t), [oldSlot, newSlot]);
    assert.equal(win5h.last.pct, 600);
    assert.deepEqual(win5h.resets, [oldSlot - 600, newSlot - 300]);
    assert.ok(data.pools[0].windows.weekly, 'matches live Gemini 4 Carbon group to canonical Gemini Carbon pool');

    const ui = createPresentation();
    const qhUi = createQuotaHistoryPresentation(ui.formatGroupTitle, ui.escapeHtml);
    const view = qhUi.buildQuotaHistoryView(data, { pool: 'Gemini 4 Carbon', window: '5h', nowSec });
    assert.equal(view.selectedPool, 'Gemini Carbon');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const nowSec = Math.floor(BASE_MS / 1000) + 3600;
  const t1 = bucketStartSec(nowSec - 3600, '5h');
  const t2 = bucketStartSec(nowSec, '5h');
  const merged = mergeStores(
    {
      version: 1,
      accounts: { a: { pools: { 'Gemini 4 Carbon': { '5h': { last: { at: t1, pct: 800, reset: 0 }, buckets: [{ t: t1, first: 800, last: 800, min: 800, at: t1, reset: 0, n: 1 }], resets: [] } } } } },
      clearTokens: {},
    },
    {
      version: 1,
      accounts: { a: { pools: { 'Gemini Carbon': { '5h': { last: { at: t2, pct: 600, reset: 0 }, buckets: [{ t: t2, first: 600, last: 600, min: 600, at: t2, reset: 0, n: 1 }], resets: [] } } } } },
      clearTokens: {},
    },
    nowSec,
  );
  assert.deepEqual(Object.keys(merged.accounts.a.pools), ['Gemini Carbon']);
  assert.equal(merged.accounts.a.pools['Gemini Carbon']['5h'].buckets.length, 2);
});
