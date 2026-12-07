import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BUBBLE_COLOR_CSS, BUBBLE_COLOR_PRESETS, createBubbleColorRuntime, createBubbleColorStore } from '../agy-capsule/sidecars/agy_capsule/bubble_colors.mjs';
import { buildRuntimeBundle } from '../agy-capsule/sidecars/agy_capsule/deck_injector.mjs';

test('bubble color store persists patches, clears colors, and ignores invalid entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-bubble-colors-'));
  const filePath = join(dir, 'bubble-colors.json');
  try {
    const store = createBubbleColorStore(filePath);
    assert.deepEqual(store.readAll(), {});
    assert.deepEqual(store.readConversation('conv-1'), {});

    store.applyPatches([
      { convId: 'conv-1', turnKey: '0', colorId: 'blue' },
      { convId: 'conv-1', turnKey: '2', colorId: 'rose' },
      { convId: 'conv-1', turnKey: '4', colorId: 'invalid-color' },
      { convId: '', turnKey: '0', colorId: 'green' },
    ]);
    assert.deepEqual(store.readConversation('conv-1'), { '0': 'blue', '2': 'rose' });

    // Re-open from disk to verify persistence.
    const store2 = createBubbleColorStore(filePath);
    assert.deepEqual(store2.readConversation('conv-1'), { '0': 'blue', '2': 'rose' });

    // Clear one turn and remove the last turn to prune empty conversation objects.
    store2.applyPatches([{ convId: 'conv-1', turnKey: '0', colorId: '' }]);
    assert.deepEqual(store2.readConversation('conv-1'), { '2': 'rose' });
    store2.applyPatches([{ convId: 'conv-1', turnKey: '2', colorId: '' }]);
    assert.deepEqual(store2.readAll(), {});

    // Corrupted JSON recovers cleanly.
    writeFileSync(filePath, '{bad json', 'utf8');
    assert.deepEqual(store2.readAll(), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runtime bundle includes bubble color runtime and curated presets', () => {
  assert.ok(BUBBLE_COLOR_PRESETS.length >= 6);
  const { code, hash } = buildRuntimeBundle(12345);
  assert.ok(hash && hash.length === 16);
  assert.ok(code.includes('createBubbleColorRuntime'));
  assert.ok(code.includes('BUBBLE_COLOR_PRESETS'));
  assert.ok(code.includes('agy-turn-color-btn'));
});

test('bubble color observer ignores streaming assistant nodes and syncs on relevant mutations', () => {
  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevCAF = globalThis.cancelAnimationFrame;

  let moCallback = null;
  let queryCount = 0;
  let rafQueue = [];

  globalThis.document = {
    body: { appendChild() {} },
    head: { appendChild() {} },
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', style: { setProperty() {}, removeProperty() {} }, remove() {} }),
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: (sel) => {
      if (sel === '[data-testid="conversation-view"][data-cascade-id]') queryCount++;
      return [];
    },
  };
  globalThis.MutationObserver = class {
    constructor(cb) { moCallback = cb; }
    observe() {}
    disconnect() { moCallback = null; }
  };
  globalThis.requestAnimationFrame = (fn) => {
    rafQueue.push(fn);
    return rafQueue.length;
  };
  globalThis.cancelAnimationFrame = () => { rafQueue = []; };

  const makeEl = (testId, cls = '') => ({
    nodeType: 1,
    matches: (sel) => (testId && sel.includes(`"${testId}"`)) || (cls && sel.includes(cls)),
    closest: (sel) => (testId && sel.includes(`"${testId}"`)) || (cls && sel.includes(cls)) ? {} : null,
    querySelector: () => null,
  });

  try {
    const rt = createBubbleColorRuntime(BUBBLE_COLOR_PRESETS);
    assert.ok(moCallback, 'MutationObserver should be registered');

    // Streaming text node and assistant paragraph mutations should be ignored.
    moCallback([
      { type: 'childList', target: makeEl('assistant-message'), addedNodes: [{ nodeType: 3 }], removedNodes: [] },
      { type: 'childList', target: makeEl('assistant-message'), addedNodes: [makeEl('markdown-chunk')], removedNodes: [] },
      { type: 'childList', target: makeEl('user-message'), addedNodes: [makeEl('', '.agy-turn-color-btn')], removedNodes: [] },
    ]);
    assert.equal(rafQueue.length, 0);
    assert.equal(queryCount, 0);

    // Adding a user message should schedule sync on the next animation frame.
    moCallback([
      { type: 'childList', target: makeEl('conversation-view'), addedNodes: [makeEl('user-message')], removedNodes: [] },
    ]);
    assert.equal(rafQueue.length, 1);
    rafQueue.shift()();
    assert.equal(queryCount, 1);

    rt.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.MutationObserver = prevMO;
    globalThis.requestAnimationFrame = prevRAF;
    globalThis.cancelAnimationFrame = prevCAF;
  }
});

