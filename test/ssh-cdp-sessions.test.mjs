import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRemoteBridgeCommand, createSshCdpBridge } from '../agy-capsule/sidecars/agy_capsule/ssh_cdp_bridge.mjs';
import { startDeckInjector } from '../agy-capsule/sidecars/agy_capsule/deck_injector.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check) {
  for (let n = 0; n < 100; n++) {
    if (check()) return;
    await delay(20);
  }
  assert.fail('timed out waiting for bridge record');
}

test('remote bridges keep separate records and stopping one preserves the other and the native port file', { skip: process.platform === 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cdp-sessions-'));
  const nativeFile = join(dir, 'Antigravity', 'DevToolsActivePort');
  const records = nativeFile + '.d';
  const publishedRecords = () => readdirSync(records).filter(name => /^[1-9]\d{0,4}\.\d+$/.test(name));
  mkdirSync(join(dir, 'Antigravity'));
  writeFileSync(nativeFile, '49999\n');
  const children = [];
  t.after(async () => {
    await Promise.all(children.filter(child => child.exitCode === null).map(async child => {
      const exited = once(child, 'exit');
      child.stdin.end();
      await exited;
    }));
    rmSync(dir, { recursive: true, force: true });
  });
  const start = port => {
    const child = spawn('sh', ['-c', buildRemoteBridgeCommand(port)], {
      env: { ...process.env, XDG_CONFIG_HOME: dir }, stdio: ['pipe', 'ignore', 'pipe'],
    });
    children.push(child);
    return child;
  };
  const first = start(41001);
  await waitFor(() => existsSync(records) && publishedRecords().length === 1);
  const firstRecord = publishedRecords()[0];
  const second = start(41002);
  await waitFor(() => publishedRecords().length === 2);
  assert.deepEqual(publishedRecords().map(name => readFileSync(join(records, name), 'utf8').trim()).sort(), ['41001', '41002']);
  const exited = once(second, 'exit');
  second.stdin.end();
  await exited;
  assert.equal(first.exitCode, null);
  assert.deepEqual(publishedRecords(), [firstRecord]);
  assert.equal(readFileSync(join(records, firstRecord), 'utf8'), '41001\n');
  assert.equal(readFileSync(nativeFile, 'utf8'), '49999\n');
});

test('each SSH hub discovers its own desktop among native, stale, wrong-window and invalid-WebSocket endpoints', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cdp-discovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const portFile = join(dir, 'DevToolsActivePort');
  mkdirSync(portFile + '.d');
  mkdirSync(join(dir, 'daemon'));
  writeFileSync(portFile, '49999\n');
  for (const port of [41000, 41001, 41002]) writeFileSync(join(portFile + '.d', `${port}.123`), `${port}\n`);
  const sessions = [
    { httpPort: 39077, httpsPort: 37887, cdpPort: 41001, id: 'first' },
    { httpPort: 39078, httpsPort: 37888, cdpPort: 41002, id: 'second' },
  ];
  for (const [index, session] of sessions.entries()) {
    writeFileSync(join(dir, 'daemon', `ls_${index + 1}.json`), JSON.stringify(session));
  }
  const connected = [];
  const closed = [];
  class Socket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      connected.push(url);
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(raw) {
      const { id, method } = JSON.parse(raw);
      const session = sessions.find(item => this.url.includes(`:${item.cdpPort}/`));
      if (method === 'Runtime.enable') {
        this.onmessage({ data: JSON.stringify({ method: 'Runtime.executionContextCreated', params: {
          context: { origin: `https://127.0.0.1:${session.httpsPort}`, uniqueId: session.id, auxData: { isDefault: true, frameId: 'frame' } },
        } }) });
      }
      const result = method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'frame' } } }
        : method === 'Runtime.evaluate' ? { result: { value: null } } : {};
      this.onmessage({ data: JSON.stringify({ id, result }) });
    }
    close() { this.readyState = 3; closed.push(this.url); this.onclose?.(); }
  }
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.endsWith('/RetrieveUserQuotaSummary')) {
      const port = new URL(url).port;
      assert.equal(opts.headers['x-codeium-csrf-token'], 'token-' + port);
      return new Response(null, { status: 200 });
    }
    const port = Number(new URL(url).port);
    if (port === 41000) throw new Error('stale tunnel');
    // The native endpoint advertises the right origins but wrong WS ports.
    const targets = (port === 49999 ? sessions : sessions.filter(item => item.cdpPort === port)).map(item => ({
      id: item.id, type: 'page', url: `https://127.0.0.1:${item.httpsPort}/`,
      webSocketDebuggerUrl: `ws://127.0.0.1:${item.cdpPort}/devtools/page/${item.id}`,
    }));
    return { ok: true, json: async () => targets };
  });
  const originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  t.after(() => { globalThis.WebSocket = originalSocket; });
  let clock = 1000;
  const injectors = sessions.map(item => startDeckInjector(async () => ({}), {
    productRoots: [dir], portFile, now: () => clock, instanceTs: 1000,
    env: { ANTIGRAVITY_LS_ADDRESS: `localhost:${item.httpPort}`, ANTIGRAVITY_CSRF_TOKEN: `token-${item.httpPort}` },
  }));
  t.after(() => Promise.all(injectors.map(injector => injector.stop())));
  for (const injector of injectors) await injector.tick();
  assert.deepEqual(connected, sessions.map(item => `ws://127.0.0.1:${item.cdpPort}/devtools/page/${item.id}`));
  rmSync(join(portFile + '.d', '41002.123'));
  clock += 4001;
  await injectors[0].tick();
  assert.equal(connected.length, 2, 'the surviving desktop keeps its connection');
  assert.deepEqual(closed, [], 'another tunnel stopping must not retire the surviving socket');
});

