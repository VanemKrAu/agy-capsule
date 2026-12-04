export const QUOTA_BASE_INTERVAL_MS = 60_000;
export const QUOTA_JITTER_MS = 15_000;
export const QUOTA_MIN_INTERVAL_MS = 30_000;
export const QUOTA_FOCUS_COOLDOWN_MS = 30_000;
export const QUOTA_DEBOUNCE_MS = 1_000;
export const QUOTA_COMPLETION_DELAY_MIN_MS = 1_500;
export const QUOTA_COMPLETION_DELAY_MAX_MS = 2_500;
export const QUOTA_RATE_LIMIT_BACKOFF_MS = 15 * 60_000;
export const QUOTA_ERROR_BACKOFF_STEPS_MS = Object.freeze([2 * 60_000, 5 * 60_000, 10 * 60_000]);

// Self-contained so buildRuntimeBundle can serialize it into renderer contexts.
export function classifyQuotaFailure(input = {}) {
  const status = Number(input?.status || input?.error?.status || input?.error?.httpStatus || 0);
  if (status === 403 || status === 429) return 'rate_limited';
  const rawCode = String(
    input?.body?.code ?? input?.body?.error?.code ?? input?.body?.error?.status ??
    input?.error?.code ?? input?.error?.rawCode ?? ''
  ).toLowerCase();
  if (rawCode === 'permission_denied' || rawCode === 'resource_exhausted' || rawCode === '403' || rawCode === '429') {
    return 'rate_limited';
  }
  const message = String(
    input?.body?.message ?? input?.body?.error?.message ?? input?.error?.message ?? ''
  );
  if (/\b(?:403|429)\b|permission_denied|resource_exhausted|too many requests|rate.?limit/i.test(message)) {
    return 'rate_limited';
  }
  return 'transient';
}