test('hides agent-response left rail only when a table breaks out past the left edge', () => {
  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;
  const prevRO = globalThis.ResizeObserver;
  const prevGCS = globalThis.getComputedStyle;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevCAF = globalThis.cancelAnimationFrame;

  const makeMockEl = ({ attrs = {}, rect = { left: 100, width: 500, height: 120 }, overflowX = 'visible', tagName = 'DIV' } = {}) => {
    const attrMap = new Map(Object.entries(attrs));
    const styleMap = new Map();
    const el = {
      nodeType: 1,
      tagName,
      parentElement: null,
      children: [],
      _rect: rect,
      _overflowX: overflowX,
      getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
      setAttribute: (k, v) => { attrMap.set(k, String(v)); },
      hasAttribute: (k) => attrMap.has(k),
      removeAttribute: (k) => { attrMap.delete(k); },
      style: {
        getPropertyValue: (k) => styleMap.get(k) || '',
        setProperty: (k, v) => { styleMap.set(k, String(v)); },
        removeProperty: (k) => { styleMap.delete(k); },
      },
      getBoundingClientRect: () => el._rect,
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel === 'table') return el._tables || [];
        return [];
      },
      matches: (sel) => (sel.includes('agy-turn-color') && attrMap.has('data-agy-turn-color')),
      closest: (sel) => {
        for (let cur = el; cur; cur = cur.parentElement) {
          if (sel === '[data-agy-turn-color]' && cur.hasAttribute('data-agy-turn-color')) return cur;
          if (sel === 'table' && cur.tagName === 'TABLE') return cur;
        }
        return null;
      },
    };
    return el;
  };

  const convId = '2122953a-d26e-4b23-95ba-38c7f5d198df';
  const turnWrap = makeMockEl();
  const userMsg = makeMockEl({ attrs: { 'data-testid': 'user-message' } });
  const responseEl = makeMockEl({ attrs: { 'data-testid': 'agent-response' }, rect: { left: 120, width: 600, height: 300 } });
  const scrollWrap = makeMockEl({ rect: { left: 132, width: 580, height: 180 }, overflowX: 'auto' });
  const tableEl = makeMockEl({ tagName: 'TABLE', rect: { left: 132, width: 900, height: 180 } });

  userMsg.parentElement = turnWrap;
  responseEl.parentElement = turnWrap;
  scrollWrap.parentElement = responseEl;
  tableEl.parentElement = scrollWrap;
  turnWrap.children = [userMsg, responseEl];
  responseEl._tables = [tableEl];

  const view = makeMockEl({ attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': convId } });
  view.querySelectorAll = (sel) => (sel === '[data-testid="user-message"]' ? [userMsg] : []);

  let roCallback = null;
  const observed = new Set();
  const rafQueue = [];

  globalThis.document = {
    body: { appendChild() {} },
    head: { appendChild() {} },
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', style: { setProperty() {}, removeProperty() {} }, remove() {} }),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel === '[data-testid="conversation-view"][data-cascade-id]') return [view];
      if (sel === '[data-agy-no-rail]') return responseEl.hasAttribute('data-agy-no-rail') ? [responseEl] : [];
      if (sel === '[data-agy-turn-color], [data-agy-turn-mark]') return turnWrap.hasAttribute('data-agy-turn-color') ? [turnWrap] : [];
      return [];
    },
  };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.ResizeObserver = class {
    constructor(cb) { roCallback = cb; }
    observe(el) { observed.add(el); }
    unobserve(el) { observed.delete(el); }
    disconnect() { observed.clear(); }
  };
  globalThis.getComputedStyle = (el) => ({ overflowX: el?._overflowX || 'visible' });
  globalThis.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
  globalThis.cancelAnimationFrame = () => { rafQueue.length = 0; };

  try {
    assert.ok(BUBBLE_COLOR_CSS.includes(':not([data-agy-no-rail])'));
    const rt = createBubbleColorRuntime(BUBBLE_COLOR_PRESETS, BUBBLE_COLOR_CSS);
    rt.applyServerColors(convId, { 'idx:0': 'violet' });

    // 1. Contained table stays inside agent-response: keep the colored rail.
    assert.equal(responseEl.hasAttribute('data-agy-no-rail'), false);
    assert.equal(observed.has(responseEl), true);

    // 2. Horizontally scrolled contained table: table.left is negative, but scrollWrap clips it inside responseEl.
    tableEl._rect = { left: -240, width: 900, height: 180 };
    rt.sync();
    assert.equal(responseEl.hasAttribute('data-agy-no-rail'), false);

    // 3. Breakout table whose wrapper extends left past agent-response: hide the rail.
    scrollWrap._rect = { left: 60, width: 820, height: 180 };
    tableEl._rect = { left: 60, width: 1200, height: 180 };
    roCallback?.();
    assert.equal(rafQueue.length, 1);
    rafQueue.shift()();
    assert.equal(responseEl.getAttribute('data-agy-no-rail'), 'true');

    // 4. When viewport widens and table no longer breaks out (aligned flush at response left): restore rail.
    scrollWrap._rect = { left: 120, width: 600, height: 180 };
    tableEl._rect = { left: 120, width: 600, height: 180 };
    rt.sync();
    assert.equal(responseEl.hasAttribute('data-agy-no-rail'), false);

    // 5. Breakout again, then dispose cleans up data-agy-no-rail.
    scrollWrap._rect = { left: 70, width: 800, height: 180 };
    tableEl._rect = { left: 70, width: 1200, height: 180 };
    rt.sync();
    assert.equal(responseEl.getAttribute('data-agy-no-rail'), 'true');
    rt.dispose();
    assert.equal(responseEl.hasAttribute('data-agy-no-rail'), false);
    assert.equal(observed.size, 0);
  } finally {
    globalThis.document = prevDoc;
    globalThis.MutationObserver = prevMO;
    globalThis.ResizeObserver = prevRO;
    globalThis.getComputedStyle = prevGCS;
    globalThis.requestAnimationFrame = prevRAF;
    globalThis.cancelAnimationFrame = prevCAF;
  }
});
