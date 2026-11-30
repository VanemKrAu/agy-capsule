import { createSidebarHtml, PANEL_VERSION } from './sidebar_ui.mjs';
import { parseGenRow, parseUsageRow, readConversationSnapshot, readConversationTimeline, readConversationUsage } from './conversation_db.mjs';
import { readdirSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { join, basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDeckInjector } from './deck_injector.mjs';
import { BUBBLE_COLOR_PRESETS, createBubbleColorStore } from './bubble_colors.mjs';
import { createSettingsStore } from './settings.mjs';
import { createPresentation } from './ui.mjs';
import { summarizeGeneration } from './metrics.mjs';
import { classifyRequestError } from './errors.mjs';
import { createSqliteSnapshotCache } from './sqlite_cache.mjs';
import { startLsWatchdog } from './ls_watchdog.mjs';
import { loopbackFetch } from './loopback_fetch.mjs';
import { startSelfReloadWatcher } from './reload.mjs';
import { installAsyncHostRoutes, installEpipeGuard, runAgentApi } from './host_bridge.mjs';
import { createDesktopPet, isConversationId, isProjectId } from './desktop_pet.mjs';
import { createCdpNoticeManager } from './cdp_notice.mjs';
import { createCloudTelemetryStore } from './cloud_telemetry.mjs';
import { createUsageHistory } from './usage_history.mjs';
import { buildLaunchView, createWallpaperStore, launchSignature } from './launch_panel.mjs';
import { PET_STATES, buildPetView, createPetImageStore, petSignature } from './input_pet.mjs';
import { CURRENT_VERSION, RELEASES_URL, VERSION_ROUTE, createVersionChecker } from './version_check.mjs';
import { createPluginUpdater, UPDATE_ROUTE } from './version_update.mjs';

const settingsStore = createSettingsStore();
const bubbleColorStore = createBubbleColorStore();
const checkVersion = createVersionChecker({ getPrefs: () => settingsStore.read() });
const updatePlugin = createPluginUpdater({ sidecarDirectory: dirname(fileURLToPath(import.meta.url)), checkVersion });
const cloudTelemetryStore = createCloudTelemetryStore();
const diagnosticSystem = [process.platform, release().match(/^\d+(?:\.\d+)*/)?.[0]].filter(Boolean).join(' ');
const presentation = createPresentation();
export function getNotifyText(shortcutState, prefs) {
  const t = presentation.dictionaries[prefs?.settingsLanguage] || presentation.dictionaries['zh-CN'];
  if (shortcutState === 'S5') return { title: t.healthSidebarTitle, body: t.healthS5 };
  return { title: t.cdpNotifyTitle, body: shortcutState === 'missing' ? t.cdpNotifyBodyMissing : t.cdpNotifyBodyOk };
}
const cdpNotice = createCdpNoticeManager({ getPrefs: () => settingsStore.read(), getNotifyText });

function conversationDirectories(dataDir) {
  if (dataDir) {
    // The host passes <appData>/sidecar_data/<plugin>/<sidecar>/data.
    const root = resolve(dataDir);
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      if (basename(dir) === 'sidecar_data') return [join(dirname(dir), 'conversations')];
    }
    return [join(root, 'conversations')]; // An explicitly supplied app data root.
  }
  return ['antigravity', 'antigravity-ide', 'antigravity-cli'].map(product =>
    join(homedir(), '.gemini', product, 'conversations'));
}
const conversationDirs = conversationDirectories(process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR);
const petSupported = process.platform === 'win32' && basename(dirname(conversationDirs[0])).toLowerCase() === 'antigravity';

const NO_QUOTA = { quotaGroups: [], cloudPaygo: false, hideQuota: false };
let cachedQuota = null;
let lastQuotaFetchMs = 0;
const QUOTA_TTL_MS = 10000;
let quotaPromise = null;

async function fetchQuota() {
  const now = Date.now();
  if (cachedQuota && now - lastQuotaFetchMs < QUOTA_TTL_MS) {
    return cachedQuota;
  }
  if (quotaPromise) return quotaPromise;
  quotaPromise = loadQuota();
  try { return await quotaPromise; }
  finally { quotaPromise = null; }
}

