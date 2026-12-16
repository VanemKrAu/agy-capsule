// Launch panel: a card on the New Conversation page with an optional wallpaper,
// a greeting, quota bars with a pace marker, usage totals and an activity heatmap.
// The sidecar builds a plain view model; the page runtime only lays it out.
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createUsagePresentation } from './usage_ui.mjs';
import { createMotionThemes } from './motion_themes.mjs';

export const WALLPAPER_MAX_BYTES = 6 * 1024 * 1024;
export const HTML_WALLPAPER_MAX_BYTES = 15 * 1024 * 1024;
export const WALLPAPER_MAX_ITEMS = 30;
const WALLPAPER_TYPES = [
  ['image/png', 'png', buf => buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47],
  ['image/jpeg', 'jpg', buf => buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff],
  ['image/webp', 'webp', buf => buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP'],
  ['image/gif', 'gif', buf => buf.length > 6 && buf.toString('latin1', 0, 4) === 'GIF8'],
];
const MIME_BY_EXT = Object.fromEntries(WALLPAPER_TYPES.map(([mime, ext]) => [ext, mime]));

// Gallery store beside settings.json under launch-wallpapers/. Supports static images
// (PNG/JPG/WebP/GIF) and self-contained single-file HTML5 dynamic wallpapers.
export function createWallpaperStore(directory = join(homedir(), '.gemini', 'config', 'agy-capsule'), name = 'launch-wallpaper', maxBytes = WALLPAPER_MAX_BYTES) {
  const legacyBase = join(directory, name);
  if (name !== 'launch-wallpaper') {
    let singleCache = null;
    const remove = () => {
      singleCache = null;
      for (const [, ext] of WALLPAPER_TYPES) {
        try { unlinkSync(`${legacyBase}.${ext}`); } catch {}
      }
    };
    const read = () => {
      for (const [mime, ext] of WALLPAPER_TYPES) {
        const filePath = `${legacyBase}.${ext}`;
        const stat = statSync(filePath, { throwIfNoEntry: false });
        if (!stat?.isFile() || stat.size > maxBytes) continue;
        const key = `${ext}:${stat.size}:${Math.round(stat.mtimeMs)}`;
        if (singleCache?.key === key) return singleCache;
        try {
          singleCache = { key, dataUrl: `data:${mime};base64,${readFileSync(filePath).toString('base64')}` };
          return singleCache;
        } catch { return null; }
      }
      singleCache = null;
      return null;
    };
    const save = dataUrl => {
      const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
      if (!match) return { error: 'type' };
      const type = WALLPAPER_TYPES.find(([mime]) => mime === match[1]);
      const buf = Buffer.from(match[2], 'base64');
      if (!buf.length || buf.length > maxBytes) return { error: 'size' };
      if (!type[2](buf)) return { error: 'type' };
      mkdirSync(directory, { recursive: true });
      remove();
      const target = `${legacyBase}.${type[1]}`;
      const tmp = `${target}.${process.pid}.tmp`;
      writeFileSync(tmp, buf);
      renameSync(tmp, target);
      return { ok: true };
    };
    return { read, save, remove };
  }
  const galleryDir = join(directory, `${name}s`);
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

  function migrateLegacyIfNeeded() {
    if (statSync(indexPath, { throwIfNoEntry: false })?.isFile()) return;
    for (const [, ext] of WALLPAPER_TYPES) {
      const oldPath = `${legacyBase}.${ext}`;
      const stat = statSync(oldPath, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size > maxBytes) continue;
      mkdirSync(galleryDir, { recursive: true });
      const id = 'wp-legacy';
      const target = join(galleryDir, `${id}.${ext}`);
      try {
        renameSync(oldPath, target);
      } catch {
        try { writeFileSync(target, readFileSync(oldPath)); unlinkSync(oldPath); } catch { continue; }
      }
      writeIndex([{ id, name: `wallpaper.${ext}`, kind: 'image', ext, size: stat.size, createdAt: Math.round(stat.mtimeMs), focusX: 50, focusY: 20, zoom: 100 }]);
      return;
    }
  }

  function readIndex() {
    migrateLegacyIfNeeded();
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf8'));
      const raw = Array.isArray(parsed?.items) ? parsed.items : [];
      return raw.filter(item => item && typeof item.id === 'string' && /^wp-[a-z0-9_-]{1,56}$/i.test(item.id)
        && (item.kind === 'html' ? item.ext === 'html' : Boolean(MIME_BY_EXT[item.ext]))
        && statSync(join(galleryDir, `${item.id}.${item.ext}`), { throwIfNoEntry: false })?.isFile());
    } catch { return []; }
  }

  function thumbFor(item) {
    if (item.kind === 'html') return '';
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
      kind: item.kind,
      size: item.size,
      createdAt: item.createdAt,
      focusX: clampNum(item.focusX, 0, 100, 50),
      focusY: clampNum(item.focusY, 0, 100, 20),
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
    const limit = item.kind === 'html' ? HTML_WALLPAPER_MAX_BYTES : maxBytes;
    if (!stat?.isFile() || stat.size > limit) return null;
    const key = `${item.id}:${item.kind}:${stat.size}:${Math.round(stat.mtimeMs)}`;
    const hit = cache.get(item.id);
    if (hit?.key === key) return { ...hit, focusX: clampNum(item.focusX, 0, 100, 50), focusY: clampNum(item.focusY, 0, 100, 20), zoom: clampNum(item.zoom, 100, 300, 100) };
    try {
      const mime = item.kind === 'html' ? 'text/html' : MIME_BY_EXT[item.ext];
      const entry = {
        id: item.id,
        key,
        kind: item.kind,
        name: item.name,
        dataUrl: `data:${mime};base64,${readFileSync(filePath).toString('base64')}`,
        focusX: clampNum(item.focusX, 0, 100, 50),
        focusY: clampNum(item.focusY, 0, 100, 20),
        zoom: clampNum(item.zoom, 100, 300, 100),
      };
      cache.set(item.id, entry);
      return entry;
    } catch { return null; }
  }

  function add(input = {}) {
    const items = readIndex();
    if (items.length >= WALLPAPER_MAX_ITEMS) return { error: 'limit' };
    const id = `wp-${Date.now().toString(36)}-${createHash('sha256').update(String(Math.random()) + Date.now()).digest('hex').slice(0, 6)}`;
    const htmlMatch = typeof input.dataUrl === 'string' ? /^data:text\/html(?:;charset=[^;,]+)?;base64,([A-Za-z0-9+/]+={0,2})$/i.exec(input.dataUrl) : null;
    if (typeof input.html === 'string' || htmlMatch) {
      const buf = typeof input.html === 'string' ? Buffer.from(input.html, 'utf8') : Buffer.from(htmlMatch[1], 'base64');
      if (!buf.length || buf.length > HTML_WALLPAPER_MAX_BYTES) return { error: 'size' };
      const head = buf.subarray(0, 4096).toString('utf8');
      if (!/<(?:!doctype|html|head|body|canvas|svg|script|style|div)\b/i.test(head)) return { error: 'type' };
      mkdirSync(galleryDir, { recursive: true });
      const target = join(galleryDir, `${id}.html`);
      const tmp = `${target}.${process.pid}.tmp`;
      writeFileSync(tmp, buf);
      renameSync(tmp, target);
      const item = { id, name: cleanName(input.name || 'wallpaper.html'), kind: 'html', ext: 'html', size: buf.length, createdAt: Date.now(), focusX: 50, focusY: 50, zoom: 100 };
      items.unshift(item);
      writeIndex(items);
      return { ok: true, item };
    }
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof input.dataUrl === 'string' ? input.dataUrl : '');
    if (!match) return { error: 'type' };
    const type = WALLPAPER_TYPES.find(([mime]) => mime === match[1]);
    const buf = Buffer.from(match[2], 'base64');
    if (!buf.length || buf.length > maxBytes) return { error: 'size' };
    if (!type[2](buf)) return { error: 'type' };
    mkdirSync(galleryDir, { recursive: true });
    const target = join(galleryDir, `${id}.${type[1]}`);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, buf);
    renameSync(tmp, target);
    if (typeof input.thumb === 'string') {
      const tm = /^data:image\/webp;base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.thumb);
      if (tm) {
        const tBuf = Buffer.from(tm[1], 'base64');
        if (tBuf.length > 12 && tBuf.length <= 160 * 1024 && WALLPAPER_TYPES[2][2](tBuf)) {
          try { writeFileSync(join(galleryDir, `${id}.thumb.webp`), tBuf); } catch {}
        }
      }
    }
    const item = { id, name: cleanName(input.name || `wallpaper.${type[1]}`), kind: 'image', ext: type[1], size: buf.length, createdAt: Date.now(), focusX: 50, focusY: 20, zoom: 100 };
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
      for (const [, ext] of WALLPAPER_TYPES) {
        try { unlinkSync(`${legacyBase}.${ext}`); } catch {}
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

  function save(dataUrl) {
    return add({ dataUrl });
  }

  return { list, read, add, save, updateMeta, remove };
}

const WINDOW_MS = { '5h': 5 * 3600_000, weekly: 7 * 86400_000 };

// Share of the window still ahead: at this point, spending evenly would leave this much quota.
export function quotaPace(bucket = {}, now = Date.now()) {
  const length = WINDOW_MS[bucket.window];
  const reset = Date.parse(bucket.resetTime);
  if (!length || !Number.isFinite(reset)) return null;
  return Math.max(0, Math.min(1, (reset - now) / length));
}

const PERIODS = {
  en: ['late night', 'morning', 'afternoon', 'afternoon', 'evening'],
  zh: ['夜深了', '早上', '中午', '下午', '晚上'],
};
const periodIndex = hour => (hour < 5 ? 0 : hour < 11 ? 1 : hour < 13 ? 2 : hour < 18 ? 3 : 4);

// Lines are separated by "|" and rotate once a day, so a day keeps one greeting.
export function launchGreeting(template = '', now = new Date(), language = 'en') {
  const zh = String(language).startsWith('zh');
  const index = periodIndex(now.getHours());
  const period = (zh ? PERIODS.zh : PERIODS.en)[index];
  const auto = zh ? (index === 0 ? period : period + '好') : (index === 0 ? 'Working late' : 'Good ' + period);
  const lines = String(template || '').split('|').map(line => line.trim()).filter(Boolean);
  if (!lines.length) return auto;
  const dayOfYear = Math.floor((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(now.getFullYear(), 0, 0)) / 86400_000);
  const weekday = now.toLocaleDateString(zh ? (language === 'zh-TW' ? 'zh-TW' : 'zh-CN') : 'en', { weekday: 'long' });
  const date = now.toLocaleDateString(zh ? (language === 'zh-TW' ? 'zh-TW' : 'zh-CN') : 'en', { month: 'long', day: 'numeric' });
  return lines[dayOfYear % lines.length]
    .replace(/\{(?:时段|時段|period)\}/g, index === 0 && zh ? '深夜' : period)
    .replace(/\{(?:星期|weekday)\}/g, weekday)
    .replace(/\{(?:日期|date)\}/g, date)
    .slice(0, 120);
}

