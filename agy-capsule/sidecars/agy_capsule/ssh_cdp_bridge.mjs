import { execFile, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

const execAsync = promisify(execFile);

const DEFAULT_PORT_FILE =
  process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
    : process.platform === 'win32'
      ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Antigravity', 'DevToolsActivePort');

const SSH_OPTS_WITH_ARG = new Set(['b', 'B', 'c', 'D', 'E', 'e', 'F', 'I', 'i', 'J', 'L', 'l', 'm', 'O', 'o', 'p', 'P', 'Q', 'R', 'S', 'W', 'w']);
const SSH_FORWARDED_OPTS = new Set(['p', 'l', 'F', 'i', 'J']);
const SAFE_TARGET_RE = /^[A-Za-z0-9._@:[\]-]{1,128}$/;

export function parseSshTargets(raw) {
  if (typeof raw !== 'string') return [];
  const items = [];
  const seen = new Set();
  for (const part of raw.split(/[\s,;]+/)) {
    const target = part.trim();
    if (!target || target.startsWith('-') || !SAFE_TARGET_RE.test(target) || seen.has(target)) continue;
    seen.add(target);
    items.push(target);
    if (items.length >= 8) break;
  }
  return items;
}

export function tokenizeShellArgs(cmdline) {
  if (typeof cmdline !== 'string' || !cmdline.trim()) return [];
  const tokens = [];
  let current = '';
  let quote = '';
  let escaped = false;
  for (let i = 0; i < cmdline.length; i++) {
    const ch = cmdline[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = '';
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = '';
      else if (ch === '\\' && i + 1 < cmdline.length && ['"', '\\', '$', '`'].includes(cmdline[i + 1])) escaped = true;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '\\' && i + 1 < cmdline.length && /\s/.test(cmdline[i + 1])) {
      escaped = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) { tokens.push(current); current = ''; }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

// Extract target host and safe connection options from an Antigravity-managed
// SSH process command line (ignoring our own -R bridge tunnels).
export function parseAntigravitySshCommand(cmdline) {
  if (typeof cmdline !== 'string') return null;
  const tokens = tokenizeShellArgs(cmdline);
  if (tokens.length < 2) return null;
  const exe = basename(tokens[0].replace(/\\/g, '/')).toLowerCase();
  if (exe !== 'ssh' && exe !== 'ssh.exe') return null;

  const extraArgs = [];
  let target = '';
  let targetIdx = -1;
  let hasRemoteCommandNone = false;
  let hasLoopbackSocks = false;
  let hasExitOnForwardFailure = false;

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '--') {
      targetIdx = i + 1;
      target = tokens[targetIdx] || '';
      break;
    }
    if (!tok.startsWith('-') || tok === '-') {
      targetIdx = i;
      target = tok;
      break;
    }
    if (tok.length === 2) {
      const opt = tok[1];
      if (opt === 'R') return null;
      if (SSH_OPTS_WITH_ARG.has(opt)) {
        const val = tokens[++i];
        if (val === undefined) return null;
        if (opt === 'o') {
          if (/^RemoteCommand=none$/i.test(val)) hasRemoteCommandNone = true;
          if (/^ExitOnForwardFailure=yes$/i.test(val)) hasExitOnForwardFailure = true;
        } else if (opt === 'D' && /^127\.0\.0\.1:\d+$/.test(val)) {
          hasLoopbackSocks = true;
        }
        if (SSH_FORWARDED_OPTS.has(opt)) extraArgs.push(tok, val);
      }
      continue;
    }
    // Combined short options like -p2222 or -NT
    const first = tok[1];
    if (first === 'R') return null;
    if (SSH_OPTS_WITH_ARG.has(first)) {
      const val = tok.slice(2);
      if (first === 'o') {
        if (/^RemoteCommand=none$/i.test(val)) hasRemoteCommandNone = true;
        if (/^ExitOnForwardFailure=yes$/i.test(val)) hasExitOnForwardFailure = true;
      } else if (first === 'D' && /^127\.0\.0\.1:\d+$/.test(val)) {
        hasLoopbackSocks = true;
      }
      if (SSH_FORWARDED_OPTS.has(first)) extraArgs.push('-' + first, val);
    } else if (tok.includes('R')) {
      return null;
    }
  }

  if (!target || target.startsWith('-') || !SAFE_TARGET_RE.test(target)) return null;
  const remoteArgs = targetIdx >= 0 ? tokens.slice(targetIdx + 1) : [];
  const hasHubMarker = /antigravity-hub-server|agy-hub-ssh/i.test(cmdline);
  const isAntigravityHubTunnel =
    remoteArgs.length >= 2 &&
    remoteArgs[0] === 'sh' &&
    remoteArgs[1] === '-s' &&
    (hasRemoteCommandNone || (hasLoopbackSocks && hasExitOnForwardFailure));

  if (!hasHubMarker && !isAntigravityHubTunnel) return null;
  return { target, extraArgs };
}

function shQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

export function buildRemoteBridgeCommand(port, remotePortFile = '') {
  const safePort = Number(port);
  if (!Number.isInteger(safePort) || safePort < 1 || safePort > 65535) {
    throw new Error('invalid CDP port');
  }
  const rfileExpr = remotePortFile
    ? shQuote(remotePortFile)
    : '"${XDG_CONFIG_HOME:-$HOME/.config}/Antigravity/DevToolsActivePort.d/$p.$$"';
  return `set -eu; p=${safePort}; f=${rfileExpr}; mkdir -p -- "$(dirname -- "$f")"; tmp="\${f}.agy-bridge.$$.tmp"; printf '%s\\n' "$p" > "$tmp" && mv -f -- "$tmp" "$f"; cleanup() { if [ -f "$f" ] && [ "$(head -n 1 -- "$f" 2>/dev/null | tr -d '\\r\\n \\t')" = "$p" ]; then rm -f -- "$f"; fi; }; trap cleanup EXIT HUP INT TERM; cat >/dev/null`;
}

export function isRemoteSshHubSession(productRoots = [], env = process.env) {
  const exe = String(env?.ANTIGRAVITY_AGENTAPI_EXE || '');
  if (exe.includes('.antigravity-hub-server')) return true;
  if (!env?.SSH_CONNECTION && !env?.SSH_CLIENT) return false;
  const match = /^(127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(env?.ANTIGRAVITY_LS_ADDRESS || '');
  if (!match) return true;
  const httpPort = Number(match[2]);
  for (const root of productRoots) {
    const daemonDir = join(root, 'daemon');
    try {
      const hub = JSON.parse(readFileSync(join(daemonDir, 'hub_' + httpPort + '.json'), 'utf8'));
      if (hub?.httpPort === httpPort) return false;
    } catch {}
    try {
      if (readdirSync(daemonDir).some(name => /^ls_[0-9a-f]+\.json$/i.test(name))) return true;
    } catch {}
  }
  return false;
}

function readLocalCdpPort(portFile) {
  try {
    const first = readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim();
    if (!/^\d{1,5}$/.test(first)) return null;
    const port = Number(first);
    return port >= 1 && port <= 65535 ? String(port) : null;
  } catch {
    return null;
  }
}

async function listAntigravitySshTargets(platform, execFileImpl) {
  try {
    let stdout = '';
    if (platform === 'win32') {
      const script = "Get-CimInstance Win32_Process -Filter \"Name='ssh.exe'\" -ErrorAction SilentlyContinue | ForEach-Object { $_.CommandLine }";
      const res = await execFileImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8', timeout: 3000, windowsHide: true, maxBuffer: 256 * 1024,
      });
      stdout = String(res?.stdout || '');
    } else {
      const res = await execFileImpl('/bin/ps', ['-eo', 'args='], {
        encoding: 'utf8', timeout: 3000, maxBuffer: 512 * 1024,
      });
      stdout = String(res?.stdout || '');
    }
    const found = [];
    const seen = new Set();
    for (const line of stdout.split(/\r?\n/)) {
      const parsed = parseAntigravitySshCommand(line);
      if (!parsed) continue;
      const key = JSON.stringify([parsed.target, parsed.extraArgs]);
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(parsed);
      if (found.length >= 8) break;
    }
    return found;
  } catch {
    return [];
  }
}

