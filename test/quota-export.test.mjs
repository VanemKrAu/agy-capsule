import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildQuotaExport, createQuotaExporter } from '../agy-capsule/sidecars/agy_capsule/quota_export.mjs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../agy-capsule/sidecars/agy_capsule/settings.mjs';
import { createSidebarHtml } from '../agy-capsule/sidecars/agy_capsule/sidebar_ui.mjs';
import { UI_HTML } from '../agy-capsule/sidecars/agy_capsule/server.mjs';
import { createPresentation } from '../agy-capsule/sidecars/agy_capsule/ui.mjs';

const NOW = 1_800_000_000_000;
const RESET = new Date(NOW + 3600_000).toISOString();
const groups = [
  { displayName: '  Gemini Models  ', description: 'secret fixture', accountId: 'secret fixture', buckets: [
    { window: '5h', remainingFraction: 0, resetTime: RESET },
    { window: 'weekly', remaining: { case: 'remainingFraction', value: 1 }, resetTime: { seconds: '1800007200' } },
    { window: '5h', remainingFraction: null },
    { window: 'weekly', remainingFraction: -1 },
    { window: 'daily', remainingFraction: 0.5 },
  ] },
  { displayName: 'Claude', buckets: [{ window: '5h', remainingFraction: 0.851 }] },
  { displayName: 'Unavailable', buckets: [{ window: '5h' }] },
];

test('export settings are boolean, default off, translated, and desktop-only in the panel', () => {
  assert.equal(DEFAULT_SETTINGS.exportQuotaJson, false);
  assert.equal(normalizeSettings({ exportQuotaJson: 'true' }).exportQuotaJson, false);
  assert.equal(normalizeSettings({ exportQuotaJson: true }).exportQuotaJson, true);
  assert.match(UI_HTML, /<input id="setting-export-quota-json" name="exportQuotaJson" type="checkbox" aria-describedby=/);
  assert.doesNotMatch(createSidebarHtml({ version: 'test', ide: { nonce: 'test', bridge() {} } }), /<input id="setting-export-quota-json"/);
  for (const t of Object.values(createPresentation().dictionaries)) {
    assert.ok(t.exportQuotaJson);
    assert.ok(t.exportQuotaJsonTip.includes('quota-export.json'));
  }
});

test('exports actual measured percentages and timestamps without forwarding extra fields', () => {
  assert.deepEqual(buildQuotaExport(groups, NOW), { providers: [
    { name: 'Antigravity (Gemini Models)', pill_name: 'Gemini', updated_at: 1800000000, windows: [
      { label: '5h', used_percentage: 100, resets_at: 1800003600 },
      { label: 'Week', used_percentage: 0, resets_at: 1800007200 },
    ] },
    { name: 'Antigravity (Claude)', pill_name: 'Claude', updated_at: 1800000000, windows: [
      { label: '5h', used_percentage: 14.9 },
    ] },
  ] });
  assert.deepEqual(buildQuotaExport([], NOW), { providers: [] });
  for (const bad of [null, undefined, {}, [null], [{ displayName: 'Missing', buckets: [{ window: '5h', remainingFraction: '0' }] }]]) {
    assert.equal(buildQuotaExport(bad, NOW), null);
  }
  assert.deepEqual(buildQuotaExport([{ displayName: 'Expired', buckets: [
    { window: '5h', remainingFraction: 0.3, resetTime: new Date(NOW).toISOString() },
  ] }], NOW), { providers: [] });
});

