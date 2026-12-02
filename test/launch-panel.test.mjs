import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LAUNCH_PANEL_CSS, buildLaunchView, createWallpaperStore, launchGreeting, launchSignature, quotaPace } from '../agy-capsule/sidecars/agy_capsule/launch_panel.mjs';
import { createPresentation } from '../agy-capsule/sidecars/agy_capsule/ui.mjs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../agy-capsule/sidecars/agy_capsule/settings.mjs';
import { buildRuntimeBundle } from '../agy-capsule/sidecars/agy_capsule/deck_injector.mjs';

const presentation = createPresentation();
const NOW = Date.parse('2026-11-30T14:00:00');
const hours = h => new Date(NOW + h * 3600_000).toISOString();

test('quota pace is the share of the window still ahead', () => {
  assert.equal(quotaPace({ window: '5h', resetTime: hours(2.5) }, NOW), 0.5);
  assert.equal(quotaPace({ window: 'weekly', resetTime: hours(5 * 24) }, NOW), 5 / 7);
  assert.equal(quotaPace({ window: 'weekly', resetTime: hours(-1) }, NOW), 0);
  assert.equal(quotaPace({ window: 'daily', resetTime: hours(1) }, NOW), null);
  assert.equal(quotaPace({ window: '5h' }, NOW), null);
});

test('greeting defaults by time of day and rotates custom lines daily', () => {
  const afternoon = new Date('2026-11-30T15:00:00');
  assert.equal(launchGreeting('', afternoon, 'zh-CN'), '下午好');
  assert.equal(launchGreeting('', afternoon, 'en'), 'Good afternoon');
  assert.equal(launchGreeting('{时段}好', afternoon, 'zh-CN'), '下午好');
  const lines = 'A|B|C';
  const today = launchGreeting(lines, afternoon, 'en');
  assert.equal(launchGreeting(lines, new Date('2026-11-30T23:00:00'), 'en'), today, 'same day keeps one line');
  assert.notEqual(launchGreeting(lines, new Date('2026-12-01T09:00:00'), 'en'), today, 'next day moves on');
  assert.match(launchGreeting('{weekday}', afternoon, 'en'), /Monday/);
});

test('view model words quota, usage and heatmap without leaking raw sources', () => {
  const quotaGroups = [
    { displayName: 'Gemini Models', buckets: [
      { window: 'weekly', remainingFraction: 0.78, resetTime: hours(4 * 24 + 11) },
      { window: '5h', remainingFraction: 0.92, resetTime: hours(3.7) },
    ] },
    { displayName: 'Claude', buckets: [{ window: '5h', remainingFraction: 0.24, resetTime: hours(1.3) }] },
    { displayName: 'Empty', buckets: [] },
  ];
  const usage = { days: [
    { date: '2026-11-30', requests: 3, uncached: 100, cacheRead: 800, cacheWrite: 100, output: 50 },
    { date: '2026-11-24', requests: 1, uncached: 10, cacheRead: 0, cacheWrite: 0, output: 5 },
  ], undated: { requests: 0, uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0 } };
  const view = buildLaunchView({ prefs: { ...DEFAULT_SETTINGS, language: 'zh-CN', launchPanel: true }, quotaGroups, usage, presentation, now: NOW });
  assert.deepEqual(view.pools.map(p => [p.name, p.tone, p.rows.map(r => r.label)]),
    [['Gemini', 'gem', ['5h', '本周']], ['Claude', 'cla', ['5h']]], '5h first; empty pools dropped');
  assert.equal(view.pools[0].rows[0].remaining, 92);
  assert.equal(view.pools[0].rows[0].pace, 74);
  assert.match(view.pools[0].reset, /后重置$/);
  assert.equal(view.totals.cache, '80.0%', 'cache share of input tokens this week');
  assert.equal(view.heat.length, 53);
  assert.ok(view.heat.every(column => column.length === 7));
  const off = buildLaunchView({ prefs: { ...DEFAULT_SETTINGS, launchShowQuota: false, launchShowUsage: false, launchShowHeatmap: false }, quotaGroups, usage, presentation, now: NOW });
  assert.deepEqual([off.pools, off.totals, off.heat], [[], null, null]);
  assert.equal(launchSignature(view), launchSignature(structuredClone(view)));
});

