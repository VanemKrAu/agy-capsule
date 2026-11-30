import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeConversationSpeed } from '../agy-capsule/sidecars/agy_capsule/metrics.mjs';
import { createPresentation } from '../agy-capsule/sidecars/agy_capsule/ui.mjs';

test('summarizeConversationSpeed computes weighted avgTps across valid requests', () => {
  const res = summarizeConversationSpeed([
    { requestError: { kind: 'none' }, generation: { output: 100, ttft: 1, streaming: 1 } }, // 50 tok/s
    { requestError: { kind: 'none' }, generation: { output: 300, ttft: 1, streaming: 2 } }, // 100 tok/s
    { requestError: { kind: 'rate_limited' }, generation: { output: 50, ttft: 1, streaming: 1 } }, // ignored
    { requestError: { kind: 'none' }, generation: { output: 0, ttft: 1, streaming: 1 } }, // ignored
  ]);
  assert.equal(res.measuredRequests, 2);
  assert.equal(res.avgTps, 400 / 5);
  assert.equal(res.tpsStdDev, 25);
});

test('cacheView formats cache hit percentage with 1 decimal when cacheHitDecimal is enabled', () => {
  const ui = createPresentation();
  const data = { contextTokens: 1000, cachedIn: 984, lastStepEpochMs: Date.now() };
  assert.equal(ui.cacheView(data, { cacheHitDecimal: false }).text, '98%');
  assert.equal(ui.cacheView(data, { cacheHitDecimal: true }).text, '98.4%');
  assert.equal(ui.cacheView({ ...data, cacheMissCount: 1 }, { language: 'zh-CN', cacheHitDecimal: true }).text, '98.4% (1 未命中)');
  assert.equal(ui.cacheView({ ...data, cacheMissCount: 2 }, { language: 'en' }).text, '98% (2 miss)');
  assert.equal(ui.compactionPrefix(2, ui.dictionaries['zh-CN']), '2 压·');
  assert.equal(ui.compactionPrefix(2, ui.dictionaries.en), '2 comp · ');
  assert.equal(ui.compactionPrefix(0, ui.dictionaries.en), '');
});
