export const QUOTA_HISTORY_CSS = `    .qh-head-actions { display: inline-flex; align-items: center; gap: 6px; flex: none; }
    .qh-clear-btn { padding: 2px 7px; border-radius: 5px; border: 1px solid color-mix(in srgb, var(--border, rgba(142, 142, 147, 0.32)) 80%, transparent); background: transparent; color: var(--muted-foreground, #8e8e93); font: inherit; font-size: 11px; line-height: 1.3; cursor: pointer; transition: color .1s ease, border-color .1s ease, background .1s ease; }
    .qh-clear-btn:hover { color: var(--foreground, #ebebeb); background: color-mix(in srgb, var(--foreground, #ebebeb) 7%, transparent); }
    .qh-clear-btn[data-qh-confirm="true"] { color: #ef4444; border-color: color-mix(in srgb, #ef4444 48%, transparent); background: color-mix(in srgb, #ef4444 10%, transparent); }
    .qh-clear-btn:focus-visible { outline: 2px solid var(--agy-theme-accent, #3b82f6); outline-offset: 1px; }
    .qh-clear-error { color: #ef4444; }
    .qh-pools { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 4px; min-width: 0; }
    .usage-nav .qh-shift-btn { appearance: none; flex: none; width: 18px; height: 20px; display: inline-grid; place-items: center; padding: 0; border: 0; border-radius: 4px; background: transparent; box-shadow: none; color: inherit; font-family: inherit; font-size: 15px; line-height: 1; cursor: pointer; }
    .usage-nav .qh-shift-btn:hover:enabled { color: var(--foreground, #ebebeb); background: color-mix(in srgb, var(--foreground, #ebebeb) 8%, transparent); }
    .usage-nav .qh-shift-btn:disabled { opacity: .35; cursor: default; }
    .usage-nav .qh-shift-btn:focus-visible { outline: 2px solid var(--agy-theme-accent, #3b82f6); outline-offset: 1px; }

    .qh-pool-tab { padding: 2px 8px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--border, rgba(142, 142, 147, 0.28)) 80%, transparent); background: transparent; color: var(--muted-foreground, #8e8e93); font: inherit; font-size: 11px; line-height: 1.3; cursor: pointer; transition: background .1s ease, color .1s ease, border-color .1s ease; }
    .qh-pool-tab:hover, .qh-pool-tab[aria-selected="true"] { color: var(--foreground, #ebebeb); }
    .qh-pool-tab[aria-selected="true"] { border-color: color-mix(in srgb, var(--agy-theme-accent, #3b82f6) 55%, transparent); background: color-mix(in srgb, var(--agy-theme-accent, #3b82f6) 14%, transparent); font-weight: 500; }
    .qh-pool-tab:focus-visible { outline: 2px solid var(--agy-theme-accent, #3b82f6); outline-offset: 1px; }
    .qh-summary { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .qh-latest { font-size: 20px; font-weight: 600; line-height: 1.1; color: var(--foreground, #ebebeb); }
    .qh-summary .qh-pools { margin-inline-start: 2px; }
    .qh-asof { white-space: nowrap; font-size: 11px; color: var(--muted-foreground, #8e8e93); }
    .qh-reset-count { margin-left: auto; font-size: 11px; color: var(--muted-foreground, #8e8e93); white-space: nowrap; }
    .qh-chart-wrap { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
    .qh-plot { position: relative; display: flex; align-items: stretch; gap: 5px; height: 84px; padding-top: 14px; }
    .qh-grid { position: absolute; left: 0; right: 30px; top: 14px; bottom: 0; pointer-events: none; display: flex; flex-direction: column; justify-content: space-between; }
    .qh-grid > span { display: block; width: 100%; border-top: 1px solid color-mix(in srgb, var(--border, rgba(142, 142, 147, 0.24)) 55%, transparent); }
    .qh-grid > span:last-child { border-top-color: var(--border, rgba(142, 142, 147, 0.34)); }
    .qh-y-axis { flex: none; width: 26px; display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; font-size: 9.5px; line-height: 1; color: var(--muted-foreground, #8e8e93); pointer-events: none; }
    .qh-bars { position: relative; flex: 1 1 auto; min-width: 0; display: flex; align-items: stretch; gap: 1px; }
    .qh-slot { position: relative; flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; border-radius: 2px 2px 0 0; transition: background .1s ease; }
    .qh-slot[data-qh-state="gap"] { background: repeating-linear-gradient(-45deg, color-mix(in srgb, var(--muted-foreground, #8e8e93) 12%, transparent) 0 2px, transparent 2px 5px); }
    .qh-slot[data-usage-tip]:hover, .qh-slot[data-usage-tip][data-tip-active] { background: color-mix(in srgb, var(--foreground, #ebebeb) 8%, transparent); }
    .qh-bar-fill { width: 100%; max-width: 10px; min-height: 2px; border-radius: 2px 2px 0 0; background: var(--agy-theme-accent, #3b82f6); transition: filter .1s ease; }
    .qh-slot[data-usage-tip]:hover .qh-bar-fill, .qh-slot[data-usage-tip][data-tip-active] .qh-bar-fill { filter: brightness(1.14); }
    .qh-bar-zero { width: 100%; max-width: 10px; height: 2px; border-radius: 1px; background: var(--agy-theme-accent, #3b82f6); opacity: .88; }
    .qh-reset-line { position: absolute; top: -14px; bottom: 0; border-left: 1px dashed color-mix(in srgb, var(--muted-foreground, #8e8e93) 72%, transparent); pointer-events: none; z-index: 2; }
    .qh-reset-tag { position: absolute; top: 0; left: 2px; font-size: 9px; line-height: 11px; white-space: nowrap; color: var(--muted-foreground, #8e8e93); }
    .qh-x-axis { display: flex; justify-content: space-between; align-items: center; padding-right: 31px; font-size: 10px; line-height: 1.2; color: var(--muted-foreground, #8e8e93); }
`;

