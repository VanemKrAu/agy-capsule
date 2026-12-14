import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  BG_WALLPAPER_CSS,
  bgWallpaperSignature,
  buildBgWallpaperView,
  createBgWallpaperRuntime,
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

test('bg wallpaper runtime cuts out visible content images so opened/markdown images are not blended', t => {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    getComputedStyle: globalThis.getComputedStyle,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  });

  const makeStyle = (init = {}) => ({
    ...init,
    setProperty() {},
    removeProperty() {},
  });

  const makeEl = (tag, opts = {}) => {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      className: opts.className || '',
      style: makeStyle(opts.style),
      children: [],
      parentElement: opts.parentElement || null,
      isConnected: true,
      attributes: {},
      _rect: opts.rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
      _computed: { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'visible', borderRadius: '0px', backgroundColor: 'rgb(255,255,255)', ...opts.computed },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      removeAttribute(k) { delete this.attributes[k]; },
      appendChild(c) { c.parentElement = this; this.children.push(c); return c; },
      append(...cs) { for (const c of cs) this.appendChild(c); },
      replaceChildren() { this.children = []; },
      remove() { this.isConnected = false; },
      getBoundingClientRect() { return this._rect; },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      matches(sel) { return Boolean(opts.matches?.(sel)); },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (sel.split(',').some(s => {
            const tr = s.trim();
            if (tr === '#agy-bg-wallpaper') return cur.id === 'agy-bg-wallpaper';
            if (tr === '[data-agy-input-pet]') return Boolean(cur.attributes?.['data-agy-input-pet'] !== undefined);
            return false;
          })) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector() { return null; },
      get firstElementChild() { return this.children[0] || null; },
    };
    return el;
  };

  const docEl = makeEl('html');
  docEl.classList = { contains: () => false };
  const head = makeEl('head', { parentElement: docEl });
  const body = makeEl('body', { parentElement: docEl });
  const pane = makeEl('main', {
    parentElement: body,
    rect: { left: 260, top: 40, right: 1180, bottom: 790, width: 920, height: 750 },
    computed: { borderRadius: '10px' },
    matches: sel => sel.includes('main'),
  });
  // Large markdown/lightbox image inside inner pane + small icon + hidden image
  const mdImg = makeEl('img', {
    parentElement: pane,
    rect: { left: 320, top: 120, right: 820, bottom: 520, width: 500, height: 400 },
    computed: { borderRadius: '8px' },
  });
  mdImg.complete = true;
  mdImg.naturalWidth = 1000;

  const smallIcon = makeEl('img', {
    parentElement: pane,
    rect: { left: 280, top: 60, right: 304, bottom: 84, width: 24, height: 24 },
  });
  smallIcon.complete = true;
  smallIcon.naturalWidth = 24;

  const hiddenImg = makeEl('img', {
    parentElement: pane,
    rect: { left: 300, top: 100, right: 500, bottom: 300, width: 200, height: 200 },
    computed: { display: 'none' },
  });
  hiddenImg.complete = true;
  hiddenImg.naturalWidth = 200;

  // Sidebar image outside inner pane (e.g. opened in left/outer area, non-scrolling)
  const sidebarImg = makeEl('img', {
    parentElement: body,
    rect: { left: 20, top: 100, right: 220, bottom: 300, width: 200, height: 200 },
  });
  sidebarImg.complete = true;
  sidebarImg.naturalWidth = 200;

  // Inline image inside a scrollable sidebar container (should be skipped to avoid scroll jelly lag)
  const scrollPane = makeEl('div', {
    parentElement: body,
    rect: { left: 10, top: 400, right: 240, bottom: 750, width: 230, height: 350 },
    computed: { overflowY: 'auto' },
  });
  scrollPane.scrollHeight = 900;
  scrollPane.clientHeight = 350;
  const scrollingImg = makeEl('img', {
    parentElement: scrollPane,
    rect: { left: 20, top: 420, right: 200, bottom: 600, width: 180, height: 180 },
  });
  scrollingImg.complete = true;
  scrollingImg.naturalWidth = 180;

  const allImgs = [mdImg, smallIcon, hiddenImg, sidebarImg, scrollingImg];

  globalThis.document = {
    documentElement: docEl,
    head,
    body,
    createElement: tag => makeEl(tag),
    getElementById: id => body.children.find(c => c.id === id) || head.children.find(c => c.id === id) || null,
    querySelector: sel => (sel.includes('main') ? pane : null),
    querySelectorAll: sel => (sel === 'img' ? allImgs : []),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.getComputedStyle = el => el._computed || { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'visible', borderRadius: '0px', backgroundColor: 'rgb(255,255,255)' };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = fn => { fn(); return 1; };
  globalThis.cancelAnimationFrame = () => {};

  const rt = createBgWallpaperRuntime(BG_WALLPAPER_CSS);
  rt.applyWallpaper('wp-1', 'data:image/png;base64,AAAA');
  rt.apply({ wallpaperKey: 'wp-1', innerOpacity: 20, outerOpacity: 35, blur: 0, focusX: 50, focusY: 50, zoom: 100 }, 'sig1');

  const root = body.children.find(c => c.id === 'agy-bg-wallpaper');
  assert.ok(root, 'wallpaper root mounted');
  const [outerLayer, innerLayer] = root.children;

  // Inner layer should cut out mdImg (320..820, 120..520) and NOT smallIcon or hiddenImg or sidebarImg
  assert.ok(innerLayer.style.clipPath.includes('path(evenodd,'), 'innerLayer uses evenodd path for image cutout');
  assert.ok(innerLayer.style.clipPath.includes('328 120'), 'innerLayer cuts out mdImg');
  assert.ok(!innerLayer.style.clipPath.includes('280 60'), 'innerLayer ignores small icon < 48px');
  assert.ok(!innerLayer.style.clipPath.includes('300 100'), 'innerLayer ignores display:none img');

  // Outer layer should cut out sidebarImg (20..220, 100..300) and NOT re-add mdImg (which is inside innerBox)
  assert.ok(outerLayer.style.clipPath.includes('20 100 H 220 V 300 H 20 Z'), 'outerLayer cuts out sidebarImg');
  assert.ok(!outerLayer.style.clipPath.includes('20 420'), 'outerLayer skips scrolling inline img to avoid scroll jelly lag');
  assert.ok(!outerLayer.style.clipPath.includes('328 120'), 'outerLayer does not include inner mdImg');

  rt.dispose();
});
