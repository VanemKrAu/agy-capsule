import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDeckInjector, buildRuntimeBundle, createComposerOriginResolver } from '../agy-capsule/sidecars/agy_capsule/deck_injector.mjs';
import { hostFixture } from './cdp-host-fixture.mjs';

test('composer discovery verifies the sidecar credential with the local LS, caches success and backs off after rejection', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ls-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { env } = hostFixture(dir);
  let now = 100, calls = 0, accepted = false;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls++;
    assert.equal(url, 'http://' + env.ANTIGRAVITY_LS_ADDRESS + '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary');
    assert.equal(opts.method, 'POST'); assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers['x-codeium-csrf-token'], 'fixture-session');
    return new Response(null, { status: accepted ? 200 : 403 });
  });
  const resolve = createComposerOriginResolver([join(dir, 'absent'), dir], env, () => now);
  assert.equal(await resolve(), null);
  now += 3999; assert.equal(await resolve(), null); assert.equal(calls, 1);
  now++; assert.equal(await resolve(), null); assert.equal(calls, 2);
  accepted = true; now += 7999; assert.equal(await resolve(), null); assert.equal(calls, 2);
  now++; assert.deepEqual(await resolve(), ['http://127.0.0.1:5352', 'https://127.0.0.1:5351']);
  now += 60000; assert.deepEqual(await resolve(), ['http://127.0.0.1:5352', 'https://127.0.0.1:5351']); assert.equal(calls, 3);
  env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:5352'; accepted = false;
  assert.equal(await resolve(), null); assert.equal(calls, 4);
  env.ANTIGRAVITY_LS_ADDRESS = 'example.invalid:5352';
  assert.equal(await resolve(), null); assert.equal(calls, 4);
});

