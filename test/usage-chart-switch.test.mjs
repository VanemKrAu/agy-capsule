
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { usageChartOptions, usageChartPicker, buildRuntimeBundle } from '../agy-capsule/sidecars/agy_capsule/deck_injector.mjs';
import { createPresentation } from '../agy-capsule/sidecars/agy_capsule/ui.mjs';
import { createUsagePresentation } from '../agy-capsule/sidecars/agy_capsule/usage_ui.mjs';
import { createQuotaHistoryPresentation } from '../agy-capsule/sidecars/agy_capsule/quota_history_ui.mjs';

test('the first capsule card switches only between enabled views', () => {
  const prefs = { showUsageActivity: true };
  assert.deepEqual(usageChartOptions(prefs, true), { activity: true, quota: true, selected: 'activity', canSwitch: true });
  assert.equal(usageChartOptions(prefs, true, 'quota').selected, 'quota');
  assert.equal(usageChartOptions(prefs, false, 'quota').selected, 'activity');
  assert.deepEqual(usageChartOptions({}, true), { activity: false, quota: true, selected: 'quota', canSwitch: false });
});

test('both capsule charts use one localized picker; clear stays in the sidebar', () => {
  const { escapeHtml, formatTokens, formatGroupTitle } = createPresentation();
  const usage = createUsagePresentation(formatTokens, escapeHtml);
  const history = createQuotaHistoryPresentation(formatGroupTitle, escapeHtml);
  const language = 'zh-CN';
  const labels = { activity: usage.dictionaries[language].usageActivity, quota: history.dictionaries[language].title };
  const activity = usage.activityHtml(null, { language, titleControl: usageChartPicker(labels, 'activity', language, escapeHtml) });
  const nowSec = Math.floor(Date.now() / 1000);
  const data = { nowSec, pools: [{ id: 'Test', windows: { '5h': { buckets: [], resets: [] } } }] };
  const quota = history.quotaHistoryHtml(data, { language, nowSec, canClear: false, titleControl: usageChartPicker(labels, 'quota', language, escapeHtml) });
  assert.match(activity, /<button type="button" class="dk-usage-view" data-usage-chart="quota"/);
  assert.match(quota, /data-usage-chart="activity"/);
  assert.doesNotMatch(activity, /<select/);
  assert.doesNotMatch(quota, /data-qh-clear/);
  assert.match(history.quotaHistoryHtml(data), /data-qh-clear/);
  assert.doesNotMatch(usage.activityHtml(null), /data-usage-chart/);
  assert.doesNotThrow(() => new vm.Script(buildRuntimeBundle(1).code));
});
