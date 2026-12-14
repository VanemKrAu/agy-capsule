// Custom window background wallpaper: separate image-only gallery (PNG/JPG/WebP/GIF)
// and non-invasive top-level overlay runtime (inspired by vscode-background / background-cover:
// pointer-events: none + theme-adaptive mix-blend-mode + dual clip-path for inner/outer control).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const BG_WALLPAPER_MAX_BYTES = 8 * 1024 * 1024;
export const BG_WALLPAPER_MAX_ITEMS = 30;

const BG_WALLPAPER_TYPES = [
  ['image/png', 'png', buf => buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47],
  ['image/jpeg', 'jpg', buf => buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff],
  ['image/webp', 'webp', buf => buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP'],
  ['image/gif', 'gif', buf => buf.length > 6 && buf.toString('latin1', 0, 4) === 'GIF8'],
];
const MIME_BY_EXT = Object.fromEntries(BG_WALLPAPER_TYPES.map(([mime, ext]) => [ext, mime]));

export function createBgWallpaperStore(directory = join(homedir(), '.gemini', 'config', 'agy-capsule'), maxBytes = BG_WALLPAPER_MAX_BYTES) {
  const galleryDir = join(directory, 'bg-wallpapers');
  const indexPath = join(galleryDir, 'index.json');
  const cache = new Map();

  const cleanName = value => String(value || '').replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, ' ').trim().slice(0, 64) || 'wallpaper';
  const clampNum = (v, min, max, fallback) => (Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Math.round(Number(v)))) : fallback);

  function writeIndex(items) {
    mkdirSync(galleryDir, { recursive: true });
    const tmp = `${indexPath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ items }, null, 2) + '\n', 'utf8');
    renameSync(tmp, indexPath);
  }

  function readIndex() {
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf8'));
      const raw = Array.isArray(parsed?.items) ? parsed.items : [];
      return raw.filter(item => item && typeof item.id === 'string' && /^wp-[a-z0-9_-]{1,56}$/i.test(item.id)
        && Boolean(MIME_BY_EXT[item.ext])
        && statSync(join(galleryDir, `${item.id}.${item.ext}`), { throwIfNoEntry: false })?.isFile());
    } catch { return []; }
  }

  function thumbFor(item) {
    const thumbPath = join(galleryDir, `${item.id}.thumb.webp`);
    const tStat = statSync(thumbPath, { throwIfNoEntry: false });
    if (tStat?.isFile() && tStat.size <= 160 * 1024) {
      try { return `data:image/webp;base64,${readFileSync(thumbPath).toString('base64')}`; } catch {}
    }
    const filePath = join(galleryDir, `${item.id}.${item.ext}`);
    const fStat = statSync(filePath, { throwIfNoEntry: false });
    if (fStat?.isFile() && fStat.size <= 600 * 1024) {
      try { return `data:${MIME_BY_EXT[item.ext]};base64,${readFileSync(filePath).toString('base64')}`; } catch {}
    }
    return '';
  }

  function list() {
    return readIndex().map(item => ({
      id: item.id,
      name: item.name,
      kind: 'image',
      size: item.size,
      createdAt: item.createdAt,
      focusX: clampNum(item.focusX, 0, 100, 50),
      focusY: clampNum(item.focusY, 0, 100, 50),
      zoom: clampNum(item.zoom, 100, 300, 100),
      thumb: thumbFor(item),
    }));
  }

  function read(id = 'custom') {
    if (!id || id === 'none') return null;
    const items = readIndex();
    const item = id === 'custom' ? items[0] : items.find(entry => entry.id === id);
    if (!item) return null;
    const filePath = join(galleryDir, `${item.id}.${item.ext}`);
    const stat = statSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > maxBytes) return null;
    const key = `${item.id}:image:${stat.size}:${Math.round(stat.mtimeMs)}`;
    const hit = cache.get(item.id);
    if (hit?.key === key) {
      return {
        ...hit,
        focusX: clampNum(item.focusX, 0, 100, 50),
        focusY: clampNum(item.focusY, 0, 100, 50),
        zoom: clampNum(item.zoom, 100, 300, 100),
      };
    }
    try {
      const mime = MIME_BY_EXT[item.ext];
      const entry = {
        id: item.id,
        key,
        kind: 'image',
        name: item.name,
        dataUrl: `data:${mime};base64,${readFileSync(filePath).toString('base64')}`,
        focusX: clampNum(item.focusX, 0, 100, 50),
        focusY: clampNum(item.focusY, 0, 100, 50),
        zoom: clampNum(item.zoom, 100, 300, 100),
      };
      cache.set(item.id, entry);
      return entry;
    } catch { return null; }
  }

  function add(input = {}) {
    if (typeof input.html === 'string') return { error: 'type' };
    const items = readIndex();
    if (items.length >= BG_WALLPAPER_MAX_ITEMS) return { error: 'limit' };
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof input.dataUrl === 'string' ? input.dataUrl : '');
    if (!match) return { error: 'type' };
    const type = BG_WALLPAPER_TYPES.find(([mime]) => mime === match[1]);
    const buf = Buffer.from(match[2], 'base64');
    if (!buf.length || buf.length > maxBytes) return { error: 'size' };
    if (!type[2](buf)) return { error: 'type' };
    const id = `wp-${Date.now().toString(36)}-${createHash('sha256').update(String(Math.random()) + Date.now()).digest('hex').slice(0, 6)}`;
    mkdirSync(galleryDir, { recursive: true });
    const target = join(galleryDir, `${id}.${type[1]}`);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, buf);
    renameSync(tmp, target);
    if (typeof input.thumb === 'string') {
      const tm = /^data:image\/webp;base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.thumb);
      if (tm) {
        const tBuf = Buffer.from(tm[1], 'base64');
        if (tBuf.length > 12 && tBuf.length <= 160 * 1024 && BG_WALLPAPER_TYPES[2][2](tBuf)) {
          try { writeFileSync(join(galleryDir, `${id}.thumb.webp`), tBuf); } catch {}
        }
      }
    }
    const item = {
      id,
      name: cleanName(input.name || `wallpaper.${type[1]}`),
      kind: 'image',
      ext: type[1],
      size: buf.length,
      createdAt: Date.now(),
      focusX: 50,
      focusY: 50,
      zoom: 100,
    };
    items.unshift(item);
    writeIndex(items);
    return { ok: true, item };
  }

  function updateMeta(id, patch = {}) {
    const items = readIndex();
    const target = items.find(entry => entry.id === id);
    if (!target) return { error: 'not_found' };
    if (patch.focusX !== undefined) target.focusX = clampNum(patch.focusX, 0, 100, target.focusX);
    if (patch.focusY !== undefined) target.focusY = clampNum(patch.focusY, 0, 100, target.focusY);
    if (patch.zoom !== undefined) target.zoom = clampNum(patch.zoom, 100, 300, target.zoom);
    writeIndex(items);
    return { ok: true, item: target };
  }

  function remove(id) {
    const items = readIndex();
    if (!id) {
      for (const item of items) {
        try { unlinkSync(join(galleryDir, `${item.id}.${item.ext}`)); } catch {}
        try { unlinkSync(join(galleryDir, `${item.id}.thumb.webp`)); } catch {}
      }
      cache.clear();
      if (items.length) writeIndex([]);
      return { ok: true, items: [] };
    }
    const target = items.find(entry => entry.id === id);
    if (!target) return { ok: true, items: list() };
    try { unlinkSync(join(galleryDir, `${target.id}.${target.ext}`)); } catch {}
    try { unlinkSync(join(galleryDir, `${target.id}.thumb.webp`)); } catch {}
    cache.delete(target.id);
    const next = items.filter(entry => entry.id !== id);
    writeIndex(next);
    return { ok: true, items: list() };
  }

  return { list, read, add, updateMeta, remove };
}

export function buildBgWallpaperView(prefs = {}, wallpaperKey = '') {
  if (prefs.bgWallpaperEnabled !== true || !wallpaperKey) return null;
  const clamp = (v, min, max, fb) => (Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Math.round(Number(v)))) : fb);
  return {
    wallpaperKey: String(wallpaperKey),
    innerOpacity: clamp(prefs.bgInnerOpacity, 0, 100, 20),
    outerOpacity: clamp(prefs.bgOuterOpacity, 0, 100, 35),
    blur: clamp(prefs.bgBlur, 0, 24, 0),
    focusX: clamp(prefs.bgFocusX, 0, 100, 50),
    focusY: clamp(prefs.bgFocusY, 0, 100, 50),
    zoom: clamp(prefs.bgImageZoom, 100, 300, 100),
  };
}

export function bgWallpaperSignature(view) {
  return JSON.stringify(view || null);
}

export const BG_WALLPAPER_CSS = `
#agy-bg-wallpaper {
  position: fixed;
  inset: 0;
  z-index: 2147483640;
  pointer-events: none;
  overflow: hidden;
}
#agy-bg-wallpaper .agy-bg-wp-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  will-change: opacity, clip-path;
}
#agy-bg-wallpaper .agy-bg-wp-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
  user-select: none;
  will-change: transform, filter;
}
`;

export function createBgWallpaperRuntime(css) {
  let currentView = null;
  let currentSig = '';
  let wallpaperKey = '';
  let wallpaperUrl = '';
  let rootEl = null;
  let outerLayer = null;
  let outerImg = null;
  let innerLayer = null;
  let innerImg = null;
  let baseStyleEl = null;
  let themeObserver = null;
  let domObserver = null;
  let resizeObserver = null;
  let observedInner = null;
  let observedLaunch = null;
  let resizeBound = false;
  let rafId = 0;

  // Clean up any leftover attributes/styles from an older runtime version.
  const clearLegacyArtifacts = () => {
    document.getElementById('agy-bg-wallpaper-override-style')?.remove();
    for (const el of document.querySelectorAll('[data-agy-bg]')) {
      el.removeAttribute('data-agy-bg');
      el.style.removeProperty('--agy-bg-orig');
    }
  };

  const isDarkTheme = () => {
    try {
      if (document.documentElement.classList.contains('dark')) return true;
      if (document.documentElement.classList.contains('light')) return false;
      const bg = getComputedStyle(document.body || document.documentElement).backgroundColor || '';
      const m = bg.match(/[\d.]+/g);
      if (m && m.length >= 3 && (m.length < 4 || Number(m[3]) >= 0.5)) {
        const lum = (0.2126 * Number(m[0]) + 0.7152 * Number(m[1]) + 0.0722 * Number(m[2])) / 255;
        return lum < 0.5;
      }
    } catch {}
    return false;
  };

  const findInnerPane = () => {
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const anchor = document.querySelector('[data-testid="conversation-view"], [data-media-drop-scope], main, [data-testid="agent-input-box"]');
    if (!anchor) return null;
    let cur = anchor.matches('[data-testid="agent-input-box"]') ? anchor.parentElement : anchor;
    let bestRounded = null;
    let bestBelowBar = null;
    let bestAny = null;
    let baseLeft = null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const rect = cur.getBoundingClientRect();
      // Never climb into a full-width row/shell or swallow a sidebar to the left.
      if (rect.width >= vw - 8) break;
      if (baseLeft !== null && rect.left < baseLeft - 48) break;
      if (rect.width >= 260 && rect.height >= 200) {
        if (baseLeft === null) baseLeft = rect.left;
        bestAny = cur;
        if (rect.top >= 24) bestBelowBar = cur;
        try {
          const rad = parseFloat(getComputedStyle(cur).borderRadius) || 0;
          if (rad >= 4 && !bestRounded) bestRounded = cur;
        } catch {}
      }
      cur = cur.parentElement;
    }
    return bestRounded || bestBelowBar || bestAny;
  };

  const measureInnerBox = pane => {
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const r = pane.getBoundingClientRect();
    let l = Math.max(0, Math.round(r.left));
    let t = Math.round(r.top);
    let ri = Math.min(vw, Math.round(r.right));
    let b = Math.min(vh, Math.round(r.bottom));
    let radius = 0;

    const insetByPadding = (el, rect) => {
      let left = rect.left, top = rect.top, right = rect.right, bottom = rect.bottom, rad = 0;
      try {
        const st = getComputedStyle(el);
        rad = Math.max(0, Math.min(20, Math.round(parseFloat(st.borderRadius) || 0)));
        if (!rad) {
          const pl = Math.round(parseFloat(st.paddingLeft) || 0);
          const pt = Math.round(parseFloat(st.paddingTop) || 0);
          const pr = Math.round(parseFloat(st.paddingRight) || 0);
          const pb = Math.round(parseFloat(st.paddingBottom) || 0);
          if (pl > 0 && pl <= 24) left += pl;
          if (pt > 0 && pt <= 24) top += pt;
          if (pr > 0 && pr <= 24) right -= pr;
          if (pb > 0 && pb <= 24) bottom -= pb;
        }
      } catch {}
      return { left, top, right, bottom, rad };
    };

    const paneBox = insetByPadding(pane, r);
    l = Math.max(0, Math.round(paneBox.left));
    t = Math.round(paneBox.top);
    ri = Math.min(vw, Math.round(paneBox.right));
    b = Math.min(vh, Math.round(paneBox.bottom));
    radius = paneBox.rad;
    if (!radius && pane.firstElementChild) {
      try {
        radius = Math.max(0, Math.min(20, Math.round(parseFloat(getComputedStyle(pane.firstElementChild).borderRadius) || 0)));
      } catch {}
    }

    // Tag-agnostic discovery of ANY right-side panel (Browser webview + URL bar, Side Question,
    // Review/Diff, Terminal, Subagent, Artifact, Plugin iframe, Split pane) sitting beside the chat pane.
    const SKIP_PANEL = '#agy-bg-wallpaper, [role="dialog"], [role="menu"], [role="listbox"], [role="tooltip"], [popover]';
    let rightPanelTop = 0;
    let rightPanelRight = 0;
    let rightPanelBottom = 0;
    const minPanelHeight = Math.max(180, (b - Math.max(0, t)) * 0.55);

    const inspectRightCandidate = (el, depth) => {
      if (!el || el.nodeType !== 1 || el === pane || el.contains(pane) || pane.contains(el)) return;
      if (el.matches?.(SKIP_PANEL)) return;
      const sr = el.getBoundingClientRect();
      if (sr.width < 120 || sr.height < minPanelHeight) return;
      if (sr.left < ri - 24) {
        if (depth < 3) {
          for (const ch of el.children) inspectRightCandidate(ch, depth + 1);
        }
        return;
      }
      // Found a panel strictly to the right of the chat pane.
      const box = insetByPadding(el, sr);
      let top = box.top, right = box.right, bottom = box.bottom;
      // If this wrapper is non-rounded, check if it directly wraps a single rounded inner card.
      if (!box.rad && depth < 3) {
        for (const ch of el.children) {
          if (ch.matches?.(SKIP_PANEL)) continue;
          const cr = ch.getBoundingClientRect();
          if (cr.width >= sr.width - 32 && cr.height >= sr.height - 64) {
            try {
              const crad = parseFloat(getComputedStyle(ch).borderRadius) || 0;
              if (crad >= 4) {
                top = cr.top;
                right = cr.right;
                bottom = cr.bottom;
                if (!radius) radius = Math.max(0, Math.min(20, Math.round(crad)));
                break;
              }
            } catch {}
          }
        }
      }
      if (top >= 28 && (!rightPanelTop || top < rightPanelTop)) rightPanelTop = Math.round(top);
      rightPanelRight = Math.max(rightPanelRight, Math.min(vw, Math.round(right)));
      rightPanelBottom = Math.max(rightPanelBottom, Math.min(vh, Math.round(bottom)));
    };

    // Walk up from pane.parentElement (even into a 3-column [leftSidebar, chat, rightPanel] row);
    // inspectRightCandidate strictly requires sr.left >= ri - 24 so the left sidebar is never included.
    let anc = pane.parentElement;
    for (let up = 0; up < 8 && anc && anc !== document.documentElement; up++) {
      for (const sib of anc.children) inspectRightCandidate(sib, 0);
      if (anc === document.body) break;
      anc = anc.parentElement;
    }

    if (rightPanelRight > ri) {
      ri = rightPanelRight;
      if (rightPanelBottom > 0) b = Math.min(b, rightPanelBottom);
    }

    // Exclude the top titlebar & tab strip from the inner frame.
    if (rightPanelTop > t + 8 && rightPanelTop <= 104) {
      t = rightPanelTop;
    } else if (t < 48) {
      let headerBottom = 0;
      const header = pane.querySelector('header, [role="banner"]') || pane.firstElementChild;
      if (header) {
        const hr = header.getBoundingClientRect();
        if (hr.top <= r.top + 8 && hr.height >= 28 && hr.height <= 64) headerBottom = Math.round(hr.bottom);
      }
      if (headerBottom > t && headerBottom <= 104) t = headerBottom;
      else if (t < 28) t = 40;
    }

    // Keep the outermost window margin (~6-8px) in the outer frame when flush against viewport edges.
    if (ri >= vw - 2) ri = vw - 8;
    if (b >= vh - 2) b = vh - 8;

    if (!radius && t >= 24 && l >= 40) radius = 10;
    return { l, t, ri, b, vw, vh, radius };
  };

  const roundedRectPath = (l, t, ri, b, rad) => {
    const w = ri - l;
    const h = b - t;
    if (w <= 0 || h <= 0) return '';
    const r = Math.max(0, Math.min(rad, Math.floor(w / 2), Math.floor(h / 2)));
    return r > 0
      ? `M ${l + r} ${t} H ${ri - r} A ${r} ${r} 0 0 1 ${ri} ${t + r} V ${b - r} A ${r} ${r} 0 0 1 ${ri - r} ${b} H ${l + r} A ${r} ${r} 0 0 1 ${l} ${b - r} V ${t + r} A ${r} ${r} 0 0 1 ${l + r} ${t} Z`
      : `M ${l} ${t} H ${ri} V ${b} H ${l} Z`;
  };

  const measureLaunchPanelCutout = () => {
    const host = document.querySelector('[data-agy-launch-panel]');
    if (!host || host.style.display === 'none') return null;
    const card = host.shadowRoot?.querySelector('.lp') || host;
    if (card.classList?.contains('bare')) return null;
    const cr = card.getBoundingClientRect();
    if (cr.width < 80 || cr.height < 60) return null;
    let rad = 14;
    try { rad = Math.max(0, Math.min(28, Math.round(parseFloat(getComputedStyle(card).borderRadius) || 0))); } catch {}
    const l = Math.round(cr.left);
    const t = Math.round(cr.top);
    const ri = Math.round(cr.right);
    const b = Math.round(cr.bottom);
    const path = roundedRectPath(l, t, ri, b, rad);
    return path ? { card, rect: { l, t, ri, b, rad }, path } : null;
  };

  const subtractRect = (r, c) => {
    const il = Math.max(r.l, c.l);
    const it = Math.max(r.t, c.t);
    const ir = Math.min(r.ri, c.ri);
    const ib = Math.min(r.b, c.b);
    if (ir <= il || ib <= it) return [r];
    const out = [];
    if (r.t < it) out.push({ l: r.l, t: r.t, ri: r.ri, b: it, rad: 0 });
    if (r.b > ib) out.push({ l: r.l, t: ib, ri: r.ri, b: r.b, rad: 0 });
    if (r.l < il) out.push({ l: r.l, t: it, ri: il, b: ib, rad: 0 });
    if (r.ri > ir) out.push({ l: ir, t: it, ri: r.ri, b: ib, rad: 0 });
    return out;
  };

  const makeDisjointRects = rects => {
    const disjoint = [];
    for (const rect of rects) {
      if (!rect || rect.ri <= rect.l || rect.b <= rect.t) continue;
      let pieces = [rect];
      for (const existing of disjoint) {
        pieces = pieces.flatMap(p => subtractRect(p, existing));
        if (!pieces.length) break;
      }
      disjoint.push(...pieces);
    }
    return disjoint;
  };

  const clipRectToAncestors = (rect, el, vw, vh) => {
    let { l, t, ri, b, rad } = rect;
    l = Math.max(0, l);
    t = Math.max(0, t);
    ri = Math.min(vw, ri);
    b = Math.min(vh, b);
    if (ri - l < 24 || b - t < 24) return null;
    let isModalOrFixed = Boolean(el.closest('[role="dialog"], [aria-modal="true"], dialog'));
    let hasScrollableAncestor = false;
    let cur = el.parentElement;
    while (cur && cur !== document.documentElement) {
      try {
        const st = getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden') return null;
        if (parseFloat(st.opacity) <= 0.05 && !(typeof cur.getAnimations === 'function' && cur.getAnimations().length > 0)) return null;
        if (st.position === 'fixed') isModalOrFixed = true;
        const scrollX = (st.overflowX === 'scroll' || st.overflowX === 'auto') && (cur.scrollWidth > cur.clientWidth + 2);
        const scrollY = (st.overflowY === 'scroll' || st.overflowY === 'auto') && (cur.scrollHeight > cur.clientHeight + 2);
        if (scrollX || scrollY) hasScrollableAncestor = true;
        const clipX = st.overflowX === 'hidden' || st.overflowX === 'clip' || st.overflowX === 'scroll' || st.overflowX === 'auto';
        const clipY = st.overflowY === 'hidden' || st.overflowY === 'clip' || st.overflowY === 'scroll' || st.overflowY === 'auto';
        if (clipX || clipY) {
          const cr = cur.getBoundingClientRect();
          if (clipX) {
            l = Math.max(l, Math.round(cr.left));
            ri = Math.min(ri, Math.round(cr.right));
          }
          if (clipY) {
            t = Math.max(t, Math.round(cr.top));
            b = Math.min(b, Math.round(cr.bottom));
          }
          if (ri - l < 24 || b - t < 24) return null;
        }
      } catch {}
      cur = cur.parentElement;
    }
    if (hasScrollableAncestor && !isModalOrFixed) return null;
    return { l, t, ri, b, rad: (l === rect.l && t === rect.t && ri === rect.ri && b === rect.b) ? rad : 0 };
  };

  const measureImageCutouts = (vw, vh) => {
    const rects = [];
    const imgs = document.querySelectorAll('img');
    for (const img of imgs) {
      if (img.closest('#agy-bg-wallpaper, [data-agy-input-pet], [data-agy-launch-panel], [data-agy-capsule], [data-agy-capsule-subagent]')) continue;
      if (img.complete && img.naturalWidth === 0) continue;
      const r = img.getBoundingClientRect();
      if (r.width < 48 || r.height < 48 || r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) continue;
      let rad = 0;
      try {
        const st = getComputedStyle(img);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        if (parseFloat(st.opacity) <= 0.05 && !(typeof img.getAnimations === 'function' && img.getAnimations().length > 0)) continue;
        rad = Math.max(0, Math.min(28, Math.round(parseFloat(st.borderRadius) || 0)));
      } catch {}
      const clipped = clipRectToAncestors({
        l: Math.round(r.left),
        t: Math.round(r.top),
        ri: Math.round(r.right),
        b: Math.round(r.bottom),
        rad,
      }, img, vw, vh);
      if (clipped) rects.push(clipped);
    }
    return rects;
  };

  const updateClipPaths = () => {
    if (!outerLayer || !innerLayer || !currentView) return;
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const innerOp = Math.max(0, Math.min(100, currentView.innerOpacity)) / 100;
    const outerOp = Math.max(0, Math.min(100, currentView.outerOpacity)) / 100;
    const lpCutout = measureLaunchPanelCutout();
    const lpCard = lpCutout?.card || null;
    const rawCutouts = [];
    if (lpCutout?.rect) rawCutouts.push(lpCutout.rect);
    rawCutouts.push(...measureImageCutouts(vw, vh));
    const disjointCutouts = makeDisjointRects(rawCutouts);

    // If inner & outer share the same opacity, a single full-window layer needs only the cutouts.
    if (innerOp === outerOp) {
      if (lpCard !== observedLaunch || observedInner !== null) {
        resizeObserver?.disconnect();
        observedInner = null;
        observedLaunch = lpCard;
        if (lpCard && typeof ResizeObserver === 'function') {
          resizeObserver = new ResizeObserver(scheduleClipUpdate);
          resizeObserver.observe(lpCard);
        }
      }
      outerLayer.style.display = outerOp > 0 ? 'block' : 'none';
      outerLayer.style.opacity = String(outerOp);
      const holePaths = disjointCutouts.map(r => roundedRectPath(r.l, r.t, r.ri, r.b, r.rad)).filter(Boolean).join(' ');
      outerLayer.style.clipPath = holePaths ? `path(evenodd, "M 0 0 H ${vw} V ${vh} H 0 Z ${holePaths}")` : 'none';
      innerLayer.style.display = 'none';
      return;
    }

    const pane = findInnerPane();
    if (pane !== observedInner || lpCard !== observedLaunch) {
      resizeObserver?.disconnect();
      observedInner = pane;
      observedLaunch = lpCard;
      if ((pane || lpCard) && typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(scheduleClipUpdate);
        if (pane) {
          resizeObserver.observe(pane);
          if (pane.parentElement && pane.parentElement !== document.body) resizeObserver.observe(pane.parentElement);
        }
        if (lpCard) resizeObserver.observe(lpCard);
      }
    }

    if (!pane) {
      const op = Math.max(innerOp, outerOp);
      outerLayer.style.display = op > 0 ? 'block' : 'none';
      outerLayer.style.opacity = String(op);
      const holePaths = disjointCutouts.map(r => roundedRectPath(r.l, r.t, r.ri, r.b, r.rad)).filter(Boolean).join(' ');
      outerLayer.style.clipPath = holePaths ? `path(evenodd, "M 0 0 H ${vw} V ${vh} H 0 Z ${holePaths}")` : 'none';
      innerLayer.style.display = 'none';
      return;
    }

    const { l, t, ri, b, radius } = measureInnerBox(pane);
    const innerBox = { l, t, ri, b };
    const innerHole = roundedRectPath(l, t, ri, b, radius);

    if (outerOp > 0) {
      outerLayer.style.display = 'block';
      outerLayer.style.opacity = String(outerOp);
      const outerCutoutPaths = disjointCutouts
        .flatMap(r => subtractRect(r, innerBox))
        .map(r => roundedRectPath(r.l, r.t, r.ri, r.b, r.rad))
        .filter(Boolean)
        .join(' ');
      // Full viewport minus the exact rounded-corner inner rectangle (path evenodd cutout)
      // so the 4 corner crescents seamlessly belong to the outer frame with zero gap.
      outerLayer.style.clipPath = `path(evenodd, "M 0 0 H ${vw} V ${vh} H 0 Z ${innerHole}${outerCutoutPaths ? ` ${outerCutoutPaths}` : ''}")`;
    } else {
      outerLayer.style.display = 'none';
    }

    if (innerOp > 0) {
      innerLayer.style.display = 'block';
      innerLayer.style.opacity = String(innerOp);
      const innerCutoutPaths = disjointCutouts
        .map(r => {
          const il = Math.max(l, r.l);
          const it = Math.max(t, r.t);
          const ir = Math.min(ri, r.ri);
          const ib = Math.min(b, r.b);
          if (ir <= il || ib <= it) return '';
          const rad = (il === r.l && it === r.t && ir === r.ri && ib === r.b) ? r.rad : 0;
          return roundedRectPath(il, it, ir, ib, rad);
        })
        .filter(Boolean)
        .join(' ');
      innerLayer.style.clipPath = innerCutoutPaths
        ? `path(evenodd, "${innerHole} ${innerCutoutPaths}")`
        : `inset(${t}px ${Math.max(0, vw - ri)}px ${Math.max(0, vh - b)}px ${l}px round ${radius}px)`;
    } else {
      innerLayer.style.display = 'none';
    }
  };

  const scheduleClipUpdate = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      updateClipPaths();
    });
  };

  const styleImage = img => {
    if (!img || !currentView) return;
    if (img.getAttribute('src') !== wallpaperUrl) img.src = wallpaperUrl;
    const fx = Number.isFinite(currentView.focusX) ? currentView.focusX : 50;
    const fy = Number.isFinite(currentView.focusY) ? currentView.focusY : 50;
    const zoom = Number.isFinite(currentView.zoom) ? currentView.zoom : 100;
    const blur = Number.isFinite(currentView.blur) ? currentView.blur : 0;
    const pad = blur * 2;
    img.style.objectPosition = `${fx}% ${fy}%`;
    img.style.transformOrigin = `${fx}% ${fy}%`;
    img.style.top = pad > 0 ? `-${pad}px` : '0';
    img.style.left = pad > 0 ? `-${pad}px` : '0';
    img.style.width = pad > 0 ? `calc(100% + ${pad * 2}px)` : '100%';
    img.style.height = pad > 0 ? `calc(100% + ${pad * 2}px)` : '100%';
    img.style.filter = blur > 0 ? `blur(${blur}px)` : 'none';
    img.style.transform = zoom !== 100 ? `scale(${(zoom / 100).toFixed(3)})` : 'none';
  };

  const ensureObservers = () => {
    if (!themeObserver && typeof MutationObserver === 'function' && document.documentElement) {
      themeObserver = new MutationObserver(() => render());
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
    }
    if (!domObserver && typeof MutationObserver === 'function' && document.body) {
      domObserver = new MutationObserver(mutations => {
        for (const m of mutations) {
          const t = m.target;
          if (t && t.nodeType === 1 && t.closest?.('#agy-bg-wallpaper, [data-agy-input-pet], [data-agy-capsule], [data-agy-capsule-subagent]')) continue;
          scheduleClipUpdate();
          return;
        }
      });
      domObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden', 'aria-hidden', 'src', 'class', 'style', 'data-state'] });
    }
    if (!resizeBound) {
      resizeBound = true;
      window.addEventListener('resize', scheduleClipUpdate, { passive: true });
      document.addEventListener('click', scheduleClipUpdate, { capture: true, passive: true });
      document.addEventListener('load', scheduleClipUpdate, true);
      document.addEventListener('animationstart', scheduleClipUpdate, { capture: true, passive: true });
      document.addEventListener('animationend', scheduleClipUpdate, { capture: true, passive: true });
      document.addEventListener('transitionstart', scheduleClipUpdate, { capture: true, passive: true });
      document.addEventListener('transitionend', scheduleClipUpdate, { capture: true, passive: true });
    }
  };

  const stopObservers = () => {
    themeObserver?.disconnect();
    themeObserver = null;
    domObserver?.disconnect();
    domObserver = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    observedInner = null;
    observedLaunch = null;
    if (resizeBound) {
      resizeBound = false;
      window.removeEventListener('resize', scheduleClipUpdate);
      document.removeEventListener('click', scheduleClipUpdate, true);
      document.removeEventListener('load', scheduleClipUpdate, true);
      document.removeEventListener('animationstart', scheduleClipUpdate, true);
      document.removeEventListener('animationend', scheduleClipUpdate, true);
      document.removeEventListener('transitionstart', scheduleClipUpdate, true);
      document.removeEventListener('transitionend', scheduleClipUpdate, true);
    }
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const clearVisuals = () => {
    clearLegacyArtifacts();
    if (rootEl) {
      rootEl.remove();
      rootEl = null;
      outerLayer = outerImg = innerLayer = innerImg = null;
    }
  };

  const render = () => {
    clearLegacyArtifacts();
    const hasLayer = Boolean(currentView && wallpaperUrl && (currentView.innerOpacity > 0 || currentView.outerOpacity > 0));
    if (!hasLayer) {
      stopObservers();
      clearVisuals();
      return;
    }
    ensureObservers();
    if (!baseStyleEl || !baseStyleEl.isConnected) {
      baseStyleEl = document.getElementById('agy-bg-wallpaper-base-style') || document.createElement('style');
      baseStyleEl.id = 'agy-bg-wallpaper-base-style';
      baseStyleEl.textContent = css;
      (document.head || document.documentElement).appendChild(baseStyleEl);
    }
    if (!rootEl || !rootEl.isConnected) {
      rootEl = document.getElementById('agy-bg-wallpaper') || document.createElement('div');
      rootEl.id = 'agy-bg-wallpaper';
      rootEl.setAttribute('aria-hidden', 'true');
      rootEl.replaceChildren();

      outerLayer = document.createElement('div');
      outerLayer.className = 'agy-bg-wp-layer';
      outerImg = document.createElement('img');
      outerImg.className = 'agy-bg-wp-img';
      outerImg.alt = '';
      outerImg.decoding = 'async';
      outerLayer.appendChild(outerImg);

      innerLayer = document.createElement('div');
      innerLayer.className = 'agy-bg-wp-layer';
      innerImg = document.createElement('img');
      innerImg.className = 'agy-bg-wp-img';
      innerImg.alt = '';
      innerImg.decoding = 'async';
      innerLayer.appendChild(innerImg);

      rootEl.append(outerLayer, innerLayer);
      if (document.body) document.body.appendChild(rootEl);
    }

    // Light mode uses multiply (keeps black text 100% crisp, permeates white/gray surfaces);
    // Dark mode uses screen (keeps white text 100% crisp, illuminates dark surfaces).
    const blendMode = isDarkTheme() ? 'screen' : 'multiply';
    rootEl.style.mixBlendMode = blendMode;

    styleImage(outerImg);
    styleImage(innerImg);
    updateClipPaths();
  };

  return {
    apply(view, sig) {
      currentView = view && typeof view === 'object' ? view : null;
      currentSig = String(sig || '');
      render();
      return true;
    },
    applyWallpaper(key, url) {
      wallpaperKey = String(key || '');
      wallpaperUrl = String(url || '');
      render();
      return true;
    },
    sync() {
      if (!currentView || !wallpaperUrl) return;
      updateClipPaths();
    },
    state() {
      return { sig: currentSig, wallpaperKey };
    },
    dispose() {
      currentView = null;
      currentSig = '';
      wallpaperKey = '';
      wallpaperUrl = '';
      stopObservers();
      clearVisuals();
      baseStyleEl?.remove();
      baseStyleEl = null;
    },
  };
}
