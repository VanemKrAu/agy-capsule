import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSshCdpBridge,
  isRemoteSshHubSession,
  parseAntigravitySshCommand,
  parseSshTargets,
} from '../agy-capsule/sidecars/agy_capsule/ssh_cdp_bridge.mjs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../agy-capsule/sidecars/agy_capsule/settings.mjs';
import { createSidebarHtml } from '../agy-capsule/sidecars/agy_capsule/sidebar_ui.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BRIDGE_SH = join(ROOT, 'scripts', 'ssh-cdp-bridge.sh');

test('ssh-cdp-bridge.sh passes POSIX sh syntax check', { skip: process.platform === 'win32' }, () => {
  execFileSync('sh', ['-n', BRIDGE_SH], { encoding: 'utf8' });
});

test('ssh-cdp-bridge.sh forwards matching port, writes remote DevToolsActivePort atomically, and cleans up on EOF', { skip: process.platform === 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-bridge-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const localPortFile = join(dir, 'local-port');
  const remotePortFile = join(dir, 'remote', 'DevToolsActivePort');
  const argsLog = join(dir, 'ssh-args.log');
  const seenRemote = join(dir, 'seen-remote.log');
  const fakeSsh = join(dir, 'fake-ssh.sh');

  writeFileSync(localPortFile, '51454\n/devtools/browser/abc\n');
  writeFileSync(fakeSsh, `#!/usr/bin/env sh
set -eu
printf '%s\\n' "$@" > ${JSON.stringify(argsLog)}
# Last argument is the remote shell command; execute it locally with brief stdin open.
last=""
for arg in "$@"; do last="$arg"; done
(
  sleep 0.2
  cat ${JSON.stringify(remotePortFile)} > ${JSON.stringify(seenRemote)} 2>/dev/null || true
) | sh -c "$last"
`);
  chmodSync(fakeSsh, 0o755);

  const out = execFileSync('sh', [
    BRIDGE_SH, '--once', '--port-file', localPortFile, '--remote-port-file', remotePortFile, 'devbox', '--', '-p', '2222',
  ], {
    encoding: 'utf8',
    env: { ...process.env, AGY_SSH_BIN: fakeSsh },
  });

  assert.match(out, /Bridging local CDP port 51454 to devbox/);
  const sshArgs = readFileSync(argsLog, 'utf8').trim().split('\n');
  assert.ok(sshArgs.includes('-R'), 'must pass -R for reverse forwarding');
  assert.ok(sshArgs.includes('127.0.0.1:51454:127.0.0.1:51454'), 'remote and local loopback port must match');
  assert.ok(sshArgs.includes('-p') && sshArgs.includes('2222'), 'extra ssh args after -- must be forwarded');
  assert.equal(readFileSync(seenRemote, 'utf8').trim(), '51454', 'remote port file must contain forwarded port while connected');
  assert.equal(existsSync(remotePortFile), false, 'remote port file must be cleaned up when tunnel closes');
});

test('ssh-cdp-bridge.sh exits non-zero in --once mode when port file is missing or invalid', { skip: process.platform === 'win32' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-bridge-bad-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const badFile = join(dir, 'bad-port');
  writeFileSync(badFile, 'not-a-port\n');

  assert.throws(() => {
    execFileSync('sh', [BRIDGE_SH, '--once', '--port-file', badFile, 'devbox'], { encoding: 'utf8', stdio: 'pipe' });
  }, err => err.status === 1 && /Waiting for valid DevToolsActivePort/.test(String(err.stderr)));
});

