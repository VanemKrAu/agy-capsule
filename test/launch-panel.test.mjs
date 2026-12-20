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
  const next = normalizeSettings({
    launchPanel: true,
    launchLayout: 'diagonal',
    launchStyle: 'neon',
    launchHeaderStyle: 'banner',
    launchPanelWidth: 2000,
    launchFocusX: 64,
    launchFocusY: 35,
    launchImageZoom: 145,
    launchGreeting: ' hi\nthere ' + 'x'.repeat(300),
  });
  assert.equal(next.launchPanel, true);
  assert.equal(next.launchLayout, 'bottom-right');
  assert.equal(next.launchArrangement, 'horizontal-fill');
  assert.equal(next.launchStyle, 'split');
  assert.equal(next.launchHeaderStyle, 'poster');
  const unknownOld = normalizeSettings({ launchLayout: 'overlay' });
  assert.deepEqual([unknownOld.launchLayout, unknownOld.launchStyle], ['bottom-right', 'split']);
  const dock = normalizeSettings({ launchLayout: 'top-left', launchArrangement: 'horizontal-compact', launchStyle: 'dock', launchHeaderStyle: 'poster-bottom', launchImageEdge: 'frame', launchInfoWidth: 18, launchModelsStyle: 'horizontal', launchPanelWidth: 1440, launchPanelHeight: 960 });
  assert.deepEqual([dock.launchLayout, dock.launchArrangement, dock.launchStyle, dock.launchHeaderStyle, dock.launchImageEdge, dock.launchInfoWidth, dock.launchModelsStyle, dock.launchPanelWidth, dock.launchPanelHeight], ['top-left', 'horizontal-compact', 'dock', 'poster-bottom', 'frame', 18, 'horizontal', 1440, 960]);
  const explicit = normalizeSettings({ launchLayout: 'bottom-left', launchArrangement: 'vertical', launchStyle: 'glass', launchHeaderStyle: 'pill' });
  assert.deepEqual([explicit.launchLayout, explicit.launchArrangement, explicit.launchStyle, explicit.launchHeaderStyle], ['bottom-left', 'vertical', 'glass', 'pill']);
  assert.equal(next.launchPanelWidth, 780);
  assert.equal(next.launchFocusX, 64);
  assert.equal(next.launchFocusY, 35);
  assert.equal(next.launchImageZoom, 145);
  assert.equal(next.launchImageEdge, 'crisp');
  assert.equal(next.launchGreeting.length, 200);
  assert.ok(!next.launchGreeting.includes('\n'));
});

test('wallpaper gallery stores multiple images and HTML5 live wallpapers with per-item framing', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-wallpaper-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createWallpaperStore(dir);
  assert.equal(store.read(), null);
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.add({ dataUrl: 'data:image/png;base64,' + Buffer.from('not a png').toString('base64') }), { error: 'type' });
  assert.deepEqual(store.add({ html: 'just plain text without tags' }), { error: 'type' });
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const first = store.add({ dataUrl: 'data:image/png;base64,' + png.toString('base64'), name: 'poster.png' });
  assert.equal(first.ok, true);
  assert.equal(first.item.kind, 'image');
  const html = store.add({ html: '<!doctype html><html><body><canvas id="c"></canvas></body></html>', name: 'argon.html' });
  assert.equal(html.ok, true);
  assert.equal(html.item.kind, 'html');
  assert.equal(store.list().length, 2, 'keeps both items in the gallery');
  assert.ok(store.read(first.item.id).dataUrl.startsWith('data:image/png;base64,'));
  assert.ok(store.read(html.item.id).dataUrl.startsWith('data:text/html;base64,'));
  store.updateMeta(first.item.id, { focusX: 62, focusY: 34, zoom: 150 });
  const framed = store.read(first.item.id);
  assert.deepEqual([framed.focusX, framed.focusY, framed.zoom], [62, 34, 150]);
  store.remove(first.item.id);
  assert.deepEqual(store.list().map(item => item.id), [html.item.id]);
  store.remove();
  assert.deepEqual(store.list(), []);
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

test('launch panel runtime defers mounting until expected wallpaper and tint are ready', () => {
  const { code } = buildRuntimeBundle(1);
  assert.ok(code.includes('if (wallpaper.key !== view.wallpaperKey) return;'), 'avoids bare flash before wallpaper arrives');
  assert.ok(code.includes('!tints.has(wallpaper.key)'), 'waits for wallpaper tint analysis before initial mount');
  assert.ok(LAUNCH_PANEL_CSS.includes('animation:lp-in'), 'includes smooth fade-in on initial mount');
});

