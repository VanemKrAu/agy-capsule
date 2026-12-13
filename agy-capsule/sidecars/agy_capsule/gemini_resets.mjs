const minute = 60_000;
const endpoint = 'https://gemini-resets.com/api/v1/status?ref=gh-agy-capsule';

function post(url) {
  return typeof url === 'string' && /^https:\/\/x\.com\/\w+\/status\/\d+$/.test(url) ? url : '';
}

export function resetSnapshot(data) {
  const last = data.latest_reset, plan = data.scheduled_reset, watch = data.active_watch;
  const at = Date.parse(last?.announced_at) || 0;
  const scheduled = Date.parse(plan?.scheduled_for) || 0;
  const observed = Date.parse(watch?.observed_at) || 0;
  return {
    at, url: post(last?.source?.url), all: last?.scope === 'all' && last?.reset_type === 'full',
    scheduled: scheduled > at ? scheduled : 0,
    waiting: plan?.status === 'awaiting_confirmation', planUrl: post(plan?.tweet_url),
    observed, until: observed > at ? Date.parse(watch?.expires_at) || 0 : 0,
    hint: String(watch?.text || '').replace(/^(@\w+\s+)+/, '').trim().slice(0, 48),
    hintUrl: post(watch?.tweet_url),
  };
}

// One shared cache. Called from active deck ticks, never awaited by account quota reads.
export function createResetFeed(get = fetch, clock = Date.now) {
  let snapshot, updated = 0, retry = 0, busy = false;
  return {
    read() { return clock() - updated < 60 * minute ? snapshot : undefined; },
    async refresh({ visible = false, recovered = false } = {}) {
      const now = clock();
      let delay = visible || snapshot?.until > now ? 5 : 15;
      if (recovered || (snapshot?.scheduled && snapshot.scheduled - now <= 10 * minute)) delay = 1;
      if (busy || now < retry || (snapshot && now - updated < delay * minute)) return;
      busy = true;
      try {
        const res = await get(endpoint, { signal: AbortSignal.timeout(8000), redirect: 'error' });
        if (!res.ok) throw Error('reset feed unavailable');
        const { data } = await res.json();
        if (!data || !('latest_reset' in data)) throw Error('invalid reset feed');
        snapshot = resetSnapshot(data);
        updated = clock();
      } catch {
        retry = clock() + 5 * minute;
      } finally {
        busy = false;
      }
    },
  };
}

// Also serialized into the injected page. Keep dependencies explicit.
export function resetHeader(s, language, escape, now = Date.now(), showSource = true) {
  if (!s) return '';
  const en = language === 'en', tw = language === 'zh-TW';
  const tr = (cn, traditional, english) => en ? english : tw ? traditional : cn;
  const link = (url, label, title = '') => url
    ? '<a href="' + escape(url) + '" target="_blank" rel="noopener noreferrer" title="' + escape(title) + '">' + escape(label) + '</a>'
    : '<span title="' + escape(title) + '">' + escape(label) + '</span>';
  const locale = en ? 'en-US' : tw ? 'zh-TW' : 'zh-CN';
  const hintActive = !s.scheduled && s.until > now;
  const timestamp = hintActive ? s.observed : s.at;
  const stamp = new Date(timestamp).toLocaleString(locale);
  const mins = Math.max(1, Math.floor((now - timestamp) / 60000));
  const amount = mins >= 1440 ? Math.floor(mins / 1440) : mins >= 60 ? Math.floor(mins / 60) : mins;
  const unit = mins >= 1440 ? tr('天','天','d') : mins >= 60 ? tr('小时','小時','h') : tr('分钟','分鐘','m');
  const age = en ? amount + unit + ' ago' : amount + ' ' + unit + '前';
  let text;
  if (s.scheduled) {
    const date = new Date(s.scheduled), tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const day = date.toDateString() === new Date(now).toDateString() ? tr('今天','今天','today ')
      : date.toDateString() === tomorrow.toDateString() ? tr('明天','明天','tomorrow ')
      : date.toLocaleDateString(locale, { month: 'short', day: 'numeric' }) + (en ? ' ' : '');
    const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const label = s.waiting || s.scheduled <= now ? tr('预告时间已到，暂无后续','預告時間已到，暫無後續','Scheduled time reached · No update yet')
      : en ? 'Reset expected ' + day + time : tr('预计','預計','') + day + ' ' + time + tr(' 重置',' 重設','');
    text = link(s.planUrl, label, date.toLocaleString(locale));
  } else if (hintActive) {
    text = link(s.hintUrl, tr('社区推测','社群推測','Community speculation') + ' · ' + age,
      s.hint ? '“' + s.hint + '” · ' + stamp : stamp);
  } else if (!s.at) return '';
  else if (mins < 1440) {
    const label = s.all ? tr('全员重置','全員重設','Reset for everyone') : tr('已宣布重置','已宣布重設','Reset announced');
    text = link(s.url, label, stamp);
  } else {
    text = link(s.url, en ? 'Reset ' + age : age + tr('重置','重設',''), stamp);
  }
  const source = showSource ? '<br><a class="dk-reset-source" href="https://gemini-resets.com/' +
    (en ? '' : locale) + '?ref=gh-agy-capsule" target="_blank" rel="noopener noreferrer">Gemini Resets ↗</a>' : '';
  return '<div class="dk-reset-news">' + text + source + '</div>';
}
