import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyQuotaFailure,
  createQuotaScheduler,
  QUOTA_BASE_INTERVAL_MS,
  QUOTA_JITTER_MS,
  QUOTA_RATE_LIMIT_BACKOFF_MS,
  QUOTA_ERROR_BACKOFF_STEPS_MS,
} from '../agy-capsule/sidecars/agy_capsule/quota_scheduler.mjs';
import { buildRuntimeBundle, createQuotaSnapshot } from '../agy-capsule/sidecars/agy_capsule/deck_injector.mjs';
import { createPresentation } from '../agy-capsule/sidecars/agy_capsule/ui.mjs';

function createFakeClock(start = 1_000_000) {
  let current = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => current,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { id, fn, at: current + ms, delay: ms });
      return id;
    },
    clearTimer: id => { timers.delete(id); },
    activeCount: () => timers.size,
    pendingDelays: () => [...timers.values()].map(t => t.delay),
    async advance(ms) {
      const target = current + ms;
      while (true) {
        let earliest = null;
        for (const t of timers.values()) {
          if (t.at <= target && (!earliest || t.at < earliest.at)) earliest = t;
        }
        if (!earliest) break;
        current = earliest.at;
        timers.delete(earliest.id);
        earliest.fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      current = target;
    },
    async flush() {
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

test('fallback loop uses recursive setTimeout with 60s +/- 15s jitter and resets on each fetch', async () => {
  const clock = createFakeClock();
  const samples = [0, 0.5, 1]; // -> 45s, 60s, 75s
  let idx = 0;
  let calls = 0;
  const scheduler = createQuotaScheduler({
    now: clock.now,
    random: () => samples[idx++ % samples.length],
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    fetcher: async () => { calls++; return { ok: true }; },
  });

  scheduler.setActive(true);
  await clock.flush();
  assert.equal(calls, 1, 'initial activation fetches once');
  assert.deepEqual(clock.pendingDelays(), [QUOTA_BASE_INTERVAL_MS - QUOTA_JITTER_MS]);

  await clock.advance(44_999);
  assert.equal(calls, 1);
  await clock.advance(1);
  assert.equal(calls, 2);
  assert.deepEqual(clock.pendingDelays(), [QUOTA_BASE_INTERVAL_MS]);

  await clock.advance(60_000);
  assert.equal(calls, 3);
  assert.deepEqual(clock.pendingDelays(), [QUOTA_BASE_INTERVAL_MS + QUOTA_JITTER_MS]);

  scheduler.dispose();
  assert.equal(clock.activeCount(), 0);
});

test('blur/hidden stops all timers immediately with 0 background fetches; focus applies 30s cooldown', async () => {
  const clock = createFakeClock();
  let calls = 0;
  const scheduler = createQuotaScheduler({
    now: clock.now,
    random: () => 0.5, // 60s
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    fetcher: async () => { calls++; return { ok: true }; },
  });

  scheduler.setActive(true);
  await clock.flush();
  assert.equal(calls, 1);
  assert.equal(clock.activeCount(), 1);

  // Window blurs / hides: timer destroyed, 0 requests during long idle.
  scheduler.setActive(false);
  assert.equal(clock.activeCount(), 0);
  await clock.advance(10 * 60_000);
  assert.equal(calls, 1, 'strictly 0 background quota fetches while inactive');

  // Return after >= 30s -> immediate 1 fetch + reset fallback timer.
  scheduler.setActive(true);
  await clock.flush();
  assert.equal(calls, 2);
  assert.deepEqual(clock.pendingDelays(), [60_000]);

  // Leave for 20s (< 30s cooldown) and return -> NO immediate fetch, resume timer.
  scheduler.setActive(false);
  assert.equal(clock.activeCount(), 0);
  await clock.advance(20_000);
  scheduler.setActive(true);
  await clock.flush();
  assert.equal(calls, 2, 'cooldown < 30s does not fire immediately on refocus');
  assert.equal(clock.activeCount(), 1);

  // Remaining 40s expires -> fallback fires.
  await clock.advance(40_000);
  assert.equal(calls, 3);

  scheduler.dispose();
});

test('completion hook waits 1.5s-2.5s, fetches once, and resets the 60s fallback timer', async () => {
  const clock = createFakeClock();
  let calls = 0;
  const scheduler = createQuotaScheduler({
    now: clock.now,
    random: () => 0.5, // completion delay = 2000ms, fallback = 60_000ms
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    fetcher: async () => { calls++; return { ok: true }; },
  });

  scheduler.setActive(true);
  await clock.flush();
  assert.equal(calls, 1);

  await clock.advance(25_000);
  scheduler.notifyCompletion();
  await clock.advance(1_999);
  assert.equal(calls, 1);
  await clock.advance(1);
  assert.equal(calls, 2, 'completion hook fires after ~2s');
  // Fallback timer was reset to full 60s from completion fetch.
  assert.deepEqual(clock.pendingDelays(), [60_000]);

  // While inactive, completion hook schedules nothing.
  scheduler.setActive(false);
  scheduler.notifyCompletion();
  assert.equal(clock.activeCount(), 0);
  await clock.advance(10_000);
  assert.equal(calls, 2);

  scheduler.dispose();
});

test('in-flight lock and manual refresh 1s debounce prevent overlapping requests', async () => {
  const clock = createFakeClock();
  let calls = 0;
  let release;
  const scheduler = createQuotaScheduler({
    now: clock.now,
    random: () => 0.5,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    fetcher: () => {
      calls++;
      return new Promise(resolve => { release = () => resolve({ ok: true }); });
    },
  });

  scheduler.setActive(true);
  assert.equal(calls, 1);
  // Concurrent triggers while request is in flight are dropped/merged.
  scheduler.requestManualRefresh();
  scheduler.notifyCompletion();
  assert.equal(calls, 1);

  release();
  await clock.flush();

  // Rapid manual clicks within 1000ms are debounced.
  scheduler.requestManualRefresh();
  assert.equal(calls, 2);
  release();
  await clock.flush();

  await clock.advance(300);
  scheduler.requestManualRefresh();
  scheduler.requestManualRefresh();
  assert.equal(calls, 2, 'second click within 1s is debounced');

  await clock.advance(700);
  assert.equal(calls, 3, 'debounced manual refresh fires at 1s mark');
  release();
  await clock.flush();

  scheduler.dispose();
});

test('403/429 pauses polling for 15m and manual refresh recovers; transient errors back off 2m -> 5m -> 10m', async () => {
  assert.equal(classifyQuotaFailure({ status: 403 }), 'rate_limited');
  assert.equal(classifyQuotaFailure({ status: 429 }), 'rate_limited');
  assert.equal(classifyQuotaFailure({ status: 500, body: { code: 'permission_denied' } }), 'rate_limited');
  assert.equal(classifyQuotaFailure({ error: new Error('RESOURCE_EXHAUSTED') }), 'rate_limited');
  assert.equal(classifyQuotaFailure({ status: 502 }), 'transient');

  const clock = createFakeClock();
  let mode = 'transient';
  let calls = 0;
  const scheduler = createQuotaScheduler({
    now: clock.now,
    random: () => 0.5,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    fetcher: async () => {
      calls++;
      if (mode === 'transient') return { ok: false, status: 503 };
      if (mode === 'rate_limited') return { ok: false, status: 403 };
      return { ok: true };
    },
  });

  scheduler.setActive(true);
  await clock.flush();
  assert.equal(calls, 1);
  assert.deepEqual(clock.pendingDelays(), [QUOTA_ERROR_BACKOFF_STEPS_MS[0]]); // 2m

  await clock.advance(QUOTA_ERROR_BACKOFF_STEPS_MS[0]);
  assert.equal(calls, 2);
  assert.deepEqual(clock.pendingDelays(), [QUOTA_ERROR_BACKOFF_STEPS_MS[1]]); // 5m

  await clock.advance(QUOTA_ERROR_BACKOFF_STEPS_MS[1]);
  assert.equal(calls, 3);
  assert.deepEqual(clock.pendingDelays(), [QUOTA_ERROR_BACKOFF_STEPS_MS[2]]); // 10m

  // Switch to 403 -> enters 15m pause.
  mode = 'rate_limited';
  await clock.advance(QUOTA_ERROR_BACKOFF_STEPS_MS[2]);
  assert.equal(calls, 4);
  assert.equal(scheduler.getState().paused, true);
  assert.deepEqual(clock.pendingDelays(), [QUOTA_RATE_LIMIT_BACKOFF_MS]);

  // Blur + refocus during 403 pause does NOT fire upstream requests.
  scheduler.setActive(false);
  await clock.advance(60_000);
  scheduler.setActive(true);
  await clock.flush();
  assert.equal(calls, 4, 'refocus during 403 pause must not fetch');

  // Manual refresh clears pause and recovers.
  mode = 'ok';
  scheduler.requestManualRefresh();
  await clock.flush();
  assert.equal(calls, 5);
  assert.equal(scheduler.getState().paused, false);
  assert.deepEqual(clock.pendingDelays(), [60_000]);

  scheduler.dispose();
});

test('runtime bundle serializes scheduler cleanly, quotaStaleNote formats paused state, and snapshot retains valid data across 60s+ cycles', () => {
  const bundle = buildRuntimeBundle(12345);
  assert.ok(bundle.code.includes('createQuotaScheduler'));
  assert.ok(bundle.code.includes('classifyQuotaFailure'));
  assert.ok(bundle.code.includes('removeEventListener'));
  // Ensure generated bundle is syntactically valid JavaScript.
  assert.doesNotThrow(() => new Function(bundle.code));

  const pres = createPresentation();
  assert.match(pres.quotaStaleNote(null, { language: 'en' }, true), /Paused/i);
  assert.match(pres.quotaStaleNote(null, { language: 'zh-CN' }, true), /已暂停/);

  let now = 10_000;
  const snap = createQuotaSnapshot(() => now);
  snap.observe({ groups: [{ displayName: 'Gemini', buckets: [] }], at: now, billingMode: 'sub' });
  now += 75_000; // Normal max jitter cycle should not drop or mark stale.
  const mid = snap.read();
  assert.ok(mid);
  assert.equal(mid.groups.length, 1);
  assert.equal(mid.stale, false);

  snap.observe({ stale: true, paused: true });
  const paused = snap.read();
  assert.equal(paused.paused, true);
  assert.equal(paused.stale, true);
  assert.equal(paused.groups.length, 1);
});
