import test from 'node:test';
import assert from 'node:assert/strict';
import { createResetFeed, resetHeader, resetSnapshot } from '../agy-capsule/sidecars/agy_capsule/gemini_resets.mjs';
import { createPresentation } from '../agy-capsule/sidecars/agy_capsule/ui.mjs';
import { normalizeSettings } from '../agy-capsule/sidecars/agy_capsule/settings.mjs';
import { toView } from '../agy-capsule/sidecars/agy_capsule/deck_injector.mjs';

const now = new Date(2026, 11, 12, 10).getTime();
const minute = 60000;
const iso = ms => new Date(ms).toISOString();
const last = { announced_at: iso(now - 6 * 86400000), scope: 'all', reset_type: 'full',
  verification: 'provisional', source: { url: 'https://x.com/team/status/123' } };
const data = { latest_reset: last };
const { escapeHtml } = createPresentation();
const render = (input, time = now) => resetHeader(resetSnapshot(input), 'zh-CN', escapeHtml, time);

test('historical provisional posts are not forecasts; only enabled panels get one header above all pools', () => {
  const props = { geminiResets: resetSnapshot(data), quotaGroups: [{ displayName: 'Gemini' }, { displayName: 'Claude' }] };
  assert.doesNotMatch(toView({ ...props, prefs: normalizeSettings({}) }).quotaHtml, /dk-reset-news/);
  const html = toView({ ...props, prefs: normalizeSettings({ showGeminiResets: true }) }).quotaHtml;
  assert.equal(html.match(/dk-reset-news/g)?.length, 1);
  assert.match(html, /dk-reset-source/);
  const compact = toView({ ...props, prefs: normalizeSettings({ showGeminiResets: true, showGeminiResetsSource: false }) }).quotaHtml;
  assert.doesNotMatch(compact, /dk-reset-source|<br>/);
  assert.ok(compact.includes(last.source.url));
  assert.ok(html.indexOf('dk-reset-news') < html.indexOf('dk-q-group'));
  assert.match(render(data), />6 天前重置<\/a>/);
  assert.doesNotMatch(render(data), /自动识别|社区推测|待核实/);
});

test('expired hints disappear; a scheduled time does not by itself mean a reset', () => {
  const hint = { ...data, active_watch: { observed_at: iso(now - minute), expires_at: iso(now + minute),
    tweet_url: 'javascript:alert(1)', text: '@abc <img>' } };
  assert.match(render(hint), /title="“&lt;img&gt;”[^"]*">社区推测 · 1 分钟前</);
  assert.doesNotMatch(render(hint), /6 天前|team\/status\/123/);
  assert.doesNotMatch(render(hint), /javascript:|<img>/);
  assert.doesNotMatch(render(hint, now + minute), /社区推测/);
  const due = new Date(2026, 11, 13, 10).getTime();
  const planned = { ...hint, scheduled_reset: { scheduled_for: iso(due), status: 'pending' } };
  assert.match(render(planned), /预计明天 10:00 重置/);
  assert.doesNotMatch(render(planned), /6 天前|team\/status\/123/);
  assert.match(render(planned, due), /预告时间已到，暂无后续/);
  const announced = { ...planned, latest_reset: { ...last, announced_at: iso(due) } };
  assert.match(render(announced, due + 12 * minute), />全员重置<\/a>/);
  assert.match(render({ latest_reset: { ...announced.latest_reset, scope: 'paid' } }, due), />已宣布重置<\/a>/);
});

test('concurrent views share one fetch, hover refreshes early and failed reads back off', async () => {
  let time = now, calls = 0;
  const feed = createResetFeed(async () => {
    calls++;
    return { ok: calls !== 2, json: async () => ({ data }) };
  }, () => time);
  await Promise.all([feed.refresh(), feed.refresh()]);
  time += 5 * minute;
  await feed.refresh();
  assert.equal(calls, 1);
  await feed.refresh({ visible: true });
  assert.equal(feed.read().url, last.source.url);
  await feed.refresh({ visible: true });
  assert.equal(calls, 2);
  time += 5 * minute;
  await feed.refresh({ visible: true });
  assert.equal(calls, 3);
  time += 60 * minute;
  assert.equal(feed.read(), undefined);
});