export function createSshCdpBridge(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const portFile = options.portFile || env.AGY_CDP_PORT_FILE || DEFAULT_PORT_FILE;
  const remotePortFile = options.remotePortFile || '';
  const productRoots = options.productRoots || [];
  const getPrefs = options.getPrefs || (() => ({ sshBridgeEnabled: true, sshBridgeTargets: '' }));
  const spawnImpl = options.spawnImpl || spawn;
  const execFileImpl = options.execFileImpl || execAsync;
  const readPortImpl = options.readPortImpl || (() => readLocalCdpPort(portFile));
  const discoverTargetsImpl = options.discoverTargetsImpl || (() => listAntigravitySshTargets(platform, execFileImpl));
  const sshBin = options.sshBin || env.AGY_SSH_BIN || 'ssh';
  const now = options.now || Date.now;
  const intervalMs = options.intervalMs ?? 4000;
  const remoteHost = options.isRemoteHost ?? isRemoteSshHubSession(productRoots, env);

  // key => { target, extraArgs, port, proc, status, error, nextRetryAt, delayMs, stopping }
  const tunnels = new Map();
  let timer = null;
  let stopped = false;
  let busy = false;
  let lastLocalPort = null;
  let lastMode = 'auto';

  function killTunnel(entry) {
    if (!entry) return Promise.resolve();
    entry.stopping = true;
    const proc = entry.proc;
    entry.proc = null;
    if (!proc || proc.exitCode !== null || proc.killed) return Promise.resolve();
    return new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try { proc.kill('SIGTERM'); } catch {}
        done();
      }, 1000);
      killTimer.unref?.();
      proc.once?.('exit', done);
      proc.once?.('close', done);
      try { proc.stdin?.end?.(); } catch {}
      if (!proc.stdin) {
        try { proc.kill('SIGTERM'); } catch {}
      }
    });
  }

  async function stopAllTunnels() {
    const entries = [...tunnels.values()];
    tunnels.clear();
    await Promise.all(entries.map(entry => killTunnel(entry)));
  }

  function launchTunnel(key, target, extraArgs, port) {
    const remoteCmd = buildRemoteBridgeCommand(port, remotePortFile);
    const args = [
      '-T',
      '-o', 'RemoteCommand=none',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=30',
      '-o', 'ServerAliveCountMax=3',
      '-R', `127.0.0.1:${port}:127.0.0.1:${port}`,
      ...extraArgs,
      '--',
      target,
      remoteCmd,
    ];
    const prev = tunnels.get(key);
    const entry = {
      target,
      extraArgs,
      port,
      proc: null,
      status: 'running',
      error: '',
      nextRetryAt: 0,
      delayMs: prev?.delayMs || 3000,
      stopping: false,
    };
    tunnels.set(key, entry);
    let proc;
    try {
      proc = spawnImpl(sshBin, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    } catch (err) {
      entry.status = 'error';
      entry.error = String(err?.message || 'spawn failed').slice(0, 160);
      entry.nextRetryAt = now() + entry.delayMs;
      entry.delayMs = Math.min(30_000, entry.delayMs * 2);
      return;
    }
    entry.proc = proc;
    let stderrBuf = '';
    proc.stderr?.on?.('data', chunk => {
      stderrBuf = (stderrBuf + String(chunk)).slice(-512);
    });
    const onExit = (code, errMsg) => {
      if (entry.proc === proc) entry.proc = null;
      if (entry.stopping || stopped || tunnels.get(key) !== entry) return;
      const lastLine = errMsg || stderrBuf.trim().split(/\r?\n/).filter(Boolean).at(-1) || '';
      entry.status = 'reconnecting';
      entry.error = (lastLine || (code !== null && code !== undefined ? `ssh exited (${code})` : 'ssh disconnected')).slice(0, 160);
      entry.nextRetryAt = now() + entry.delayMs;
      entry.delayMs = Math.min(30_000, entry.delayMs * 2);
    };
    proc.on?.('error', err => onExit(null, err?.message || 'ssh error'));
    proc.on?.('exit', code => onExit(code, ''));
  }

  async function sync() {
    if (stopped || busy) return status();
    busy = true;
    try {
      if (remoteHost) {
        await stopAllTunnels();
        return status();
      }
      const prefs = getPrefs() || {};
      if (prefs.sshBridgeEnabled !== true) {
        await stopAllTunnels();
        return status();
      }
      const port = readPortImpl();
      lastLocalPort = port;
      if (!port) {
        await stopAllTunnels();
        return status();
      }
      const manual = parseSshTargets(prefs.sshBridgeTargets);
      lastMode = manual.length ? 'manual' : 'auto';
      const desired = manual.length
        ? manual.map(target => ({ target, extraArgs: [] }))
        : await discoverTargetsImpl();
      if (stopped) return status();

      const desiredMap = new Map();
      for (const item of desired) {
        const key = JSON.stringify([item.target, item.extraArgs || []]);
        if (!desiredMap.has(key)) desiredMap.set(key, item);
      }

      // Remove tunnels no longer desired.
      for (const [key, entry] of [...tunnels.entries()]) {
        if (!desiredMap.has(key)) {
          tunnels.delete(key);
          await killTunnel(entry);
        }
      }

      // Start or restart tunnels for desired targets.
      for (const [key, item] of desiredMap.entries()) {
        const existing = tunnels.get(key);
        if (existing) {
          if (existing.proc && existing.port === port) {
            existing.delayMs = 3000;
            continue;
          }
          if (existing.proc && existing.port !== port) {
            await killTunnel(existing);
            launchTunnel(key, item.target, item.extraArgs || [], port);
            continue;
          }
          if (!existing.proc && now() >= existing.nextRetryAt) {
            launchTunnel(key, item.target, item.extraArgs || [], port);
          }
        } else {
          launchTunnel(key, item.target, item.extraArgs || [], port);
        }
      }
      return status();
    } finally {
      busy = false;
    }
  }

  async function restart() {
    if (stopped) return status();
    await stopAllTunnels();
    return await sync();
  }

  function status() {
    if (remoteHost) {
      return { isRemoteHost: true, enabled: false, state: 'remote-host', mode: 'remote', localPort: null, targets: [] };
    }
    const prefs = getPrefs() || {};
    const enabled = prefs.sshBridgeEnabled === true;
    const mode = parseSshTargets(prefs.sshBridgeTargets).length ? 'manual' : lastMode;
    if (!enabled) {
      return { isRemoteHost: false, enabled: false, state: 'disabled', mode, localPort: lastLocalPort, targets: [] };
    }
    if (!lastLocalPort) {
      return { isRemoteHost: false, enabled: true, state: 'waiting-cdp', mode, localPort: null, targets: [] };
    }
    const list = [...tunnels.values()].map(entry => ({
      target: entry.target,
      port: entry.port,
      status: entry.proc ? 'running' : entry.status,
      error: entry.error || '',
      pid: entry.proc?.pid || null,
    }));
    const state = !list.length
      ? 'idle'
      : list.some(item => item.status === 'running')
        ? 'running'
        : 'reconnecting';
    return { isRemoteHost: false, enabled: true, state, mode, localPort: lastLocalPort, targets: list };
  }

  function start() {
    if (stopped || timer || remoteHost) return;
    void sync();
    timer = setInterval(() => { void sync(); }, intervalMs);
    timer.unref?.();
  }

  async function stop() {
    if (stopped) return;
    stopped = true;
    if (timer) { clearInterval(timer); timer = null; }
    await stopAllTunnels();
  }

  return { start, stop, sync, restart, status };
}