test('managed bridge overrides RemoteCommand from real SSH config', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cdp-ssh-config-'));
  const config = join(dir, 'config');
  writeFileSync(config, 'Host devbox\n  HostName 127.0.0.1\n  RemoteCommand echo configured-login-command\n');
  let captured;
  const bridge = createSshCdpBridge({
    isRemoteHost: false, getPrefs: () => ({ sshBridgeEnabled: true, sshBridgeTargets: 'devbox' }),
    readPortImpl: () => '41001',
    spawnImpl: (bin, args) => {
      captured = args;
      const proc = new EventEmitter();
      proc.exitCode = null;
      proc.stdin = { end: () => { proc.exitCode = 0; queueMicrotask(() => proc.emit('exit', 0)); } };
      return proc;
    },
  });
  try {
    await bridge.sync();
    // -G evaluates real SSH config without opening a network connection.
    const configured = execFileSync('ssh', ['-G', '-T', '-F', config, 'devbox'], { encoding: 'utf8' });
    assert.match(configured, /^remotecommand echo configured-login-command\r?$/m);
    const resolved = execFileSync('ssh', ['-G', '-F', config, ...captured], { encoding: 'utf8' });
    // OpenSSH versions may omit the field altogether when it is disabled.
    const remoteCommand = resolved.match(/^remotecommand (.*)$/m)?.[1].trim() || 'none';
    assert.equal(remoteCommand, 'none');
  } finally {
    await bridge.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('POSIX standalone bridge uses isolated default records and overrides RemoteCommand', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cdp-script-'));
  try {
    const portFile = join(dir, 'port');
    const argsFile = join(dir, 'args');
    const fakeSsh = join(dir, 'ssh');
    writeFileSync(portFile, '41001\n');
    writeFileSync(fakeSsh, `#!/bin/sh
printf '%s\\n' "$@" > "$AGY_TEST_ARGS"
for arg do last="$arg"; done
printf '' | sh -c "$last"
`);
    chmodSync(fakeSsh, 0o755);
    execFileSync('sh', [join(ROOT, 'scripts', 'ssh-cdp-bridge.sh'), '--once', '--port-file', portFile, 'devbox'], {
      env: { ...process.env, AGY_SSH_BIN: fakeSsh, AGY_TEST_ARGS: argsFile, XDG_CONFIG_HOME: dir },
    });
    const args = readFileSync(argsFile, 'utf8').trim().split('\n');
    assert.equal(args[args.indexOf('RemoteCommand=none') - 1], '-o');
    assert.ok(existsSync(join(dir, 'Antigravity', 'DevToolsActivePort.d')));
    assert.deepEqual(readdirSync(join(dir, 'Antigravity', 'DevToolsActivePort.d')), [], 'EOF cleans only this session record');
    assert.equal(existsSync(join(dir, 'Antigravity', 'DevToolsActivePort')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Windows standalone bridge passes RemoteCommand override and isolated record command intact', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cdp-powershell-'));
  try {
    const fakeSsh = join(dir, 'ssh.exe');
    const portFile = join(dir, 'port');
    const argsFile = join(dir, 'args');
    const compiler = join(dir, 'compile.ps1');
    writeFileSync(compiler, `Add-Type -OutputAssembly (Join-Path $env:AGY_TEST_DIR 'ssh.exe') -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.IO;
public class FakeSsh {
  public static void Main(string[] args) { File.WriteAllLines(Environment.GetEnvironmentVariable("AGY_TEST_ARGS"), args); }
}
'@
`);
    const env = { ...process.env, AGY_TEST_DIR: dir, AGY_TEST_ARGS: argsFile, AGY_SSH_BIN: fakeSsh };
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', compiler], { env });
    writeFileSync(portFile, '41001\n');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      join(ROOT, 'scripts', 'ssh-cdp-bridge.ps1'), 'devbox', '-PortFile', portFile, '-Once'], { env });
    const args = readFileSync(argsFile, 'utf8').trim().split(/\r?\n/);
    assert.equal(args[args.indexOf('RemoteCommand=none') - 1], '-o');
    assert.match(args.at(-1), /f="\$\{XDG_CONFIG_HOME:-\$HOME\/\.config\}\/Antigravity\/DevToolsActivePort\.d\/\$p\.\$\$";/);
    assert.match(args.at(-1), /trap cleanup EXIT HUP INT TERM; cat >\/dev\/null$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