const poolTone = name => (/gemini/i.test(name) ? 'gem' : /claude/i.test(name) ? 'cla' : 'oth');
const ACCENTS = { blue: '#3b82f6', green: '#22c55e', amber: '#f59e0b', rose: '#ef4444', violet: '#a855f7', teal: '#14b8a6' };
const HEAT_WEEKS = 53;
const SHARE_SLOTS = 4;

// Token share by model family for this week, this month and all time. Each model uses the same dot
// colour as in the model picker; models that share one are told apart by lighter shades, in all-time order.
export function modelShares(usage, today, view, formatTokens, otherLabel = 'Other') {
  const weekStart = (() => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return d.toISOString().slice(0, 10); })();
  const month = today.slice(0, 7);
  const sums = { week: new Map(), month: new Map(), all: new Map() };
  const names = new Map();
  const tokensOf = m => (m.uncached || 0) + (m.cacheRead || 0) + (m.cacheWrite || 0) + (m.output || 0);
  for (const day of usage?.days || []) {
    if (day.date > today) continue;
    for (const model of day.models || []) {
      const parsed = view.splitModelName(model.name);
      const key = parsed.key || 'unknown';
      if (!names.has(key) || (parsed.isDisplay && !names.get(key).isDisplay)) names.set(key, { name: parsed.family || otherLabel, isDisplay: parsed.isDisplay });
      const tokens = tokensOf(model);
      const add = map => map.set(key, (map.get(key) || 0) + tokens);
      add(sums.all);
      if (day.date.slice(0, 7) === month) add(sums.month);
      if (day.date >= weekStart) add(sums.week);
    }
  }
  const themes = createMotionThemes();
  const shade = new Map(), seen = new Map();
  for (const [key] of [...sums.all].sort((a, b) => b[1] - a[1])) {
    const color = themes.dotColorFor(names.get(key)?.name || key);
    shade.set(key, [color, Math.min(2, seen.get(color) || 0)]);
    seen.set(color, (seen.get(color) || 0) + 1);
  }
  const shape = map => {
    const total = [...map.values()].reduce((a, b) => a + b, 0);
    if (!total) return [];
    const ranked = [...map].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const rows = ranked.slice(0, SHARE_SLOTS).map(([key, v]) => ({ name: names.get(key)?.name || key, color: shade.get(key)[0], shade: shade.get(key)[1], tokens: formatTokens(v), share: v / total }));
    const rest = ranked.slice(SHARE_SLOTS).reduce((a, [, v]) => a + v, 0);
    if (rest > 0) rows.push({ name: otherLabel, color: '', shade: 0, tokens: formatTokens(rest), share: rest / total });
    return rows.map(row => ({ ...row, pct: row.share >= 0.1 ? Math.round(row.share * 100) + '%' : (Math.round(row.share * 1000) / 10) + '%', share: Math.round(row.share * 1000) / 10 }));
  };
  return { week: shape(sums.week), month: shape(sums.month), all: shape(sums.all) };
}

// Everything the page shows, already worded and rounded. Missing sources leave their block out.
export function buildLaunchView({ prefs = {}, quotaGroups = [], usage = null, wallpaperKey = '', presentation, now = Date.now() }) {
  const language = prefs.language || 'en';
  const t = presentation.dictionaries[language] || presentation.dictionaries.en;
  const label = key => t[key] ?? presentation.dictionaries.en[key] ?? key;
  const pools = prefs.launchShowQuota === false ? [] : (Array.isArray(quotaGroups) ? quotaGroups : []).map(group => {
    const name = presentation.formatGroupTitle(group.displayName);
    const buckets = (group.buckets || []).filter(b => (b.window === '5h' || b.window === 'weekly') && Number.isFinite(b.remainingFraction))
      .sort((a, b) => (a.window === '5h' ? 0 : 1) - (b.window === '5h' ? 0 : 1));
    const fiveHour = buckets.find(b => b.window === '5h');
    const reset = fiveHour ? presentation.formatReset(fiveHour.resetTime, prefs, now) : '';
    const resetCompact = fiveHour ? presentation.formatReset(fiveHour.resetTime, { ...prefs, resetFormat: 'compact' }, now) : '';
    return {
      name, tone: poolTone(name),
      reset: reset ? label('lpResetsIn').replace('{t}', reset) : '',
      resetShort: resetCompact || '',
      rows: buckets.map(b => {
        const pace = quotaPace(b, now);
        return { label: b.window === '5h' ? label('lpFiveHours') : label('lpWeekly'),
          remaining: Math.max(0, Math.min(100, Math.round(b.remainingFraction * 100))),
          pace: pace === null ? null : Math.round(pace * 1000) / 10 };
      }),
    };
  }).filter(pool => pool.rows.length);
  const wantUsage = prefs.launchShowUsage !== false, wantHeat = prefs.launchShowHeatmap !== false, wantModels = prefs.launchShowModels !== false;
  let totals = null, heat = null, models = null;
  if (usage && (wantUsage || wantHeat || wantModels)) {
    const view = createUsagePresentation(presentation.formatTokens, presentation.escapeHtml);
    const today = view.localDay(now);
    if (wantUsage) {
      const sums = view.usageTotals(usage, today);
      const week = sums.parts.week;
      const input = week.cacheRead + week.uncached + week.cacheWrite;
      totals = { today: presentation.formatTokens(sums.today), week: presentation.formatTokens(sums.week),
        cache: input > 0 ? (Math.round(week.cacheRead / input * 1000) / 10).toFixed(1) + '%' : '—' };
    }
    if (wantModels) models = modelShares(usage, today, view, presentation.formatTokens, label('lpOtherModels'));
    if (wantHeat) {
      const columns = view.activityView(usage, { today, weeks: HEAT_WEEKS }).columns;
      heat = columns.map(column => column.cells.map(cell => (cell.future ? null
        : [cell.level, `${cell.from} · ${cell.tokens ? presentation.formatTokens(cell.tokens) : '0'}`])));
    }
  }
  const width = Number(prefs.launchPanelWidth) || 780;
  const layout = ['top-left', 'bottom-left', 'top-right', 'bottom-right'].includes(prefs.launchLayout) ? prefs.launchLayout : 'bottom-right';
  const arrangement = ['vertical', 'horizontal-compact', 'horizontal-fill'].includes(prefs.launchArrangement) ? prefs.launchArrangement : 'horizontal-fill';
  const style = ['glass', 'dock', 'split'].includes(prefs.launchStyle) ? prefs.launchStyle : 'split';
  const headerStyle = ['poster', 'poster-bottom', 'pill'].includes(prefs.launchHeaderStyle) ? prefs.launchHeaderStyle : 'poster';
  const imageEdge = prefs.launchImageEdge === 'frame' ? 'frame' : 'crisp';
  const modelsStyle = prefs.launchModelsStyle === 'horizontal' ? 'horizontal' : 'vertical';
  const infoTransparency = Number.isFinite(Number(prefs.launchInfoTransparency)) ? Math.max(0, Math.min(100, Math.round(Number(prefs.launchInfoTransparency)))) : 40;
  const panelTransparency = Number.isFinite(Number(prefs.panelTransparency)) ? Math.max(0, Math.min(100, Math.round(Number(prefs.panelTransparency)))) : 0;
  const cleanHex = v => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : '');
  const panelBgLight = cleanHex(prefs.panelBgLight);
  const panelBgDark = cleanHex(prefs.panelBgDark);
  return {
    language,
    greeting: launchGreeting(prefs.launchGreeting, new Date(now), language),
    layout, arrangement, style, headerStyle, imageEdge, modelsStyle,
    width, height: Number(prefs.launchPanelHeight) || 0,
    infoWidth: Number(prefs.launchInfoWidth) || 60,
    infoTransparency, panelTransparency, panelBgLight, panelBgDark,
    focusX: Number.isFinite(prefs.launchFocusX) ? prefs.launchFocusX : 50,
    focusY: Number.isFinite(prefs.launchFocusY) ? prefs.launchFocusY : 20,
    imageZoom: Number.isFinite(prefs.launchImageZoom) ? prefs.launchImageZoom : 100,
    accent: ACCENTS[prefs.themeColor] || ACCENTS.blue,
    wallpaperKey,
    labels: { models: label('lpModels'), other: label('lpOtherModels'), week: label('lpWeek'), periods: { week: label('lpPeriodWeek'), month: label('lpPeriodMonth'), all: label('lpPeriodAll') }, noUsage: label('lpNoUsage'), today: label('lpToday'), week: label('lpWeek'), cache: label('lpCache'), weeks: label('lpWeeks'), active: label('lpActive'),
      ahead: label('lpPaceAhead'), behind: label('lpPaceBehind') },
    pools, totals, heat, models,
  };
}

export function launchSignature(view) {
  return createHash('sha256').update(JSON.stringify(view)).digest('hex').slice(0, 16);
}