async function loadQuota() {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) return cachedQuota || NO_QUOTA;
  const request = method => loopbackFetch(`http://${lsAddr}/exa.language_server_pb.LanguageServerService/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': csrf },
    body: '{}',
    signal: AbortSignal.timeout(3000),
  });
  try {
    const res = await request('RetrieveUserQuotaSummary');
    if (!res.ok) return cachedQuota || NO_QUOTA;
    const data = await res.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) return cachedQuota || NO_QUOTA;
    const groups = data?.response?.groups ?? data?.groups;
    const quotaGroups = Array.isArray(groups) ? groups : [];
    let cloudPaygo = false;
    if (quotaGroups.length === 0) {
      // A missing summary alone is not a billing-mode signal. The local user
      // status identifies Cloud pay-as-you-go separately from subscriptions.
      cloudPaygo = cachedQuota?.cloudPaygo ?? false;
      try {
        const status = await request('GetUserStatus');
        if (status.ok) cloudPaygo = (await status.json())?.userStatus?.userTier?.id === 'agy-business-paygo-tier';
      } catch {} // Optional detection must not restart the sidecar.
    }
    cachedQuota = { quotaGroups, cloudPaygo, hideQuota: quotaGroups.length === 0 };
    lastQuotaFetchMs = Date.now();
    return cachedQuota;
  } catch {
    return cachedQuota || NO_QUOTA;
  }
}

let lastDeckConvId = null; // '' when on New Conversation page, or uuid when on /c/<uuid>

function resolveConversationDb(id, allowLatest) {
  if (id) {
    if (typeof id !== 'string' || !/^[0-9a-zA-Z_-]+$/.test(id)) return null;
    for (const dir of conversationDirs) {
      const path = join(dir, `${id}.db`);
      if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
    }
    return null;
  }
  // Before a composer selects a chat, the sidebar may follow the newest DB
  // in one product only. Check at read time: a fresh profile may not exist yet.
  if (!allowLatest) return null;
  const dir = conversationDirs.find(path => statSync(path, { throwIfNoEntry: false })?.isDirectory());
  if (!dir) return null;
  let latest = null, newest = -Infinity;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.db')) continue;
    const path = join(dir, file);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.mtimeMs > newest) { latest = path; newest = stat.mtimeMs; }
  }
  return latest;
}

async function makeEmptyContextResult(health = null) {
  return {
    health,
    uiVersion: PANEL_VERSION,
    turnSpeed: null,
    turnQueue: null,
    turnMetrics: null,
    requestError: classifyRequestError(),
    generation: summarizeGeneration(),
    prefs: settingsStore.read(),
    cachedIn: 0,
    uncachedIn: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    lastStepEpochMs: 0,
    turn0Tokens: 0,
    totalOutputTokens: 0,
    totalThinkingTokens: 0,
    contextHistory: { compactions: 0, confirmedCompactions: 0, inferredCompactions: 0, pendingCheckpoints: 0, peakTokens: 0, points: [], cycles: [] },
    ...await fetchQuota(),
  };
}

const ACTIVE_CONV_TTL_MS = 60_000;
const recentActiveConversations = new Map();
function touchActiveConversation(id) {
  if (typeof id === 'string' && /^[0-9a-zA-Z_-]+$/.test(id)) {
    const now = Date.now();
    recentActiveConversations.set(id, now);
    if (recentActiveConversations.size > 16) {
      const cutoff = now - ACTIVE_CONV_TTL_MS;
      for (const [entryId, seenAt] of recentActiveConversations) {
        if (seenAt < cutoff) recentActiveConversations.delete(entryId);
      }
    }
  }
}
function getActiveConversationIds() {
  const cutoff = Date.now() - ACTIVE_CONV_TTL_MS;
  for (const [id, seenAt] of recentActiveConversations) {
    if (seenAt < cutoff) recentActiveConversations.delete(id);
  }
  const active = new Set(recentActiveConversations.keys());
  if (lastDeckConvId) active.add(lastDeckConvId);
  return [...active];
}

async function inspectConversation(convId, exact = false, subagentOnly = false, estimate = null) {
  if (exact === true && !subagentOnly) lastDeckConvId = convId || '';
  if (subagentOnly && !convId) return null;
  const targetId = subagentOnly ? convId : (exact === 'pane' ? (convId || '') : (lastDeckConvId ?? convId));
  return readSelectedConversation(targetId, !subagentOnly && exact !== 'pane' && lastDeckConvId === null, subagentOnly, estimate);
}

async function readSelectedConversation(convId, allowLatest, subagentOnly = false, estimate = null) {
  touchActiveConversation(convId);
  const dbPath = resolveConversationDb(convId, allowLatest);
  if (subagentOnly && !dbPath) return null;
  const prefs = settingsStore.read();
  if (!dbPath) {
    const cloudSnapshot = cloudTelemetryStore.read(convId, prefs.showTurnMetrics);
    if (cloudSnapshot) {
      return {
        health: null,
        uiVersion: PANEL_VERSION,
        ...cloudSnapshot,
        ...(estimate && { contextEstimate: estimate }),
        prefs,
        ...await fetchQuota(),
      };
    }
    const empty = await makeEmptyContextResult(conversationDirs.some(dir => statSync(dir, { throwIfNoEntry: false })?.isDirectory()) ? null : { code: 'S3' });
    return estimate ? { ...empty, contextEstimate: estimate } : empty;
  }
  touchActiveConversation(basename(dbPath, '.db'));

  const snapshot = conversationCache.read(dbPath, wantsTurnMetrics(prefs));
  // Desktop pet reads the same cache. Keep turn metrics hidden in the capsule
  // payload when their own setting is turned off.
  // 'side': a full conversation shown in a side chat tab. Render it through the
  // child-strip path, mounted inside the native footer (native model picker stays).
  const side = subagentOnly === 'side';
  if (side && !snapshot) return null;
  if (subagentOnly && !side && !snapshot?.subagent) return null;
  const health = conversationCache.health(dbPath);
  if (!snapshot) {
    const empty = await makeEmptyContextResult(health);
    return estimate ? { ...empty, contextEstimate: estimate } : empty;
  }
  // Prefer a newer measured request if SQLite has already caught up, even
  // when the renderer is still holding the preceding compaction update.
  const showEstimate = estimate && !snapshot.subagent && !(snapshot.contextRequestIndex > estimate.generatorMetadataIndex);
  return {
    health,
    uiVersion: PANEL_VERSION,
    ...snapshot,
    ...(!prefs.showTurnMetrics && { turnMetrics: null }),
    ...(showEstimate && { contextEstimate: estimate }),
    ...(side && { subagent: { model: '', side: true } }),
    prefs,
    ...(subagentOnly && !side ? NO_QUOTA : await fetchQuota()),
  };
}

const conversationCache = createSqliteSnapshotCache(readConversationSnapshot);
const timelineCache = createSqliteSnapshotCache(readConversationTimeline);
const THEME_HEX = Object.fromEntries(BUBBLE_COLOR_PRESETS.map(p => [p.id, p.hex]));
const wantsTurnMetrics = prefs => prefs.showTurnMetrics || (petSupported && prefs.showDesktopPet);

function readTimeline(convId) {
  const prefs = settingsStore.read();
  const accentHex = THEME_HEX[prefs.themeColor] || '#3b82f6';
  if (prefs.showTimeline === false) return { enabled: false, accentHex, turns: [] };
  const dbPath = convId ? resolveConversationDb(convId, false) : null;
  const rawTurns = dbPath ? (timelineCache.read(dbPath, false) || []) : [];
  const colorMap = convId ? bubbleColorStore.readConversation(convId) : {};
  const turns = rawTurns.map(t => {
    const colorId = colorMap[String(t.idx)];
    const accent = colorId ? (THEME_HEX[colorId] || '') : '';
    return accent ? { ...t, accent } : t;
  });
  return { enabled: true, accentHex, turns };
}

const usageHistory = createUsageHistory({
  directories: conversationDirs,
  readRequests: readConversationUsage,
  getActiveIds: getActiveConversationIds,
});

// Conversations are scanned only while a setting shows their history.
async function inspectUsage(prefs = settingsStore.read(), activeConversationId = '') {
  if (prefs.showUsageActivity !== true && prefs.showModelUsage !== true) return { enabled: false };
  return { enabled: true, ...await usageHistory.read({ activeId: activeConversationId }) };
}

// Launch panel. History is rescanned at most every 30 s and never blocks the footer tick:
// until the first scan finishes the panel shows quota only.
const wallpaperStore = createWallpaperStore();
const LAUNCH_USAGE_TTL_MS = 30_000;
const launchUsage = { at: 0, data: null, scanning: false };
function refreshLaunchUsage() {
  if (launchUsage.scanning || Date.now() - launchUsage.at < LAUNCH_USAGE_TTL_MS) return;
  launchUsage.scanning = true;
  usageHistory.read().then(data => { launchUsage.data = data; }, () => {})
    .finally(() => { launchUsage.at = Date.now(); launchUsage.scanning = false; });
}
async function readLaunchPanel() {
  const prefs = settingsStore.read();
  if (prefs.launchPanel !== true) return null;
  if (prefs.launchShowUsage !== false || prefs.launchShowHeatmap !== false || prefs.launchShowModels !== false) refreshLaunchUsage();
  const quota = prefs.launchShowQuota === false ? NO_QUOTA : await fetchQuota();
  const wallpaper = prefs.launchWallpaper === 'custom' ? wallpaperStore.read() : null;
  const view = buildLaunchView({ prefs, quotaGroups: quota.quotaGroups, usage: launchUsage.data,
    wallpaperKey: wallpaper?.key || '', presentation });
  return { view, sig: launchSignature(view), wallpaper };
}
function saveLaunchWallpaper(data) {
  if (data?.remove === true) {
    wallpaperStore.remove();
    return settingsStore.update({ launchWallpaper: 'none' });
  }
  const result = wallpaperStore.save(data?.dataUrl);
  if (result.error) return { error: result.error };
  return settingsStore.update({ launchWallpaper: 'custom' });
}

// Input pet: the view plus any custom pictures, sent again only when either changes.
const petImageStore = createPetImageStore();
function readInputPet() {
  const prefs = settingsStore.read();
  if (prefs.inputPet !== true) return null;
  const images = {};
  if (prefs.inputPetKind === 'custom') for (const state of PET_STATES) { const image = petImageStore.read(state); if (image) images[state] = image; }
  const view = buildPetView({ prefs, presentation, images });
  return { view, sig: petSignature(view), images: Object.fromEntries(Object.entries(images).map(([state, image]) => [state, image.dataUrl])) };
}
function savePetImage(data) {
  const state = PET_STATES.includes(data?.state) ? data.state : null;
  if (!state) return { error: 'state' };
  if (data.remove === true) petImageStore.remove(state);
  else {
    const result = petImageStore.save(state, data.dataUrl);
    if (result.error) return { error: result.error };
  }
  return settingsStore.update({ inputPetImages: petImageStore.present() });
}

const UI_HTML = createSidebarHtml({ version: CURRENT_VERSION, releasesUrl: RELEASES_URL, versionRoute: VERSION_ROUTE,
  updateRoute: UPDATE_ROUTE, diagnosticSystem, desktopPet: petSupported });

const rememberCloudTelemetry = cloudTelemetryStore.set;
export { inspectConversation, inspectUsage, readInputPet, readLaunchPanel, saveLaunchWallpaper, savePetImage, UI_HTML, parseGenRow, parseUsageRow, readConversationSnapshot, readConversationTimeline, readConversationUsage, rememberCloudTelemetry };

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) installEpipeGuard();
let deckInjector = null;
let desktopPet = null;
let petPanelContext = null;
let petMetadataLookup = null;
let petLastProjectId = '';
let petRecentProjectChecked = false;
const petProjectByConv = new Map();

const sidecarOwnProjectId = (() => {
  try {
    const config = JSON.parse(readFileSync(join(homedir(), '.gemini', 'config', 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
    const id = config.sidecars?.['agy-capsule/agy_capsule']?.projectId;
    return isProjectId(id) ? id : '';
  } catch {
    return '';
  }
})();

const isRealProjectId = value => isProjectId(value) && value !== sidecarOwnProjectId;

async function fetchConversationService(method, payload) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS?.trim();
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim();
  if (!addr || !csrf) return null;
  const res = await loopbackFetch(`http://${addr}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(4000),
  });
  return res.ok ? await res.json() : null;
}

