
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createQuotaHistory } from '../agy-capsule/sidecars/agy_capsule/quota_history.mjs';

const moduleUrl = new URL('../agy-capsule/sidecars/agy_capsule/quota_history.mjs', import.meta.url).href;
const base = Date.UTC(2026, 11, 13, 12, 10);
const sample = [{ displayName: 'Test pool', buckets: [{ window: '5h', remainingFraction: 0.64 }] }];

const writer = `
  import fs from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  const [moduleUrl, path, ready, resume, base, payload] = process.argv.slice(1);
  const rename = fs.renameSync;
  const gate = new Int32Array(new SharedArrayBuffer(4));
  let armed = false;
  // Stall the real rename after the last disk check. No timing race in the test.
  fs.renameSync = (src, dst) => {
    if (armed && dst === path) {
      fs.writeFileSync(ready, '');
      const deadline = Date.now() + 8000;
      while (!fs.existsSync(resume)) {
        if (Date.now() >= deadline) throw Error('Parent did not release the writer');
        Atomics.wait(gate, 0, 0, 5);
      }
    }
    return rename(src, dst);
  };
  syncBuiltinESMExports();
  const { createQuotaHistory } = await import(moduleUrl);
  const history = createQuotaHistory({ filePath: path, now: () => +base + 2000 });
  history.record(JSON.parse(payload), +base + 1000, { accountId: 'target' });
  history.record(JSON.parse(payload), +base + 1500, { accountId: 'target' });
  armed = true;
  if (!history.flush()) process.exitCode = 1;
`;

async function waitForFile(path) {
  const deadline = Date.now() + 6000;
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw Error('Writer did not reach rename');
    await delay(10);
  }
}

for (const keepOther of [false, true]) {
  for (const crash of [false, true]) {
    test(`clear serializes with a separate writer (other account: ${keepOther}, killed: ${crash})`, { timeout: 15000 }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'agy-qh-lock-'));
      const filePath = join(dir, 'history.json');
      const ready = join(dir, 'writer-ready');
      const resume = join(dir, 'writer-resume');
      const open = () => createQuotaHistory({ filePath, now: () => base + 2000 });
      const count = (accountId) => open().read({ accountId }).pools.length;
      const a = open();
      a.record(sample, base, { accountId: 'target' });
      if (keepOther) a.record(sample, base, { accountId: 'other' });
      const child = spawn(process.execPath, ['--input-type=module', '--eval', writer,
        moduleUrl, filePath, ready, resume, String(base), JSON.stringify(sample)], { windowsHide: true, stdio: 'inherit' });
      const exited = new Promise(resolve => {
        child.once('error', error => resolve({ error }));
        child.once('close', (code, signal) => resolve({ code, signal }));
      });

      try {
        await waitForFile(ready);
        assert.equal(a.clear('target'), false, 'do not acknowledge a clear while a different process holds the write lock');
        assert.equal(count('target'), 1, 'a busy clear leaves readable data intact');
        if (crash) child.kill('SIGKILL');
        else writeFileSync(resume, '');
        const result = await exited;
        assert.ifError(result.error);
        if (crash) assert.ok(result.signal, 'writer was killed before replacing the file');
        else assert.equal(result.code, 0);
        assert.equal(a.clear('target'), true, 'retry clears once the writer exits, even after a crash');
        assert.equal(count('target'), 0);
        assert.equal(count('other'), Number(keepOther), 'clear is isolated to the selected account');
        assert.equal(existsSync(filePath + '.tmp'), false, 'clear removes any abandoned temporary snapshot');
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await exited;
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}