export const LAUNCH_PANEL_CSS = `
:host{all:initial;position:absolute;z-index:0;display:block;font-family:inherit;color:var(--lp-fg);pointer-events:none}
*{box-sizing:border-box}
.lp{--lp-gem:#4f86e8;--lp-cla:#d0843f;--lp-oth:#3aa67c;--lp-track:rgba(20,24,32,.08);--lp-muted:rgba(34,37,43,.66);--lp-line:rgba(20,24,32,.1);
  position:relative;display:grid;border-radius:20px;overflow:hidden;color:var(--lp-fg);font-size:12.5px;line-height:1.45;pointer-events:auto;
  background:var(--lp-bg);
  box-shadow:var(--lp-shadow,0 18px 50px -24px rgba(40,30,90,.35),0 0 0 1px var(--lp-line));
  animation:lp-in .16s cubic-bezier(.16,1,.3,1)}
@keyframes lp-in{from{opacity:0;transform:translate3d(0,4px,0)}to{opacity:1;transform:translate3d(0,0,0)}}
@media(prefers-reduced-motion:reduce){.lp{animation:none}.img-html{transition:none}}
.lp.dark{--lp-gem:#7fa8f5;--lp-cla:#e39c5c;--lp-oth:#5cc09a;--lp-track:rgba(255,255,255,.1);--lp-muted:rgba(230,232,236,.64);--lp-line:rgba(255,255,255,.09)}
.lp.st-glass,.lp.st-dock{grid-template-columns:1fr}
.lp.st-split.dir-right{grid-template-columns:minmax(0,1fr) var(--lp-infow)}
.lp.st-split.dir-left{grid-template-columns:var(--lp-infow) minmax(0,1fr)}
.lp.st-split.dir-bottom{grid-template-columns:1fr;grid-template-rows:minmax(148px,1fr) auto}
.lp.st-split.dir-top{grid-template-columns:1fr;grid-template-rows:auto minmax(148px,1fr)}
.lp.bare{grid-template-columns:1fr;width:fit-content;max-width:100%;margin:0 auto;background:var(--lp-bare-bg,transparent);backdrop-filter:var(--lp-info-blur,none);-webkit-backdrop-filter:var(--lp-info-blur,none)}
.lp.bare.arr-fill.has-heat{width:100%}
.lp.bare.arr-fill:not(.has-heat) .row3>.sbox{min-width:170px}
.lp.bare .hm{width:var(--lp-hm-w,auto);max-width:100%}
.img{position:relative;overflow:hidden}
.img-box{position:absolute;inset:0;overflow:hidden}
.img-in{position:absolute;inset:0;background-repeat:no-repeat;background-size:cover;will-change:transform}
.img-html{position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;display:block;opacity:0;transition:opacity .16s ease-out}
.img-html.is-ready{opacity:1}
.img-overlay{position:absolute;inset:0;pointer-events:none;z-index:2}
.img-scrim{position:absolute;inset:0;pointer-events:none;z-index:1}
.img-poster{position:absolute;left:14px;right:14px;z-index:2;pointer-events:none;display:flex;flex-direction:column;align-items:flex-start}
.lp>[hidden]{display:none!important}
.h-left .img-poster{align-items:flex-end;text-align:right}
.img-poster.is-top{top:12px}
.img-poster.is-bottom{bottom:12px}
.st-glass .img,.st-dock .img{position:absolute;inset:0;z-index:0}
.st-split{background:var(--lp-split-bg,var(--lp-bg));backdrop-filter:var(--lp-info-blur,none);-webkit-backdrop-filter:var(--lp-info-blur,none)}
.st-split.edge-crisp.dir-right .img-box{border-right:1px solid var(--lp-line)}
.st-split.edge-crisp.dir-left .img-box{border-left:1px solid var(--lp-line)}
.st-split.edge-crisp.dir-bottom .img-box{border-bottom:1px solid var(--lp-line)}
.st-split.edge-crisp.dir-top .img-box{border-top:1px solid var(--lp-line)}
.st-split.edge-frame{background:var(--lp-split-bg,var(--lp-bg))}
.st-split.edge-frame .img{overflow:visible;background:transparent;z-index:2}
.st-split.edge-frame .img-box{border-radius:12px;box-shadow:0 6px 18px -8px rgba(20,16,45,.26),0 0 0 1px var(--lp-line)}
.dark.st-split.edge-frame .img-box{box-shadow:0 6px 18px -8px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.14)}
.st-split.edge-frame.dir-right .img-box{inset:12px 4px 12px 12px}
.st-split.edge-frame.dir-left .img-box{inset:12px 12px 12px 4px}
.st-split.edge-frame.dir-bottom .img-box{inset:12px 12px 4px 12px}
.st-split.edge-frame.dir-top .img-box{inset:4px 12px 12px 12px}
.scrim{position:absolute;inset:0;z-index:1;pointer-events:none}
.stage{position:relative;z-index:2;display:flex;flex-direction:column;min-width:0;min-height:0}
.st-glass.arr-fill .stage,.st-dock.arr-fill .stage,.st-glass.arr-compact .stage,.st-dock.arr-compact .stage{justify-content:space-between;padding:16px;gap:10px}
.st-glass.arr-vertical .stage,.st-dock.arr-vertical .stage{display:grid;padding:14px;gap:12px;align-items:stretch}
.st-glass.arr-vertical.h-right .stage,.st-dock.arr-vertical.h-right .stage{grid-template-columns:minmax(0,1fr) var(--lp-infow)}
.st-glass.arr-vertical.h-left .stage,.st-dock.arr-vertical.h-left .stage{grid-template-columns:var(--lp-infow) minmax(0,1fr)}
.poster-slot{display:flex;flex-direction:column;justify-content:flex-start;min-width:0;pointer-events:none}
.poster-slot.is-bottom{justify-content:flex-end}
.h-left.arr-vertical .poster-slot{align-items:flex-end;text-align:right}
.poster{padding:2px 4px;max-width:100%}
.poster .greet{font-size:24px;line-height:1.18;font-weight:600;color:#fffaf0;text-shadow:0 1px 6px rgba(14,10,28,.42),0 1px 2px rgba(14,10,28,.32)}
.poster .meta{margin-top:4px;color:rgba(255,248,236,.9);text-shadow:0 1px 5px rgba(14,10,28,.45)}
.info{position:relative;z-index:2;display:flex;flex-direction:column;justify-content:flex-end;gap:10px;min-width:0}
.v-top .info{justify-content:flex-start}
.v-bottom .info{justify-content:flex-end}
.arr-compact .info{width:fit-content;max-width:100%}
.arr-compact.h-left .info{align-self:flex-start}
.arr-compact.h-right .info{align-self:flex-end}
.arr-compact.h-right .lp-pill,.arr-fill.h-right .lp-pill{align-self:flex-end}
.arr-compact.h-right .info>.poster,.arr-fill.h-right .info>.poster{align-self:flex-end;text-align:right}
.st-split.dir-right .info{padding:18px 22px 18px 18px;background:transparent}
.st-split.dir-left .info{padding:18px 18px 18px 22px;background:transparent}
.st-split.dir-bottom .info,.st-split.dir-top .info{padding:14px 18px 16px;gap:10px;background:transparent}
.st-split.edge-frame .info{background:transparent}
.bare .info{width:fit-content;max-width:100%;align-self:stretch;padding:18px 22px 20px;gap:12px;background:transparent}
.bare.arr-fill .info{width:100%}
.glass{background:var(--lp-glass-bg,rgba(255,255,255,.64));backdrop-filter:var(--lp-glass-blur,blur(18px) saturate(140%));-webkit-backdrop-filter:var(--lp-glass-blur,blur(18px) saturate(140%));border:1px solid var(--lp-glass-border,rgba(255,255,255,.68));border-radius:14px;box-shadow:var(--lp-glass-shadow,0 6px 20px -10px rgba(20,24,40,.14))}
.dark .glass{background:var(--lp-glass-bg,rgba(18,20,28,.54));border-color:var(--lp-glass-border,rgba(255,255,255,.14));box-shadow:var(--lp-glass-shadow,0 6px 20px -10px rgba(0,0,0,.38))}
.dock{background:var(--lp-dock-bg,rgba(248,246,252,.78));backdrop-filter:var(--lp-dock-blur,blur(16px) saturate(135%));-webkit-backdrop-filter:var(--lp-dock-blur,blur(16px) saturate(135%));border:1px solid var(--lp-dock-border,rgba(255,255,255,.66));border-radius:14px;box-shadow:var(--lp-dock-shadow,0 8px 22px -12px rgba(20,24,40,.18));padding:12px 14px;display:flex;flex-direction:column;gap:12px;min-width:0}
.dark .dock{background:var(--lp-dock-bg,rgba(18,20,28,.72));border-color:var(--lp-dock-border,rgba(255,255,255,.13));box-shadow:var(--lp-dock-shadow,0 8px 22px -12px rgba(0,0,0,.44))}
.lp-pill{display:inline-flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;align-self:flex-start;max-width:100%;padding:6px 12px}
.lp-pill .greet{font-size:16px;font-weight:600;color:var(--lp-fg)}
.lp-pill .meta{margin-top:0;white-space:nowrap}
.lp-shead{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap}
.lp-shead .greet{font-size:21px;font-weight:600}
.lp-shead .meta{margin-top:0;white-space:nowrap}
.row3{display:grid;gap:10px;align-items:stretch}
.row2{display:grid;gap:10px;align-items:stretch}
.st-split .row2,.st-dock .row2{gap:16px}
.st-split .row2.stacked,.st-dock .row2.stacked{gap:10px}
.st-split .row3{gap:0}
.st-split .lp-shead+.row3{border-top:1px solid var(--lp-line);padding-top:10px}
.st-dock .row3{gap:0}
.st-split .row3>.sbox,.st-dock .row3>.sbox{padding:0 14px;min-width:0}
.st-split .row3>.sbox:first-child,.st-dock .row3>.sbox:first-child{padding-left:0}
.st-split .row3>.sbox:last-child,.st-dock .row3>.sbox:last-child{padding-right:0}
.st-split .row3>.sbox+.sbox,.st-dock .row3>.sbox+.sbox{border-left:1px solid var(--lp-line)}
.st-split .row2>.sbox,.st-dock .row2>.sbox{min-width:0}
.st-split .row2:not(.stacked)>.sbox+.sbox,.st-dock .row2:not(.stacked)>.sbox+.sbox{border-left:1px solid var(--lp-line);padding-left:16px}
.st-split .row2.stacked>.sbox+.sbox,.st-dock .row2.stacked>.sbox+.sbox{border-top:1px solid var(--lp-line);padding-top:10px}
.st-dock .dock-sep{border-top:1px solid var(--lp-line);padding-top:10px}
.gbox{padding:11px 12px;display:flex;flex-direction:column;gap:8px;min-width:0}
.sbox{display:flex;flex-direction:column;gap:8px;min-width:0}
.greet{font-size:24px;line-height:1.2;font-weight:500;letter-spacing:.02em;color:var(--lp-acc);overflow-wrap:anywhere}
.meta{font-size:12px;color:var(--lp-muted);margin-top:5px;font-variant-numeric:tabular-nums}
.cap{font-size:11px;color:var(--lp-muted);letter-spacing:.04em}
.pools{display:grid;grid-template-columns:1fr;gap:8px;justify-content:flex-start;flex:1}
.pl{display:flex;flex-direction:column;gap:3px;min-width:0}
.pl-h{display:flex;justify-content:space-between;align-items:center;gap:8px;white-space:nowrap;font-size:12px;font-weight:500}
.dot{display:inline-block;width:6.5px;height:6.5px;border-radius:50%;margin-right:5px;vertical-align:1px}
.row{display:grid;grid-template-columns:26px 1fr 32px;gap:6px;align-items:center;font-size:11px;min-width:0}
.row .cap{font-size:10.5px;white-space:nowrap}
.row .pct{text-align:right;font-weight:500;font-variant-numeric:tabular-nums;font-size:11px;white-space:nowrap}
.barw{position:relative;height:4px}
.bar{height:4px;border-radius:4px;background:var(--lp-track);overflow:hidden}
.bar i{display:block;height:100%;border-radius:4px}
.tick{position:absolute;top:0;width:2px;height:100%;transform:translateX(-50%)}
.hm{display:flex;flex-direction:column;gap:6px;flex:1;justify-content:space-between}
.hm-cap{display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap}
.urow{display:inline-flex;gap:12px;white-space:nowrap}
.arr-fill .urow,.arr-compact .urow{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 6px;font-size:11px}
.urow b{font-weight:500;font-variant-numeric:tabular-nums;margin-left:4px;color:var(--lp-fg)}
.kpi-strip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.kpi-strip>div{display:flex;flex-direction:column;gap:1px;min-width:0}
.kpi-strip b{font-size:12.5px;line-height:1.2;font-weight:600;font-variant-numeric:tabular-nums;color:var(--lp-fg);white-space:nowrap}
.kpi-strip .cap{font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kpi-top{border-bottom:1px solid var(--lp-line);padding-bottom:7px;margin-bottom:1px}
.ufoot{border-top:1px solid var(--lp-line);padding-top:8px;margin-top:2px}
.uonly{display:flex;align-items:center}
.uonly .kpi-strip{width:100%}
.ms{display:flex;flex-direction:column;gap:7px;flex:1}
.ms-h{display:flex;justify-content:space-between;align-items:center;gap:4px}
.ms-h .cap{white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}
.seg{display:inline-flex;padding:2px;border-radius:999px;border:1px solid var(--lp-line);background:color-mix(in srgb,var(--lp-bg) 55%,transparent);flex-shrink:0}
.seg button{all:unset;cursor:pointer;font-size:10.5px;line-height:1;padding:3px 7px;border-radius:999px;color:var(--lp-muted);white-space:nowrap}
.seg button[aria-pressed="true"]{background:var(--lp-bg);color:var(--lp-fg);box-shadow:0 1px 2px rgba(0,0,0,.08),0 0 0 1px var(--lp-line)}
.seg button:focus-visible{outline:2px solid var(--lp-acc);outline-offset:1px}
.ms-vwrap{display:flex;align-items:stretch;flex:1;min-height:80px}
.ms-vbar{width:9px;border-radius:5px;overflow:hidden;display:flex;flex-direction:column;gap:2px;background:var(--lp-track);flex-shrink:0}
.ms-vbar i{display:block;width:100%;border-radius:2px}
.ms-links{width:16px;align-self:stretch;flex-shrink:0;display:block}
.ms-vlegend{display:flex;flex-direction:column;flex:1;min-width:0}
.ms-vrow{flex:1;display:flex;align-items:center;gap:5px;min-width:0;font-size:11px}
.ms-vrow em{font-style:normal;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.ms-vrow b{font-weight:500;font-variant-numeric:tabular-nums}
.ms-bar{display:flex;gap:2px;height:6px;border-radius:4px;overflow:hidden;background:var(--lp-track)}
.ms-bar i{display:block;height:100%}
.ms-inline{display:flex;flex-direction:column;gap:3px;height:35px;overflow:hidden}
.ms-inline span{display:flex;align-items:center;gap:5px;min-width:0;font-size:11px;line-height:16px}
.ms-inline em{font-style:normal;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.ms-inline b{font-weight:500;font-variant-numeric:tabular-nums;color:var(--lp-fg);white-space:nowrap;flex-shrink:0;display:inline-flex;align-items:center;gap:6px}
.ms-inline .ms-tok{color:var(--lp-muted);font-weight:400;font-style:normal;text-align:right}
.ms-inline .ms-pct{font-style:normal;display:inline-block;min-width:26px;text-align:right;font-variant-numeric:tabular-nums}
.ms-empty{color:var(--lp-muted)}
.grid{display:grid;grid-template-rows:repeat(7,auto);grid-auto-flow:column;gap:2.5px}
.grid i{display:block;aspect-ratio:1;border-radius:max(2.5px,18%)}
.lp-tip{position:fixed;top:0;left:0;z-index:9999;pointer-events:none;box-sizing:border-box;width:max-content;max-width:min(320px,calc(100vw - 16px));padding:6px 8px;border-radius:7px;border:1px solid var(--lp-tip-border,rgba(20,24,32,.14));background:var(--lp-tip-bg,rgba(255,255,255,.95));color:var(--lp-tip-fg,#1f2229);box-shadow:0 4px 14px rgba(20,24,40,.16),0 1px 2px rgba(20,24,40,.08);font-size:11px;line-height:1.4;font-variant-numeric:tabular-nums;backdrop-filter:var(--lp-tip-blur,blur(10px));-webkit-backdrop-filter:var(--lp-tip-blur,blur(10px))}
.lp-tip.dark{border-color:var(--lp-tip-border,rgba(255,255,255,.16));background:var(--lp-tip-bg,rgba(26,28,36,.95));color:var(--lp-tip-fg,#ebebeb);box-shadow:0 4px 14px rgba(0,0,0,.42),0 1px 2px rgba(0,0,0,.24)}
.lp-tip[hidden]{display:none}
.lp-tip-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
.lp-tip-title{font-weight:500;white-space:nowrap}
.lp-tip-title.muted{font-weight:400;opacity:.72}
.lp-tip-meta{font-size:11px;opacity:.72;white-space:nowrap}
.lp-tip-meta.bold{font-weight:600;opacity:1}
.lp-tip-rows{display:flex;flex-direction:column;gap:3px;margin-top:5px;padding-top:5px;border-top:1px solid rgba(128,128,140,.2)}
.lp-tip-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}
.lp-tip-k{display:inline-flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.82}
.lp-tip-dot{width:6px;height:6px;border-radius:50%;flex:none}
.lp-tip-v{flex:none;display:inline-flex;align-items:center;gap:6px;font-weight:500;white-space:nowrap;font-variant-numeric:tabular-nums}
.lp-tip-sub{font-weight:400;opacity:.68;text-align:right}
.lp-tip-pct{display:inline-block;min-width:26px;text-align:right}
`;