test('launch settings are validated and off by default', () => {
  assert.equal(DEFAULT_SETTINGS.launchPanel, false);
  const next = normalizeSettings({ launchPanel: true, launchLayout: 'diagonal', launchPanelWidth: 2000, launchFocusY: 35, launchGreeting: ' hi\nthere ' + 'x'.repeat(300) });
  assert.equal(next.launchPanel, true);
  assert.equal(next.launchLayout, 'side');
  assert.equal(normalizeSettings({ launchLayout: 'stacked' }).launchLayout, 'overlay');
  assert.equal(normalizeSettings({ launchLayout: 'auto' }).launchLayout, 'side');
  assert.equal(next.launchPanelWidth, 780);
  assert.equal(next.launchFocusY, 35);
  assert.equal(next.launchImageFade, 42);
  assert.equal(normalizeSettings({ launchImageFade: 0 }).launchImageFade, 0);
  assert.equal(next.launchGreeting.length, 200);
  assert.ok(!next.launchGreeting.includes('\n'));
});

test('wallpaper store keeps one checked image file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-wallpaper-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createWallpaperStore(dir);
  assert.equal(store.read(), null);
  assert.deepEqual(store.save('data:image/png;base64,' + Buffer.from('not a png').toString('base64')), { error: 'type' });
  assert.deepEqual(store.save('data:text/html;base64,PGI+'), { error: 'type' });
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  assert.deepEqual(store.save('data:image/png;base64,' + png.toString('base64')), { ok: true });
  const gif = Buffer.from('GIF89a' + '\0'.repeat(10), 'latin1');
  assert.deepEqual(store.save('data:image/gif;base64,' + gif.toString('base64')), { ok: true });
  assert.deepEqual(readdirSync(dir), ['launch-wallpaper.gif'], 'a new image replaces the old one');
  assert.ok(store.read().dataUrl.startsWith('data:image/gif;base64,'));
  store.remove();
  assert.equal(store.read(), null);
});

test('runtime bundle carries the launch panel', () => {
  const { code } = buildRuntimeBundle(1);
  assert.ok(code.includes('createLaunchPanelRuntime'));
  assert.ok(code.includes('applyLaunchPanel'));
  assert.match(LAUNCH_PANEL_CSS, /:host\{[^}]*z-index:0\b/, 'launch panel stays at z-index 0 so later native menus paint above it');
  assert.ok(code.includes('scope.insertBefore(host, anchor'), 'launch panel mounts before the composer branch in DOM order');
  assert.doesNotThrow(() => new Function(code));
});

test('model share splits week, month and all time and keeps colours per model', () => {
  const m = (name, tokens) => ({ name, requests: 1, uncached: tokens, cacheRead: 0, cacheWrite: 0, output: 0 });
  const usage = { days: [
    { date: '2026-10-02', models: [m('Claude Opus 4.5 (Thinking)', 900)] },
    { date: '2026-11-03', models: [m('Gemini 3 Pro (High)', 300), m('Gemini 3 Flash', 100)] },
    { date: '2026-11-30', models: [m('Gemini 3 Pro (Low)', 60), m('Claude Opus 4.5 (Thinking)', 40), m('A', 1), m('B', 1), m('C', 1)] },
  ] };
  const view = buildLaunchView({ prefs: { ...DEFAULT_SETTINGS, language: 'en' }, usage, presentation, now: NOW });
  assert.deepEqual(view.models.week.map(r => [r.name, r.pct]), [['Gemini 3 Pro', '58%'], ['Claude Opus 4.5', '39%'], ['A', '1%'], ['B', '1%'], ['Other', '1%']]);
  assert.deepEqual(view.models.month.map(r => r.name).slice(0, 3), ['Gemini 3 Pro', 'Gemini 3 Flash', 'Claude Opus 4.5']);
  assert.equal(view.models.all[0].name, 'Claude Opus 4.5');
  const pro = period => view.models[period].find(r => r.name === 'Gemini 3 Pro');
  assert.deepEqual([pro('week').color, pro('week').shade], [pro('all').color, pro('all').shade]);
  assert.match(pro('week').color, /^#[0-9a-f]{6}$/i, 'uses the model picker dot colour');
  assert.equal(buildLaunchView({ prefs: { ...DEFAULT_SETTINGS, launchShowModels: false }, usage, presentation, now: NOW }).models, null);
});
