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
const WALLPAPER_TYPES = [
  ['image/png', 'png', buf => buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47],
  ['image/jpeg', 'jpg', buf => buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff],
  ['image/webp', 'webp', buf => buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP'],
  ['image/gif', 'gif', buf => buf.length > 6 && buf.toString('latin1', 0, 4) === 'GIF8'],
];

// One wallpaper file lives beside settings.json. The page receives it as a data URL,
// read again only after the file changes.
export function createWallpaperStore(directory = join(homedir(), '.gemini', 'config', 'agy-capsule'), name = 'launch-wallpaper', maxBytes = WALLPAPER_MAX_BYTES) {
  const base = join(directory, name);
  let cached = null;
  const find = () => {
    for (const [mime, ext] of WALLPAPER_TYPES) {
      const path = `${base}.${ext}`;
      const stat = statSync(path, { throwIfNoEntry: false });
      if (stat?.isFile()) return { path, mime, stat };
    }
    return null;
  };
  function read() {
    const file = find();
    if (!file || file.stat.size > maxBytes) { cached = null; return null; }
    const key = `${file.mime}:${file.stat.size}:${Math.round(file.stat.mtimeMs)}`;
    if (cached?.key === key) return cached;
    try {
      cached = { key, dataUrl: `data:${file.mime};base64,${readFileSync(file.path).toString('base64')}` };
    } catch { cached = null; }
    return cached;
  }
  function remove() {
    for (const [, ext] of WALLPAPER_TYPES) {
      try { unlinkSync(`${base}.${ext}`); } catch {}
    }
    cached = null;
  }
  function save(dataUrl) {
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
    if (!match) return { error: 'type' };
    const type = WALLPAPER_TYPES.find(([mime]) => mime === match[1]);
    const buf = Buffer.from(match[2], 'base64');
    if (!buf.length || buf.length > maxBytes) return { error: 'size' };
    if (!type[2](buf)) return { error: 'type' };
    mkdirSync(directory, { recursive: true });
    const tmp = `${base}.${process.pid}.tmp`;
    writeFileSync(tmp, buf);
    remove();
    renameSync(tmp, `${base}.${type[1]}`);
    return { ok: true };
  }
  return { read, save, remove };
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
    return {
      name, tone: poolTone(name),
      reset: reset ? label('lpResetsIn').replace('{t}', reset) : '',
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
  return {
    language,
    greeting: launchGreeting(prefs.launchGreeting, new Date(now), language),
    layout: prefs.launchLayout || 'auto',
    width, height: Number(prefs.launchPanelHeight) || 0, imageWidth: Number(prefs.launchImageWidth) || 40, focusY: Number.isFinite(prefs.launchFocusY) ? prefs.launchFocusY : 20,
    accent: ACCENTS[prefs.themeColor] || ACCENTS.blue,
    wallpaperKey,
    labels: { models: label('lpModels'), week: label('lpWeek'), periods: { week: label('lpPeriodWeek'), month: label('lpPeriodMonth'), all: label('lpPeriodAll') }, noUsage: label('lpNoUsage'), today: label('lpToday'), week: label('lpWeek'), cache: label('lpCache'), weeks: label('lpWeeks'), active: label('lpActive'),
      ahead: label('lpPaceAhead'), behind: label('lpPaceBehind') },
    pools, totals, heat, models,
  };
}

export function launchSignature(view) {
  return createHash('sha256').update(JSON.stringify(view)).digest('hex').slice(0, 16);
}

export const LAUNCH_PANEL_CSS = `
:host{all:initial;position:absolute;z-index:1;display:block;font-family:inherit;color:var(--lp-fg);pointer-events:auto}
*{box-sizing:border-box}
.lp{--lp-gem:#4f86e8;--lp-cla:#d0843f;--lp-oth:#3aa67c;--lp-track:rgba(20,24,32,.08);--lp-muted:rgba(34,37,43,.6);--lp-line:rgba(20,24,32,.1);
  position:relative;display:grid;border-radius:20px;overflow:hidden;color:var(--lp-fg);font-size:12.5px;line-height:1.45;
  background:linear-gradient(100deg,var(--lp-tint) 0%,var(--lp-tint) calc(var(--lp-iw) - 8%),var(--lp-tint2) 62%,var(--lp-bg) 100%);
  box-shadow:0 18px 50px -24px rgba(40,30,90,.35),0 0 0 1px var(--lp-line)}
.lp.dark{--lp-gem:#7fa8f5;--lp-cla:#e39c5c;--lp-oth:#5cc09a;--lp-track:rgba(255,255,255,.1);--lp-muted:rgba(230,232,236,.6);--lp-line:rgba(255,255,255,.09)}
.lp.side{grid-template-columns:var(--lp-iw) 1fr}
.lp.stacked{grid-template-rows:minmax(var(--lp-bh),1fr) auto;background:linear-gradient(180deg,var(--lp-tint) 0%,var(--lp-tint2) 55%,var(--lp-bg) 100%)}
.lp.bare{grid-template-columns:1fr}
.img{position:relative;background-repeat:no-repeat;background-size:cover}
.side .img{-webkit-mask-image:linear-gradient(90deg,#000 70%,transparent);mask-image:linear-gradient(90deg,#000 70%,transparent)}
.stacked .img{-webkit-mask-image:linear-gradient(180deg,#000 65%,transparent);mask-image:linear-gradient(180deg,#000 65%,transparent)}
.info{padding:24px 28px 24px 14px;display:flex;flex-direction:column;justify-content:center;gap:18px;min-width:0}
.stacked .info,.bare .info{padding:18px 26px 22px}
.greet{font-size:26px;line-height:1.2;font-weight:500;letter-spacing:.02em;color:var(--lp-acc);overflow-wrap:anywhere}
.meta{font-size:12px;color:var(--lp-muted);margin-top:6px;font-variant-numeric:tabular-nums}
.cap{font-size:11px;color:var(--lp-muted);letter-spacing:.04em}
.pools{display:grid;gap:14px 28px}
.pl{display:flex;flex-direction:column;gap:8px;min-width:0}
.pl-h{display:flex;justify-content:space-between;align-items:center;gap:8px;white-space:nowrap}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:1px}
.row{display:grid;grid-template-columns:30px 1fr 36px;gap:8px;align-items:center}
.row .pct{text-align:right;font-weight:500;font-variant-numeric:tabular-nums}
.barw{position:relative;height:4px}
.bar{height:4px;border-radius:4px;background:var(--lp-track);overflow:hidden}
.bar i{display:block;height:100%;border-radius:4px}
.tick{position:absolute;top:0;width:2px;height:100%;transform:translateX(-50%)}
.hm{display:flex;flex-direction:column;gap:7px}
.hm-cap{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.urow{display:inline-flex;gap:14px;white-space:nowrap}
.urow b{font-weight:500;font-variant-numeric:tabular-nums;margin-left:5px;color:var(--lp-fg)}
.ms{display:flex;flex-direction:column;gap:9px}
.ms-h{display:flex;justify-content:space-between;align-items:center;gap:12px}
.seg{display:inline-flex;padding:2px;border-radius:999px;border:1px solid var(--lp-line);background:color-mix(in srgb,var(--lp-bg) 55%,transparent)}
.seg button{all:unset;cursor:pointer;font-size:11px;line-height:1;padding:4px 10px;border-radius:999px;color:var(--lp-muted)}
.seg button[aria-pressed="true"]{background:var(--lp-bg);color:var(--lp-fg);box-shadow:0 1px 2px rgba(0,0,0,.08),0 0 0 1px var(--lp-line)}
.seg button:focus-visible{outline:2px solid var(--lp-acc);outline-offset:1px}
.ms-bar{display:flex;gap:2px;height:6px;border-radius:4px;overflow:hidden;background:var(--lp-track)}
.ms-bar i{display:block;height:100%}
.ms-legend{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 28px}
.ms-legend span{display:flex;align-items:center;gap:6px;min-width:0}
.ms-legend em{font-style:normal;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.ms-legend b{font-weight:500;font-variant-numeric:tabular-nums}
.ms-empty{color:var(--lp-muted)}
.grid{display:grid;grid-template-rows:repeat(7,auto);grid-auto-flow:column;gap:3px}
.grid i{display:block;aspect-ratio:1;border-radius:max(2.5px,18%)}
`;

// Runs in the host page. It is serialized into the deck bundle, so it uses no imports.
export function createLaunchPanelRuntime(cssText, findFooters = () => []) {
  let view = null, sig = '', wallpaper = { key: '', url: '' };
  let host = null, scope = null, restorePosition = null, rendered = '', footers = [], resize = null;
  let pageObserver = null, checkQueued = false, hiddenNative = [], modelPeriod = 'week';
  const tints = new Map();
  let analyzing = '';
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const mix = (a, b, t) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));
  const rgb = a => `rgb(${a.join(',')})`;
  const saturate = (a, k) => { const m = (a[0] + a[1] + a[2]) / 3; return a.map(v => clamp(m + (v - m) * k, 0, 255)); };
  const hexRgb = hex => { const n = parseInt(String(hex).slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
  // The same "image size" setting is the image column's share of the width beside the text,
  // and the banner height (100–220px) above it.
  const bannerHeight = size => Math.round(100 + (clamp(size, 28, 52) - 28) / 24 * 120);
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
        const control = 'button,input,textarea,select,a[href],[role="button"],[role="link"],[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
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
  const remove = () => {
    showNative();
    resize?.disconnect();
    resize = null;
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
        let r = 0, g = 0, b = 0, weight = 0;
        for (let p = 0; p < d.length; p += 4) {
          if (d[p + 3] < 128) continue;
          const max = Math.max(d[p], d[p + 1], d[p + 2]), min = Math.min(d[p], d[p + 1], d[p + 2]);
          const light = (0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]) / 255;
          if (light < 0.12 || light > 0.92) continue;
          const sat = max ? (max - min) / max : 0;
          const wt = sat * sat + 0.02;
          r += d[p] * wt; g += d[p + 1] * wt; b += d[p + 2] * wt; weight += wt;
        }
        if (weight) color = [r / weight, g / weight, b / weight];
      } catch {}
      tints.set(key, color);
      if (analyzing === key) analyzing = '';
      render();
    };
    img.onerror = () => { tints.set(key, null); if (analyzing === key) analyzing = ''; };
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
  const surface = () => {
    const item = footers.find(entry => !entry.hasView && entry.primary) || footers.find(entry => !entry.hasView);
    const box = item?.footer.closest('[data-testid="agent-input-box"]');
    const owner = box?.closest('[data-media-drop-scope]');
    return box && owner ? { box, owner } : null;
  };
  const markup = (v, layout, dark, bg, minHeight, fitWeeks = 0) => {
    const hasImage = Boolean(v.wallpaperKey && wallpaper.key === v.wallpaperKey && wallpaper.url);
    const base = saturate((hasImage && tints.get(wallpaper.key)) || hexRgb(v.accent), 1.15);
    const tint = mix(base, bg, dark ? 0.72 : 0.8), tint2 = mix(base, bg, dark ? 0.86 : 0.92);
    const acc = dark ? mix(base, [255, 255, 255], 0.25) : mix(base, [0, 0, 0], 0.15);
    const fg = dark ? [230, 232, 236] : [34, 37, 43];
    const deep = mix(base, [0, 0, 0], dark ? 0 : 0.1);
    const ramp = [0.72, 0.5, 0.26, 0.02].map(t => rgb(mix(deep, bg, t)));
    const empty = dark ? 'rgba(255,255,255,.05)' : 'rgba(40,30,80,.05)';
    const now = new Date();
    const locale = v.language === 'zh-TW' ? 'zh-TW' : String(v.language).startsWith('zh') ? 'zh-CN' : 'en';
    const time = now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    const date = now.toLocaleDateString(locale, { month: 'long', day: 'numeric', weekday: 'long' });
    const cls = hasImage ? layout : 'bare';
    const style = `--lp-bg:${rgb(bg)};--lp-fg:${rgb(fg)};--lp-tint:${rgb(tint)};--lp-tint2:${rgb(tint2)};--lp-acc:${rgb(acc)};--lp-iw:${clamp(v.imageWidth, 20, 60)}%;--lp-bh:${bannerHeight(v.imageWidth)}px;min-height:${minHeight}px`;
    let html = `<style>${cssText}</style><div class="lp ${cls}${dark ? ' dark' : ''}" style="${style}">`;
    if (hasImage) html += `<div class="img" style="background-image:url(${wallpaper.url});background-position:50% ${clamp(v.focusY, 0, 100)}%"></div>`;
    html += `<div class="info"><div><div class="greet">${esc(v.greeting)}</div><div class="meta">${esc(time)} · ${esc(date)}</div></div>`;
    if (v.pools.length) {
      html += `<div class="pools" style="grid-template-columns:repeat(${Math.min(3, v.pools.length)},minmax(0,1fr))">`;
      for (const pool of v.pools) {
        const color = `var(--lp-${pool.tone})`;
        html += `<div class="pl"><div class="pl-h"><span><span class="dot" style="background:${color}"></span>${esc(pool.name)}</span><span class="cap">${esc(pool.reset)}</span></div>`;
        for (const row of pool.rows) {
          let marker = '', title = '';
          if (row.pace !== null) {
            const diff = Math.round(row.remaining - row.pace);
            title = (diff >= 0 ? v.labels.ahead : v.labels.behind).replace('{n}', String(Math.abs(diff)));
            // Inside the filled part the marker is a 2px gap (mask below); past it, a line in the pool colour.
            if (row.pace >= row.remaining) marker = `<i class="tick" style="left:${row.pace}%;background:${color}"></i>`;
          }
          const gap = row.pace !== null && row.pace < row.remaining
            ? `-webkit-mask-image:linear-gradient(90deg,#000 calc(${row.pace}% - 1px),transparent calc(${row.pace}% - 1px),transparent calc(${row.pace}% + 1px),#000 calc(${row.pace}% + 1px));mask-image:linear-gradient(90deg,#000 calc(${row.pace}% - 1px),transparent calc(${row.pace}% - 1px),transparent calc(${row.pace}% + 1px),#000 calc(${row.pace}% + 1px))` : '';
          html += `<div class="row" title="${esc(title)}"><span class="cap">${esc(row.label)}</span><div class="barw"><div class="bar" style="${gap}"><i style="width:${row.remaining}%;background:${color}"></i></div>${marker}</div><span class="pct">${row.remaining}%</span></div>`;
        }
        html += `</div>`;
      }
      html += `</div>`;
    }
    if (v.models) {
      const colorOf = row => !row.color ? (dark ? 'rgba(255,255,255,.22)' : 'rgba(40,30,80,.18)') : rgb(mix(hexRgb(row.color), bg, row.shade * 0.32));
      const rows = v.models[modelPeriod] || [];
      html += `<div class="ms"><div class="ms-h"><span class="cap">${esc(v.labels.models)}</span><span class="seg" role="group" aria-label="${esc(v.labels.models)}">`;
      for (const period of ['week', 'month', 'all']) html += `<button type="button" data-period="${period}" aria-pressed="${period === modelPeriod}">${esc(v.labels.periods[period])}</button>`;
      html += `</span></div>`;
      if (rows.length) {
        html += `<div class="ms-bar">${rows.map(row => `<i title="${esc(row.name)} · ${esc(row.tokens)}" style="flex:${Math.max(row.share, 0.6)};background:${colorOf(row)}"></i>`).join('')}</div><div class="ms-legend">`;
        html += rows.map(row => `<span class="cap" title="${esc(row.tokens)}"><span class="dot" style="background:${colorOf(row)};margin:0"></span><em>${esc(row.name)}</em><b>${esc(row.pct)}</b></span>`).join('');
        html += `</div>`;
      } else html += `<div class="cap ms-empty">${esc(v.labels.noUsage)}</div>`;
      html += `</div>`;
    }
    const usageRow = v.totals ? `<span class="urow cap"><span>${esc(v.labels.today)}<b>${esc(v.totals.today)}</b></span><span>${esc(v.labels.week)}<b>${esc(v.totals.week)}</b></span><span>${esc(v.labels.cache)}<b>${esc(v.totals.cache)}</b></span></span>` : '';
    if (v.heat?.length) {
      // Week count follows the width, so the grid always spans the same width as the rows above.
      const infoWidth = (host?.offsetWidth || v.width) * (hasImage && layout === 'side' ? 1 - clamp(v.imageWidth, 20, 60) / 100 : 1) - 42;
      const weeks = clamp(fitWeeks || Math.round((infoWidth + 3) / 14), 8, v.heat.length);
      const columns = v.heat.slice(-weeks);
      const active = columns.flat().filter(cell => cell && cell[0] > 0).length;
      const caption = (usageRow && infoWidth < 420 ? v.labels.weeks : v.labels.weeks + ' · ' + v.labels.active).replace('{n}', String(weeks)).replace('{d}', String(active));
      html += `<div class="hm"><div class="hm-cap"><span class="cap">${esc(caption)}</span>${usageRow}</div><div class="grid" style="grid-template-columns:repeat(${weeks},minmax(0,1fr))">`;
      for (const column of columns) for (const cell of column) {
        html += cell ? `<i title="${esc(cell[1])}" style="background:${cell[0] ? ramp[cell[0] - 1] : empty}"></i>` : '<i style="visibility:hidden"></i>';
      }
      html += `</div></div>`;
    } else if (usageRow) {
      html += `<div class="hm-cap" style="justify-content:flex-end">${usageRow}</div>`;
    }
    return html + `</div></div>`;
  };
  function render() {
    const place = view ? surface() : null;
    if (!place) { remove(); return; }
    if (scope !== place.owner) {
      remove();
      scope = place.owner;
      if (getComputedStyle(scope).position === 'static') { restorePosition = scope.style.position; scope.style.position = 'relative'; }
    }
    if (!host?.isConnected) {
      host = document.createElement('div');
      host.setAttribute('data-agy-launch-panel', '');
      host.attachShadow({ mode: 'open' });
      host.shadowRoot.addEventListener('click', event => {
        const button = event.target.closest?.('.seg button[data-period]');
        if (!button || button.dataset.period === modelPeriod) return;
        modelPeriod = button.dataset.period;
        render();
      });
      scope.appendChild(host);
      rendered = '';
      resize?.disconnect();
      resize = new ResizeObserver(() => render());
      resize.observe(scope);
    }
    const area = scope.getBoundingClientRect(), input = place.box.getBoundingClientRect();
    const width = Math.round(Math.min(view.width, area.width - 48));
    const free = input.top - area.top;
    const layout = view.layout === 'side' || view.layout === 'stacked' ? view.layout : (width >= 600 ? 'side' : 'stacked');
    if (width < 320 || free < 200) { host.style.display = 'none'; showNative(); return; }
    host.style.display = 'block';
    host.style.width = width + 'px';
    const bg = backgroundOf(scope);
    const dark = (0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2]) / 255 < 0.5;
    if (view.wallpaperKey && wallpaper.key === view.wallpaperKey) analyze(wallpaper.key, wallpaper.url);
    const minute = new Date().toDateString() + new Date().getHours() + ':' + new Date().getMinutes();
    // A chosen height is a minimum: content never gets cut, and the card stays inside the free space.
    const minHeight = view.height ? Math.max(0, Math.min(view.height, free - 32)) : 0;
    const key = [modelPeriod, minHeight, sig, wallpaper.key, tints.get(wallpaper.key) ? 1 : 0, width, layout, dark, bg.join(), minute].join('|');
    if (key !== rendered) {
      host.shadowRoot.innerHTML = markup(view, layout, dark, bg, minHeight);
      // A card taller than its content gives the spare height to the heatmap: fewer weeks, larger
      // cells, so the text column fills the card instead of floating in the middle.
      const info = minHeight ? host.shadowRoot.querySelector('.info') : null;
      const grid = info?.querySelector('.grid');
      if (grid) {
        const style = getComputedStyle(info);
        const inner = info.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        const first = info.firstElementChild.getBoundingClientRect(), last = info.lastElementChild.getBoundingClientRect();
        const spare = inner - (last.bottom - first.top);
        if (spare > 24) {
          const gap = 3, cell = Math.min(20, (grid.clientHeight + spare - 6 * gap) / 7);
          const weeks = clamp(Math.ceil((grid.clientWidth + gap) / (cell + gap)), 8, view.heat.length);
          if (weeks < grid.style.gridTemplateColumns.split(',')[0].replace(/\D/g, '')) host.shadowRoot.innerHTML = markup(view, layout, dark, bg, minHeight, weeks);
        }
      }
      // Whatever height is still spare opens up the space between sections and enlarges the greeting.
      const column = minHeight ? host.shadowRoot.querySelector('.info') : null;
      if (column?.children.length > 1) {
        const style = getComputedStyle(column);
        const inner = column.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        const span = column.lastElementChild.getBoundingClientRect().bottom - column.firstElementChild.getBoundingClientRect().top;
        const rest = inner - span;
        if (rest > 24) {
          const greet = column.querySelector('.greet');
          if (greet && rest > 120) greet.style.fontSize = '32px';
          column.style.gap = Math.round(18 + Math.min(26, rest / (column.children.length + 1))) + 'px';
        }
      }
      rendered = key;
    }
    const height = host.offsetHeight;
    // Centred in the free space above the composer; hidden when it would not fit.
    if (height + 32 > free) { host.style.display = 'none'; showNative(); return; }
    hideNative(place.box, scope);
    host.style.left = Math.round(input.left - area.left + (input.width - width) / 2) + 'px';
    host.style.left = Math.round(clamp(parseFloat(host.style.left), 24, area.width - width - 24)) + 'px';
    host.style.top = Math.round((free - height) / 2) + 'px';
  }
  // Mount in the same frame the New Conversation page appears, instead of waiting for the next
  // one-second sync: the data is already here, so the host's own greeting never flashes.
  const newConversationBox = () => {
    for (const box of document.querySelectorAll('[data-testid="agent-input-box"]')) {
      if (box.closest('[data-testid="conversation-view"], [data-side-panel-composer], [data-testid="subagent-tab-composer"], [data-testid="side-question-tab-content"], [data-testid="voice-dock-composer"]')) continue;
      if (box.closest('[data-media-drop-scope]')) return box;
    }
    return null;
  };
  const check = () => {
    checkQueued = false;
    if (!view) return;
    const box = newConversationBox();
    if (box && !host?.isConnected) { try { footers = findFooters(); } catch { footers = []; } render(); }
    else if (!box && host) remove();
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
    applyWallpaper(key, url) { wallpaper = { key: String(key || ''), url: typeof url === 'string' && url.startsWith('data:image/') ? url : '' }; rendered = ''; render(); return true; },
    state() { return { sig, wallpaperKey: wallpaper.key }; },
    dispose() { view = null; watchPage(); remove(); },
  };
}