test('launch panel avoids purple backdrop flash, caches decoded HTML5 wallpaper and parks live iframe on same scope', () => {
  assert.match(LAUNCH_PANEL_CSS, /\.lp\{[^}]*background:var\(--lp-bg\)/, 'wallpapered cards inherit host surface background instead of accent tint');
  assert.match(LAUNCH_PANEL_CSS, /\.lp\.bare\{[^}]*width:fit-content;[^}]*margin:0 auto;background:var\(--lp-bare-bg,transparent\)/, 'bare mode shrinks to centered translucent info card');
  assert.match(LAUNCH_PANEL_CSS, /\.img-html\{[^}]*opacity:0;transition:opacity/, 'cold HTML5 iframe fades in smoothly');
  assert.match(LAUNCH_PANEL_CSS, /\.img-html\.is-ready\{opacity:1\}/, 'HTML5 iframe becomes visible once ready');
  const { code } = buildRuntimeBundle(1);
  assert.ok(code.includes('if (view && host?.isConnected && scope?.isConnected) hide();'), 'parks panel in-place when scope stays connected');
  assert.ok(code.includes('htmlSrcdocCache'), 'caches decoded HTML5 srcdoc by wallpaper key');
  assert.ok(code.includes("if (!host?.isConnected || host.style.display === 'none')"), 'wakes parked or geometry-hidden panel immediately');
  assert.ok(code.includes('scheduleSettle()'), 'retries layout settlement across animation frames instead of waiting 1s');
  assert.ok(code.includes('scope.moveBefore'), 'preserves iframe browsing context when reordering inside scope');
});

test('launchInfoTransparency validates 0-100, propagates into view signature, and bare mode skips height stretch and bg cutout', () => {
  assert.equal(DEFAULT_SETTINGS.launchInfoTransparency, 40);
  assert.equal(normalizeSettings({ launchInfoTransparency: -5 }).launchInfoTransparency, 40);
  assert.equal(normalizeSettings({ launchInfoTransparency: 120 }).launchInfoTransparency, 40);
  assert.equal(normalizeSettings({ launchInfoTransparency: 0 }).launchInfoTransparency, 0);
  assert.equal(normalizeSettings({ launchInfoTransparency: 85 }).launchInfoTransparency, 85);

  const v0 = buildLaunchView({ prefs: { ...DEFAULT_SETTINGS, launchInfoTransparency: 0 }, presentation, now: NOW });
  const v85 = buildLaunchView({ prefs: { ...DEFAULT_SETTINGS, launchInfoTransparency: 85 }, presentation, now: NOW });
  assert.equal(v0.infoTransparency, 0);
  assert.equal(v85.infoTransparency, 85);
  assert.notEqual(launchSignature(v0), launchSignature(v85));

  const { code } = buildRuntimeBundle(1);
  assert.ok(code.includes("if (card.classList?.contains('bare')) return null;"), 'bg wallpaper does not punch cutout behind bare info card');
  assert.ok(code.includes('const minHeight = hasWallpaper && view.height'), 'bare mode does not stretch empty minHeight');
  assert.ok(LAUNCH_PANEL_CSS.includes('.lp.bare.arr-fill:not(.has-heat) .row3>.sbox{min-width:170px}'), 'only applies wide row3 min-width when fill heat chart is absent');
  assert.ok(LAUNCH_PANEL_CSS.includes('.lp.bare .hm{width:var(--lp-hm-w,auto);max-width:100%}'), 'respects explicit heatmap column width in compact bare mode');
  assert.ok(code.includes('const isRowBand = isFill || (hasImage && isCompactH'), 'keeps bare layout independent of wallpaper style when no image');
});

test('launch panel modelShares merges Gemini 4 element names, renamed display names, and slugs', () => {
  const m = (name, tokens) => ({ name, requests: 1, uncached: tokens, cacheRead: 0, cacheWrite: 0, output: 0 });
  const usage = { days: [
    { date: '2026-11-30', models: [
      m('Gemini 4 Neon (High)', 400),
      m('Gemini Neon (Low)', 350),
      m('gemini-4-neon-medium', 250),
    ] },
  ] };
  const view = buildLaunchView({ prefs: { ...DEFAULT_SETTINGS, language: 'en' }, usage, presentation, now: NOW });
  assert.deepEqual(view.models.week.map(r => [r.name, r.pct]), [['Gemini Neon', '100%']]);
  assert.deepEqual(view.models.all.map(r => [r.name, r.pct]), [['Gemini Neon', '100%']]);
});