function extractProjectId(result) {
  return [
    result?.metadata?.projectId, result?.metadata?.project_id,
    result?.projectId, result?.project_id,
    result?.conversation?.metadata?.projectId, result?.conversation?.projectId,
    result?.project?.id,
  ].find(isRealProjectId) || '';
}

function lookupConversationProject(conversationId) {
  if (!isConversationId(conversationId) || petProjectByConv.has(conversationId)) return;
  if (!settingsStore.read().showDesktopPet) return;
  if (petMetadataLookup && (petMetadataLookup.busy ||
    (petMetadataLookup.id === conversationId && Date.now() - petMetadataLookup.startedAt < 15_000))) return;
  const lookup = petMetadataLookup = { id: conversationId, busy: true, startedAt: Date.now() };
  void (async () => {
    let project = '';
    try {
      const conv = await fetchConversationService('GetConversation', { conversationId });
      project = extractProjectId(conv);
    } catch {}
    if (!project) {
      try {
        const meta = await runAgentApi(['get-conversation-metadata', conversationId], { timeout: 5000 });
        project = extractProjectId(meta);
      } catch {}
    }
    if (project) {
      if (petProjectByConv.size > 100) petProjectByConv.clear();
      petProjectByConv.set(conversationId, project);
      petLastProjectId = project;
      if (petPanelContext?.conversationId === conversationId && !isRealProjectId(petPanelContext.projectId)) {
        petPanelContext.projectId = project;
      }
      desktopPet?.sync();
    }
  })().finally(() => { lookup.busy = false; });
}

