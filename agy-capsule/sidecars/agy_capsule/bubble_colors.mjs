import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const BUBBLE_COLOR_PRESETS = Object.freeze([
  { id: 'blue', hex: '#3b82f6', label: '主线 / 提问' },
  { id: 'green', hex: '#22c55e', label: '已解决 / 确认' },
  { id: 'amber', hex: '#f59e0b', label: '待确认 / 待办' },
  { id: 'rose', hex: '#ef4444', label: '重点 / 排查' },
  { id: 'violet', hex: '#a855f7', label: '分支 / 思路' },
  { id: 'teal', hex: '#14b8a6', label: '参考 / 补充' },
]);

const VALID_COLOR_IDS = new Set(BUBBLE_COLOR_PRESETS.map(p => p.id));

export const BUBBLE_COLOR_CSS = `
[data-agy-turn-color] [data-testid="user-message-bubble"] {
  background-color: color-mix(in srgb, var(--agy-turn-accent) 13%, transparent) !important;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--agy-turn-accent) 34%, transparent);
  transition: background-color 0.18s ease, box-shadow 0.18s ease;
}
[data-agy-turn-color] > [data-testid="agent-response"]:not([data-agy-no-rail]) {
  border-left: 2.5px solid color-mix(in srgb, var(--agy-turn-accent) 55%, transparent);
  padding-left: 10px;
  border-radius: 2px;
  transition: border-color 0.18s ease;
}
.agy-turn-color-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  cursor: pointer;
}
.agy-turn-color-dot {
  display: block;
  width: 12px;
  height: 12px;
  transition: transform 0.12s ease;
}
.agy-turn-color-dot circle {
  fill: transparent;
  stroke: currentColor;
  stroke-width: 1.4;
  transition: fill 0.15s ease, stroke 0.15s ease;
}
.agy-turn-color-btn[data-colored="true"] .agy-turn-color-dot circle {
  fill: var(--agy-btn-accent);
  stroke: color-mix(in srgb, var(--agy-btn-accent) 72%, #000);
}
.agy-turn-pill-tip {
  position: fixed;
  z-index: 2147483647;
  pointer-events: none;
  padding: 5px 11px;
  border-radius: 999px;
  background: var(--agy-panel-bg, var(--card, #ffffff));
  color: var(--agy-panel-fg, var(--secondary-foreground, var(--foreground, #374151)));
  border: 1px solid color-mix(in srgb, currentColor 10%, transparent);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12);
  backdrop-filter: var(--agy-panel-blur, none);
  -webkit-backdrop-filter: var(--agy-panel-blur, none);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
  white-space: nowrap;
}
.agy-turn-color-pop {
  position: fixed;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 10px;
  background: var(--agy-panel-bg, var(--popover, var(--card, var(--vscode-editorWidget-background, rgba(28, 28, 32, 0.94)))));
  color: var(--agy-panel-fg, var(--popover-foreground, var(--foreground, var(--vscode-editorWidget-foreground, #e5e7eb))));
  border: 1px solid var(--border, color-mix(in srgb, currentColor 14%, transparent));
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.14);
  backdrop-filter: var(--agy-panel-blur, blur(10px));
  -webkit-backdrop-filter: var(--agy-panel-blur, blur(10px));
}
.agy-turn-swatch {
  width: 16px;
  height: 16px;
  border-radius: 999px;
  border: 1.5px solid color-mix(in srgb, currentColor 18%, transparent);
  padding: 0;
  cursor: pointer;
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}
.agy-turn-swatch:hover {
  transform: scale(1.18);
}
.agy-turn-swatch[data-active="true"] {
  box-shadow: 0 0 0 2px currentColor;
}
.agy-turn-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-left: 2px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  color: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.78;
}
.agy-turn-clear:hover {
  opacity: 1;
}
`;