// Self-contained recursive-setTimeout quota scheduler shared by Node sidecar and IDE renderer.
// Guarantees:
// - Never uses setInterval; computes 60s +/- 15s (clamped >= 30s) per cycle.
// - Cancels pending timers immediately when inactive (hidden/blurred); schedules nothing while inactive.
// - Focus/visible return triggers 1 fetch if >= 30s since last success, otherwise resumes fallback timer.
// - Single in-flight lock; 1s debounce on rapid triggers; 1.5s-2.5s delay on completion hooks.
// - 403/429 pauses automatic polling for 15m (manual refresh can recover); transient errors back off 2m -> 5m -> 10m.
export function createQuotaScheduler(options = {}) {
  const fetcher = options.fetcher;
  const now = options.now || Date.now;
  const random = options.random || Math.random;
  const setTimer = options.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer || (id => clearTimeout(id));
  const minIntervalMs = Math.max(30_000, Number(options.minIntervalMs) || 30_000);
  const baseIntervalMs = Math.max(minIntervalMs, Number(options.baseIntervalMs) || 60_000);
  const jitterMs = Math.max(0, Math.min(baseIntervalMs - minIntervalMs, Number.isFinite(options.jitterMs) ? options.jitterMs : 15_000));
  const focusCooldownMs = Math.max(0, Number.isFinite(options.focusCooldownMs) ? options.focusCooldownMs : 30_000);
  const debounceMs = Math.max(0, Number.isFinite(options.debounceMs) ? options.debounceMs : 1_000);
  const completionDelayMinMs = Math.max(0, Number.isFinite(options.completionDelayMinMs) ? options.completionDelayMinMs : 1_500);
  const completionDelayMaxMs = Math.max(completionDelayMinMs, Number.isFinite(options.completionDelayMaxMs) ? options.completionDelayMaxMs : 2_500);
  const rateLimitBackoffMs = Math.max(minIntervalMs, Number(options.rateLimitBackoffMs) || 15 * 60_000);
  const errorBackoffStepsMs = Array.isArray(options.errorBackoffStepsMs) && options.errorBackoffStepsMs.length > 0
    ? options.errorBackoffStepsMs
    : [2 * 60_000, 5 * 60_000, 10 * 60_000];
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : null;

  let disposed = false;
  let active = Boolean(options.initialActive);
  let inFlight = null;
  let pollTimer = null;
  let triggerTimer = null;
  let lastSuccessAt = 0;
  let lastManualAt = 0;
  let nextDueAt = 0;
  let consecutiveErrors = 0;
  let pausedUntil = 0;
  let pausedReason = null;

  const sampleFallbackDelay = () => {
    const r = Math.min(1, Math.max(0, Number(random()) || 0));
    const offset = (r * 2 - 1) * jitterMs;
    return Math.max(minIntervalMs, Math.round(baseIntervalMs + offset));
  };

  const sampleCompletionDelay = () => {
    const r = Math.min(1, Math.max(0, Number(random()) || 0));
    return Math.round(completionDelayMinMs + r * (completionDelayMaxMs - completionDelayMinMs));
  };

  const clearPollTimer = () => {
    if (pollTimer !== null) {
      clearTimer(pollTimer);
      pollTimer = null;
    }
  };

  const clearTriggerTimer = () => {
    if (triggerTimer !== null) {
      clearTimer(triggerTimer);
      triggerTimer = null;
    }
  };

  const clearAllTimers = () => {
    clearPollTimer();
    clearTriggerTimer();
  };

  const isPaused = () => pausedUntil > now();

  const emitUpdate = () => {
    if (onUpdate) {
      try { onUpdate(getState()); } catch {}
    }
  };

  const scheduleFallback = (overrideDelayMs = null) => {
    clearPollTimer();
    if (disposed || !active) return;
    if (isPaused()) {
      // During 403/429 pause, do not poll; re-check only after pause expires.
      const waitMs = Math.max(1_000, pausedUntil - now());
      nextDueAt = now() + waitMs;
      pollTimer = setTimer(() => {
        pollTimer = null;
        if (disposed || !active) return;
        if (isPaused()) {
          scheduleFallback();
          return;
        }
        pausedUntil = 0;
        pausedReason = null;
        emitUpdate();
        void executeFetch('pause-expired');
      }, waitMs);
      if (typeof pollTimer?.unref === 'function') pollTimer.unref();
      return;
    }
    const delayMs = Number.isFinite(overrideDelayMs) && overrideDelayMs >= 0
      ? Math.round(overrideDelayMs)
      : sampleFallbackDelay();
    nextDueAt = now() + delayMs;
    pollTimer = setTimer(() => {
      pollTimer = null;
      if (disposed || !active || isPaused()) return;
      void executeFetch('fallback');
    }, delayMs);
    if (typeof pollTimer?.unref === 'function') pollTimer.unref();
  };

  const executeFetch = async (reason = 'manual', { force = false } = {}) => {
    if (disposed) return null;
    if (!force && !active) return null;
    if (!force && isPaused()) return null;
    if (inFlight) return inFlight;

    clearPollTimer();
    clearTriggerTimer();

    const run = (async () => {
      let result;
      try {
        result = await fetcher({ reason, force });
      } catch (error) {
        result = { ok: false, kind: classifyQuotaFailure({ error }), error };
      }
      if (disposed) return result;

      const ts = now();
      if (result && result.ok) {
        lastSuccessAt = ts;
        consecutiveErrors = 0;
        pausedUntil = 0;
        pausedReason = null;
        const nextDelay = sampleFallbackDelay();
        nextDueAt = ts + nextDelay;
        if (active) scheduleFallback(nextDelay);
        emitUpdate();
        return result;
      }

      const kind = result?.kind || classifyQuotaFailure(result);
      if (kind === 'rate_limited') {
        pausedUntil = ts + rateLimitBackoffMs;
        pausedReason = 'rate_limited';
        nextDueAt = pausedUntil;
        consecutiveErrors += 1;
        if (active) scheduleFallback();
        emitUpdate();
        return result;
      }

      consecutiveErrors += 1;
      const stepIdx = Math.min(consecutiveErrors - 1, errorBackoffStepsMs.length - 1);
      const backoffMs = errorBackoffStepsMs[stepIdx];
      nextDueAt = ts + backoffMs;
      if (active) scheduleFallback(backoffMs);
      emitUpdate();
      return result;
    })();

    inFlight = run;
    try {
      return await run;
    } finally {
      if (inFlight === run) inFlight = null;
    }
  };

  const setActive = (nextActive) => {
    const flag = Boolean(nextActive);
    if (disposed || flag === active) return;
    active = flag;
    if (!active) {
      clearAllTimers();
      return;
    }
    // Became active (focused/visible).
    if (isPaused()) {
      scheduleFallback();
      return;
    }
    const ts = now();
    if (pausedUntil > 0 && pausedUntil <= ts) {
      pausedUntil = 0;
      pausedReason = null;
      emitUpdate();
    }
    if (consecutiveErrors > 0 && nextDueAt > ts) {
      scheduleFallback(nextDueAt - ts);
      return;
    }
    if (lastSuccessAt === 0 || ts - lastSuccessAt >= focusCooldownMs) {
      void executeFetch('focus');
      return;
    }
    const remaining = nextDueAt > ts ? nextDueAt - ts : sampleFallbackDelay();
    scheduleFallback(Math.min(remaining, baseIntervalMs + jitterMs));
  };

  const scheduleDebounced = (delayMs, reason, { force = false } = {}) => {
    if (disposed) return;
    if (!force && (!active || isPaused())) return;
    clearTriggerTimer();
    triggerTimer = setTimer(() => {
      triggerTimer = null;
      if (disposed) return;
      if (!force && (!active || isPaused())) return;
      void executeFetch(reason, { force });
    }, Math.max(0, Math.round(delayMs)));
    if (typeof triggerTimer?.unref === 'function') triggerTimer.unref();
  };

  const notifyCompletion = () => {
    if (disposed || !active || isPaused()) return;
    scheduleDebounced(sampleCompletionDelay(), 'completion');
  };

  const requestManualRefresh = () => {
    if (disposed) return;
    const ts = now();
    // Manual refresh explicitly clears a 403/429 pause so the user has a recovery path.
    if (pausedUntil > 0) {
      pausedUntil = 0;
      pausedReason = null;
      consecutiveErrors = 0;
      emitUpdate();
    }
    if (inFlight) return;
    const elapsed = ts - lastManualAt;
    if (debounceMs > 0 && lastManualAt > 0 && elapsed < debounceMs) {
      scheduleDebounced(debounceMs - elapsed, 'manual', { force: true });
      return;
    }
    lastManualAt = ts;
    void executeFetch('manual', { force: true });
  };

  const getState = () => ({
    active,
    disposed,
    inFlight: Boolean(inFlight),
    lastSuccessAt,
    nextDueAt,
    consecutiveErrors,
    paused: isPaused(),
    pausedUntil: isPaused() ? pausedUntil : 0,
    pausedReason: isPaused() ? pausedReason : null,
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    active = false;
    clearAllTimers();
  };

  if (active) {
    void executeFetch('init');
  }

  return {
    setActive,
    notifyCompletion,
    requestManualRefresh,
    refreshNow: (opts = {}) => executeFetch(opts.reason || 'direct', { force: Boolean(opts.force) }),
    getState,
    dispose,
  };
}
