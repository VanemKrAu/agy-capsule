import { mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const quotaExportPath = () => join(homedir(), '.gemini', 'config', 'agy-capsule', 'quota-export.json');

function resetSeconds(value) {
  const ms = typeof value === 'string' ? Date.parse(value)
    : value && typeof value === 'object' ? Number(value.seconds) * 1000 : NaN;
  return Number.isFinite(ms) && ms > 0 && ms < 4e12 ? Math.floor(ms / 1000) : null;
}

// null: no trustworthy observation, retain the preceding file and timestamp.
// An explicitly empty groups array is a successful observation of no pools.
export function buildQuotaExport(groups, observedAt) {
  if (!Array.isArray(groups) || !Number.isFinite(observedAt) || observedAt <= 0) return null;
  const updated_at = Math.floor(observedAt / 1000);
  const providers = [];
  let measured = false;
  for (const group of groups) {
    const name = typeof group?.displayName === 'string' ? group.displayName.trim() : '';
    if (!name || !Array.isArray(group.buckets)) continue;
    const windows = [];
    for (const bucket of group.buckets) {
      const label = bucket?.window === '5h' ? '5h' : bucket?.window === 'weekly' ? 'Week' : null;
      const fraction = bucket?.remaining?.case === 'remainingFraction' ? bucket.remaining.value : bucket?.remainingFraction;
      if (!label || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
      measured = true;
      const resets_at = resetSeconds(bucket.resetTime);
      // Some HUDs infer replenishment from a past reset. Never publish an
      // already expired window as a fresh measurement.
      if (resets_at !== null && resets_at <= updated_at) continue;
      windows.push({
        label,
        used_percentage: Math.round((1 - fraction) * 1000) / 10,
        ...(resets_at === null ? {} : { resets_at }),
      });
    }
    if (windows.length) providers.push({ name: 'Antigravity (' + name + ')', pill_name: name.split(/\s+/)[0], updated_at, windows });
  }
  return groups.length && !measured ? null : { providers };
}

export function createQuotaExporter(filePath = quotaExportPath()) {
  function clear() {
    try { unlinkSync(filePath); } catch (error) { if (error?.code !== 'ENOENT') return false; }
    return true;
  }
  function publish(groups, observedAt) {
    let tmp;
    try {
      const data = buildQuotaExport(groups, observedAt);
      if (!data) return false;
      // Same directory, unique per writer. Readers see either complete file.
      mkdirSync(dirname(filePath), { recursive: true });
      tmp = filePath + '.' + process.pid + '.' + randomUUID() + '.tmp';
      writeFileSync(tmp, JSON.stringify(data) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      renameSync(tmp, filePath);
      return true;
    } catch {
      return false;
    } finally {
      if (tmp) { try { unlinkSync(tmp); } catch {} }
    }
  }
  return { publish, clear };
}