test('ssh-cdp-bridge.sh restarts tunnel when local DevToolsActivePort changes', { skip: process.platform === 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-bridge-reload-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const localPortFile = join(dir, 'local-port');
  const remotePortFile = join(dir, 'remote', 'DevToolsActivePort');
  const portsLog = join(dir, 'ports.log');
  const fakeSsh = join(dir, 'fake-ssh.sh');

  writeFileSync(localPortFile, '41001\n');
  writeFileSync(fakeSsh, `#!/usr/bin/env sh
set -eu
for arg in "$@"; do
  case "$arg" in
    127.0.0.1:*:127.0.0.1:*) printf '%s\\n' "$arg" >> ${JSON.stringify(portsLog)} ;;
  esac
done
cat >/dev/null
`);
  chmodSync(fakeSsh, 0o755);

  const child = spawn('sh', [
    BRIDGE_SH, '--interval', '1', '--port-file', localPortFile, '--remote-port-file', remotePortFile, 'devbox',
  ], { env: { ...process.env, AGY_SSH_BIN: fakeSsh }, stdio: 'ignore' });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });

  const waitForLines = async count => {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (existsSync(portsLog)) {
        const lines = readFileSync(portsLog, 'utf8').trim().split('\n').filter(Boolean);
        if (lines.length >= count) return lines;
      }
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for ${count} tunnel launches`);
  };

  const first = await waitForLines(1);
  assert.equal(first[0], '127.0.0.1:41001:127.0.0.1:41001');
  writeFileSync(localPortFile, '41002\n');
  const second = await waitForLines(2);
  assert.equal(second[1], '127.0.0.1:41002:127.0.0.1:41002');
  child.kill('SIGTERM');
  await new Promise(r => child.once('exit', r));
});

test('parseSshTargets deduplicates valid hosts and rejects option-like or unsafe entries', () => {
  assert.deepEqual(
    parseSshTargets('devbox, user@10.0.0.2; devbox -oProxyCommand=evil "bad host" gpu-node'),
    ['devbox', 'user@10.0.0.2', 'gpu-node'],
  );
  assert.deepEqual(parseSshTargets(''), []);
});

test('parseAntigravitySshCommand extracts target and connection options while ignoring non-Antigravity or -R bridge processes', () => {
  assert.deepEqual(
    parseAntigravitySshCommand('ssh -T -D 127.0.0.1:51039 -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=15 -o ForwardAgent=no -o ForwardX11=no -o ForwardX11Trusted=no -o RemoteCommand=none -o ControlMaster=no -o ControlPath=none -o LogLevel=INFO -- remote-npu sh -s'),
    { target: 'remote-npu', extraArgs: [] },
  );
  assert.deepEqual(
    parseAntigravitySshCommand('/usr/bin/ssh -T -p 2222 -i /Users/me/.ssh/id_ed25519 -o ControlMaster=auto haoc-npu "sh -c /home/u/.antigravity-hub-server/bin/2.38.0/language_server"'),
    { target: 'haoc-npu', extraArgs: ['-p', '2222', '-i', '/Users/me/.ssh/id_ed25519'] },
  );
  assert.deepEqual(
    parseAntigravitySshCommand('C:\\Windows\\System32\\OpenSSH\\ssh.exe -l shikai -p2200 remote-box --workspace_id agy-hub-ssh'),
    { target: 'remote-box', extraArgs: ['-l', 'shikai', '-p', '2200'] },
  );
  assert.equal(parseAntigravitySshCommand('ssh -v -T -D 59290 -o ConnectTimeout=60 remote-npu'), null);
  assert.equal(parseAntigravitySshCommand('ssh remote-other'), null);
  assert.equal(parseAntigravitySshCommand('/usr/bin/ssh devbox ls -la'), null);
  assert.equal(
    parseAntigravitySshCommand('/usr/bin/ssh -T -R 127.0.0.1:51454:127.0.0.1:51454 haoc-npu "antigravity-hub-server"'),
    null,
  );
});

test('isRemoteSshHubSession distinguishes remote SSH hub hosts from local desktop hosts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-remote-detect-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'daemon'), { recursive: true });

  assert.equal(
    isRemoteSshHubSession([dir], { ANTIGRAVITY_AGENTAPI_EXE: '/home/u/.antigravity-hub-server/bin/2.38.0/language_server' }),
    true,
  );
  writeFileSync(join(dir, 'daemon', 'ls_14b5b8b4e06bc747.json'), JSON.stringify({ httpPort: 39077, httpsPort: 37887 }));
  assert.equal(
    isRemoteSshHubSession([dir], { SSH_CONNECTION: '1.2.3.4 1234 5.6.7.8 22', ANTIGRAVITY_LS_ADDRESS: 'localhost:39077' }),
    true,
  );
  writeFileSync(join(dir, 'daemon', 'hub_5352.json'), JSON.stringify({ httpPort: 5352, httpsPort: 5351 }));
  assert.equal(
    isRemoteSshHubSession([dir], { SSH_CONNECTION: '1.2.3.4 1234 5.6.7.8 22', ANTIGRAVITY_LS_ADDRESS: 'localhost:5352' }),
    false,
  );
});

test('createSshCdpBridge manages auto-detected and manual tunnels, toggle off, port changes, restart, and remote-host no-op', async () => {
  const spawned = [];
  let nextPid = 1000;
  function spawnMock(bin, args) {
    const proc = new EventEmitter();
    proc.pid = nextPid++;
    proc.exitCode = null;
    proc.killed = false;
    proc.stderr = new EventEmitter();
    proc.stdin = {
      ended: false,
      end() {
        this.ended = true;
        if (proc.exitCode === null) {
          proc.exitCode = 0;
          queueMicrotask(() => proc.emit('exit', 0));
        }
      },
    };
    proc.kill = () => {
      proc.killed = true;
      if (proc.exitCode === null) {
        proc.exitCode = 143;
        queueMicrotask(() => proc.emit('exit', 143));
      }
    };
    spawned.push({ bin, args, proc });
    return proc;
  }

  let prefs = { sshBridgeEnabled: true, sshBridgeTargets: '' };
  let port = '51454';
  let discoverCalls = 0;
  let now = 10_000;

  const bridge = createSshCdpBridge({
    isRemoteHost: false,
    getPrefs: () => prefs,
    readPortImpl: () => port,
    discoverTargetsImpl: async () => {
      discoverCalls++;
      return [{ target: 'haoc-npu', extraArgs: ['-p', '2222'] }];
    },
    spawnImpl: spawnMock,
    now: () => now,
  });

  // 1. Default enabled + auto-detect launches reverse tunnel.
  let st = await bridge.sync();
  assert.equal(st.state, 'running');
  assert.equal(st.mode, 'auto');
  assert.equal(st.targets.length, 1);
  assert.equal(st.targets[0].target, 'haoc-npu');
  assert.equal(spawned.length, 1);
  assert.ok(spawned[0].args.includes('127.0.0.1:51454:127.0.0.1:51454'));
  assert.ok(spawned[0].args.includes('-p') && spawned[0].args.includes('2222'));

  // 2. Port change restarts tunnel cleanly.
  port = '52000';
  st = await bridge.sync();
  assert.equal(spawned.length, 2);
  assert.equal(spawned[0].proc.stdin.ended, true);
  assert.ok(spawned[1].args.includes('127.0.0.1:52000:127.0.0.1:52000'));

  // 3. Explicit restart tears down and relaunches tunnel.
  st = await bridge.restart();
  assert.equal(spawned.length, 3);
  assert.equal(spawned[1].proc.stdin.ended, true);
  assert.equal(st.state, 'running');

  // 4. Unexpected ssh exit records error and reconnects after backoff.
  spawned[2].proc.stderr.emit('data', 'Warning: remote port forwarding failed\n');
  spawned[2].proc.exitCode = 255;
  spawned[2].proc.emit('exit', 255);
  st = bridge.status();
  assert.equal(st.state, 'reconnecting');
  assert.match(st.targets[0].error, /remote port forwarding failed/);
  await bridge.sync();
  assert.equal(spawned.length, 3, 'must respect backoff before retry');
  now += 4000;
  await bridge.sync();
  assert.equal(spawned.length, 4, 'must reconnect after backoff expires');

  // 5. Manual target overrides auto-discovery.
  prefs = { sshBridgeEnabled: true, sshBridgeTargets: 'manual-box' };
  const callsBeforeManual = discoverCalls;
  st = await bridge.sync();
  assert.equal(discoverCalls, callsBeforeManual, 'manual mode skips process discovery');
  assert.equal(st.mode, 'manual');
  assert.equal(st.targets[0].target, 'manual-box');

  // 6. Disabling toggle stops tunnels and skips background discovery.
  prefs = { sshBridgeEnabled: false, sshBridgeTargets: '' };
  st = await bridge.sync();
  assert.equal(st.state, 'disabled');
  assert.equal(discoverCalls, callsBeforeManual, 'disabled bridge skips discovery');
  await bridge.stop();

  // 7. Remote host mode never spawns local ssh bridges.
  const remoteBridge = createSshCdpBridge({
    isRemoteHost: true,
    getPrefs: () => ({ sshBridgeEnabled: true, sshBridgeTargets: 'haoc-npu' }),
    readPortImpl: () => '51454',
    spawnImpl: () => { throw new Error('must not spawn on remote host'); },
  });
  const remoteStatus = await remoteBridge.sync();
  assert.equal(remoteStatus.isRemoteHost, true);
  assert.equal(remoteStatus.state, 'remote-host');
  await remoteBridge.stop();
});

test('sidebar settings ship SSH bridge toggle enabled by default with restart control and hide it in IDE mode', () => {
  assert.equal(DEFAULT_SETTINGS.sshBridgeEnabled, true);
  assert.equal(normalizeSettings({}).sshBridgeEnabled, true);
  assert.equal(normalizeSettings({ sshBridgeEnabled: false }).sshBridgeEnabled, false);
  assert.equal(normalizeSettings({ sshBridgeTargets: '  haoc-npu\u0000 ' }).sshBridgeTargets, 'haoc-npu');

  const appHtml = createSidebarHtml({ version: 'test', ide: null });
  assert.match(appHtml, /id="setting-ssh-bridge"/);
  assert.match(appHtml, /id="setting-ssh-bridge-restart"/);
  assert.match(appHtml, /name="sshBridgeTargets"/);

  const ideHtml = createSidebarHtml({ version: 'test', ide: { nonce: 'abc', bridge: () => {} } });
  assert.doesNotMatch(ideHtml, /id="setting-ssh-bridge"/);
});