function lookupRecentProject() {
  if (petRecentProjectChecked || petLastProjectId || !settingsStore.read().showDesktopPet) return;
  petRecentProjectChecked = true;
  void fetchConversationService('ListConversations', { pageSize: 10, includeArchived: false }).then(data => {
    const conversations = Array.isArray(data?.conversations) ? data.conversations : [];
    for (const conv of conversations) {
      const project = extractProjectId(conv);
      if (project) {
        petLastProjectId = project;
        desktopPet?.sync();
        break;
      }
    }
  }).catch(() => {});
}

function rememberPetPanelContext(conversationId, projectId) {
  const previous = petPanelContext;
  const visibleConversation = isConversationId(conversationId) ? conversationId : '';
  const directProject = isRealProjectId(projectId) ? projectId : '';
  if (directProject) {
    petLastProjectId = directProject;
    if (visibleConversation) petProjectByConv.set(visibleConversation, directProject);
  }
  petPanelContext = {
    conversationId: visibleConversation,
    projectId: directProject || (previous?.conversationId === visibleConversation ? previous.projectId : '') ||
      (visibleConversation ? (petProjectByConv.get(visibleConversation) || '') : ''),
    seenAt: Date.now(),
  };
  if (visibleConversation && !petPanelContext.projectId) {
    lookupConversationProject(visibleConversation);
  }
}