// Runs in the host page. It is serialized into the deck bundle, so it uses no imports.
export function createLaunchPanelRuntime(cssText, findFooters = () => []) {
  let view = null, sig = '', wallpaper = { key: '', kind: '', url: '' };
  let host = null, scope = null, restorePosition = null, rendered = '', footers = [], resize = null;
  let pageObserver = null, checkQueued = false, hiddenNative = [], modelPeriod = 'week';
  let rootLp = null, imgEl = null, imgInEl = null, imgOverlayEl = null, scrimEl = null, uiWrapEl = null, tipEl = null, tipTarget = null;
  let htmlFrame = null, htmlFrameKey = '', htmlRevealTimer = 0;
  let htmlSrcdocCache = { key: '', html: '' };
  let settleRaf = 0, settleTries = 0;
  const tints = new Map();
  let analyzing = '';
  const tipAttr = spec => ` data-lp-tip="${esc(JSON.stringify(spec))}"`;
  const renderTipHtml = raw => {
    try {
      const spec = JSON.parse(raw);
      if (!spec || typeof spec !== 'object') return '';
      if (spec.plain) return `<div>${esc(spec.plain)}</div>`;
      let out = '';
      if (spec.title || spec.meta) {
        out += `<div class="lp-tip-head">${spec.title ? `<span class="lp-tip-title${spec.boldMeta ? ' muted' : ''}">${esc(spec.title)}</span>` : ''}${spec.meta ? `<span class="lp-tip-meta${spec.boldMeta ? ' bold' : ''}">${esc(spec.meta)}</span>` : ''}</div>`;
      }
      if (Array.isArray(spec.rows) && spec.rows.length) {
        out += `<div class="lp-tip-rows">${spec.rows.map(r => `<div class="lp-tip-row"><span class="lp-tip-k">${r.color ? `<span class="lp-tip-dot" style="background:${esc(r.color)}"></span>` : ''}${esc(r.label)}</span>${(r.sub || r.value) ? `<span class="lp-tip-v">${r.sub ? `<span class="lp-tip-sub">${esc(r.sub)}</span>` : ''}${r.value ? `<span class="lp-tip-pct">${esc(r.value)}</span>` : ''}</span>` : ''}</div>`).join('')}</div>`;
      }
      return out;
    } catch { return ''; }
  };
  const hideTip = () => { tipTarget = null; if (tipEl) tipEl.hidden = true; };
  const placeTipAtCursor = (event, target) => {
    if (!tipEl || tipEl.hidden) return;
    const tw = tipEl.offsetWidth || 160, th = tipEl.offsetHeight || 32, pad = 8;
    let left, top;
    if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      left = event.clientX + 12;
      top = event.clientY + 14;
      if (left + tw + pad > window.innerWidth) left = Math.max(pad, event.clientX - tw - 10);
      if (top + th + pad > window.innerHeight) top = Math.max(pad, event.clientY - th - 10);
    } else {
      const tr = target.getBoundingClientRect();
      left = Math.max(pad, Math.min(window.innerWidth - tw - pad, tr.left));
      top = Math.min(window.innerHeight - th - pad, tr.bottom + 6);
    }
    tipEl.style.left = Math.round(left) + 'px';
    tipEl.style.top = Math.round(top) + 'px';
  };
  const showTip = (target, event) => {
    if (!tipEl || !target) return;
    const raw = target.getAttribute('data-lp-tip');
    if (!raw) { hideTip(); return; }
    if (tipTarget !== target) {
      tipTarget = target;
      const html = renderTipHtml(raw);
      if (!html) { hideTip(); return; }
      tipEl.innerHTML = html;
      const tipDark = Boolean(rootLp?.classList.contains('dark'));
      tipEl.classList.toggle('dark', tipDark);
      if (view) {
        const popOp = 100 - clamp(Number.isFinite(Number(view.panelTransparency)) ? Number(view.panelTransparency) : 0, 0, 100);
        const popAlphaNum = popOp / 100;
        const popAlpha = popAlphaNum.toFixed(2);
        const rawBg = tipDark ? view.panelBgDark : view.panelBgLight;
        let tipBase = tipDark ? [26, 28, 36] : [255, 255, 255];
        let effTipDark = tipDark;
        const hasCustomBg = typeof rawBg === 'string' && /^#[0-9a-f]{6}$/i.test(rawBg);
        if (hasCustomBg) {
          tipBase = hexRgb(rawBg);
          const bgBase = tipDark ? [26, 27, 30] : [255, 255, 255];
          const compR = tipBase[0] * popAlphaNum + bgBase[0] * (1 - popAlphaNum);
          const compG = tipBase[1] * popAlphaNum + bgBase[1] * (1 - popAlphaNum);
          const compB = tipBase[2] * popAlphaNum + bgBase[2] * (1 - popAlphaNum);
          const compDark = (0.2126 * compR + 0.7152 * compG + 0.0722 * compB) / 255 < 0.5;
          if (popOp >= 35 && compDark !== tipDark) effTipDark = compDark;
          else if (popOp >= 65) effTipDark = compDark;
        }
        const tipBg = popOp === 0 ? 'transparent' : (popOp === 100 && !hasCustomBg ? '' : `rgba(${tipBase.join(',')},${popAlpha})`);
        tipEl.style.setProperty('--lp-tip-bg', tipBg || '');
        tipEl.style.setProperty('--lp-tip-fg', effTipDark ? '#ebebeb' : '#1f2229');
        tipEl.style.setProperty('--lp-tip-border', effTipDark ? 'rgba(255,255,255,.16)' : 'rgba(20,24,32,.14)');
        tipEl.style.setProperty('--lp-tip-blur', popOp === 0 ? 'none' : 'blur(10px)');
      } else {
        for (const prop of ['--lp-tip-bg', '--lp-tip-fg', '--lp-tip-border', '--lp-tip-blur']) tipEl.style.removeProperty(prop);
      }
    }
    tipEl.hidden = false;
    placeTipAtCursor(event, target);
  };
  const decodeBase64Utf8 = b64 => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  };
  const decodedHtmlFor = (key, url) => {
    if (htmlSrcdocCache.key === key) return htmlSrcdocCache.html;
    const comma = url.indexOf(',');
    const html = comma >= 0 ? decodeBase64Utf8(url.slice(comma + 1)) : '';
    htmlSrcdocCache = { key, html };
    return html;
  };
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const mix = (a, b, t) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));
  const rgb = a => `rgb(${a.join(',')})`;
  const saturate = (a, k) => { const m = (a[0] + a[1] + a[2]) / 3; return a.map(v => clamp(m + (v - m) * k, 0, 255)); };
  const hexRgb = hex => { const n = parseInt(String(hex).slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // The host's own logo and greeting sit above the input box. Hide what is purely decorative there
  // (no buttons, links or fields), keeping its space so nothing else moves.
  const showNative = (keep = new Set()) => {
    for (const [el, previous] of hiddenNative) if (!keep.has(el)) el.style.visibility = previous;
    hiddenNative = hiddenNative.filter(([el]) => keep.has(el));
  };
  const hideNative = (box, owner) => {
    const limit = box.getBoundingClientRect().top + 1;
    const found = new Set();
    for (let node = box; node && node !== owner; node = node.parentElement) {
      for (const sibling of node.parentElement?.children || []) {
        if (sibling === node || sibling === host || sibling.contains(box) || sibling.matches('script,style,template')) continue;
        const rect = sibling.getBoundingClientRect();
        if (!rect.height || rect.bottom > limit) continue;
        const control = 'button,input,textarea,select,a[href],[role="button"],[role="link"],[role="listbox"],[role="menu"],[role="option"],[role="menuitem"],[role="dialog"],[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
        if (sibling.matches(control) || sibling.querySelector(control)) continue;
        found.add(sibling);
      }
    }
    showNative(found);
    const known = new Set(hiddenNative.map(([el]) => el));
    for (const el of found) {
      if (known.has(el)) continue;
      hiddenNative.push([el, el.style.visibility]);
      el.style.visibility = 'hidden';
    }
  };
  let htmlFrameVisible = true;
  const syncHtmlFrameVisibility = visible => {
    htmlFrameVisible = Boolean(visible);
    try {
      htmlFrame?.contentWindow?.postMessage({ type: 'agy-wp-visibility', visible: htmlFrameVisible && !document.hidden }, '*');
    } catch {}
  };
  const clearHtmlReveal = () => {
    if (htmlRevealTimer) { clearTimeout(htmlRevealTimer); htmlRevealTimer = 0; }
  };
  const cancelSettle = () => {
    if (settleRaf) { cancelAnimationFrame(settleRaf); settleRaf = 0; }
    settleTries = 0;
  };
  const scheduleSettle = () => {
    if (settleRaf || settleTries >= 8) return;
    settleTries += 1;
    settleRaf = requestAnimationFrame(() => {
      settleRaf = 0;
      if (!view) return;
      try { footers = findFooters(); } catch { footers = []; }
      render();
    });
  };
  // Park the panel in-place while leaving New Conversation on the same scope so
  // live HTML5 wallpapers stay decoded and resume instantaneously on return.
  const hide = (keepSettle = false) => {
    if (!keepSettle) cancelSettle();
    hideTip();
    if (host) host.style.display = 'none';
    syncHtmlFrameVisibility(false);
    showNative();
  };
  const remove = () => {
    cancelSettle();
    clearHtmlReveal();
    showNative();
    resize?.disconnect();
    resize = null;
    htmlFrame?.remove();
    htmlFrame = null;
    htmlFrameKey = '';
    htmlFrameVisible = true;
    rootLp = imgEl = imgInEl = imgOverlayEl = scrimEl = uiWrapEl = tipEl = tipTarget = null;
    host?.remove();
    host = null;
    if (scope && restorePosition !== null) scope.style.position = restorePosition;
    scope = null;
    restorePosition = null;
    rendered = '';
  };
  // Dominant saturated colour of the picture; transparent and near-white or near-black pixels are ignored.
  const analyze = (key, url) => {
    if (!key || tints.has(key) || analyzing === key) return;
    analyzing = key;
    const img = new Image();
    img.onload = () => {
      let color = null;
      try {
        const w = 48, h = Math.max(8, Math.round(48 * img.naturalHeight / img.naturalWidth));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data;
        const sample = (x0, x1, y0, y1) => {
          let r = 0, g = 0, b = 0, weight = 0;
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const p = (y * w + x) * 4;
              if (d[p + 3] < 128) continue;
              const max = Math.max(d[p], d[p + 1], d[p + 2]), min = Math.min(d[p], d[p + 1], d[p + 2]);
              const light = (0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]) / 255;
              if (light < 0.12 || light > 0.92) continue;
              const sat = max ? (max - min) / max : 0;
              const wt = sat * sat + 0.02;
              r += d[p] * wt; g += d[p + 1] * wt; b += d[p + 2] * wt; weight += wt;
            }
          }
          return weight ? [r / weight, g / weight, b / weight] : null;
        };
        const main = sample(0, w, 0, h);
        if (main) color = {
          main,
          right: sample(Math.floor(w * 0.7), w, 0, h) || main,
          left: sample(0, Math.max(1, Math.ceil(w * 0.3)), 0, h) || main,
          bottom: sample(0, w, Math.floor(h * 0.7), h) || main,
        };
      } catch {}
      tints.set(key, color);
      if (analyzing === key) analyzing = '';
      render();
    };
    img.onerror = () => { tints.set(key, null); if (analyzing === key) analyzing = ''; render(); };
    img.src = url;
  };
  const backgroundOf = el => {
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const match = getComputedStyle(node).backgroundColor.match(/rgba?\(([^)]+)\)/);
      if (!match) continue;
      const [r, g, b, a = 1] = match[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      if (a > 0.5) return [r, g, b];
    }
    return matchMedia('(prefers-color-scheme: dark)').matches ? [26, 27, 30] : [255, 255, 255];
  };
  const newConversationBox = () => {
    for (const box of document.querySelectorAll('[data-testid="agent-input-box"]')) {
      if (box.closest('[data-testid="conversation-view"], [data-side-panel-composer], [data-testid="subagent-tab-composer"], [data-testid="side-question-tab-content"], [data-testid="voice-dock-composer"]')) continue;
      if (box.closest('[data-media-drop-scope]')) return box;
    }
    return null;
  };
  const surface = () => {
    const item = footers.find(entry => !entry.hasView && entry.primary) || footers.find(entry => !entry.hasView);
    const box = item?.footer.closest('[data-testid="agent-input-box"]') || newConversationBox();
    const owner = box?.closest('[data-media-drop-scope]');
    return box && owner ? { box, owner } : null;
  };
  const paint = (v, layout, arrangement, styleMode, dark, bg, minHeight, fitWeeks = 0) => {
    const hasImage = Boolean(v.wallpaperKey && wallpaper.key === v.wallpaperKey && wallpaper.url);
    const isHtml = hasImage && wallpaper.kind === 'html';
    const isLeft = layout === 'top-left' || layout === 'bottom-left';
    const isTop = layout === 'top-left' || layout === 'top-right';
    const isFill = arrangement === 'horizontal-fill';
    const isCompactH = arrangement === 'horizontal-compact';
    const isVertical = arrangement === 'vertical';
    const isRowBand = isFill || (hasImage && isCompactH && (styleMode === 'glass' || styleMode === 'dock'));
    const splitDir = isFill ? (isTop ? 'top' : 'bottom') : (isLeft ? 'left' : 'right');
    const palette = hasImage && !isHtml ? tints.get(wallpaper.key) : null;
    const mainColor = palette?.main || (Array.isArray(palette) ? palette : null);
    const edgeColor = styleMode === 'split'
      ? (splitDir === 'right' ? palette?.right : splitDir === 'left' ? palette?.left : palette?.bottom) || mainColor
      : mainColor;
    const base = saturate(mainColor || hexRgb(v.accent), 1.18);
    const edge = saturate(edgeColor || hexRgb(v.accent), 1.18);
    const infoAlpha = (100 - clamp(Number.isFinite(v.infoTransparency) ? v.infoTransparency : 40, 0, 100)) / 100;
    const tint = mix(edge, bg, dark ? 0.52 : 0.56), tint2 = mix(base, bg, dark ? 0.78 : 0.80);
    const acc = dark ? mix(base, [255, 255, 255], 0.25) : mix(base, [0, 0, 0], 0.22);
    const fg = dark ? [230, 232, 236] : [34, 37, 43];
    const deep = mix(base, [0, 0, 0], dark ? 0 : 0.1);
    const ramp = [0.62, 0.42, 0.22, 0.02].map(t => rgb(mix(deep, bg, t)));
    const empty = dark ? 'rgba(255,255,255,.07)' : 'rgba(40,30,80,.07)';
    const now = new Date();
    const locale = v.language === 'zh-TW' ? 'zh-TW' : String(v.language).startsWith('zh') ? 'zh-CN' : 'en';
    const time = now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    const date = now.toLocaleDateString(locale, { month: 'long', day: 'numeric', weekday: 'long' });
    const isGlass = hasImage && styleMode === 'glass';
    const isDock = hasImage && styleMode === 'dock';
    const isOverlayStyle = isGlass || isDock;
    const isSplit = hasImage && styleMode === 'split';
    const headerStyle = ['poster', 'poster-bottom', 'pill'].includes(v.headerStyle) ? v.headerStyle : 'poster';
    const imageEdge = v.imageEdge === 'frame' ? 'frame' : 'crisp';
    const infoW = clamp(v.infoWidth, 18, 76);
    const fx = clamp(Number.isFinite(v.focusX) ? v.focusX : 50, 0, 100);
    const fy = clamp(Number.isFinite(v.focusY) ? v.focusY : 20, 0, 100);
    const zoom = clamp(Number.isFinite(v.imageZoom) ? v.imageZoom : 100, 100, 300) / 100;
    const arrCls = isFill ? 'arr-fill' : isCompactH ? 'arr-compact' : 'arr-vertical';
    const cornerCls = `${isLeft ? 'h-left' : 'h-right'} ${isTop ? 'v-top' : 'v-bottom'} ${arrCls}`;
    const cls = hasImage ? `st-${styleMode} ${cornerCls}${isSplit ? ` dir-${splitDir} edge-${imageEdge}` : ''}` : `bare ${cornerCls}${v.heat?.length ? ' has-heat' : ''}`;
    const glassRgb = dark ? '18,20,28' : '255,255,255';
    const dockRgb = dark ? '18,20,28' : '248,246,252';
    const bareBgCss = infoAlpha === 0 ? 'transparent' : infoAlpha === 1 ? rgb(bg) : `rgba(${bg.join(',')},${infoAlpha.toFixed(2)})`;
    const splitBgCss = bareBgCss;
    const infoBlurCss = infoAlpha > 0 && infoAlpha < 1 ? 'blur(16px) saturate(135%)' : 'none';
    const glassBgCss = infoAlpha === 0 ? 'transparent' : `rgba(${glassRgb},${infoAlpha.toFixed(2)})`;
    const glassBorderCss = infoAlpha === 0 ? 'transparent' : (dark ? `rgba(255,255,255,${(0.14 * Math.min(1, infoAlpha * 1.4)).toFixed(2)})` : `rgba(255,255,255,${(0.68 * Math.min(1, infoAlpha * 1.3)).toFixed(2)})`);
    const glassShadowCss = infoAlpha === 0 ? 'none' : (dark ? `0 6px 20px -10px rgba(0,0,0,${(0.38 * infoAlpha).toFixed(2)})` : `0 6px 20px -10px rgba(20,24,40,${(0.14 * infoAlpha).toFixed(2)})`);
    const glassBlurCss = infoAlpha > 0 && infoAlpha < 1 ? 'blur(18px) saturate(140%)' : 'none';
    const dockBgCss = infoAlpha === 0 ? 'transparent' : `rgba(${dockRgb},${infoAlpha.toFixed(2)})`;
    const dockBorderCss = infoAlpha === 0 ? 'transparent' : (dark ? `rgba(255,255,255,${(0.13 * Math.min(1, infoAlpha * 1.4)).toFixed(2)})` : `rgba(255,255,255,${(0.66 * Math.min(1, infoAlpha * 1.3)).toFixed(2)})`);
    const dockShadowCss = infoAlpha === 0 ? 'none' : (dark ? `0 8px 22px -12px rgba(0,0,0,${(0.44 * infoAlpha).toFixed(2)})` : `0 8px 22px -12px rgba(20,24,40,${(0.18 * infoAlpha).toFixed(2)})`);
    const dockBlurCss = infoAlpha > 0 && infoAlpha < 1 ? 'blur(16px) saturate(135%)' : 'none';
    const lpShadowCss = !hasImage
      ? (infoAlpha === 0 ? 'none' : `0 12px 32px -16px rgba(20,24,40,${(0.24 * infoAlpha).toFixed(2)}),0 0 0 1px rgba(${dark ? '255,255,255' : '20,24,32'},${(0.10 * infoAlpha).toFixed(2)})`)
      : '0 18px 50px -24px rgba(40,30,90,.35),0 0 0 1px var(--lp-line)';
    const minHeightProp = minHeight > 0 ? `;min-height:${minHeight}px` : '';
    const lpStyle = `--lp-bg:${rgb(bg)};--lp-fg:${rgb(fg)};--lp-tint:${rgb(tint)};--lp-tint2:${rgb(tint2)};--lp-acc:${rgb(acc)};--lp-veil:${rgb(mix(base, bg, dark ? 0.82 : 0.86))};--lp-infow:${infoW}%;--lp-bare-bg:${bareBgCss};--lp-split-bg:${splitBgCss};--lp-info-blur:${infoBlurCss};--lp-glass-bg:${glassBgCss};--lp-glass-border:${glassBorderCss};--lp-glass-shadow:${glassShadowCss};--lp-glass-blur:${glassBlurCss};--lp-dock-bg:${dockBgCss};--lp-dock-border:${dockBorderCss};--lp-dock-shadow:${dockShadowCss};--lp-dock-blur:${dockBlurCss};--lp-shadow:${lpShadowCss}${minHeightProp}`;

    const posterHtml = `<div class="poster"><div class="greet">${esc(v.greeting)}</div><div class="meta">${esc(time)} · ${esc(date)}</div></div>`;
    const pillHtml = `<div class="glass lp-pill"><div class="greet">${esc(v.greeting)}</div><div class="meta">${esc(time)} · ${esc(date)}</div></div>`;
    const splitHeadHtml = `<div class="lp-shead"><div class="greet">${esc(v.greeting)}</div><div class="meta">${esc(time)} · ${esc(date)}</div></div>`;

    let poolsHtml = '';
    if (v.pools.length) {
      poolsHtml += `<div class="pools">`;
      for (const pool of v.pools) {
        const color = `var(--lp-${pool.tone})`;
        poolsHtml += `<div class="pl"><div class="pl-h"><span><span class="dot" style="background:${color}"></span>${esc(pool.name)}</span><span class="cap">${esc(pool.resetShort || pool.reset)}</span></div>`;
        for (const row of pool.rows) {
          let marker = '', paceText = '';
          if (row.pace !== null) {
            const diff = Math.round(row.remaining - row.pace);
            paceText = (diff >= 0 ? v.labels.ahead : v.labels.behind).replace('{n}', String(Math.abs(diff)));
            if (row.pace >= row.remaining) marker = `<i class="tick" style="left:${row.pace}%;background:${color}"></i>`;
          }
          const gap = row.pace !== null && row.pace < row.remaining
            ? `-webkit-mask-image:linear-gradient(90deg,#000 calc(${row.pace}% - 1px),transparent calc(${row.pace}% - 1px),transparent calc(${row.pace}% + 1px),#000 calc(${row.pace}% + 1px));mask-image:linear-gradient(90deg,#000 calc(${row.pace}% - 1px),transparent calc(${row.pace}% - 1px),transparent calc(${row.pace}% + 1px),#000 calc(${row.pace}% + 1px))` : '';
          const rowTip = paceText ? tipAttr({ plain: paceText }) : '';
          poolsHtml += `<div class="row"${rowTip}><span class="cap">${esc(row.label)}</span><div class="barw"><div class="bar" style="${gap}"><i style="width:${row.remaining}%;background:${color}"></i></div>${marker}</div><span class="pct">${row.remaining}%</span></div>`;
        }
        poolsHtml += `</div>`;
      }
      poolsHtml += `</div>`;
    }
    let modelsHtml = '';
    if (v.models) {
      const colorOf = row => !row.color ? (dark ? 'rgba(255,255,255,.22)' : 'rgba(40,30,80,.18)') : rgb(mix(hexRgb(row.color), bg, row.shade * 0.32));
      const rows = v.models[modelPeriod] || [];
      const periodSeg = `<span class="seg" role="group" aria-label="${esc(v.labels.models)}">${['week', 'month', 'all'].map(period => `<button type="button" data-period="${period}" aria-pressed="${period === modelPeriod}">${esc(v.labels.periods[period])}</button>`).join('')}</span>`;
      modelsHtml += `<div class="ms">`;
      if (rows.length) {
        const shortName = raw => String(raw || '').replace(/^(?:Gemini\s+[\d.]+\s+|Claude\s+|GPT-[\d.]+\s+)/i, '').trim() || raw;
        const intPct = row => `${Math.round(Number(row.share) || 0)}%`;
        const periodLabel = v.labels.periods[modelPeriod] || '';
        const tipTitle = String(v.language).startsWith('zh') ? `${v.labels.models}（${periodLabel}）` : `${v.labels.models} (${periodLabel})`;
        const allModelRows = rows.map(row => ({ color: colorOf(row), label: shortName(row.name), sub: row.tokens, value: intPct(row) }));
        const barTip = tipAttr({ title: tipTitle, rows: allModelRows });
        if (v.modelsStyle === 'horizontal') {
          const bar = `<div class="ms-bar"${barTip}>${rows.map(row => `<i style="flex:${Math.max(row.share, 0.6)};background:${colorOf(row)}"></i>`).join('')}</div>`;
          const nonZero = rows.filter(r => r.share >= 0.5);
          const shown = nonZero.length ? nonZero : rows;
          modelsHtml += `<div class="ms-h"><span class="cap">${esc(v.labels.models)}</span>${periodSeg}</div>${bar}<div class="ms-inline">${shown.map(row => `<span class="cap"><span class="dot" style="background:${colorOf(row)};margin:0"></span><em>${esc(shortName(row.name))}</em><b><i class="ms-tok">${esc(row.tokens)}</i><i class="ms-pct">${esc(intPct(row))}</i></b></span>`).join('')}</div>`;
        } else {
          modelsHtml += `<div class="ms-h"><span class="cap">${esc(v.labels.models)}</span>${periodSeg}</div>`;
          const weights = rows.map(row => Math.max(row.share, 3));
          const totalW = weights.reduce((a, b) => a + b, 0) || 1;
          let cum = 0;
          const paths = rows.map((row, i) => {
            const w = weights[i];
            const y1 = ((cum + w / 2) / totalW) * 100;
            cum += w;
            const y2 = ((i + 0.5) / rows.length) * 100;
            return `<path d="M 0 ${y1.toFixed(2)} C 9 ${y1.toFixed(2)}, 9 ${y2.toFixed(2)}, 18 ${y2.toFixed(2)}" fill="none" stroke="${colorOf(row)}" stroke-opacity="0.55" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
          }).join('');
          modelsHtml += `<div class="ms-vwrap"><div class="ms-vbar"${barTip}>${rows.map((row, i) => `<i style="flex:${weights[i]};background:${colorOf(row)}"></i>`).join('')}</div><svg class="ms-links" viewBox="0 0 18 100" preserveAspectRatio="none" aria-hidden="true">${paths}</svg><div class="ms-vlegend">${rows.map(row => `<span class="ms-vrow cap"><span class="dot" style="background:${colorOf(row)};margin:0"></span><em>${esc(row.name)}</em><b>${esc(row.pct)}</b></span>`).join('')}</div></div>`;
        }
      } else modelsHtml += `<div class="ms-h"><span class="cap">${esc(v.labels.models)}</span>${periodSeg}</div><div class="cap ms-empty">${esc(v.labels.noUsage)}</div>`;
      modelsHtml += `</div>`;
    }
    const usageRow = v.totals ? `<span class="urow cap"><span>${esc(v.labels.today)}<b>${esc(v.totals.today)}</b></span><span>${esc(v.labels.week)}<b>${esc(v.totals.week)}</b></span><span>${esc(v.labels.cache)}<b>${esc(v.totals.cache)}</b></span></span>` : '';
    const kpiHtml = v.totals ? `<div class="kpi-strip"><div><b>${esc(v.totals.today)}</b><span class="cap">${esc(v.labels.today)}</span></div><div><b>${esc(v.totals.week)}</b><span class="cap">${esc(v.labels.week)}</span></div><div><b>${esc(v.totals.cache)}</b><span class="cap">${esc(v.labels.cache)}</span></div></div>` : '';
    let heatHtml = '';
    const cardW = host?.offsetWidth || v.width;
    const sideInfoWidth = hasImage
      ? Math.max(120, Math.round(cardW * infoW / 100) - 36)
      : Math.min(Math.max(120, cardW - 36), isVertical ? 360 : 440);
    if (v.heat?.length) {
      const infoWidth = isRowBand
        ? (isCompactH ? Math.min(240, Math.max(140, Math.round(cardW * 0.34))) : Math.max(120, Math.round(cardW * 0.42) - 24))
        : sideInfoWidth;
      const weeks = clamp(fitWeeks || Math.round((infoWidth + 3) / (isRowBand ? 12.5 : 13.5)), 8, v.heat.length);
      const columns = v.heat.slice(-weeks);
      const active = columns.flat().filter(cell => cell && cell[0] > 0).length;
      const caption = (usageRow && infoWidth < 420 ? v.labels.weeks : v.labels.weeks + ' · ' + v.labels.active).replace('{n}', String(weeks)).replace('{d}', String(active));
      const gridHtml = `<div class="grid" style="grid-template-columns:repeat(${weeks},minmax(0,1fr))">${columns.map(column => column.map(cell => {
        if (!cell) return '<i style="visibility:hidden"></i>';
        const parts = String(cell[1] || '').split(' · ');
        const cellTip = tipAttr({ plain: parts.filter(Boolean).join('  ') });
        return `<i${cellTip} style="background:${cell[0] ? ramp[cell[0] - 1] : empty}"></i>`;
      }).join('')).join('')}</div>`;
      if (isRowBand) {
        heatHtml += `<div class="hm">${usageRow}${gridHtml}<span class="cap">${esc(caption)}</span></div>`;
      } else {
        const hmW = !hasImage ? ` style="--lp-hm-w:${Math.min(Math.max(220, weeks * 13), 420)}px"` : '';
        heatHtml += `<div class="hm"${hmW}><div class="hm-cap"><span class="cap">${esc(caption)}</span>${usageRow}</div>${gridHtml}</div>`;
      }
    } else if (kpiHtml) {
      // No heatmap: place 3-column KPI strip at top of model share (preferred), bottom of quota, or alone.
      if (modelsHtml) {
        modelsHtml = `<div class="kpi-top">${kpiHtml}</div>` + modelsHtml;
      } else if (poolsHtml) {
        poolsHtml += `<div class="ufoot">${kpiHtml}</div>`;
      } else {
        heatHtml += `<div class="uonly">${kpiHtml}</div>`;
      }
    }
    const boxCls = isGlass ? 'glass gbox' : 'sbox';
    let bodyHtml = '';
    if (isRowBand) {
      const blocks = isCompactH ? [
        poolsHtml && ['minmax(160px,195px)', `<div class="${boxCls}">${poolsHtml}</div>`],
        modelsHtml && ['minmax(145px,175px)', `<div class="${boxCls}">${modelsHtml}</div>`],
        heatHtml && ['minmax(190px,240px)', `<div class="${boxCls}">${heatHtml}</div>`],
      ].filter(Boolean) : [
        poolsHtml && ['minmax(0,1fr)', `<div class="${boxCls}">${poolsHtml}</div>`],
        modelsHtml && ['minmax(0,.78fr)', `<div class="${boxCls}">${modelsHtml}</div>`],
        heatHtml && ['minmax(0,1.37fr)', `<div class="${boxCls}">${heatHtml}</div>`],
      ].filter(Boolean);
      if (blocks.length) {
        const cols = cardW < 460 ? '1fr' : blocks.map(([w]) => w).join(' ');
        bodyHtml = `<div class="row3" style="grid-template-columns:${cols}">${blocks.map(([, b]) => b).join('')}</div>`;
      }
    } else {
      const topBlocks = [
        poolsHtml && ['minmax(0,1.08fr)', `<div class="${boxCls}">${poolsHtml}</div>`],
        modelsHtml && ['minmax(0,.92fr)', `<div class="${boxCls}">${modelsHtml}</div>`],
      ].filter(Boolean);
      if (topBlocks.length) {
        const stackSide = topBlocks.length === 2 && (isVertical || sideInfoWidth < 330);
        const cols = topBlocks.length === 2 && !stackSide ? topBlocks.map(([w]) => w).join(' ') : '1fr';
        bodyHtml += `<div class="row2${stackSide ? ' stacked' : ''}" style="grid-template-columns:${cols}">${topBlocks.map(([, b]) => b).join('')}</div>`;
      }
      if (heatHtml) bodyHtml += `<div class="${boxCls}${isDock && topBlocks.length ? ' dock-sep' : ''}">${heatHtml}</div>`;
    }

    rootLp.className = `lp ${cls}${dark ? ' dark' : ''}`;
    rootLp.style.cssText = lpStyle;

    // Persistent media layer: keeps live HTML5 iframe running at 60fps across quota/clock updates.
    if (hasImage) {
      imgEl.hidden = false;
      imgEl.style.order = isSplit && (splitDir === 'left' || splitDir === 'top') ? '2' : '0';
      if (isHtml) {
        imgInEl.style.backgroundImage = '';
        imgInEl.style.backgroundPosition = '';
        imgInEl.style.transform = zoom !== 1 ? `scale(${zoom.toFixed(3)})` : '';
        imgInEl.style.transformOrigin = `${fx}% ${fy}%`;
        if (htmlFrameKey !== wallpaper.key) {
          clearHtmlReveal();
          htmlFrame?.remove();
          htmlFrame = document.createElement('iframe');
          htmlFrame.className = 'img-html';
          htmlFrame.setAttribute('sandbox', 'allow-scripts');
          htmlFrame.setAttribute('referrerpolicy', 'no-referrer');
          const frame = htmlFrame;
          const reveal = () => {
            if (frame !== htmlFrame) return;
            clearHtmlReveal();
            frame.classList.add('is-ready');
          };
          frame.addEventListener('load', () => {
            syncHtmlFrameVisibility(htmlFrameVisible);
            requestAnimationFrame(() => requestAnimationFrame(reveal));
          }, { once: true });
          htmlRevealTimer = setTimeout(reveal, 600);
          frame.srcdoc = decodedHtmlFor(wallpaper.key, wallpaper.url);
          imgInEl.appendChild(frame);
          htmlFrameKey = wallpaper.key;
        }
      } else {
        clearHtmlReveal();
        if (htmlFrame) { htmlFrame.remove(); htmlFrame = null; htmlFrameKey = ''; }
        imgInEl.style.backgroundImage = `url(${wallpaper.url})`;
        imgInEl.style.backgroundPosition = `${fx}% ${fy}%`;
        imgInEl.style.transform = `scale(${zoom.toFixed(3)})`;
        imgInEl.style.transformOrigin = `${fx}% ${fy}%`;
      }
      if (isSplit && (headerStyle === 'poster' || headerStyle === 'poster-bottom')) {
        const isTopPoster = headerStyle === 'poster';
        const grad = isTopPoster
          ? 'linear-gradient(180deg,rgba(14,12,24,.22) 0%,rgba(14,12,24,.04) 36%,transparent 62%)'
          : 'linear-gradient(0deg,rgba(14,12,24,.24) 0%,rgba(14,12,24,.05) 36%,transparent 62%)';
        imgOverlayEl.innerHTML = `<div class="img-scrim" style="background:${grad}"></div><div class="img-poster ${isTopPoster ? 'is-top' : 'is-bottom'}">${posterHtml}</div>`;
      } else {
        imgOverlayEl.innerHTML = '';
      }
    } else {
      imgEl.hidden = true;
      clearHtmlReveal();
      if (htmlFrame) { htmlFrame.remove(); htmlFrame = null; htmlFrameKey = ''; }
      imgOverlayEl.innerHTML = '';
    }

    if (isOverlayStyle) {
      const contentHtml = isDock && bodyHtml ? `<div class="dock">${bodyHtml}</div>` : bodyHtml;
      const isBottomPoster = headerStyle === 'poster-bottom';
      const scrimBg = headerStyle === 'poster'
        ? (isRowBand
          ? 'linear-gradient(180deg,rgba(14,12,24,.22) 0%,rgba(14,12,24,.03) 34%,transparent 58%,rgba(14,12,24,.14) 100%)'
          : isLeft
            ? 'linear-gradient(225deg,rgba(14,12,24,.24) 0%,rgba(14,12,24,.04) 36%,transparent 64%)'
            : 'linear-gradient(135deg,rgba(14,12,24,.24) 0%,rgba(14,12,24,.04) 36%,transparent 64%)')
        : isBottomPoster
          ? (isRowBand
            ? 'linear-gradient(0deg,rgba(14,12,24,.24) 0%,rgba(14,12,24,.08) 40%,transparent 66%)'
            : isLeft
              ? 'linear-gradient(315deg,rgba(14,12,24,.24) 0%,rgba(14,12,24,.04) 36%,transparent 64%)'
              : 'linear-gradient(45deg,rgba(14,12,24,.24) 0%,rgba(14,12,24,.04) 36%,transparent 64%)')
          : (dark
            ? 'linear-gradient(180deg,rgba(12,14,22,.06) 0%,rgba(12,14,22,.04) 45%,rgba(12,14,22,.24) 100%)'
            : 'linear-gradient(180deg,rgba(255,255,255,.04) 0%,rgba(255,255,255,.02) 45%,rgba(255,255,255,.18) 100%)');
      scrimEl.hidden = false;
      scrimEl.style.background = scrimBg;
      uiWrapEl.className = 'stage';
      uiWrapEl.style.order = '1';
      if (isRowBand) {
        if (isTop) {
          const infoPart = `<div class="info">${headerStyle === 'pill' ? pillHtml : ''}${contentHtml}${headerStyle === 'poster' ? posterHtml : ''}</div>`;
          const openPart = `<div class="poster-slot is-bottom">${isBottomPoster ? posterHtml : ''}</div>`;
          uiWrapEl.innerHTML = infoPart + openPart;
        } else {
          const openPart = `<div class="poster-slot">${headerStyle === 'poster' ? posterHtml : ''}</div>`;
          const infoPart = `<div class="info">${isBottomPoster ? posterHtml : headerStyle === 'pill' ? pillHtml : ''}${contentHtml}</div>`;
          uiWrapEl.innerHTML = openPart + infoPart;
        }
      } else {
        const posterSlot = `<div class="poster-slot${isBottomPoster ? ' is-bottom' : ''}">${headerStyle === 'poster' || isBottomPoster ? posterHtml : ''}</div>`;
        const infoCol = `<div class="info">${headerStyle === 'pill' ? pillHtml : ''}${contentHtml}</div>`;
        uiWrapEl.innerHTML = isLeft ? infoCol + posterSlot : posterSlot + infoCol;
      }
    } else if (isSplit) {
      scrimEl.hidden = true;
      uiWrapEl.className = 'info';
      uiWrapEl.style.order = '1';
      const infoHead = headerStyle === 'pill' ? splitHeadHtml : '';
      uiWrapEl.innerHTML = `${infoHead}${bodyHtml}`;
    } else {
      scrimEl.hidden = true;
      uiWrapEl.className = 'info';
      uiWrapEl.style.order = '1';
      uiWrapEl.innerHTML = `${splitHeadHtml}${bodyHtml}`;
    }
  };
  function render() {
    const place = view ? surface() : null;
    if (!place) {
      if (view && host?.isConnected && scope?.isConnected) hide();
      else remove();
      return;
    }
    // Wait until the expected wallpaper and its extracted tint are ready before
    // mounting so the panel never flashes a bare layout or wrong theme color.
    if (view.wallpaperKey) {
      if (wallpaper.key !== view.wallpaperKey) return;
      if (wallpaper.kind === 'image' && wallpaper.url && !tints.has(wallpaper.key)) {
        analyze(wallpaper.key, wallpaper.url);
        return;
      }
    }
    if (scope !== place.owner) {
      remove();
      scope = place.owner;
      if (getComputedStyle(scope).position === 'static') { restorePosition = scope.style.position; scope.style.position = 'relative'; }
    }
    let anchor = place.box;
    while (anchor && anchor.parentElement !== scope) anchor = anchor.parentElement;
    if (!host?.isConnected) {
      host = document.createElement('div');
      host.setAttribute('data-agy-launch-panel', '');
      host.attachShadow({ mode: 'open' });
      host.shadowRoot.innerHTML = `<style>${cssText}</style><div class="lp"><div class="img" hidden><div class="img-box"><div class="img-in"></div><div class="img-overlay"></div></div></div><div class="scrim" hidden></div><div class="info"></div></div><div class="lp-tip" hidden></div>`;
      rootLp = host.shadowRoot.querySelector('.lp');
      imgEl = rootLp.querySelector('.img');
      imgInEl = imgEl.querySelector('.img-in');
      imgOverlayEl = imgEl.querySelector('.img-overlay');
      scrimEl = rootLp.querySelector('.scrim');
      uiWrapEl = rootLp.lastElementChild;
      tipEl = host.shadowRoot.querySelector('.lp-tip');
      tipTarget = null;
      htmlFrame = null;
      htmlFrameKey = '';
      host.shadowRoot.addEventListener('pointerover', event => {
        const target = event.target?.closest?.('[data-lp-tip]');
        if (target) showTip(target, event);
        else hideTip();
      });
      host.shadowRoot.addEventListener('pointermove', event => {
        if (tipTarget) placeTipAtCursor(event, tipTarget);
      });
      host.shadowRoot.addEventListener('pointerleave', hideTip);
      host.shadowRoot.addEventListener('click', event => {
        const button = event.target.closest?.('.seg button[data-period]');
        if (!button || button.dataset.period === modelPeriod) return;
        hideTip();
        modelPeriod = button.dataset.period;
        render();
      });
      // Mount before the composer branch at z-index: 0 so native slash/skill popups
      // opened from the input box always paint above the launch card.
      scope.insertBefore(host, anchor || scope.firstChild);
      rendered = '';
      resize?.disconnect();
      resize = new ResizeObserver(() => render());
      resize.observe(scope);
    } else if (anchor && host.parentElement === scope && !(host.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      if (typeof scope.moveBefore === 'function') scope.moveBefore(host, anchor);
      else scope.insertBefore(host, anchor);
    }
    const area = scope.getBoundingClientRect(), input = place.box.getBoundingClientRect();
    const width = Math.round(Math.min(view.width, area.width - 48));
    const free = input.top - area.top;
    const layout = ['top-left', 'bottom-left', 'top-right', 'bottom-right'].includes(view.layout) ? view.layout : 'bottom-right';
    const arrangement = width < 520 ? 'horizontal-fill' : (['vertical', 'horizontal-compact', 'horizontal-fill'].includes(view.arrangement) ? view.arrangement : 'horizontal-fill');
    const styleMode = ['glass', 'dock', 'split'].includes(view.style) ? view.style : 'split';
    if (width < 320 || free < 200) { hide(true); scheduleSettle(); return; }
    host.style.display = 'block';
    host.style.width = width + 'px';
    const bg = backgroundOf(scope);
    const dark = (0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2]) / 255 < 0.5;
    if (view.wallpaperKey && wallpaper.key === view.wallpaperKey && wallpaper.kind === 'image') analyze(wallpaper.key, wallpaper.url);
    const minute = new Date().toDateString() + new Date().getHours() + ':' + new Date().getMinutes();
    const hasWallpaper = Boolean(view.wallpaperKey && wallpaper.key === view.wallpaperKey && wallpaper.url);
    // A chosen height is a minimum: content never gets cut, and the card stays inside the free space.
    const minHeight = hasWallpaper && view.height ? Math.max(0, Math.min(view.height, free - 32)) : 0;
    const key = [modelPeriod, minHeight, sig, wallpaper.key, tints.get(wallpaper.key) ? 1 : 0, width, layout, arrangement, styleMode, dark, bg.join(), minute].join('|');
    if (key !== rendered) {
      paint(view, layout, arrangement, styleMode, dark, bg, minHeight);
      // In side split/bare mode, give spare height to the heatmap so cells grow instead of floating.
      const isExpandable = minHeight && arrangement !== 'horizontal-fill' && !host.shadowRoot.querySelector('.lp.st-glass, .lp.st-dock');
      const info = isExpandable ? host.shadowRoot.querySelector('.info') : null;
      const grid = info?.querySelector('.grid');
      if (grid) {
        const style = getComputedStyle(info);
        const inner = info.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        const first = info.firstElementChild.getBoundingClientRect(), last = info.lastElementChild.getBoundingClientRect();
        const spare = inner - (last.bottom - first.top);
        if (spare > 24) {
          const gap = 2.5, cell = Math.min(20, (grid.clientHeight + spare - 6 * gap) / 7);
          const weeks = clamp(Math.ceil((grid.clientWidth + gap) / (cell + gap)), 8, view.heat.length);
          if (weeks < grid.style.gridTemplateColumns.split(',')[0].replace(/\D/g, '')) paint(view, layout, arrangement, styleMode, dark, bg, minHeight, weeks);
        }
      }
      const column = isExpandable ? host.shadowRoot.querySelector('.info') : null;
      if (column?.children.length > 1) {
        const style = getComputedStyle(column);
        const inner = column.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        const span = column.lastElementChild.getBoundingClientRect().bottom - column.firstElementChild.getBoundingClientRect().top;
        const rest = inner - span;
        if (rest > 24) {
          const greet = column.querySelector('.greet');
          if (greet && rest > 120) greet.style.fontSize = '28px';
          column.style.gap = Math.round(12 + Math.min(22, rest / (column.children.length + 1))) + 'px';
        }
      }
      rendered = key;
    }
    const height = host.offsetHeight;
    // Centred in the free space above the composer; hidden when it would not fit.
    if (height + 32 > free) { hide(true); scheduleSettle(); return; }
    cancelSettle();
    syncHtmlFrameVisibility(true);
    hideNative(place.box, scope);
    host.style.left = Math.round(input.left - area.left + (input.width - width) / 2) + 'px';
    host.style.left = Math.round(clamp(parseFloat(host.style.left), 24, area.width - width - 24)) + 'px';
    host.style.top = Math.round((free - height) / 2) + 'px';
  }
  // Mount in the same frame the New Conversation page appears, instead of waiting for the next
  // one-second sync: the data is already here, so the host's own greeting never flashes.
  const check = () => {
    checkQueued = false;
    if (!view) return;
    const box = newConversationBox();
    if (box) {
      if (!host?.isConnected || host.style.display === 'none') {
        try { footers = findFooters(); } catch { footers = []; }
        render();
      } else if (scope && box.closest('[data-media-drop-scope]') === scope) {
        hideNative(box, scope);
      }
    } else if (host) {
      if (host.isConnected && scope?.isConnected) hide();
      else remove();
    }
  };
  const watchPage = () => {
    if (view && !pageObserver && document.body) {
      pageObserver = new MutationObserver(() => {
        if (checkQueued) return;
        checkQueued = true;
        queueMicrotask(check);
      });
      pageObserver.observe(document.body, { childList: true, subtree: true });
    } else if (!view && pageObserver) {
      pageObserver.disconnect();
      pageObserver = null;
    }
  };
  return {
    sync(nextFooters) { footers = nextFooters || []; render(); },
    apply(next, nextSig) { view = next && typeof next === 'object' ? next : null; sig = view ? String(nextSig || '') : ''; rendered = ''; watchPage(); render(); return true; },
    applyWallpaper(key, url) {
      const nextUrl = typeof url === 'string' && (url.startsWith('data:image/') || url.startsWith('data:text/html;base64,')) ? url : '';
      const kind = nextUrl.startsWith('data:text/html;base64,') ? 'html' : (nextUrl ? 'image' : '');
      wallpaper = { key: String(key || ''), kind, url: nextUrl };
      if (kind !== 'html' || htmlSrcdocCache.key !== wallpaper.key) htmlSrcdocCache = { key: '', html: '' };
      if (kind === 'image' && nextUrl && wallpaper.key) analyze(wallpaper.key, nextUrl);
      rendered = '';
      render();
      return true;
    },
    state() { return { sig, wallpaperKey: wallpaper.key }; },
    dispose() { view = null; htmlSrcdocCache = { key: '', html: '' }; watchPage(); remove(); },
  };
}