test('CDP installs code once, skips unchanged payloads, updates on navigation, and releases closed pages', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cdp-'));
  const file = join(dir, 'port'); writeFileSync(file, '12345\n');
  const fixture = hostFixture(dir);
  const originals = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, now: Date.now };
  const owner = Date.now(), hash = buildRuntimeBundle(owner).hash;
  let now = owner, installed = false, path = '/', pageExists = true, hasFooter = true, inspections = 0, injections = 0, pushes = 0, lists = 0, next = { contextTokens: 100 };
  let allowInstall = true, allowApply = true;
  let modelStates = {};
  const mainReads = [], childReads = [], childPushes = [];
  let childData = null;
  let sideChat = false;
  const readStates = [];
  const connections = [];
  const navigation = [];
  const origin = 'https://127.0.0.1:5351';
  const emitContext = (socket, origin, uniqueId) => socket.onmessage({ data: JSON.stringify({
    method: 'Runtime.executionContextCreated', params: { context: { origin, uniqueId, auxData: { isDefault: true, frameId: 'frame' } } },
  }) });
  class FakeSocket {
    constructor(url) { this.id = new URL(url).pathname.split('/').at(-1); this.readyState = 0; connections.push(this); queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
    send(raw) {
      const { id, method, params: { expression, uniqueContextId } } = JSON.parse(raw);
      if (method !== 'Runtime.evaluate') {
        const result = method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'frame' } } }
          : method === 'Browser.getWindowForTarget' ? { windowId: 3, bounds: { windowState: 'minimized' } } : {};
        if (['Page.bringToFront', 'Browser.setWindowBounds'].includes(method)) navigation.push(method);
        if (method === 'Runtime.enable') emitContext(this, origin, 'document-1');
        this.onmessage({ data: JSON.stringify({ id, result }) }); return;
      }
      assert.equal(uniqueContextId, 'document-1');
      let value;
      if (expression === 'location.pathname') value = path;
      else if (expression.includes('location.assign(')) { navigation.push(expression); value = true; }
      else if (expression.includes('function installRuntime')) { injections++; installed = allowInstall; value = installed; }
      else if (expression.includes('.readState(') && readStates.push(expression)) value = installed ? { owner, hash, path, hasFooter, ...modelStates[this.id] } : null;
      else if (expression.includes('.apply(')) { pushes++; value = allowApply; }
      else if (expression.includes('.applySubagent(')) { childPushes.push(expression); value = true; }
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id, result: { result: { value } } }) }));
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.onclose?.()); }
  }
  globalThis.WebSocket = FakeSocket;
  Date.now = () => now;
  const target = (id, url, ws = 'ws://127.0.0.1:12345') => ({ id, type: 'page', url, webSocketDebuggerUrl: ws + '/devtools/page/' + id });
  let mixed = false, inspectFails = false;
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/RetrieveUserQuotaSummary')) return { ok: options.headers['x-codeium-csrf-token'] === 'fixture-session' };
    lists++; return { ok: true, json: async () => pageExists ? [
    target('page', origin + '/'), target('preview', 'https://127.0.0.1:7777/'), target('other-socket', origin + '/', 'ws://127.0.0.1:7777'),
    ...(mixed ? [target('second-page', origin + '/')] : []),
  ] : [] }; };
  let injector;
  try {
    let navigateWhileReading = false;
    injector = startDeckInjector(async (...args) => {
      if (args[2]) { childReads.push(args); return childData; }
      mainReads.push(args);
      inspections++;
      if (inspectFails) throw new Error('data unavailable');
      if (navigateWhileReading) emitContext(connections[0], 'https://127.0.0.1:7777', 'preview-document');
      return next;
    }, { ...fixture, portFile: file, instanceTs: owner, sideChatEnabled: () => sideChat });
    await injector.tick(); assert.equal(injections, 1); assert.equal(pushes, 1);
    assert.equal(injector.status(), 'ok', 'distinct hub and sidecar credentials work when the LS accepts the sidecar');
    await injector.tick(); assert.equal(injections, 1); assert.equal(pushes, 1); assert.equal(lists, 1);
    const count = inspections; hasFooter = false; await injector.tick(); assert.equal(inspections, count, 'Non-composer windows must not change the selected conversation'); hasFooter = true;
    next = { contextTokens: 200 }; await injector.tick(); assert.equal(pushes, 2);
    const existing = '00000000-0000-0000-0000-000000000000';
    const newChat = '00400000-0000-0000-0000-000000000001';
    path = '/c/' + existing; await injector.tick(); assert.equal(pushes, 3);
    assert.equal(await injector.openConversation('../not-a-chat'), false);
    assert.equal(await injector.openConversation(existing), true);
    assert.deepEqual(navigation.splice(0), ['Browser.setWindowBounds', 'Page.bringToFront']);
    assert.equal(await injector.openConversation(newChat, existing), true);
    assert.match(navigation.at(-1), /location\.assign\("https:\/\/127\.0\.0\.1:5351\/c\/00400000-/);

    assert.equal(connections.length, 1, 'only the verified composer and its own debugger socket are eligible');
    next = { contextTokens: 300 }; navigateWhileReading = true;
    await injector.tick(); assert.equal(pushes, 3, 'navigation while inspecting must discard the pending payload');
    const beforePreview = inspections; await injector.tick(); assert.equal(inspections, beforePreview);
    navigateWhileReading = false;
    now += 5000; pageExists = false; await injector.tick(); assert.equal(connections[0].readyState, 3);
    pageExists = true; installed = false; now += 5000; await injector.tick(); assert.equal(injections, 2);
    hasFooter = false; await injector.tick();
    now += 59_999; await injector.tick(); assert.equal(injector.status(), 'ok');
    now++; await injector.tick(); assert.equal(injector.status(), 'no-anchor');
    hasFooter = true; await injector.tick(); assert.equal(injector.status(), 'ok');
    const socket = connections.at(-1), originalSend = socket.send;
    socket.send = function(raw) {
      const { id } = JSON.parse(raw);
      this.onmessage({ data: JSON.stringify({ id, error: { message: 'unavailable' } }) });
    };
    await injector.tick(); await injector.tick(); assert.equal(injector.status(), 'ok');
    await injector.tick(); assert.equal(injector.status(), 'inject-failed');
    mixed = true; now += 5000;
    for (let i = 0; i < 3; i++) { await injector.tick(); assert.equal(injector.status(), 'ok', 'one working page clears F4'); }
    mixed = false; now += 5000;
    socket.send = originalSend; await injector.tick(); assert.equal(injector.status(), 'ok');
    inspectFails = true;
    for (let i = 0; i < 3; i++) { await injector.tick(); assert.equal(injector.status(), 'ok', 'data failures are not F4'); }
    inspectFails = false;
    fixture.env.ANTIGRAVITY_CSRF_TOKEN = 'different-session'; now += 5000;
    const readsBefore = inspections; await injector.tick();
    assert.equal(injector.status(), 'unverified'); assert.equal(inspections, readsBefore);
    fixture.env.ANTIGRAVITY_CSRF_TOKEN = 'fixture-session'; now += 5000;
    await injector.tick(); assert.equal(injector.status(), 'ok');
    installed = false; allowInstall = false;
    for (let i = 0; i < 3; i++) await injector.tick();
    assert.equal(injector.status(), 'inject-failed', 'unsuccessful installation counts toward F4');
    allowInstall = true; await injector.tick(); assert.equal(injector.status(), 'ok');
    next = { contextTokens: 400 }; allowApply = false;
    for (let i = 0; i < 3; i++) await injector.tick();
    assert.equal(injector.status(), 'inject-failed', 'unsuccessful data application counts toward F4');
    allowApply = true; await injector.tick(); assert.equal(injector.status(), 'ok');
    // Closing a socket must flush its pending evaluation instead of waiting 3s.
    connections.at(-1).send = function () { this.close(); };
    let timeout;
    try { await Promise.race([injector.tick(), new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Pending evaluation was not released')), 300); })]); }
    finally { clearTimeout(timeout); }

    // A settings sidebar must use the options from its conversation, not the last composer polled.
    const first = '11111111-1111-1111-1111-111111111111';
    const second = '22222222-2222-2222-2222-222222222222';
    modelStates = {
      page: { path: '/c/' + first, modelConversationId: first, modelFamilies: ['Argon'] },
      'second-page': { path: '/c/' + second, modelConversationId: second, modelFamilies: ['Claude'] },
    };
    mixed = true; now += 5000; await injector.tick();
    assert.deepEqual(injector.models(first), ['Argon']);
    assert.deepEqual(injector.models(second), ['Claude']);
    assert.deepEqual(injector.models(), [], 'a sidebar with no conversation must not inherit another page');

    modelStates['second-page'].modelConversationId = first;
    await injector.tick();
    assert.deepEqual(injector.models(second), [], 'ignore a retained selector from a different conversation');
    assert.deepEqual(injector.models(first), ['Argon']);

    modelStates.page.path = '/';
    modelStates.page.conversationId = first;
    await injector.tick();
    assert.deepEqual(mainReads.at(-2), [first, true], 'request main data for the displayed ID even without a /c/ route');
    assert.deepEqual(injector.models(first), ['Argon']);
    modelStates.page.subagentIds = [second];
    const beforeChild = pushes;
    childData = { subagent: { model: 'Worker' } };
    await injector.tick();
    assert.deepEqual(childReads.at(-1), [second, true, true], 'read the child without changing the main scope');
    assert.equal(pushes, beforeChild, 'the parent did not need a new payload');
    assert.equal(childPushes.length, 1);
    assert.match(childPushes[0], /Worker.*22222222/);
    modelStates.page.loadedSubagentIds = [second];
    await injector.tick();
    assert.equal(childPushes.length, 1, 'unchanged installed child data is not resent');
    childData = null;
    await injector.tick();
    assert.match(childPushes.at(-1), /applySubagent\(null,/, 'clear data that is no longer verifiable');
    // The side chat switch travels with every readState, so it applies even when no main payload is sent.
    assert.match(readStates.at(-1), /"sideChat":false/, 'side chats are off by default');
    sideChat = true; modelStates.page.sideIds = [second]; childData = { subagent: { model: '', side: true } };
    await injector.tick();
    assert.match(readStates.at(-1), /"sideChat":true/);
    assert.deepEqual(childReads.at(-1), [second, true, 'side'], 'side chat IDs are read in side mode');
    sideChat = false; delete modelStates.page.sideIds;
    await injector.tick();
    assert.match(readStates.at(-1), /"sideChat":false/, 'turning the switch off reaches the page on the next poll');
    pageExists = false; now += 5000; await injector.tick();
    assert.deepEqual(injector.models(first), [], 'closed composers do not leave a stale model list');
  } finally {
    await injector?.stop();
    globalThis.fetch = originals.fetch; globalThis.WebSocket = originals.WebSocket; Date.now = originals.now;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CDP pushes independent payloads to multiple split panes without moving the sidebar pointer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cdp-split-'));
  const file = join(dir, 'port'); writeFileSync(file, '12346\n');
  const fixture = hostFixture(dir);
  const originals = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, now: Date.now };
  const owner = Date.now(), hash = buildRuntimeBundle(owner).hash;
  const first = '11111111-1111-1111-1111-111111111111';
  const second = '22222222-2222-2222-2222-222222222222';
  const origin = 'https://127.0.0.1:5351';
  let panes = [
    { key: 'main-1', primary: true, focused: true, conversationId: first, loaded: false, modelConversationId: first, modelFamilies: ['Argon'] },
    { key: 'main-2', primary: false, focused: false, conversationId: second, loaded: false, modelConversationId: second, modelFamilies: ['Claude'] },
  ];
  const inspectCalls = [];
  const applyCalls = [];
  const paneData = { [first]: { contextTokens: 111 }, [second]: { contextTokens: 222 } };
  const gitReads = [];
  panes[0].workspaceUri = 'file:///project';
  panes[1].workspaceUri = 'file:///checkout';
  class FakeSocket {
    constructor() { this.readyState = 0; queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
    send(raw) {
      const { id, method, params: { expression } } = JSON.parse(raw);
      if (method !== 'Runtime.evaluate') {
        const result = method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'frame' } } } : {};
        if (method === 'Runtime.enable') {
          this.onmessage({ data: JSON.stringify({
            method: 'Runtime.executionContextCreated',
            params: { context: { origin, uniqueId: 'doc-1', auxData: { isDefault: true, frameId: 'frame' } } },
          }) });
        }
        this.onmessage({ data: JSON.stringify({ id, result }) });
        return;
      }
      let value;
      if (expression.includes('.readState(')) {
        value = { owner, hash, path: '/c/' + first, hasFooter: true, conversationId: first, loadedMain: panes[0].loaded, panes };
      } else if (expression.includes('.apply(')) {
        applyCalls.push(expression);
        for (const p of panes) if (expression.includes(JSON.stringify(p.key))) p.loaded = true;
        value = true;
      }
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id, result: { result: { value } } }) }));
    }
    close() { if (this.readyState !== 3) { this.readyState = 3; queueMicrotask(() => this.onclose?.()); } }
  }
  globalThis.WebSocket = FakeSocket;
  globalThis.fetch = async url => url.endsWith('/RetrieveUserQuotaSummary')
    ? { ok: true }
    : { ok: true, json: async () => [{ id: 'page', type: 'page', url: origin + '/c/' + first, webSocketDebuggerUrl: 'ws://127.0.0.1:12346/devtools/page/page' }] };
  let injector;
  try {
    injector = startDeckInjector(async (convId, exact) => {
      inspectCalls.push([convId, exact]);
      return paneData[convId] || { contextTokens: 0 };
    }, { ...fixture, portFile: file, instanceTs: owner,
      readGitBranch: uri => { gitReads.push(uri); return { ref: uri === 'file:///project' ? 'main' : 'fix/login' }; },
    });
    await injector.tick();
    assert.deepEqual(inspectCalls, [[first, true], [second, 'pane']], 'only the primary split pane updates the sidebar pointer');
    assert.equal(applyCalls.length, 2);
    assert.match(applyCalls[0], /"contextTokens":111.*"main-1"/);
    assert.match(applyCalls[1], /"contextTokens":222.*"main-2"/);
    assert.deepEqual(injector.models(first), ['Argon']);
    assert.deepEqual(injector.models(second), ['Claude']);

    // Unchanged panes are skipped; changing only the unfocused pane pushes only to that pane.
    paneData[second] = { contextTokens: 333 };
    await injector.tick();
    assert.equal(applyCalls.length, 3);
    assert.match(applyCalls[2], /"contextTokens":333.*"main-2"/);

    // Switching focus updates exact mode without losing either pane.
    panes = [
      { ...panes[0], primary: false, focused: false },
      { ...panes[1], primary: true, focused: true },
    ];
    inspectCalls.length = 0;
    await injector.tick();
    assert.deepEqual(inspectCalls, [[first, 'pane'], [second, true]]);
    assert.deepEqual(gitReads, [], 'no Git reads when disabled');
    for (const data of Object.values(paneData)) data.prefs = { showGitBranch: true };
    await injector.tick();
    assert.deepEqual(gitReads, ['file:///project', 'file:///checkout']);
    assert.match(applyCalls.at(-2), /"ref":"main".*"main-1"/);
    assert.match(applyCalls.at(-1), /"ref":"fix\/login".*"main-2"/);
  } finally {
    await injector?.stop();
    globalThis.fetch = originals.fetch; globalThis.WebSocket = originals.WebSocket; Date.now = originals.now;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('composer discovery falls back to daemon/ls_<hash>.json for SSH remote hubs and isolates remote vs local windows', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ssh-hub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const daemonDir = join(dir, 'daemon');
  mkdirSync(daemonDir, { recursive: true });
  writeFileSync(join(daemonDir, 'ls_0000000000000001.json'), JSON.stringify({
    pid: 1001, httpPort: 39000, httpsPort: 37000, csrfToken: 'other-hub',
  }));
  writeFileSync(join(daemonDir, 'ls_14b5b8b4e06bc747.json'), JSON.stringify({
    pid: 46428, httpPort: 39077, httpsPort: 37887, csrfToken: 'remote-hub',
  }));
  const portFile = join(dir, 'DevToolsActivePort');
  writeFileSync(portFile, '51454\n');
  const env = { ANTIGRAVITY_LS_ADDRESS: 'localhost:39077', ANTIGRAVITY_CSRF_TOKEN: 'ssh-sidecar-token' };

  const resolve = createComposerOriginResolver([dir], env);
  const connectedIds = [];
  const originals = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
  class FakeSocket {
    constructor(url) {
      this.id = new URL(url).pathname.split('/').at(-1);
      connectedIds.push(this.id);
      this.readyState = 0;
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(raw) {
      const { id, method } = JSON.parse(raw);
      if (method === 'Page.getFrameTree') {
        this.onmessage({ data: JSON.stringify({ id, result: { frameTree: { frame: { id: 'f1' } } } }) });
      } else if (method === 'Runtime.enable') {
        this.onmessage({ data: JSON.stringify({ method: 'Runtime.executionContextCreated', params: { context: { origin: 'https://127.0.0.1:37887', uniqueId: 'ctx-1', auxData: { isDefault: true, frameId: 'f1' } } } }) });
        this.onmessage({ data: JSON.stringify({ id, result: {} }) });
      } else {
        this.onmessage({ data: JSON.stringify({ id, result: { result: { value: null } } }) });
      }
    }
    close() { if (this.readyState !== 3) { this.readyState = 3; queueMicrotask(() => this.onclose?.()); } }
  }
  globalThis.WebSocket = FakeSocket;
  globalThis.fetch = async (url, opts) => {
    if (url.endsWith('/RetrieveUserQuotaSummary')) {
      return new Response(null, { status: opts.headers['x-codeium-csrf-token'] === 'ssh-sidecar-token' ? 200 : 403 });
    }
    return {
      ok: true,
      json: async () => [
        { id: 'remote-win', type: 'page', url: 'https://127.0.0.1:37887/c/05350698-3afe-44cc-962e-730310744d34', webSocketDebuggerUrl: 'ws://127.0.0.1:51454/devtools/page/remote-win' },
        { id: 'local-win', type: 'page', url: 'https://127.0.0.1:51478/c/fad36c8a-0252-4adb-bd1b-e3a33d11f533', webSocketDebuggerUrl: 'ws://127.0.0.1:51454/devtools/page/local-win' },
      ],
    };
  };
  let injector;
  try {
    assert.deepEqual(await resolve(), ['http://127.0.0.1:39077', 'https://127.0.0.1:37887']);
    injector = startDeckInjector(async () => ({ contextTokens: 100 }), { productRoots: [dir], env, portFile, instanceTs: 1000 });
    await injector.tick();
    assert.deepEqual(connectedIds, ['remote-win'], 'must only connect to the SSH remote window matching ls_<hash>.json ports');
  } finally {
    await injector?.stop();
    globalThis.fetch = originals.fetch; globalThis.WebSocket = originals.WebSocket;
  }
});

test('composer discovery matches Desktop 2.40+ HTTP hub windows (with or without httpsPort) and isolates other ports', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-http-hub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const daemonDir = join(dir, 'daemon');
  mkdirSync(daemonDir, { recursive: true });
  writeFileSync(join(daemonDir, 'hub_5432.json'), JSON.stringify({
    pid: 2001, httpPort: 5432, httpsPort: 5431, csrfToken: 'hub-only',
  }));
  writeFileSync(join(daemonDir, 'hub_5433.json'), JSON.stringify({
    pid: 2002, httpPort: 5433, csrfToken: 'http-only',
  }));
  const portFile = join(dir, 'DevToolsActivePort');
  writeFileSync(portFile, '12347\n');

  const env = { ANTIGRAVITY_LS_ADDRESS: 'localhost:5432', ANTIGRAVITY_CSRF_TOKEN: 'sidecar-token' };
  const owner = Date.now(), hash = buildRuntimeBundle(owner).hash;
  const connectedIds = [];
  const navigation = [];
  let injections = 0, pushes = 0, installed = false;
  const existing = '00000000-0000-0000-0000-000000000000';
  const nextChat = '00400000-0000-0000-0000-000000000001';
  const originals = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
  class FakeSocket {
    constructor(url) {
      this.id = new URL(url).pathname.split('/').at(-1);
      connectedIds.push(this.id);
      this.readyState = 0;
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(raw) {
      const { id, method, params: { expression } = {} } = JSON.parse(raw);
      if (method === 'Page.getFrameTree') {
        this.onmessage({ data: JSON.stringify({ id, result: { frameTree: { frame: { id: 'f1' } } } }) });
      } else if (method === 'Runtime.enable') {
        this.onmessage({ data: JSON.stringify({ method: 'Runtime.executionContextCreated', params: { context: { origin: 'http://127.0.0.1:5432', uniqueId: 'ctx-http', auxData: { isDefault: true, frameId: 'f1' } } } }) });
        this.onmessage({ data: JSON.stringify({ id, result: {} }) });
      } else if (method === 'Runtime.evaluate') {
        let value = null;
        if (expression === 'location.pathname') value = '/c/' + existing;
        else if (expression.includes('location.assign(')) { navigation.push(expression); value = true; }
        else if (expression.includes('function installRuntime')) { injections++; installed = true; value = true; }
        else if (expression.includes('.readState(')) value = installed ? { owner, hash, path: '/c/' + existing, hasFooter: true } : null;
        else if (expression.includes('.apply(')) { pushes++; value = true; }
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id, result: { result: { value } } }) }));
      } else {
        this.onmessage({ data: JSON.stringify({ id, result: {} }) });
      }
    }
    close() { if (this.readyState !== 3) { this.readyState = 3; queueMicrotask(() => this.onclose?.()); } }
  }
  globalThis.WebSocket = FakeSocket;
  globalThis.fetch = async (url, opts) => {
    if (url.endsWith('/RetrieveUserQuotaSummary')) {
      return new Response(null, { status: opts.headers['x-codeium-csrf-token'] === 'sidecar-token' ? 200 : 403 });
    }
    return {
      ok: true,
      json: async () => [
        { id: 'http-hub', type: 'page', url: 'http://127.0.0.1:5432/c/' + existing, webSocketDebuggerUrl: 'ws://127.0.0.1:12347/devtools/page/http-hub' },
        { id: 'other-http', type: 'page', url: 'http://127.0.0.1:7777/', webSocketDebuggerUrl: 'ws://127.0.0.1:12347/devtools/page/other-http' },
        { id: 'other-https', type: 'page', url: 'https://127.0.0.1:7777/', webSocketDebuggerUrl: 'ws://127.0.0.1:12347/devtools/page/other-https' },
      ],
    };
  };
  let injector;
  try {
    const resolveHttpOnly = createComposerOriginResolver([dir], { ANTIGRAVITY_LS_ADDRESS: 'localhost:5433', ANTIGRAVITY_CSRF_TOKEN: 'sidecar-token' });
    assert.deepEqual(await resolveHttpOnly(), ['http://127.0.0.1:5433']);

    injector = startDeckInjector(async () => ({ contextTokens: 100 }), { productRoots: [dir], env, portFile, instanceTs: owner });
    await injector.tick();
    assert.deepEqual(connectedIds, ['http-hub']);
    assert.equal(injections, 1);
    assert.equal(pushes, 1);
    assert.equal(injector.status(), 'ok');
    assert.equal(await injector.openConversation(nextChat, existing), true);
    assert.match(navigation.at(-1), /location\.assign\("http:\/\/127\.0\.0\.1:5432\/c\/00400000-/);
  } finally {
    await injector?.stop();
    globalThis.fetch = originals.fetch; globalThis.WebSocket = originals.WebSocket;
  }
});