function getPetContext() {
  const panel = petPanelContext;
  const conversationId = panel && Date.now() - panel.seenAt < 5000
    ? panel.conversationId : lastDeckConvId ?? panel?.conversationId ?? '';
  if (isConversationId(conversationId) && !petProjectByConv.has(conversationId)) {
    lookupConversationProject(conversationId);
  }
  const panelProject = panel?.conversationId === conversationId && isRealProjectId(panel.projectId) ? panel.projectId : '';
  const convProject = isConversationId(conversationId) ? (petProjectByConv.get(conversationId) || '') : '';
  const envProject = isRealProjectId(process.env.ANTIGRAVITY_PROJECT_ID) ? process.env.ANTIGRAVITY_PROJECT_ID : '';
  const projectId = panelProject || convProject || petLastProjectId || envProject || '';
  if (!projectId) lookupRecentProject();
  return { conversationId, projectId };
}
export async function startPanel(loadSdk = () => import('sidecar_sdk'), env = process.env, notices = cdpNotice) {
  // The SDK skips authentication for GET, and for every method without a UI token.
  // Do not start its listener (including built-in host routes) in the latter case.
  if (!env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
    console.error('[agy-capsule] sidebar disabled: host did not supply a UI token');
    await notices.notifyPanelUnavailable();
    return;
  }
  const { SidecarApp } = await loadSdk();
  const app = new SidecarApp();
  app.page('/', () => UI_HTML);
  app.page('/ui.html', () => UI_HTML);
  // A panel left open during update reads this version even on HTTP 405, then reloads.
  app.api('/api/context', () => ({ status: 405, headers: { Allow: 'POST' }, contentType: 'application/json',
    body: JSON.stringify({ uiVersion: PANEL_VERSION }) }), 'GET');
  app.api('/api/context', async (data) => {
    const deckCdp = deckInjector?.status?.() ?? 'unknown';
    // Full View changes the sidecar's conversation; opening a child tab
    // beside its parent does not. Neither should depend on the last CDP footer.
    const conversationId = data?.conversationId ?? app.config?.conversationId ?? '';
    if (desktopPet) rememberPetPanelContext(conversationId, data?.projectId || app.config?.projectId);
    return {
      ...await readSelectedConversation(conversationId, false, false, deckInjector?.contextEstimate(conversationId)),
      deckCdp,
      deckCdpInfo: cdpNotice.info(deckCdp),
      availableModels: deckInjector?.models?.(conversationId) ?? [],
    };
  }, 'POST');
  app.api('/api/usage', (data) => inspectUsage(settingsStore.read(), data?.conversationId ?? app.config?.conversationId ?? ''), 'POST');
  app.api('/api/settings', (data) => {
    const prefs = settingsStore.update(data);
    desktopPet?.sync();
    return prefs;
  }, 'POST');
  app.api('/api/launch-wallpaper', (data) => saveLaunchWallpaper(data), 'POST');
  app.api('/api/pet-image', (data) => savePetImage(data), 'POST');
  app.api(VERSION_ROUTE, data => checkVersion(data?.mode), 'POST');
  app.api(UPDATE_ROUTE, data => updatePlugin(data?.version), 'POST');
  app.api('/api/fix-cdp-shortcut', () => cdpNotice.fixShortcuts(), 'POST');
  const ready = app.run();
  installAsyncHostRoutes(app);
  await ready;
  return app;
}
if (isMain && (process.env.ANTIGRAVITY_LS_ADDRESS || process.env.ANTIGRAVITY_SIDECAR_WEB_PORT)) {
  const injector = deckInjector = startDeckInjector(inspectConversation, {
    productRoots: conversationDirs.map(dir => dirname(dir)),
    needsCloudTelemetry: convId => !resolveConversationDb(convId, false),
    onCloudTelemetry: rememberCloudTelemetry,
    onStatus: state => cdpNotice.observe(state),
    onEffortSettingsPatch: patch => settingsStore.update(patch),
    onBubbleColorPatch: patches => bubbleColorStore.applyPatches(patches),
    readBubbleColors: convId => bubbleColorStore.readConversation(convId),
    readDefaultBubbleColor: () => { const s = settingsStore.read(); return s.customBubbleColorEnabled ? (s.themeColor || 'blue') : 'none'; },
    readTimeline,
    sideChatEnabled: () => settingsStore.read().showSideChatCapsules === true,
    readLaunchPanel,
    readInputPet,
  });
  let petTimer;
  if (petSupported && process.env.ANTIGRAVITY_SIDECAR_WEB_PORT && process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
    desktopPet = createDesktopPet({
      getPrefs: () => settingsStore.read(),
      getContext: getPetContext,
      getTurn: id => {
        const path = resolveConversationDb(id, false);
        return path ? conversationCache.read(path, true) : cloudTelemetryStore.read(id, true);
      },
      newConversation: async (message, projectId) => {
        try {
          const created = await fetchConversationService('CreateConversation', {
            ...(projectId ? { projectId } : {}),
            prompt: [{ text: message }],
          });
          if (created) return created;
        } catch {}
        return runAgentApi(['new-conversation', '--', message], { projectId, timeout: 15_000 });
      },
      openConversation: injector.openConversation,
      disable: () => settingsStore.update({ showDesktopPet: false }),
    });
    petTimer = setInterval(() => desktopPet.sync(), 1000);
    petTimer.unref();
    desktopPet.sync();
  }
  let stopping = false;
  const shutdown = async (reason) => {
    if (stopping) return;
    stopping = true;
    stopLsWatchdog();
    stopWatching();
    clearInterval(petTimer);
    desktopPet?.stop();
    console.log('[agy-capsule] restarting/stopping:', reason);
    try { await injector.stop(); }
    finally { process.exit(0); }
  };
  const stopWatching = startSelfReloadWatcher(dirname(fileURLToPath(import.meta.url)), () => void shutdown('plugin files changed'));
  const stopLsWatchdog = startLsWatchdog(process.env.ANTIGRAVITY_LS_ADDRESS, shutdown);
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void shutdown(signal));
  if (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) await startPanel();
}