test('export atomically replaces the last good file, preserves its timestamp on invalid data, and clears on disable', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-quota-export-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'nested', 'quota-export.json');
  const exporter = createQuotaExporter(file);
  assert.equal(existsSync(file), false);
  assert.equal(exporter.publish(groups, NOW), true);
  const original = readFileSync(file, 'utf8');
  assert.equal(original.charCodeAt(0), '{'.charCodeAt(0), 'no BOM');
  assert.equal(exporter.publish(undefined, NOW + 60_000), false);
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.equal(exporter.publish([], NOW + 120_000), true);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { providers: [] });
  assert.deepEqual(readdirSync(join(dir, 'nested')), ['quota-export.json']);
  assert.equal(exporter.clear(), true);
  assert.equal(exporter.clear(), true);
  assert.equal(existsSync(file), false);
  mkdirSync(file);
  assert.equal(exporter.publish(groups, NOW), false, 'rename failure is isolated');
  assert.deepEqual(readdirSync(join(dir, 'nested')), ['quota-export.json'], 'temporary file cleaned after failure');
  assert.equal(exporter.clear(), false);
});

test('sidecar settings and existing quota refresh drive export without a new request', async t => {
  const home = mkdtempSync(join(tmpdir(), 'agy-quota-server-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, USERPROFILE: home, ANTIGRAVITY_EXECUTABLE_DATA_DIR: home,
    ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:55828', ANTIGRAVITY_CSRF_TOKEN: 'fixture-csrf' };
  const old = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [k,v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  let now = NOW;
  let mode = 'success';
  let requests = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/RetrieveUserQuotaSummary')) {
      requests++;
      if (mode === 'error') return { ok: false, status: 500 };
      return { ok: true, json: async () => mode === 'empty' ? { groups: [] } : { groups } };
    }
    if (url.endsWith('/GetUserStatus')) return { ok: false, status: 401 };
    throw new Error('unexpected request ' + url);
  });
  const { startPanel, inspectConversation } = await import('../agy-capsule/sidecars/agy_capsule/server.mjs?quota-export-test');
  const routes = new Map();
  class SidecarApp { api(path, fn) { routes.set(path, fn); } page() {} run() {} }
  await startPanel(() => ({ SidecarApp }), { ANTIGRAVITY_SIDECAR_UI_TOKEN: 'fixture' });
  const file = join(home, '.gemini', 'config', 'agy-capsule', 'quota-export.json');
  const settings = routes.get('/api/settings');
  // Cold enable neither creates a file nor requests a quota observation.
  settings({ exportQuotaJson: true });
  assert.equal(requests, 0);
  assert.equal(existsSync(file), false);
  settings({ exportQuotaJson: false });
  // Make a real quota observation while the option is disabled.
  await inspectConversation();
  assert.equal(requests, 1);
  assert.equal(existsSync(file), false);
  const firstObservedAt = now;
  now += 10_000;
  settings({ exportQuotaJson: true });
  assert.equal(requests, 1, 'enabling does not request quota');
  assert.equal(existsSync(file), true, 'warm enable immediately creates the file');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).providers[0].updated_at, firstObservedAt / 1000);
  now += 180_000;
  const before = requests;
  const result = await inspectConversation();
  assert.equal(requests, before + 1);
  assert.equal(result.quotaGroups.length, groups.length);
  const good = readFileSync(file, 'utf8');
  assert.equal(JSON.parse(good).providers[0].updated_at, now / 1000);
  mode = 'error';
  now += 180_000;
  await inspectConversation();
  assert.equal(readFileSync(file, 'utf8'), good);
  settings({ exportQuotaJson: false });
  assert.equal(existsSync(file), false);
  const beforeReenable = requests;
  settings({ exportQuotaJson: true });
  assert.equal(requests, beforeReenable, 're-enabling after an error does not request quota');
  assert.equal(readFileSync(file, 'utf8'), good, 'last successful observation is preserved on re-enable');
  rmSync(file);
  mkdirSync(file);
  now += 180_000;
  mode = 'success';
  const recovered = await inspectConversation();
  assert.equal(recovered.quotaGroups.length, groups.length, 'disk failure must not fail quota refresh');
  assert.equal(recovered.quotaPaused, false);
  rmSync(file, { recursive: true });
  now += 180_000;
  mode = 'empty';
  await inspectConversation();
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { providers: [] });
});