export function createBubbleColorStore(filePath = join(homedir(), '.gemini', 'config', 'agy-capsule', 'bubble-colors.json')) {
  let cached = {};
  let lastStat = '';

  function normalizeMap(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [convId, turns] of Object.entries(raw)) {
      if (typeof convId !== 'string' || !convId || !turns || typeof turns !== 'object' || Array.isArray(turns)) continue;
      const cleanTurns = {};
      for (const [turnKey, colorId] of Object.entries(turns)) {
        if (typeof turnKey === 'string' && turnKey && turnKey.length <= 80 && VALID_COLOR_IDS.has(colorId)) {
          cleanTurns[turnKey] = colorId;
        }
      }
      if (Object.keys(cleanTurns).length > 0) out[convId] = cleanTurns;
    }
    return out;
  }

  function readAll() {
    try {
      const stat = statSync(filePath, { bigint: true });
      const key = `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
      if (key !== lastStat) {
        cached = normalizeMap(JSON.parse(readFileSync(filePath, 'utf8')));
        lastStat = key;
      }
    } catch (error) {
      if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
        cached = {};
        lastStat = '';
      }
    }
    return cached;
  }

  function readConversation(convId) {
    if (typeof convId !== 'string' || !convId) return {};
    const all = readAll();
    return { ...(all[convId] || {}) };
  }

  function applyPatches(patches) {
    if (!Array.isArray(patches) || patches.length === 0) return readAll();
    const current = { ...readAll() };
    let changed = false;
    for (const patch of patches) {
      const convId = typeof patch?.convId === 'string' ? patch.convId.trim() : '';
      const turnKey = typeof patch?.turnKey === 'string' ? patch.turnKey.trim() : '';
      const colorId = typeof patch?.colorId === 'string' ? patch.colorId.trim() : '';
      if (!convId || !turnKey || turnKey.length > 80) continue;
      const prevTurns = current[convId] ? { ...current[convId] } : {};
      if (!colorId) {
        if (turnKey in prevTurns) {
          delete prevTurns[turnKey];
          if (Object.keys(prevTurns).length === 0) delete current[convId];
          else current[convId] = prevTurns;
          changed = true;
        }
      } else if (VALID_COLOR_IDS.has(colorId)) {
        if (prevTurns[turnKey] !== colorId) {
          prevTurns[turnKey] = colorId;
          current[convId] = prevTurns;
          changed = true;
        }
      }
    }
    if (!changed) return current;
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(current, null, 2) + '\n', 'utf8');
    renameSync(tmp, filePath);
    lastStat = '';
    return readAll();
  }

  return { readAll, readConversation, applyPatches };
}

// Self-contained browser runtime helper (serialized into the CDP bundle).
export function createBubbleColorRuntime(presets, cssText) {
  const presetMap = new Map(presets.map(p => [p.id, p]));
  const store = new Map(); // convId -> Map(turnKey -> colorId)
  const pending = [];
  let defaultColor = 'none';
  let rev = 0;
  let activePop = null; // { popEl, btnEl, convId, turnKey }
  let activeTip = null; // { tipEl, anchorEl }
  let styleEl = null;
  let observer = null;
  let railResizeObserver = null;
  const observedResponses = new Set();
  let rafId = 0;

  const getVisibleTableLeft = (table, boundary) => {
    const tr = table.getBoundingClientRect?.();
    if (!tr || tr.width <= 0 || tr.height <= 0) return Infinity;
    let visibleLeft = tr.left;
    for (let el = table.parentElement; el && el !== boundary; el = el.parentElement) {
      const ox = typeof getComputedStyle === 'function' ? getComputedStyle(el)?.overflowX : '';
      if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') {
        const er = el.getBoundingClientRect?.();
        if (er && er.width > 0) visibleLeft = Math.max(visibleLeft, er.left);
      }
    }
    return visibleLeft;
  };

  const hasBreakoutTable = (responseEl) => {
    const tables = responseEl.querySelectorAll?.('table');
    if (!tables || tables.length === 0) return false;
    const rr = responseEl.getBoundingClientRect?.();
    if (!rr || rr.width <= 0) return false;
    const threshold = rr.left - 1;
    for (const table of tables) {
      if (getVisibleTableLeft(table, responseEl) < threshold) return true;
    }
    return false;
  };

  const getDirectAgentResponses = (turnWrap) => {
    const out = [];
    for (const child of turnWrap.children || []) {
      if (child?.getAttribute?.('data-testid') === 'agent-response') out.push(child);
    }
    return out;
  };

  const syncObservedResponses = (nextObserved) => {
    if (typeof ResizeObserver !== 'function') {
      observedResponses.clear();
      for (const el of nextObserved) observedResponses.add(el);
      return;
    }
    if (nextObserved.size > 0 && !railResizeObserver) {
      railResizeObserver = new ResizeObserver(() => scheduleSync());
    }
    for (const el of observedResponses) {
      if (!nextObserved.has(el)) {
        railResizeObserver?.unobserve(el);
        observedResponses.delete(el);
      }
    }
    for (const el of nextObserved) {
      if (!observedResponses.has(el)) {
        railResizeObserver?.observe(el);
        observedResponses.add(el);
      }
    }
    if (observedResponses.size === 0 && railResizeObserver) {
      railResizeObserver.disconnect();
      railResizeObserver = null;
    }
  };

  const ensureStyle = () => {
    if (styleEl && styleEl.isConnected) return;
    styleEl = document.getElementById('agy-bubble-color-style') || document.createElement('style');
    styleEl.id = 'agy-bubble-color-style';
    styleEl.textContent = cssText;
    (document.head || document.documentElement).appendChild(styleEl);
  };

  const getConvMap = (convId) => {
    let m = store.get(convId);
    if (!m) { m = new Map(); store.set(convId, m); }
    return m;
  };

  const readTurnKey = (turnWrap, fallbackIdx) => {
    try {
      const fk = Object.keys(turnWrap).find(k => k.startsWith('__reactFiber$'));
      for (let f = fk ? turnWrap[fk] : null, d = 0; f && d < 6; f = f.return, d++) {
        if (f.key !== null && f.key !== undefined && String(f.key) !== '') {
          return String(f.key);
        }
      }
    } catch {}
    return `idx:${fallbackIdx}`;
  };

  const hideTip = () => {
    if (!activeTip) return;
    activeTip.tipEl?.remove();
    activeTip = null;
  };

  const showTip = (anchorEl, text) => {
    hideTip();
    if (!text || activePop?.btnEl === anchorEl) return;
    const tipEl = document.createElement('div');
    tipEl.className = 'agy-turn-pill-tip';
    tipEl.textContent = text;
    document.body.appendChild(tipEl);
    const rect = anchorEl.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();
    const top = rect.top - tipRect.height - 8 >= 8 ? rect.top - tipRect.height - 8 : rect.bottom + 8;
    const left = Math.min(Math.max(8, rect.right - tipRect.width), Math.max(8, innerWidth - tipRect.width - 8));
    tipEl.style.top = `${Math.round(top)}px`;
    tipEl.style.left = `${Math.round(left)}px`;
    activeTip = { tipEl, anchorEl };
  };

  const closePopover = () => {
    hideTip();
    if (!activePop) return;
    activePop.btnEl?.removeAttribute('data-open');
    activePop.popEl?.remove();
    activePop = null;
  };

  const setTurnColor = (convId, turnKey, colorId) => {
    const convMap = getConvMap(convId);
    if (!colorId) convMap.delete(turnKey);
    else convMap.set(turnKey, colorId);
    rev++;
    pending.push({ rev, convId, turnKey, colorId: colorId || '' });
    sync();
  };

  const openPopover = (btnEl, convId, turnKey) => {
    if (activePop?.btnEl === btnEl) { closePopover(); return; }
    closePopover();
    const current = getConvMap(convId).get(turnKey) || '';
    const popEl = document.createElement('div');
    popEl.className = 'agy-turn-color-pop';
    popEl.setAttribute('data-agy-bubble-popover', 'true');
    for (const preset of presets) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'agy-turn-swatch';
      sw.title = preset.label;
      sw.style.backgroundColor = preset.hex;
      if (current === preset.id) sw.setAttribute('data-active', 'true');
      sw.addEventListener('click', (e) => {
        e.stopPropagation();
        setTurnColor(convId, turnKey, current === preset.id ? '' : preset.id);
        closePopover();
      });
      popEl.appendChild(sw);
    }
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'agy-turn-clear';
    clearBtn.title = '清除颜色';
    clearBtn.textContent = '×';
    clearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setTurnColor(convId, turnKey, '');
      closePopover();
    });
    popEl.appendChild(clearBtn);
    document.body.appendChild(popEl);
    const rect = btnEl.getBoundingClientRect();
    const popRect = popEl.getBoundingClientRect();
    const top = rect.top - popRect.height - 6 >= 8 ? rect.top - popRect.height - 6 : rect.bottom + 6;
    const left = Math.min(Math.max(8, rect.right - popRect.width), Math.max(8, innerWidth - popRect.width - 8));
    popEl.style.top = `${Math.round(top)}px`;
    popEl.style.left = `${Math.round(left)}px`;
    btnEl.setAttribute('data-open', 'true');
    activePop = { popEl, btnEl, convId, turnKey };
  };

  const onDocClick = (e) => {
    if (!activePop) return;
    if (activePop.popEl.contains(e.target) || activePop.btnEl.contains(e.target)) return;
    closePopover();
  };
  const onDocKey = (e) => {
    if (e.key === 'Escape') closePopover();
  };
  const onResize = () => {
    if (observedResponses.size > 0 || document.querySelector?.('[data-agy-turn-color] > [data-testid="agent-response"] table')) {
      scheduleSync();
    }
  };
  document.addEventListener?.('click', onDocClick, true);
  document.addEventListener?.('keydown', onDocKey, true);
  globalThis.addEventListener?.('resize', onResize, { passive: true });

  const sync = () => {
    if (typeof document.querySelectorAll !== 'function') return;
    ensureStyle();
    const nextObserved = new Set();
    const views = document.querySelectorAll('[data-testid="conversation-view"][data-cascade-id]');
    for (const view of views) {
      const convId = view.getAttribute('data-cascade-id') || '';
      if (!/^[0-9a-f-]{36}$/i.test(convId)) continue;
      const convMap = getConvMap(convId);
      const userMsgs = view.querySelectorAll('[data-testid="user-message"]');
      let idx = 0;
      for (const userMsg of userMsgs) {
        const turnWrap = userMsg.parentElement;
        if (!turnWrap) { idx++; continue; }
        const turnKey = readTurnKey(turnWrap, idx++);
        const overrideId = convMap.get(turnKey) || '';
        const overridePreset = overrideId ? presetMap.get(overrideId) : null;
        const effectiveId = overrideId || (defaultColor !== 'none' ? defaultColor : '');
        const preset = effectiveId ? presetMap.get(effectiveId) : null;
        if (overridePreset) {
          if (turnWrap.getAttribute('data-agy-turn-mark') !== overridePreset.hex) {
            turnWrap.setAttribute('data-agy-turn-mark', overridePreset.hex);
          }
        } else if (turnWrap.hasAttribute('data-agy-turn-mark')) {
          turnWrap.removeAttribute('data-agy-turn-mark');
        }
        if (preset) {
          if (turnWrap.getAttribute('data-agy-turn-color') !== preset.id) {
            turnWrap.setAttribute('data-agy-turn-color', preset.id);
          }
          if (turnWrap.style.getPropertyValue('--agy-turn-accent') !== preset.hex) {
            turnWrap.style.setProperty('--agy-turn-accent', preset.hex);
          }
        } else {
          if (turnWrap.hasAttribute('data-agy-turn-color')) turnWrap.removeAttribute('data-agy-turn-color');
          if (turnWrap.style.getPropertyValue('--agy-turn-accent')) turnWrap.style.removeProperty('--agy-turn-accent');
        }
        for (const responseEl of getDirectAgentResponses(turnWrap)) {
          if (preset) {
            const tables = responseEl.querySelectorAll?.('table');
            if (tables && tables.length > 0) nextObserved.add(responseEl);
            if (hasBreakoutTable(responseEl)) {
              if (responseEl.getAttribute('data-agy-no-rail') !== 'true') {
                responseEl.setAttribute('data-agy-no-rail', 'true');
              }
            } else if (responseEl.hasAttribute?.('data-agy-no-rail')) {
              responseEl.removeAttribute('data-agy-no-rail');
            }
          } else if (responseEl.hasAttribute?.('data-agy-no-rail')) {
            responseEl.removeAttribute('data-agy-no-rail');
          }
        }
        const actions = userMsg.querySelector('[data-testid="user-message-actions"]');
        const actionGroup = actions?.querySelector('div') || actions;
        if (actionGroup) {
          let btn = actionGroup.querySelector('.agy-turn-color-btn');
          if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'agy-turn-color-btn text-muted-foreground hover:text-secondary-foreground transition-opacity pointer-events-auto p-1 cursor-pointer';
            btn.setAttribute('aria-label', '标记颜色');
            const svgNs = 'http://www.w3.org/2000/svg';
            const dot = document.createElementNS(svgNs, 'svg');
            dot.setAttribute('viewBox', '0 0 12 12');
            dot.setAttribute('width', '12');
            dot.setAttribute('height', '12');
            dot.setAttribute('class', 'agy-turn-color-dot');
            dot.setAttribute('aria-hidden', 'true');
            const circle = document.createElementNS(svgNs, 'circle');
            circle.setAttribute('cx', '6');
            circle.setAttribute('cy', '6');
            circle.setAttribute('r', '4.2');
            dot.appendChild(circle);
            btn.appendChild(dot);
            btn.addEventListener('mouseenter', () => showTip(btn, '标记颜色'));
            btn.addEventListener('mouseleave', hideTip);
            btn.addEventListener('focus', () => showTip(btn, '标记颜色'));
            btn.addEventListener('blur', hideTip);
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              hideTip();
              openPopover(btn, btn._agyConvId, btn._agyTurnKey);
            });
            actionGroup.appendChild(btn);
          }
          btn._agyConvId = convId;
          btn._agyTurnKey = turnKey;
          const btnPreset = overrideId ? presetMap.get(overrideId) : null;
          if (btnPreset) {
            btn.setAttribute('data-colored', 'true');
            btn.style.setProperty('--agy-btn-accent', btnPreset.hex);
          } else {
            btn.removeAttribute('data-colored');
            btn.style.removeProperty('--agy-btn-accent');
          }
        }
      }
    }
    syncObservedResponses(nextObserved);
  };

  let syncTimer = 0;
  let lastSyncAt = 0;
  const SYNC_THROTTLE_MS = 150;

  const runScheduledSync = () => {
    rafId = 0;
    lastSyncAt = Date.now();
    sync();
  };

  const scheduleSync = () => {
    if (rafId || syncTimer) return;
    const elapsed = Date.now() - lastSyncAt;
    const trigger = () => {
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(runScheduledSync);
      } else {
        runScheduledSync();
      }
    };
    if (elapsed >= SYNC_THROTTLE_MS || typeof setTimeout !== 'function') {
      trigger();
    } else {
      syncTimer = setTimeout(() => {
        syncTimer = 0;
        trigger();
      }, SYNC_THROTTLE_MS - elapsed);
    }
  };

  const RELEVANT_SELECTOR = '[data-testid="conversation-view"], [data-testid="user-message"], [data-testid="user-message-actions"]';
  const SELF_SELECTOR = '.agy-turn-color-btn, .agy-turn-color-pop, .agy-turn-pill-tip';
  const isRelevantNode = (node) => {
    if (!node || node.nodeType !== 1) return false;
    if (node.matches?.(SELF_SELECTOR)) return false;
    if (node.matches?.(RELEVANT_SELECTOR)) return true;
    return Boolean(node.querySelector?.(RELEVANT_SELECTOR));
  };
  const hasRelevantMutation = (mutations) => {
    for (const m of mutations) {
      if (m.type !== 'childList') continue;
      if (m.target?.closest?.(SELF_SELECTOR)) continue;
      if (m.target?.closest?.('[data-testid="user-message"]')) {
        for (const n of m.addedNodes) {
          if (n?.nodeType === 1 && !n.matches?.(SELF_SELECTOR)) return true;
        }
        for (const n of m.removedNodes) {
          if (n?.nodeType === 1 && !n.matches?.(SELF_SELECTOR)) return true;
        }
        continue;
      }
      if (m.target?.closest?.('[data-agy-turn-color]')) {
        if (m.target.closest?.('table')) return true;
        for (const n of m.addedNodes) {
          if (n?.nodeType === 1 && (n.tagName === 'TABLE' || n.querySelector?.('table'))) return true;
        }
        for (const n of m.removedNodes) {
          if (n?.nodeType === 1 && (n.tagName === 'TABLE' || n.querySelector?.('table'))) return true;
        }
      }
      for (const n of m.addedNodes) {
        if (isRelevantNode(n)) return true;
      }
      for (const n of m.removedNodes) {
        if (isRelevantNode(n)) return true;
      }
    }
    return false;
  };

  if (document.body) {
    observer = new MutationObserver((mutations) => {
      if (hasRelevantMutation(mutations)) scheduleSync();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  return {
    sync,
    applyServerColors(convId, colorObj, nextDefaultColor = 'none') {
      defaultColor = presetMap.has(nextDefaultColor) ? nextDefaultColor : 'none';
      if (convId && colorObj && typeof colorObj === 'object') {
        const convMap = getConvMap(convId);
        const pendingKeys = new Set(pending.filter(p => p.convId === convId).map(p => p.turnKey));
        for (const k of [...convMap.keys()]) {
          if (!pendingKeys.has(k) && !(k in colorObj)) convMap.delete(k);
        }
        for (const [k, v] of Object.entries(colorObj)) {
          if (!pendingKeys.has(k) && presetMap.has(v)) convMap.set(k, v);
        }
      }
      sync();
    },
    readPendingPatches() {
      if (pending.length === 0) return null;
      return { rev, patches: pending.map(({ convId, turnKey, colorId }) => ({ convId, turnKey, colorId })) };
    },
    ackPendingPatches(ackedRev) {
      while (pending.length > 0 && pending[0].rev <= ackedRev) pending.shift();
    },
    dispose() {
      hideTip();
      closePopover();
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (syncTimer) { clearTimeout(syncTimer); syncTimer = 0; }
      observer?.disconnect();
      observer = null;
      railResizeObserver?.disconnect();
      railResizeObserver = null;
      observedResponses.clear();
      document.removeEventListener?.('click', onDocClick, true);
      document.removeEventListener?.('keydown', onDocKey, true);
      globalThis.removeEventListener?.('resize', onResize);
      for (const btn of document.querySelectorAll?.('.agy-turn-color-btn') || []) btn.remove();
      for (const el of document.querySelectorAll?.('[data-agy-turn-color], [data-agy-turn-mark]') || []) {
        el.removeAttribute('data-agy-turn-color');
        el.removeAttribute('data-agy-turn-mark');
        el.style.removeProperty('--agy-turn-accent');
      }
      for (const el of document.querySelectorAll?.('[data-agy-no-rail]') || []) {
        el.removeAttribute('data-agy-no-rail');
      }
      styleEl?.remove();
      styleEl = null;
    },
  };
}
