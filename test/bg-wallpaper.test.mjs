import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  BG_WALLPAPER_CSS,
  bgWallpaperSignature,
  buildBgWallpaperView,
  createBgWallpaperStore,
} from '../agy-capsule/sidecars/agy_capsule/bg_wallpaper.mjs';
import { DEFAULT_SETTINGS, normalizeSettings, validateSettings } from '../agy-capsule/sidecars/agy_capsule/settings.mjs';
import { buildRuntimeBundle } from '../agy-capsule/sidecars/agy_capsule/deck_injector.mjs';
import { UI_HTML } from '../agy-capsule/sidecars/agy_capsule/server.mjs';

test('bg wallpaper store isolates gallery in bg-wallpapers and supports PNG/JPG/WebP/GIF only', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-bg-wp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createBgWallpaperStore(dir, 1024);

  assert.equal(store.read(), null);
  assert.deepEqual(store.list(), []);

  assert.deepEqual(store.add({ html: '<!doctype html><html><body></body></html>' }), { error: 'type' });
  assert.deepEqual(store.add({ dataUrl: 'data:text/html;base64,' + Buffer.from('<html></html>').toString('base64') }), { error: 'type' });
  assert.deepEqual(store.add({ dataUrl: 'data:image/png;base64,' + Buffer.from('not-a-png').toString('base64') }), { error: 'type' });

  const tooBig = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(1025)]);
  assert.deepEqual(store.add({ dataUrl: 'data:image/png;base64,' + tooBig.toString('base64') }), { error: 'size' });

  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const jpg = Buffer.from('ffd8ffe000104a464946', 'hex');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
  const gif = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');

  const addedPng = store.add({ dataUrl: 'data:image/png;base64,' + png.toString('base64'), name: 'bg.png' });
  const addedJpg = store.add({ dataUrl: 'data:image/jpeg;base64,' + jpg.toString('base64'), name: 'bg.jpg' });
  const addedWebp = store.add({ dataUrl: 'data:image/webp;base64,' + webp.toString('base64'), name: 'anim.webp' });
  const addedGif = store.add({ dataUrl: 'data:image/gif;base64,' + gif.toString('base64'), name: 'loop.gif' });

  assert.equal(addedPng.ok, true);
  assert.equal(addedJpg.ok, true);
  assert.equal(addedWebp.ok, true);
  assert.equal(addedGif.ok, true);
  assert.equal(existsSync(join(dir, 'bg-wallpapers', 'index.json')), true);
  assert.equal(existsSync(join(dir, 'launch-wallpapers')), false);

  assert.equal(store.list().length, 4);
  assert.ok(store.read(addedWebp.item.id).dataUrl.startsWith('data:image/webp;base64,'));
  assert.ok(store.read(addedGif.item.id).dataUrl.startsWith('data:image/gif;base64,'));

  store.updateMeta(addedPng.item.id, { focusX: 25, focusY: 75, zoom: 140 });
  const updated = store.read(addedPng.item.id);
  assert.deepEqual([updated.focusX, updated.focusY, updated.zoom], [25, 75, 140]);

  store.remove(addedPng.item.id);
  assert.equal(store.list().length, 3);
  store.remove();
  assert.deepEqual(store.list(), []);
  assert.equal(store.read(), null);
});

test('bg wallpaper settings validate boundaries and build view signatures cleanly', () => {
  assert.equal(DEFAULT_SETTINGS.bgWallpaperEnabled, false);
  assert.equal(DEFAULT_SETTINGS.bgWallpaper, 'none');
  assert.equal(DEFAULT_SETTINGS.bgInnerOpacity, 20);
  assert.equal(DEFAULT_SETTINGS.bgOuterOpacity, 35);
  assert.equal(DEFAULT_SETTINGS.bgBlur, 0);

  const valid = validateSettings({
    bgWallpaperEnabled: true,
    bgWallpaper: 'wp-abc_123',
    bgInnerOpacity: 0,
    bgOuterOpacity: 100,
    bgBlur: 24,
    bgFocusX: 0,
    bgFocusY: 100,
    bgImageZoom: 300,
    collapsedSettingsSections: ['wallpaper', 'unknown'],
  });
  assert.deepEqual(valid, {
    bgWallpaperEnabled: true,
    bgWallpaper: 'wp-abc_123',
    bgInnerOpacity: 0,
    bgOuterOpacity: 100,
    bgBlur: 24,
    bgFocusX: 0,
    bgFocusY: 100,
    bgImageZoom: 300,
    collapsedSettingsSections: ['wallpaper'],
  });

  const invalid = normalizeSettings({
    bgWallpaper: 'custom',
    bgInnerOpacity: -1,
    bgOuterOpacity: 101,
    bgBlur: 25,
    bgFocusX: 120,
    bgFocusY: -5,
    bgImageZoom: 99,
  });
  assert.equal(invalid.bgWallpaper, 'none');
  assert.equal(invalid.bgInnerOpacity, DEFAULT_SETTINGS.bgInnerOpacity);
  assert.equal(invalid.bgOuterOpacity, DEFAULT_SETTINGS.bgOuterOpacity);
  assert.equal(invalid.bgBlur, DEFAULT_SETTINGS.bgBlur);
  assert.equal(invalid.bgFocusX, DEFAULT_SETTINGS.bgFocusX);
  assert.equal(invalid.bgFocusY, DEFAULT_SETTINGS.bgFocusY);
  assert.equal(invalid.bgImageZoom, DEFAULT_SETTINGS.bgImageZoom);

  assert.equal(buildBgWallpaperView({ ...DEFAULT_SETTINGS, bgWallpaperEnabled: false }, 'k1'), null);
  assert.equal(buildBgWallpaperView({ ...DEFAULT_SETTINGS, bgWallpaperEnabled: true }, ''), null);
  const view = buildBgWallpaperView({
    bgWallpaperEnabled: true,
    bgInnerOpacity: 25,
    bgOuterOpacity: 0,
    bgBlur: 8,
    bgFocusX: 40,
    bgFocusY: 60,
    bgImageZoom: 120,
  }, 'wp-1:image:100:200');
  assert.deepEqual(view, {
    wallpaperKey: 'wp-1:image:100:200',
    innerOpacity: 25,
    outerOpacity: 0,
    blur: 8,
    focusX: 40,
    focusY: 60,
    zoom: 120,
  });
  assert.equal(bgWallpaperSignature(view), bgWallpaperSignature(structuredClone(view)));
});

test('runtime bundle compiles bg wallpaper runtime and sidebar places section between launch and pet', () => {
  const { code } = buildRuntimeBundle(1234);
  new Function(code);
  assert.ok(code.includes('createBgWallpaperRuntime'));
  assert.ok(code.includes('applyBgWallpaper'));
  assert.ok(BG_WALLPAPER_CSS.includes('#agy-bg-wallpaper'));

  const launchPos = UI_HTML.indexOf('data-settings-scope="launch"');
  const wallpaperPos = UI_HTML.indexOf('data-settings-scope="wallpaper"');
  const petPos = UI_HTML.indexOf('data-settings-scope="pet"');
  assert.ok(launchPos > 0 && wallpaperPos > launchPos && petPos > wallpaperPos, 'wallpaper section sits between launch and pet');
});
