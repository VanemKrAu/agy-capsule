// Sidebar usage history: token activity summary and heatmap.
// Kept self-contained so the sidebar script can embed it directly beside presentation helpers.
export function createUsagePresentation(formatTokens, escapeHtml) {
  const dictionaries = {
    en: {
      usageActivity: 'Token activity',
      usageScopeTip: 'Local conversations in this product folder: uncached input, cache reads, cache writes and output. Totals include cache reads (no direct conversion to quota), exclude deleted chats and are not a bill. Days follow local time; weeks start Monday.',
      usageDaily: 'Daily', usageWeekly: 'Weekly',
      usageToday: 'Today', usageThisWeek: 'This week', usageThisMonth: 'This month', usageAllTime: 'All time',
      usageAllTimeNote: 'Current local conversations only (deleted chats are excluded).',
      usageUncached: 'Uncached', usageCacheRead: 'Cache read', usageCacheWrite: 'Cache write', usageOutput: 'Output',
      usageLess: 'Less', usageMore: 'More', usageRequests: '{n} request(s)', usageSince: 'Since {date}',
      usageLoading: 'Reading local conversations…', usageEmpty: 'No usage recorded yet.', usageUnread: '{n} conversation file(s) could not be read.',
      usageByModel: 'Usage by model', usageDay: 'Day', usageWeek: 'Week', usageMonth: 'Month', usageOlder: 'Older', usageNewer: 'Newer',
      usageUnknownModel: 'Unknown model', usageOtherModels: 'Other models', usageDefaultTier: 'Default', usageNoneInRange: 'No usage in this period.',
      usagePickDate: 'Pick date', usagePrevMonth: 'Previous month', usageNextMonth: 'Next month',
      usagePrevYear: 'Previous year', usageNextYear: 'Next year', usageJumpLatest: 'Latest', usageHasData: 'Has usage',
      usageWeekdays: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'],
    },
    'zh-CN': {
      usageActivity: 'Token 活动',
      usageScopeTip: '汇总当前产品目录的本机对话：非缓存输入、缓存读取、缓存写入和输出。合计包含缓存读取（与额度消耗无直接换算），不含已删对话，不等于账单。按本机时区划分日期，每周从周一开始。',
      usageDaily: '每日', usageWeekly: '每周',
      usageToday: '今日', usageThisWeek: '本周', usageThisMonth: '本月', usageAllTime: '累计',
      usageAllTimeNote: '仅统计现存本机对话（删除对话后数字会相应减少）。',
      usageUncached: '非缓存输入', usageCacheRead: '缓存读取', usageCacheWrite: '缓存写入', usageOutput: '输出',
      usageLess: '少', usageMore: '多', usageRequests: '{n} 次请求', usageSince: '始于 {date}',
      usageLoading: '正在读取本机对话…', usageEmpty: '暂无用量记录。', usageUnread: '{n} 个对话文件未能读取。',
      usageByModel: '按模型统计', usageDay: '日', usageWeek: '周', usageMonth: '月', usageOlder: '更早', usageNewer: '更晚',
      usageUnknownModel: '未知模型', usageOtherModels: '其他模型', usageDefaultTier: '默认', usageNoneInRange: '这段时间没有用量。',
      usagePickDate: '选择日期', usagePrevMonth: '上个月', usageNextMonth: '下个月',
      usagePrevYear: '上一年', usageNextYear: '下一年', usageJumpLatest: '回到最新', usageHasData: '有用量',
      usageWeekdays: ['一', '二', '三', '四', '五', '六', '日'],
    },
    'zh-TW': {
      usageActivity: 'Token 活動',
      usageScopeTip: '彙總目前產品目錄的本機對話：非快取輸入、快取讀取、快取寫入和輸出。合計包含快取讀取（與額度消耗無直接換算），不含已刪對話，不等於帳單。依本機時區劃分日期，每週從週一開始。',
      usageDaily: '每日', usageWeekly: '每週',
      usageToday: '今日', usageThisWeek: '本週', usageThisMonth: '本月', usageAllTime: '累計',
      usageAllTimeNote: '僅統計現存本機對話（刪除對話後數字會相應減少）。',
      usageUncached: '非快取輸入', usageCacheRead: '快取讀取', usageCacheWrite: '快取寫入', usageOutput: '輸出',
      usageLess: '少', usageMore: '多', usageRequests: '{n} 次請求', usageSince: '始於 {date}',
      usageLoading: '正在讀取本機對話…', usageEmpty: '尚無用量記錄。', usageUnread: '{n} 個對話檔案未能讀取。',
      usageByModel: '按模型統計', usageDay: '日', usageWeek: '週', usageMonth: '月', usageOlder: '更早', usageNewer: '更晚',
      usageUnknownModel: '未知模型', usageOtherModels: '其他模型', usageDefaultTier: '預設', usageNoneInRange: '這段時間沒有用量。',
      usagePickDate: '選擇日期', usagePrevMonth: '上個月', usageNextMonth: '下個月',
      usagePrevYear: '上一年', usageNextYear: '下一年', usageJumpLatest: '回到最新', usageHasData: '有用量',
      usageWeekdays: ['一', '二', '三', '四', '五', '六', '日'],
    },
  };
  const WEEKS = 53;
  const COUNTERS = ['uncached', 'cacheRead', 'cacheWrite', 'output'];
  const pad = value => String(value).padStart(2, '0');
  // Calendar days are moved around as UTC dates, so a daylight-saving change never shifts one.
  const toDate = day => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))));
  const toDay = date => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const addDays = (day, count) => {
    const date = toDate(day);
    date.setUTCDate(date.getUTCDate() + count);
    return toDay(date);
  };
  const weekStart = day => addDays(day, -((toDate(day).getUTCDay() + 6) % 7)); // weeks start on Monday
  function localDay(epochMs = Date.now()) {
    const date = new Date(epochMs);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  const emptyParts = () => ({ requests: 0, uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
  const addParts = (target, source = {}) => {
    target.requests += source.requests || 0;
    for (const key of COUNTERS) target[key] += source[key] || 0;
  };
  const tokensOf = (bucket = {}) => (bucket.uncached || 0) + (bucket.cacheRead || 0) + (bucket.cacheWrite || 0) + (bucket.output || 0);
  const exact = value => Number(value || 0).toLocaleString('en-US');
  const requestsText = (count, t) => t.usageRequests.replace('{n}', exact(count));
  const breakdownRows = (bucket, t) => [
    { label: t.usageUncached, value: exact(bucket.uncached) },
    { label: t.usageCacheRead, value: exact(bucket.cacheRead) },
    ...(bucket.cacheWrite > 0 ? [{ label: t.usageCacheWrite, value: exact(bucket.cacheWrite) }] : []),
    { label: t.usageOutput, value: exact(bucket.output) },
  ];
  const tipAttr = spec => ` data-usage-tip="${escapeHtml(JSON.stringify(spec))}"`;

  function usageTotals(data = {}, today = localDay()) {
    const week = weekStart(today);
    const month = today.slice(0, 7);
    const parts = { today: emptyParts(), week: emptyParts(), month: emptyParts(), all: emptyParts() };
    if (data.undated) addParts(parts.all, data.undated);
    let since = '';
    for (const day of data.days || []) {
      addParts(parts.all, day);
      since ||= day.date;
      if (day.date > today) continue;
      if (day.date === today) addParts(parts.today, day);
      if (day.date >= week) addParts(parts.week, day);
      if (day.date.slice(0, 7) === month) addParts(parts.month, day);
    }
    return {
      today: tokensOf(parts.today),
      week: tokensOf(parts.week),
      month: tokensOf(parts.month),
      all: tokensOf(parts.all),
      requests: parts.all.requests,
      since,
      parts,
    };
  }
  // Four steps on a square-root scale, so that one heavy day does not flatten all the others.
  const heatLevel = (tokens, max) => (tokens > 0 && max > 0 ? Math.max(1, Math.ceil(Math.sqrt(tokens / max) * 4)) : 0);
  // The last weeks as columns, oldest first; the weekly view has one cell per column.
  function activityView(data = {}, { today = localDay(), scale = 'day', weeks = WEEKS } = {}) {
    const byDate = new Map((data.days || []).map(day => [day.date, day]));
    const first = addDays(weekStart(today), -7 * (weeks - 1));
    const columns = [];
    let max = 0;
    for (let week = 0; week < weeks; week++) {
      const from = addDays(first, week * 7);
      const days = Array.from({ length: 7 }, (_, offset) => {
        const date = addDays(from, offset);
        const day = byDate.get(date);
        return {
          from: date, to: date,
          tokens: tokensOf(day),
          requests: day?.requests || 0,
          uncached: day?.uncached || 0,
          cacheRead: day?.cacheRead || 0,
          cacheWrite: day?.cacheWrite || 0,
          output: day?.output || 0,
          future: date > today,
        };
      });
      const sum = key => days.reduce((total, day) => total + day[key], 0);
      const cells = scale === 'week'
        ? [{
          from, to: addDays(from, 6),
          tokens: sum('tokens'), requests: sum('requests'),
          uncached: sum('uncached'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite'), output: sum('output'),
          future: false,
        }]
        : days;
      for (const cell of cells) max = Math.max(max, cell.tokens);
      // A column is labelled with a month when its week is the first to start in it.
      columns.push({ month: week > 0 && from.slice(0, 7) !== addDays(from, -7).slice(0, 7) ? from.slice(0, 7) : '', cells });
    }
    for (const column of columns) for (const cell of column.cells) cell.level = heatLevel(cell.tokens, max);
    return { scale: scale === 'week' ? 'week' : 'day', columns };
  }
  function activityHtml(data, { today = localDay(), scale = 'day', language = 'en', titleControl = '' } = {}) {
    const t = dictionaries[language] || dictionaries.en;
    const title = `<span class="usage-title"${tipAttr({ prose: t.usageScopeTip })}>${escapeHtml(t.usageActivity)}</span>`;
    const head = `<div class="usage-head">${titleControl || title}<span class="usage-seg" role="group">`
      + [['day', t.usageDaily], ['week', t.usageWeekly]].map(([value, label]) => `<button type="button" data-usage-scale="${value}" aria-pressed="${value === scale}">${escapeHtml(label)}</button>`).join('')
      + '</span></div>';
    if (!data) return head + `<div class="usage-note">${escapeHtml(t.usageLoading)}</div>`;
    // Totals are incomplete while a conversation could not be read; say so instead of hiding it.
    const unread = data.unread > 0 ? `<div class="usage-note">${escapeHtml(t.usageUnread.replace('{n}', exact(data.unread)))}</div>` : '';
    const totals = usageTotals(data, today);
    if (!totals.requests) return head + `<div class="usage-note">${escapeHtml(t.usageEmpty)}</div>` + unread;
    const view = activityView(data, { today, scale });
    const monthName = new Intl.DateTimeFormat(language, { month: 'short', timeZone: 'UTC' });
    const totalTip = (value, part, extra = '') => {
      if (value > 0) {
        return {
          title: `${exact(value)} tokens`,
          meta: requestsText(part.requests, t),
          groups: [breakdownRows(part, t)],
          ...(extra ? { notes: [extra] } : {}),
        };
      }
      return extra ? { title: '0 tokens', notes: [extra] } : { prose: '0 tokens' };
    };
    const total = (key, value, part, extra = '') => `<div class="usage-total"${tipAttr(totalTip(value, part, extra))}><span>${escapeHtml(t[key])}</span><b>${formatTokens(value)}</b></div>`;
    const span = item => (item.from === item.to ? item.from : `${item.from} – ${item.to}`);
    const cellTip = item => (item.tokens
      ? { title: span(item), meta: requestsText(item.requests, t), total: `${exact(item.tokens)} tokens`, groups: [breakdownRows(item, t)] }
      : { prose: span(item) });
    const cell = item => (item.future ? '<i class="usage-cell" data-future></i>'
      : `<i class="usage-cell" data-level="${item.level}"${tipAttr(cellTip(item))}></i>`);
    const since = [totals.since && t.usageSince.replace('{date}', totals.since), requestsText(totals.requests, t)].filter(Boolean).join(' · ');
    return head
      + `<div class="usage-totals">${total('usageToday', totals.today, totals.parts.today)}${total('usageThisWeek', totals.week, totals.parts.week)}${total('usageThisMonth', totals.month, totals.parts.month)}${total('usageAllTime', totals.all, totals.parts.all, t.usageAllTimeNote)}</div>`
      + `<div class="usage-heat" data-scale="${view.scale}" role="img" aria-label="${escapeHtml(t.usageActivity)}">`
      + view.columns.map(column => `<div class="usage-heat-col">${column.month ? `<span class="usage-heat-month">${escapeHtml(monthName.format(toDate(column.month + '-01')))}</span>` : ''}${column.cells.map(cell).join('')}</div>`).join('')
      + '</div>'
      + `<div class="usage-foot"><span>${escapeHtml(since)}</span><span class="usage-legend">${escapeHtml(t.usageLess)}${[0, 1, 2, 3, 4].map(level => `<i class="usage-cell" data-level="${level}"></i>`).join('')}${escapeHtml(t.usageMore)}</span></div>`
      + unread;
  }

  const PALETTE = ['#388bfd', '#e86a24', '#00b386', '#d4940a', '#a371f7', '#e06c75'];
  const SPANS = { day: 14, week: 12, month: 12 };
  const TIER_LABEL = { off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', extra: 'Extra', max: 'Max', thinking: 'Thinking' };
  const PAREN_TIER_RE = /^(.*?)\s*\((?:thinking[\s,/-]+)?(off|minimal|low|medium|high|xhigh|extra|max)(?:\s+thinking)?\)$/i;
  const PAREN_THINK_RE = /^(.*?)\s*\((thinking)\)$/i;
  const SLUG_TIER_RE = /^([^\s()]+?)(?:-thinking)?-(off|minimal|low|medium|high|xhigh|extra|max)(?:-thinking)?$/i;
  const SLUG_THINK_RE = /^([^\s()]+)-(thinking)$/i;

  const GEMINI_ELEMENT_VERSION_RE = /^(gemini)([\s._-]+)4([\s._-]+)(neon|carbon|hydrogen|helium|argon)(?=$|[\s._(-])/i;
  const canonicalizeGeminiElementName = raw => String(raw || '').replace(GEMINI_ELEMENT_VERSION_RE, '$1$2$4');

  // Groups effort variants under their model family while keeping the tier for hover details.
  // Also strips trailing effort tiers from fallback response_model slugs and aligns their key
  // with display names when both appear in the history.
  function splitModelName(raw) {
    const trimmed = canonicalizeGeminiElementName(String(raw || '').trim().replace(/^models\//i, '').trim());
    if (!trimmed) return { key: '', family: '', tier: '', isDisplay: false };
    let family = trimmed;
    let tier = '';
    let match = PAREN_TIER_RE.exec(trimmed) || PAREN_THINK_RE.exec(trimmed);
    if (match && match[1].trim()) {
      family = match[1].trim();
      tier = TIER_LABEL[match[2].toLowerCase()] || match[2];
    } else if (!/\s/.test(trimmed)) {
      match = SLUG_TIER_RE.exec(trimmed) || SLUG_THINK_RE.exec(trimmed);
      if (match && match[1].length >= 2) {
        family = match[1];
        tier = TIER_LABEL[match[2].toLowerCase()] || match[2];
      }
    }
    const key = family.toLowerCase().replace(/[\s._-]+/g, '-');
    const isDisplay = /\s|[A-Z]/.test(family);
    return { key, family, tier, isDisplay };
  }

  const MIN_DAY = '2000-01-01';
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const MONTH_RE = /^\d{4}-\d{2}$/;
  const addMonths = (month, count) => {
    const date = toDate(month + '-01');
    date.setUTCMonth(date.getUTCMonth() + count);
    return toDay(date).slice(0, 7);
  };
  const monthEnd = month => addDays(addMonths(month, 1) + '-01', -1);
  function clampAnchor(anchor, today = localDay()) {
    if (!DAY_RE.test(String(anchor || ''))) return today;
    if (anchor > today) return today;
    if (anchor < MIN_DAY) return MIN_DAY;
    return anchor;
  }
  function stepAnchor(anchor, period, delta, today = localDay()) {
    const unit = SPANS[period] ? period : 'day';
    const count = SPANS[unit];
    const base = clampAnchor(anchor, today);
    const dir = Number(delta) || 0;
    if (!dir) return base;
    if (unit === 'month') {
      const target = addMonths(base.slice(0, 7), count * dir);
      if (target >= today.slice(0, 7)) return today;
      const end = monthEnd(target);
      return end < MIN_DAY ? MIN_DAY : end;
    }
    const step = unit === 'week' ? 7 : 1;
    const next = addDays(base, step * count * dir);
    if (unit === 'week' && weekStart(next) >= weekStart(today)) return today;
    return clampAnchor(next, today);
  }
  // One page of bars, oldest first: 14 days, 12 weeks or 12 months, ending at `anchor` (or `shift` pages before it).
  function usagePeriods(today, period, shift = 0, anchor = null) {
    const unit = SPANS[period] ? period : 'day';
    const count = SPANS[unit];
    const effective = clampAnchor(anchor, today);
    const pageShift = Math.min(0, shift || 0);
    if (unit === 'month') {
      const last = addMonths(effective.slice(0, 7), count * pageShift);
      return Array.from({ length: count }, (_, index) => {
        const month = addMonths(last, index - count + 1);
        return { from: month + '-01', to: monthEnd(month), name: month, label: String(Number(month.slice(5))) };
      });
    }
    const step = unit === 'week' ? 7 : 1;
    const last = addDays(unit === 'week' ? weekStart(effective) : effective, step * count * pageShift);
    return Array.from({ length: count }, (_, index) => {
      const from = addDays(last, step * (index - count + 1));
      const to = addDays(from, step - 1);
      return { from, to, name: from === to ? from : `${from} – ${to}`, label: unit === 'week' ? `${Number(from.slice(5, 7))}/${Number(from.slice(8))}` : String(Number(from.slice(8))) };
    });
  }
  // Stacked bars for one page and the model families behind them. A family's colour follows its
  // all-time rank so it stays the same from page to page; families beyond the palette share the
  // last slot, while effort tiers stay available for hover details.
  function modelView(data = {}, { today = localDay(), period = 'day', shift = 0, anchor = null } = {}) {
    const unit = SPANS[period] ? period : 'day';
    const days = (data.days || []).filter(day => !(day.date > today));
    const allTime = new Map();
    const familyLabel = new Map();
    for (const day of days) {
      for (const model of day.models || []) {
        const parsed = splitModelName(model.name);
        allTime.set(parsed.key, (allTime.get(parsed.key) || 0) + tokensOf(model));
        const existing = familyLabel.get(parsed.key);
        if (!existing || (parsed.isDisplay && !existing.isDisplay) || (parsed.isDisplay === existing.isDisplay && parsed.family < existing.family)) {
          familyLabel.set(parsed.key, { name: parsed.family, isDisplay: parsed.isDisplay });
        }
      }
    }
    const ranked = [...allTime].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([key]) => key);
    const slotOf = new Map(ranked.map((key, index) => [key, Math.min(index, PALETTE.length)]));
    const series = [...PALETTE, 'rgba(142, 142, 147, 0.55)'].map((color, index) => {
      const key = index < PALETTE.length ? ranked[index] : null;
      return {
        key,
        name: key === null ? null : (key === undefined ? undefined : familyLabel.get(key)?.name ?? ''),
        color,
        ...emptyParts(),
        tiersMap: new Map(),
        familiesMap: new Map(),
      };
    });
    const bars = usagePeriods(today, unit, Math.min(0, shift), anchor).map(span => ({ ...span, tokens: 0, requests: 0, parts: series.map(() => 0) }));
    const pageParts = emptyParts();
    for (const day of days) {
      const bar = bars.find(span => span.from <= day.date && day.date <= span.to);
      if (!bar) continue;
      for (const model of day.models || []) {
        const parsed = splitModelName(model.name);
        const slot = slotOf.get(parsed.key);
        const tokens = tokensOf(model);
        bar.parts[slot] += tokens;
        bar.tokens += tokens;
        bar.requests += model.requests || 0;
        addParts(pageParts, model);
        const entry = series[slot];
        addParts(entry, model);
        if (slot < PALETTE.length) {
          const tierBucket = entry.tiersMap.get(parsed.tier) ?? entry.tiersMap.set(parsed.tier, emptyParts()).get(parsed.tier);
          addParts(tierBucket, model);
        } else {
          const famName = familyLabel.get(parsed.key)?.name ?? '';
          const famBucket = entry.familiesMap.get(parsed.key) ?? entry.familiesMap.set(parsed.key, { name: famName, ...emptyParts() }).get(parsed.key);
          addParts(famBucket, model);
        }
      }
    }
    const finalize = entry => {
      const tiers = [...entry.tiersMap.entries()]
        .map(([tier, bucket]) => ({ tier, tokens: tokensOf(bucket), ...bucket }))
        .filter(item => item.tokens > 0)
        .sort((a, b) => b.tokens - a.tokens || (a.tier < b.tier ? -1 : a.tier > b.tier ? 1 : 0));
      const families = [...entry.familiesMap.values()]
        .map(bucket => ({ ...bucket, tokens: tokensOf(bucket) }))
        .filter(item => item.tokens > 0)
        .sort((a, b) => b.tokens - a.tokens || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return {
        key: entry.key, name: entry.name, color: entry.color,
        requests: entry.requests, uncached: entry.uncached, cacheRead: entry.cacheRead, cacheWrite: entry.cacheWrite, output: entry.output,
        tokens: tokensOf(entry),
        tiers,
        families,
      };
    };
    const [first, last] = [bars[0], bars.at(-1)];
    const [start, end] = unit === 'month' ? [first.name, last.name] : [first.from, last.to];
    const range = unit === 'month' && start.slice(0, 4) === end.slice(0, 4) && start.endsWith('-01') && end.endsWith('-12')
      ? start.slice(0, 4)
      : `${start} – ${end.slice(0, 4) === start.slice(0, 4) ? end.slice(5) : end}`;
    const finalized = series.map(finalize);
    const newer = unit === 'month'
      ? last.name < today.slice(0, 7)
      : unit === 'week'
        ? last.from < weekStart(today)
        : last.to < today;
    return {
      bars,
      series: finalized,
      max: Math.max(...bars.map(bar => bar.tokens)),
      tokens: tokensOf(pageParts),
      requests: pageParts.requests,
      parts: pageParts,
      models: finalized
        .filter(entry => entry.tokens > 0)
        .sort((a, b) => (a.name === null) - (b.name === null) || b.tokens - a.tokens),
      range,
      startDate: first.from,
      endDate: last.to,
      anchor: newer ? clampAnchor(last.to, today) : today,
      older: days.length > 0 && first.from > days[0].date,
      newer,
    };
  }
  function modelsHtml(data, { today = localDay(), period = 'day', shift = 0, anchor = null, calendarOpen = false, language = 'en', showUnread = true } = {}) {
    const unit = SPANS[period] ? period : 'day';
    const t = dictionaries[language] || dictionaries.en;
    const head = `<div class="usage-head"><span class="usage-title"${tipAttr({ prose: t.usageScopeTip })}>${escapeHtml(t.usageByModel)}</span><span class="usage-seg" role="group">`
      + [['day', t.usageDay], ['week', t.usageWeek], ['month', t.usageMonth]].map(([value, label]) => `<button type="button" data-usage-period="${value}" aria-pressed="${value === unit}">${escapeHtml(label)}</button>`).join('')
      + '</span></div>';
    const note = text => `<div class="usage-note">${escapeHtml(text)}</div>`;
    if (!data) return head + note(t.usageLoading);
    const unread = showUnread && data.unread > 0 ? note(t.usageUnread.replace('{n}', exact(data.unread))) : '';
    if (!(data.days || []).length) return head + note(t.usageEmpty) + unread;
    const view = modelView(data, { today, period: unit, shift, anchor });
    const nameOf = entry => (entry.name === null ? t.usageOtherModels : entry.name || t.usageUnknownModel);
    const step = (delta, label, enabled) => `<button type="button" data-usage-shift="${delta}" aria-label="${escapeHtml(label)}"${enabled ? '' : ' disabled'}>${delta < 0 ? '‹' : '›'}</button>`;
    // Week labels are wider than a bar, so every other one is left out.
    const stride = unit === 'week' ? 2 : 1;
    const bar = (item, index) => {
      const weight = view.max > 0 ? Math.round(item.tokens / view.max * 1000) : 0;
      const barTip = item.tokens
        ? {
          title: item.name,
          meta: requestsText(item.requests, t),
          total: `${exact(item.tokens)} tokens`,
          groups: [item.parts.map((tokens, slot) => (tokens
            ? { label: nameOf(view.series[slot]), value: exact(tokens), color: view.series[slot].color }
            : null)).filter(Boolean)],
        }
        : { prose: item.name };
      return `<div class="usage-bar"${tipAttr(barTip)}><span style="flex:${1000 - weight} 0 0"></span>`
        + (item.tokens ? `<span class="usage-bar-stack" style="flex:${weight} 0 0">${item.parts.map((tokens, slot) => (tokens ? `<i style="flex:${Math.max(1, Math.round(tokens / item.tokens * 1000))} 0 0;background:${view.series[slot].color}"></i>` : '')).join('')}</span>` : '')
        + ((view.bars.length - 1 - index) % stride === 0 ? `<span class="usage-bar-x">${escapeHtml(item.label)}</span>` : '')
        + '</div>';
    };
    const rowTip = entry => {
      const groups = [breakdownRows(entry, t)];
      if (entry.name === null && entry.families.length) {
        groups.push(entry.families.map(fam => ({
          label: fam.name || t.usageUnknownModel,
          value: `${exact(fam.tokens)} (${Math.round(fam.tokens / entry.tokens * 100)}%) · ${requestsText(fam.requests, t)}`,
        })));
      } else if (entry.tiers.some(item => item.tier)) {
        groups.push(entry.tiers.map(item => ({
          label: item.tier || t.usageDefaultTier,
          value: `${exact(item.tokens)} (${Math.round(item.tokens / entry.tokens * 100)}%) · ${requestsText(item.requests, t)}`,
        })));
      }
      return { meta: requestsText(entry.requests, t), groups };
    };
    const row = entry => `<div class="usage-model"${tipAttr(rowTip(entry))}>`
      + `<span class="usage-dot" style="background:${entry.color}"></span><span class="usage-model-name">${escapeHtml(nameOf(entry))}</span>`
      + `<span class="usage-model-share">${Math.round(entry.tokens / view.tokens * 100)}%</span><span class="usage-model-tokens">${formatTokens(entry.tokens)}</span></div>`;
    const totalTip = view.tokens > 0
      ? { title: `${exact(view.tokens)} tokens`, meta: requestsText(view.requests, t), groups: [breakdownRows(view.parts, t)] }
      : { prose: '0 tokens' };
    const rangeControl = unit === 'month'
      ? `<span class="usage-range" title="${escapeHtml(view.range)}">${escapeHtml(view.range)}</span>`
      : `<button type="button" class="usage-range" data-usage-calendar-toggle aria-haspopup="dialog" aria-expanded="${calendarOpen ? 'true' : 'false'}" title="${escapeHtml(`${t.usagePickDate} · ${view.range}`)}"><span class="usage-range-text">${escapeHtml(view.range)}</span><span class="usage-range-caret" aria-hidden="true">▾</span></button>`;
    return head
      + `<div class="usage-nav">${step(-1, t.usageOlder, view.older)}${rangeControl}${step(1, t.usageNewer, view.newer)}`
      + `<span class="usage-nav-total"${tipAttr(totalTip)}>${formatTokens(view.tokens)} · ${escapeHtml(requestsText(view.requests, t))}</span></div>`
      + `<div class="usage-bars" role="img" aria-label="${escapeHtml(t.usageByModel)}">${view.bars.map(bar).join('')}</div>`
      + (view.models.length ? `<div class="usage-models">${view.models.map(row).join('')}</div>` : note(t.usageNoneInRange))
      + unread;
  }
  function calendarHtml(data, { today = localDay(), period = 'day', anchor = null, cursor = null, language = 'en' } = {}) {
    const unit = SPANS[period] ? period : 'day';
    if (unit === 'month') return '';
    const t = dictionaries[language] || dictionaries.en;
    const effective = clampAnchor(anchor, today);
    const bars = usagePeriods(today, unit, 0, effective);
    const [first, last] = [bars[0], bars.at(-1)];
    const isLatest = unit === 'week' ? last.from >= weekStart(today) : last.to >= today;
    const activeDays = new Set();
    const activeMonths = new Set();
    let earliestDay = '';
    for (const day of data?.days || []) {
      if (!day?.date || day.date > today) continue;
      if (!earliestDay || day.date < earliestDay) earliestDay = day.date;
      if (tokensOf(day) <= 0) continue;
      activeDays.add(day.date);
      activeMonths.add(day.date.slice(0, 7));
    }
    const footer = `<div class="usage-cal-foot"><span class="usage-cal-legend"><i class="usage-cal-dot" aria-hidden="true"></i>${escapeHtml(t.usageHasData)}</span>`
      + `<button type="button" class="usage-cal-today" data-usage-cal-today${isLatest ? ' disabled' : ''}>${escapeHtml(t.usageJumpLatest)}</button></div>`;
    if (unit === 'week') {
      const maxYear = Number(today.slice(0, 4));
      const minYear = Math.min(maxYear, Number((earliestDay || MIN_DAY).slice(0, 4)));
      const rawYear = Number(String(cursor || effective.slice(0, 4)).slice(0, 4));
      const year = Math.max(minYear, Math.min(maxYear, Number.isFinite(rawYear) ? rawYear : maxYear));
      const monthFmt = new Intl.DateTimeFormat(language, { month: 'short', timeZone: 'UTC' });
      const head = `<div class="usage-cal-head">`
        + `<button type="button" class="usage-cal-nav" data-usage-cal-nav="-1" aria-label="${escapeHtml(t.usagePrevYear)}"${year <= minYear ? ' disabled' : ''}>‹</button>`
        + `<span class="usage-cal-title">${year}</span>`
        + `<button type="button" class="usage-cal-nav" data-usage-cal-nav="1" aria-label="${escapeHtml(t.usageNextYear)}"${year >= maxYear ? ' disabled' : ''}>›</button>`
        + `</div>`;
      const rangeStartYm = first.from.slice(0, 7);
      const rangeEndYm = last.to.slice(0, 7);
      const selectedYm = effective.slice(0, 7);
      const cells = Array.from({ length: 12 }, (_, index) => {
        const ym = `${year}-${pad(index + 1)}`;
        const future = ym > today.slice(0, 7);
        const inRange = ym >= rangeStartYm && ym <= rangeEndYm;
        const selected = ym === selectedYm;
        const isCurrent = ym === today.slice(0, 7);
        const hasData = activeMonths.has(ym);
        const pick = isCurrent ? today : monthEnd(ym);
        const label = monthFmt.format(toDate(ym + '-01'));
        return `<button type="button" class="usage-cal-cell usage-cal-month" data-usage-cal-pick="${pick}"`
          + `${inRange ? ' data-in-range' : ''}${selected ? ' data-selected' : ''}${isCurrent ? ' data-today' : ''}${hasData ? ' data-has-data' : ''}${future ? ' disabled' : ''}>`
          + `<span>${escapeHtml(label)}</span>${hasData ? '<i class="usage-cal-dot" aria-hidden="true"></i>' : ''}</button>`;
      }).join('');
      return head + `<div class="usage-cal-months">${cells}</div>` + footer;
    }
    const maxYm = today.slice(0, 7);
    const minYm = earliestDay ? (earliestDay.slice(0, 7) < maxYm ? earliestDay.slice(0, 7) : maxYm) : MIN_DAY.slice(0, 7);
    let ym = MONTH_RE.test(String(cursor || '')) ? String(cursor) : effective.slice(0, 7);
    if (ym > maxYm) ym = maxYm;
    if (ym < minYm) ym = minYm;
    const titleFmt = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', timeZone: 'UTC' });
    const head = `<div class="usage-cal-head">`
      + `<button type="button" class="usage-cal-nav" data-usage-cal-nav="-1" aria-label="${escapeHtml(t.usagePrevMonth)}"${ym <= minYm ? ' disabled' : ''}>‹</button>`
      + `<span class="usage-cal-title">${escapeHtml(titleFmt.format(toDate(ym + '-01')))}</span>`
      + `<button type="button" class="usage-cal-nav" data-usage-cal-nav="1" aria-label="${escapeHtml(t.usageNextMonth)}"${ym >= maxYm ? ' disabled' : ''}>›</button>`
      + `</div>`;
    const weekdays = `<div class="usage-cal-weekdays">${t.usageWeekdays.map(label => `<span>${escapeHtml(label)}</span>`).join('')}</div>`;
    const gridStart = weekStart(ym + '-01');
    const lastOfMonth = monthEnd(ym);
    const totalDays = Math.round((toDate(lastOfMonth) - toDate(gridStart)) / 86_400_000) + 1;
    const cellCount = Math.ceil(totalDays / 7) * 7;
    const cells = Array.from({ length: cellCount }, (_, index) => {
      const date = addDays(gridStart, index);
      const outside = date.slice(0, 7) !== ym;
      const future = date > today;
      const inRange = date >= first.from && date <= last.to;
      const selected = date === effective;
      const isToday = date === today;
      const hasData = activeDays.has(date);
      return `<button type="button" class="usage-cal-cell" data-usage-cal-pick="${date}"`
        + `${outside ? ' data-outside' : ''}${inRange ? ' data-in-range' : ''}${selected ? ' data-selected' : ''}${isToday ? ' data-today' : ''}${hasData ? ' data-has-data' : ''}${future ? ' disabled' : ''}>`
        + `<span>${Number(date.slice(8))}</span>${hasData ? '<i class="usage-cal-dot" aria-hidden="true"></i>' : ''}</button>`;
    }).join('');
    return head + weekdays + `<div class="usage-cal-days">${cells}</div>` + footer;
  }
  const SAFE_COLOR_RE = /^(?:#[0-9a-f]{3,8}|rgba?\([\d.,\s%]+\))$/i;
  function parseTooltipSpec(input) {
    if (!input) return null;
    if (typeof input === 'object') return input;
    const raw = String(input).trim();
    if (!raw) return null;
    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {}
    }
    return { prose: raw };
  }
  function tooltipHtml(input) {
    const spec = parseTooltipSpec(input);
    if (!spec) return '';
    const chunks = [];
    const renderRows = rows => `<div class="usage-tip-rows">${rows.map(row => {
      const color = row?.color && SAFE_COLOR_RE.test(String(row.color).trim()) ? String(row.color).trim() : '';
      return `<div class="usage-tip-row"><span class="usage-tip-k">${color ? `<i class="usage-tip-dot" style="background:${color}"></i>` : ''}${escapeHtml(row?.label ?? '')}</span><span class="usage-tip-v">${escapeHtml(row?.value ?? '')}</span></div>`;
    }).join('')}</div>`;
    const groups = Array.isArray(spec.groups) ? spec.groups.filter(g => Array.isArray(g) && g.length) : [];
    const notes = Array.isArray(spec.notes) ? spec.notes.filter(Boolean) : [];
    if (spec.prose && !spec.title && !spec.meta && !spec.total && !groups.length && !notes.length) {
      return `<div class="usage-tip-prose">${escapeHtml(spec.prose)}</div>`;
    }
    if (spec.title || spec.meta) {
      chunks.push(`<div class="usage-tip-head">${spec.title ? `<span class="usage-tip-title">${escapeHtml(spec.title)}</span>` : ''}${spec.meta ? `<span class="usage-tip-meta">${escapeHtml(spec.meta)}</span>` : ''}</div>`);
    }
    if (spec.total) chunks.push(`<div class="usage-tip-total">${escapeHtml(spec.total)}</div>`);
    if (spec.prose) chunks.push(`<div class="usage-tip-prose">${escapeHtml(spec.prose)}</div>`);
    for (const group of groups) chunks.push(renderRows(group));
    for (const note of notes) chunks.push(`<div class="usage-tip-foot">${escapeHtml(note)}</div>`);
    return chunks.join('');
  }
  return { dictionaries, localDay, addMonths, stepAnchor, usageTotals, activityView, activityHtml, splitModelName, modelView, modelsHtml, calendarHtml, tooltipHtml };
}