// Sidebar plan quota history: 5h / weekly quota snapshots per official subscription pool.
// Kept self-contained so the sidebar script can embed it beside usage presentation helpers.
export function createQuotaHistoryPresentation(formatGroupTitle, escapeHtml) {
  const dictionaries = {
    en: {
      title: 'Plan quota history',
      scopeTip: 'Records official Antigravity subscription quota snapshots locally while active (30-min slots for 5h up to 14d; 12-hour slots for weekly up to 90d). Excludes third-party APIs, custom keys, and pay-as-you-go.',
      win5h: '5 Hours',
      winWeekly: 'Weekly',
      clear: 'Clear',
      clearConfirm: 'Confirm?',
      clearFailed: 'Could not clear saved history. Check file permissions and try again.',
      loading: 'Loading quota history…',
      empty: 'No official subscription quota recorded yet.',
      noWindowData: 'This pool does not report a {window} window.',
      asOf: 'As of {time}',
      resetTag: 'Reset',
      resetsCount: '{n} reset(s)',
      now: 'Now',
      remaining: '{pct}% remaining',
      change: 'Change',
      samples: 'Samples',
      samplesVal: '{n} · last {time}',
      resetAt: 'Scheduled reset',
      resetHappened: 'Quota reset observed ({time})',
      noData: 'No snapshot recorded in this period (app inactive or paused).',
      older: 'Older',
      newer: 'Newer',
      exhausted: 'Exhausted (0%)',
      unchanged: 'No change',
    },
    'zh-CN': {
      title: '套餐额度历史',
      scopeTip: '在活跃使用时本地增量记录 Antigravity 官方订阅套餐额度变化（5 小时按 30 分钟分桶保留 14 天，每周按 12 小时分桶保留 90 天）。不计入第三方 API、自配密钥或按量计费。',
      win5h: '5小时',
      winWeekly: '每周',
      clear: '清空',
      clearConfirm: '确认清空?',
      clearFailed: '清空历史失败，请检查本地文件权限后重试。',
      loading: '正在读取额度历史…',
      empty: '暂未记录到官方套餐额度变化。',
      noWindowData: '当前模型池暂未提供 {window} 额度窗口。',
      asOf: '截至 {time}',
      resetTag: '重置',
      resetsCount: '{n} 次重置',
      now: '现在',
      remaining: '剩余 {pct}%',
      change: '变化',
      samples: '采样',
      samplesVal: '{n} 次 · 最近 {time}',
      resetAt: '预计重置',
      resetHappened: '该时段发生额度重置 ({time})',
      noData: '该时段未采集到数据（应用未运行或处于后台未激活状态）。',
      older: '更早',
      newer: '更晚',
      exhausted: '已耗尽 (0%)',
      unchanged: '无变化',
    },
    'zh-TW': {
      title: '方案額度歷史',
      scopeTip: '在活躍使用時於本機增量記錄 Antigravity 官方訂閱方案額度變化（5 小時以 30 分鐘分桶保留 14 天，每週以 12 小時分桶保留 90 天）。不計入第三方 API、自備金鑰或按量計費。',
      win5h: '5小時',
      winWeekly: '每週',
      clear: '清空',
      clearConfirm: '確認清空?',
      clearFailed: '清空歷史失敗，請檢查本機檔案權限後重試。',
      loading: '正在讀取額度歷史…',
      empty: '尚未記錄到官方方案額度變化。',
      noWindowData: '目前模型池暫未提供 {window} 額度視窗。',
      asOf: '截至 {time}',
      resetTag: '重設',
      resetsCount: '{n} 次重設',
      now: '現在',
      remaining: '剩餘 {pct}%',
      change: '變化',
      samples: '取樣',
      samplesVal: '{n} 次 · 最近 {time}',
      resetAt: '預計重設',
      resetHappened: '該時段發生額度重設 ({time})',
      noData: '該時段未採集到資料（應用未執行或處於背景未啟用狀態）。',
      older: '更早',
      newer: '更晚',
      exhausted: '已耗盡 (0%)',
      unchanged: '無變化',
    },
  };

  const WINDOW_CFG = {
    '5h': { bucketSec: 1800, retentionSec: 14 * 86400, pageSlots: 48 },
    weekly: { bucketSec: 43200, retentionSec: 90 * 86400, pageSlots: 60 },
  };
  const pad = n => String(n).padStart(2, '0');
  const tipAttr = spec => ` data-usage-tip="${escapeHtml(JSON.stringify(spec))}"`;

  function fmtPct(pct10) {
    const val = Math.round(Number(pct10 || 0)) / 10;
    return Number.isInteger(val) ? `${val}%` : `${val.toFixed(1)}%`;
  }

  function fmtShortDate(sec) {
    const d = new Date(sec * 1000);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function fmtDateTime(sec) {
    const d = new Date(sec * 1000);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function fmtTime(sec) {
    const d = new Date(sec * 1000);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function alignSlotStart(epochSec, win) {
    const d = new Date(epochSec * 1000);
    if (win === '5h') {
      const min = d.getMinutes() < 30 ? 0 : 30;
      return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), min, 0, 0).getTime() / 1000);
    }
    const hour = d.getHours() < 12 ? 0 : 12;
    return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, 0, 0, 0).getTime() / 1000);
  }

  function stepSlotStart(slotSec, win, delta) {
    if (!delta) return slotSec;
    if (win === '5h') return slotSec + delta * 1800;
    const d = new Date(slotSec * 1000);
    const halfDay = (d.getHours() >= 12 ? 1 : 0) + delta;
    const dayShift = Math.floor(halfDay / 2);
    const nextHalf = ((halfDay % 2) + 2) % 2;
    return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayShift, nextHalf * 12, 0, 0, 0).getTime() / 1000);
  }

  const GEMINI_ELEMENT_VERSION_RE = /^(gemini)([\s._-]+)4([\s._-]+)(neon|carbon|hydrogen|helium|argon)(?=$|[\s._(-])/i;
  const canonicalizePoolId = raw => String(raw || '').trim().replace(GEMINI_ELEMENT_VERSION_RE, '$1$2$4');

  function buildQuotaHistoryView(data, { pool = '', window = '5h', shift = 0, nowSec = Math.floor(Date.now() / 1000) } = {}) {
    const win = window === 'weekly' ? 'weekly' : '5h';
    const cfg = WINDOW_CFG[win];
    const pools = Array.isArray(data?.pools) ? data.pools : [];
    if (!pools.length) {
      return { pools: [], selectedPool: '', window: win, hasWindow: false, slots: [], resetsOnPage: 0, older: false, newer: false, latest: null, range: '' };
    }
    const targetPool = canonicalizePoolId(pool);
    const chosen = pools.find(p => p.id === pool || canonicalizePoolId(p.id) === targetPool) || pools[0];
    const winData = chosen.windows?.[win] || null;
    const buckets = winData?.buckets || [];
    const resets = winData?.resets || [];
    const curEnd = alignSlotStart(nowSec, win);
    const pageShift = Math.min(0, Math.trunc(Number(shift) || 0));
    const pageEnd = stepSlotStart(curEnd, win, pageShift * cfg.pageSlots);
    const pageStart = stepSlotStart(pageEnd, win, -(cfg.pageSlots - 1));
    const pageStop = stepSlotStart(pageEnd, win, 1);

    const bucketMap = new Map();
    let earliestSec = Infinity;
    for (const b of buckets) {
      const k = alignSlotStart(b.at || b.t, win);
      if (k < earliestSec) earliestSec = k;
      bucketMap.set(k, b);
    }
    for (const r of resets) {
      const k = alignSlotStart(r, win);
      if (k < earliestSec) earliestSec = k;
    }

    const beforeFirst = [];
    for (const b of buckets) {
      const k = alignSlotStart(b.at || b.t, win);
      if (k < pageStart) beforeFirst.push({ k, last: b.last });
    }
    beforeFirst.sort((a, b) => a.k - b.k);
    let prevPct = beforeFirst.length ? beforeFirst.at(-1).last : null;

    const slots = [];
    let resetsOnPage = 0;
    for (let i = 0; i < cfg.pageSlots; i++) {
      const startSec = stepSlotStart(pageStart, win, i);
      const nextSec = stepSlotStart(pageStart, win, i + 1);
      const b = bucketMap.get(startSec) || null;
      const slotResets = resets.filter(r => r >= startSec && r < nextSec);
      resetsOnPage += slotResets.length;
      const hasData = Boolean(b);
      const state = hasData
        ? (Math.round(b.last / 10) <= 0 ? 'zero' : 'ok')
        : (startSec >= earliestSec ? 'gap' : 'untracked');
      const pct = hasData ? Math.max(0, Math.min(100, b.last / 10)) : 0;
      let delta = null;
      if (hasData) {
        if (prevPct !== null) delta = b.last - prevPct;
        else if (b.n > 1) delta = b.last - b.first;
        prevPct = b.last;
      }
      slots.push({
        index: i,
        startSec,
        endSec: nextSec,
        hasData,
        state,
        pct,
        bucket: b,
        delta,
        resets: slotResets,
      });
    }

    const minAllowedSec = nowSec - cfg.retentionSec;
    const older = earliestSec < pageStart && pageStart > minAllowedSec;
    const newer = pageShift < 0;
    const range = win === '5h'
      ? `${fmtDateTime(pageStart)} – ${pageShift === 0 ? '' : fmtDateTime(pageStop)}`
      : `${fmtShortDate(pageStart)} – ${fmtShortDate(pageEnd)}`;

    return {
      pools: pools.map(p => ({ id: p.id, label: formatGroupTitle(p.id) })),
      selectedPool: chosen.id,
      selectedLabel: formatGroupTitle(chosen.id),
      window: win,
      hasWindow: Boolean(winData),
      hasAnySamples: buckets.length > 0 || resets.length > 0,
      latest: winData?.last || null,
      pageShift,
      pageStart,
      pageStop,
      slots,
      resetsOnPage,
      older,
      newer,
      range,
    };
  }

  function quotaHistoryHtml(data, { pool = '', window = '5h', shift = 0, language = 'en', confirmClear = false, clearError = false, canClear = true, titleControl = '', nowSec = Math.floor(Date.now() / 1000) } = {}) {
    const t = dictionaries[language] || dictionaries.en;
    const win = window === 'weekly' ? 'weekly' : '5h';
    const clearBtn = `<button type="button" class="qh-clear-btn"${confirmClear ? ' data-qh-confirm="true"' : ''} data-qh-clear>${escapeHtml(confirmClear ? t.clearConfirm : t.clear)}</button>`;
    const winSeg = `<span class="usage-seg" role="group">`
      + [['5h', t.win5h], ['weekly', t.winWeekly]].map(([val, label]) => `<button type="button" data-qh-window="${val}" aria-pressed="${val === win}">${escapeHtml(label)}</button>`).join('')
      + '</span>';
    const title = `<span class="usage-title"${tipAttr({ prose: t.scopeTip })}>${escapeHtml(t.title)}</span>`;
    const head = `<div class="usage-head">${titleControl || title}<span class="qh-head-actions">${canClear && data?.pools?.length ? clearBtn : ''}${winSeg}</span></div>`
      + (clearError ? `<div class="usage-note qh-clear-error" role="alert">${escapeHtml(t.clearFailed)}</div>` : '');
    const note = text => `<div class="usage-note">${escapeHtml(text)}</div>`;
    if (!data) return head + note(t.loading);

    const view = buildQuotaHistoryView(data, { pool, window: win, shift, nowSec });
    if (!view.pools.length) return head + note(t.empty);

    const poolTabs = view.pools.length > 1
      ? `<div class="qh-pools" role="tablist">${view.pools.map(p => `<button type="button" class="qh-pool-tab" role="tab" data-qh-pool="${escapeHtml(p.id)}" aria-selected="${p.id === view.selectedPool}">${escapeHtml(p.label)}</button>`).join('')}</div>`
      : '';

    if (!view.hasWindow) {
      const winName = win === 'weekly' ? t.winWeekly : t.win5h;
      return head + poolTabs + note(t.noWindowData.replace('{window}', winName));
    }
    if (!view.hasAnySamples) {
      return head + poolTabs + note(t.empty);
    }

    const latestPct = view.latest ? fmtPct(view.latest.pct) : '—';
    const asOfText = view.latest ? t.asOf.replace('{time}', fmtDateTime(view.latest.at)) : '';
    const summary = `<div class="qh-summary"><span class="qh-latest">${escapeHtml(latestPct)}</span>`
      + (asOfText ? `<span class="qh-asof">${escapeHtml(asOfText)}${view.pools.length === 1 ? ` · ${escapeHtml(view.selectedLabel)}` : ''}</span>` : '')
      + poolTabs + '</div>';

    const rangeLabel = view.pageShift === 0 && win === '5h'
      ? `${fmtDateTime(view.pageStart)} – ${t.now}`
      : view.range;
    const stepBtn = (delta, label, enabled) => `<button type="button" class="qh-shift-btn" data-qh-shift="${delta}" aria-label="${escapeHtml(label)}"${enabled ? '' : ' disabled'}>${delta < 0 ? '‹' : '›'}</button>`;
    const resetBadge = view.resetsOnPage > 0 ? t.resetsCount.replace('{n}', String(view.resetsOnPage)) : '';
    const nav = `<div class="usage-nav qh-nav">${stepBtn(-1, t.older, view.older)}<span class="usage-range">${escapeHtml(rangeLabel)}</span>${stepBtn(1, t.newer, view.newer)}`
      + (resetBadge ? `<span class="qh-reset-count">${escapeHtml(resetBadge)}</span>` : '')
      + '</div>';

    let lastResetLabelIdx = -10;
    const bars = view.slots.map(slot => {
      const spanTitle = win === '5h'
        ? `${fmtDateTime(slot.startSec)}–${fmtTime(slot.endSec)}`
        : `${fmtDateTime(slot.startSec)} – ${fmtDateTime(slot.endSec)}`;
      const winLabel = win === 'weekly' ? t.winWeekly : t.win5h;
      const meta = `${view.selectedLabel} · ${winLabel}`;
      let tip;
      if (slot.hasData) {
        const b = slot.bucket;
        const pctStr = fmtPct(b.last);
        const rows = [];
        if (slot.delta !== null) {
          const prevVal = slot.delta === 0 ? pctStr : fmtPct(b.last - slot.delta);
          const diffPct = Math.round(slot.delta) / 10;
          const diffSign = diffPct > 0 ? '+' : '';
          const diffText = diffPct === 0 ? t.unchanged : `${prevVal} → ${pctStr} (${diffSign}${Number.isInteger(diffPct) ? diffPct : diffPct.toFixed(1)}%)`;
          rows.push({ label: t.change, value: diffText });
        }
        rows.push({
          label: t.samples,
          value: t.samplesVal.replace('{n}', String(b.n)).replace('{time}', fmtTime(b.at)),
        });
        if (b.reset > 0) {
          rows.push({ label: t.resetAt, value: fmtDateTime(b.reset) });
        }
        const notes = slot.resets.map(ts => t.resetHappened.replace('{time}', fmtTime(ts)));
        tip = {
          title: spanTitle,
          meta,
          total: b.last === 0 ? t.exhausted : t.remaining.replace('{pct}', pctStr.replace(/%$/, '')),
          groups: [rows],
          ...(notes.length ? { notes } : {}),
        };
      } else {
        const notes = slot.resets.map(ts => t.resetHappened.replace('{time}', fmtTime(ts)));
        tip = {
          title: spanTitle,
          meta,
          prose: t.noData,
          ...(notes.length ? { notes } : {}),
        };
      }

      let resetMark = '';
      if (slot.resets.length) {
        const showLabel = slot.index - lastResetLabelIdx >= 6;
        if (showLabel) lastResetLabelIdx = slot.index;
        const leftPct = Math.max(0, Math.min(92, Math.round(((slot.resets[0] - slot.startSec) / Math.max(1, slot.endSec - slot.startSec)) * 100)));
        resetMark = `<span class="qh-reset-line" style="left:${leftPct}%" aria-hidden="true">${showLabel ? `<span class="qh-reset-tag">${escapeHtml(t.resetTag)}</span>` : ''}</span>`;
      }

      const barInner = slot.state === 'ok'
        ? `<span class="qh-bar-fill" style="height:${Math.max(3, slot.pct).toFixed(1)}%"></span>`
        : slot.state === 'zero'
          ? '<span class="qh-bar-zero"></span>'
          : '';
      return `<div class="qh-slot" data-qh-state="${slot.state}"${tipAttr(tip)}>${resetMark}${barInner}</div>`;
    }).join('');

    const startTick = fmtShortDate(view.pageStart);
    const midSlot = view.slots[Math.floor(view.slots.length / 2)];
    const midTick = midSlot ? fmtShortDate(midSlot.startSec) : '';
    const endTick = view.pageShift === 0 ? t.now : fmtShortDate(view.pageStop - 1);
    const xTicks = `<div class="qh-x-axis"><span>${escapeHtml(startTick)}</span>${midTick && midTick !== startTick ? `<span>${escapeHtml(midTick)}</span>` : '<span></span>'}<span>${escapeHtml(endTick)}</span></div>`;

    const chart = `<div class="qh-chart-wrap">`
      + `<div class="qh-plot" role="img" aria-label="${escapeHtml(t.title)}">`
      + `<div class="qh-grid" aria-hidden="true"><span></span><span></span><span></span></div>`
      + `<div class="qh-bars">${bars}</div>`
      + `<div class="qh-y-axis" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div>`
      + `</div>`
      + xTicks
      + `</div>`;

    return head + summary + nav + chart;
  }

  return { dictionaries, alignSlotStart, stepSlotStart, buildQuotaHistoryView, quotaHistoryHtml };
}
