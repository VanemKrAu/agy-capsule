export const TIMELINE_CSS = `
.agy-tl-rail {
  position: fixed;
  z-index: 45;
  width: 28px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  padding: 8px 6px 8px 8px;
  box-sizing: border-box;
  pointer-events: auto;
  opacity: 0.18;
  transition: opacity 0.18s ease;
  overflow: hidden !important;
  scrollbar-width: none !important;
  color: var(--foreground, var(--vscode-editor-foreground, #9ca3af));
}
.agy-tl-rail::-webkit-scrollbar {
  display: none !important;
  width: 0 !important;
  height: 0 !important;
}
.agy-tl-rail:hover,
.agy-tl-rail:focus-within {
  opacity: 1;
}
.agy-tl-list {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 5px;
  margin-top: auto;
  margin-bottom: auto;
  width: 100%;
}
.agy-tl-item {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  width: 22px;
  height: 10px;
  padding: 0;
  margin: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  flex: none;
  outline: none;
}
.agy-tl-bar {
  display: block;
  width: 10px;
  height: 2px;
  border-radius: 999px;
  background: var(--agy-tl-bar-color, currentColor);
  opacity: 0.52;
  transform-origin: right center;
  transform: scaleX(1);
  transition: transform 0.15s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.15s ease, background-color 0.15s ease;
  will-change: transform;
}
.agy-tl-item[data-colored="true"] .agy-tl-bar {
  opacity: 0.82;
}
.agy-tl-item[data-active="true"] .agy-tl-bar {
  opacity: 0.95;
  transform: scaleX(1.45);
  background: var(--agy-tl-active-color, #3b82f6);
}
.agy-tl-item[data-near="1"] .agy-tl-bar {
  opacity: 0.85;
  transform: scaleX(1.45);
}
.agy-tl-item:hover .agy-tl-bar,
.agy-tl-item:focus-visible .agy-tl-bar {
  opacity: 1;
  transform: scaleX(2.15);
  background: var(--agy-tl-active-color, #3b82f6);
}
.agy-tl-tip {
  position: fixed;
  z-index: 2147483647;
  pointer-events: none;
  max-width: 260px;
  padding: 7px 10px;
  border-radius: 9px;
  background: var(--agy-panel-bg, var(--card, var(--vscode-editorWidget-background, rgba(24, 24, 28, 0.95))));
  color: var(--agy-panel-fg, var(--foreground, var(--vscode-editorWidget-foreground, #e5e7eb)));
  border: 1px solid color-mix(in srgb, currentColor 13%, transparent);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  backdrop-filter: var(--agy-panel-blur, blur(10px));
  -webkit-backdrop-filter: var(--agy-panel-blur, blur(10px));
  font-size: 12px;
  line-height: 1.35;
  opacity: 0;
  transform: translateX(4px);
  transition: opacity 0.12s ease, transform 0.12s ease;
}
.agy-tl-tip[data-open="true"] {
  opacity: 1;
  transform: translateX(0);
}
.agy-tl-tip-summary {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}
.agy-tl-tip-time {
  margin-top: 2px;
  font-size: 11px;
  opacity: 0.66;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
@keyframes agy-tl-flash-ring {
  0% { box-shadow: 0 0 0 2px var(--agy-tl-flash-color, #3b82f6); }
  100% { box-shadow: 0 0 0 0 transparent; }
}
[data-agy-tl-flash="true"] [data-testid="user-message-bubble"] {
  animation: agy-tl-flash-ring 0.85s ease-out;
}
`;

// Self-contained so it can be serialized into the Antigravity renderer via .toString().
export function createTimelineRuntime(cssText) {
  const serverTurns = new Map(); // convId -> [{ idx, createdAtMs }]
  const panes = new Map(); // viewEl -> { convId, railEl, listEl, sig, items, io, activeIdx, visibleSet }
  let enabled = false;
  let themeAccent = '#3b82f6';
  let styleEl = null;
  let tipEl = null;
  let tipSummaryEl = null;
  let tipTimeEl = null;
  let hoveredItem = null;
  let hoveredPane = null;
  let observer = null;
  let resizeObserver = null;
  let rafId = 0;
  let posRafId = 0;

  const pad2 = n => (n < 10 ? '0' + n : String(n));

  const formatTimestamp = (ms, idx) => {
    const num = `#${idx + 1}`;
    if (!Number.isFinite(ms) || ms <= 0) return num;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return num;
    const now = new Date();
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const sameYear = d.getFullYear() === now.getFullYear();
    const sameDay = sameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return `${num} · ${hm}:${pad2(d.getSeconds())}`;
    if (sameYear) return `${num} · ${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
    return `${num} · ${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
  };

  const firstLineSummary = (userMsg, idx) => {
    const bubble = userMsg.querySelector('[data-testid="user-message-bubble"]') || userMsg;
    const raw = (bubble.innerText ?? bubble.textContent ?? '').replace(/\r/g, '\n');
    for (const part of raw.split('\n')) {
      const line = part.replace(/\s+/g, ' ').trim();
      if (line) return line.length > 64 ? line.slice(0, 63) + '…' : line;
    }
    return `#${idx + 1}`;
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

  const readFiberTimestamp = (turnWrap) => {
    try {
      const fk = Object.keys(turnWrap).find(k => k.startsWith('__reactFiber$'));
      for (let f = fk ? turnWrap[fk] : null, d = 0; f && d < 8; f = f.return, d++) {
        const p = f.memoizedProps;
        const ts = p?.step?.metadata?.createdAt || p?.turn?.createdAt || p?.message?.createdAt;
        if (ts && typeof ts === 'object') {
          const sec = Number(ts.seconds || 0);
          const nano = Number(ts.nanos || 0);
          if (Number.isFinite(sec) && sec > 0) return Math.round(sec * 1000 + (Number.isFinite(nano) ? nano / 1e6 : 0));
        }
        if (typeof ts === 'number' && ts > 1e12) return ts;
      }
    } catch {}
    return 0;
  };

  const ensureStyle = () => {
    if (styleEl && styleEl.isConnected) return;
    styleEl = document.getElementById('agy-timeline-style') || document.createElement('style');
    styleEl.id = 'agy-timeline-style';
    styleEl.textContent = cssText;
    (document.head || document.documentElement).appendChild(styleEl);
  };

  const ensureTip = () => {
    if (tipEl && tipEl.isConnected) return tipEl;
    tipEl = document.createElement('div');
    tipEl.className = 'agy-tl-tip';
    tipEl.setAttribute('translate', 'no');
    tipSummaryEl = document.createElement('div');
    tipSummaryEl.className = 'agy-tl-tip-summary';
    tipTimeEl = document.createElement('div');
    tipTimeEl.className = 'agy-tl-tip-time';
    tipEl.appendChild(tipSummaryEl);
    tipEl.appendChild(tipTimeEl);
    document.body.appendChild(tipEl);
    return tipEl;
  };

  const clearNeighbors = (pane) => {
    if (!pane) return;
    for (const item of pane.items) {
      if (item.btn.hasAttribute('data-near')) item.btn.removeAttribute('data-near');
    }
  };

  const hideTip = () => {
    clearNeighbors(hoveredPane);
    hoveredItem = null;
    hoveredPane = null;
    if (tipEl) tipEl.removeAttribute('data-open');
  };

  const showTip = (pane, item) => {
    if (!pane || !item) return;
    if (hoveredPane && hoveredPane !== pane) clearNeighbors(hoveredPane);
    clearNeighbors(pane);
    hoveredPane = pane;
    hoveredItem = item;
    const prev = pane.items[item.index - 1];
    const next = pane.items[item.index + 1];
    if (prev) prev.btn.setAttribute('data-near', '1');
    if (next) next.btn.setAttribute('data-near', '1');

    const tip = ensureTip();
    tipSummaryEl.textContent = item.summary;
    tipTimeEl.textContent = formatTimestamp(item.createdAtMs, item.index);
    tip.setAttribute('data-open', 'true');

    const btnRect = item.btn.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const top = Math.min(
      Math.max(8, btnRect.top + btnRect.height / 2 - tipRect.height / 2),
      Math.max(8, innerHeight - tipRect.height - 8),
    );
    const left = Math.max(8, btnRect.left - tipRect.width - 10);
    tip.style.top = `${Math.round(top)}px`;
    tip.style.left = `${Math.round(left)}px`;
  };

  const keepActiveTickVisible = (pane) => {
    if (!pane || hoveredPane === pane) return;
    const rail = pane.railEl;
    if (!rail || rail.scrollHeight <= rail.clientHeight + 2) return;
    const activeBtn = pane.items[pane.activeIdx]?.btn;
    if (!activeBtn) return;
    const pad = 24;
    const top = activeBtn.offsetTop;
    const bottom = top + activeBtn.offsetHeight;
    if (top < rail.scrollTop + pad) {
      rail.scrollTop = Math.max(0, top - pad);
    } else if (bottom > rail.scrollTop + rail.clientHeight - pad) {
      rail.scrollTop = Math.min(rail.scrollHeight - rail.clientHeight, bottom - rail.clientHeight + pad);
    }
  };

  const updateActiveVisual = (pane) => {
    let best = -1;
    for (const idx of pane.visibleSet) {
      if (best < 0 || idx < best) best = idx;
    }
    const prevActive = pane.activeIdx;
    if (best >= 0) pane.activeIdx = best;
    for (let i = 0; i < pane.items.length; i++) {
      const active = i === pane.activeIdx;
      const btn = pane.items[i].btn;
      if (active) {
        if (btn.getAttribute('data-active') !== 'true') btn.setAttribute('data-active', 'true');
      } else if (btn.hasAttribute('data-active')) {
        btn.removeAttribute('data-active');
      }
    }
    if (pane.activeIdx !== prevActive || pane.needsScrollSync) {
      pane.needsScrollSync = false;
      keepActiveTickVisible(pane);
    }
  };

  const positionRail = (view, pane) => {
    const visible = typeof view.checkVisibility === 'function'
      ? view.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      : true;
    if (!visible) {
      pane.railEl.style.display = 'none';
      return;
    }
    const r = view.getBoundingClientRect();
    if (r.width < 120 || r.height < 160 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) {
      pane.railEl.style.display = 'none';
      return;
    }
    const availTop = Math.max(8, Math.round(r.top + 52));
    const composerTop = view.querySelector('[data-testid="agent-input-box"]')?.getBoundingClientRect?.().top;
    const availBottom = Math.min(
      innerHeight - 8,
      Math.round(Number.isFinite(composerTop) && composerTop > availTop + 72 ? composerTop - 12 : r.bottom - 110),
    );
    const availHeight = Math.max(64, availBottom - availTop);
    const height = Math.max(64, Math.round(availHeight * 0.618));
    const top = Math.round(availTop + (availHeight - height) / 2);
    pane.railEl.style.display = 'flex';
    pane.railEl.style.top = `${top}px`;
    pane.railEl.style.height = `${height}px`;
    pane.railEl.style.left = `${Math.round(r.right - 42)}px`;
  };

  const positionAllRails = () => {
    posRafId = 0;
    for (const [view, pane] of panes) {
      if (!view.isConnected) continue;
      positionRail(view, pane);
    }
  };

  const schedulePosition = () => {
    if (posRafId || typeof requestAnimationFrame !== 'function') return;
    posRafId = requestAnimationFrame(positionAllRails);
  };

  const destroyPane = (view, pane) => {
    if (hoveredPane === pane) hideTip();
    try { pane.io?.disconnect(); } catch {}
    try { resizeObserver?.unobserve(view); } catch {}
    pane.railEl?.remove();
    panes.delete(view);
  };

  const destroyAll = () => {
    hideTip();
    for (const [view, pane] of [...panes.entries()]) destroyPane(view, pane);
    tipEl?.remove();
    tipEl = null;
    tipSummaryEl = null;
    tipTimeEl = null;
  };

  const jumpToTurn = (userMsg) => {
    if (!userMsg || !userMsg.isConnected) return;
    try {
      userMsg.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {
      try { userMsg.scrollIntoView(); } catch {}
    }
    const accent = userMsg.parentElement?.style?.getPropertyValue('--agy-turn-accent')?.trim() || themeAccent;
    userMsg.style.setProperty('--agy-tl-flash-color', accent);
    userMsg.removeAttribute('data-agy-tl-flash');
    void userMsg.offsetWidth;
    userMsg.setAttribute('data-agy-tl-flash', 'true');
    setTimeout(() => {
      if (userMsg.isConnected) userMsg.removeAttribute('data-agy-tl-flash');
    }, 900);
  };

  const findScrollContainer = (view, sampleMsg) => {
    for (let el = sampleMsg?.parentElement; el && el !== view && el !== document.body; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 4) return el;
    }
    return null;
  };

  let jumpToken = 0;
  const navigateToItem = (view, pane, targetIndex) => {
    const token = ++jumpToken;
    const target = pane.items[targetIndex];
    if (!target) return;
    if (target.userMsg && target.userMsg.isConnected) {
      jumpToTurn(target.userMsg);
      return;
    }
    // Target turn is in an earlier lazy-loaded page: trigger upward pagination until it mounts.
    let attempts = 0;
    let stagnant = 0;
    let lastCount = view.querySelectorAll('[data-testid="user-message"]').length;
    const stepLoad = () => {
      if (token !== jumpToken || !view.isConnected || !enabled) return;
      sync();
      const latestPane = panes.get(view);
      const current = latestPane?.items?.[targetIndex];
      if (current?.userMsg && current.userMsg.isConnected) {
        latestPane.activeIdx = targetIndex;
        updateActiveVisual(latestPane);
        jumpToTurn(current.userMsg);
        return;
      }
      const msgs = view.querySelectorAll('[data-testid="user-message"]');
      if (msgs.length > lastCount) {
        lastCount = msgs.length;
        stagnant = 0;
      } else {
        stagnant++;
      }
      if (attempts >= 18 || stagnant >= 4) return;
      attempts++;
      const scroller = findScrollContainer(view, msgs[0]);
      if (scroller) {
        scroller.scrollTop = 0;
      } else if (msgs[0]) {
        try { msgs[0].scrollIntoView({ behavior: 'instant', block: 'start' }); } catch {}
      }
      setTimeout(stepLoad, 220);
    };
    stepLoad();
  };

  const buildDescriptors = (userMsgs, turnList) => {
    const domNodes = [];
    for (let i = 0; i < userMsgs.length; i++) {
      const userMsg = userMsgs[i];
      const turnWrap = userMsg.parentElement || userMsg;
      const turnKey = readTurnKey(turnWrap, i);
      const accent = turnWrap.getAttribute?.('data-agy-turn-mark')?.trim() || '';
      domNodes.push({ userMsg, turnWrap, turnKey, accent });
    }

    if (Array.isArray(turnList) && turnList.length >= domNodes.length && turnList.length > 0) {
      const matched = new Array(turnList.length).fill(null);
      const usedDom = new Set();
      // 1. Exact step index match via React fiber key when available.
      const idxToSlot = new Map(turnList.map((t, slot) => [t.idx, slot]));
      for (let d = 0; d < domNodes.length; d++) {
        const key = domNodes[d].turnKey;
        if (/^\d+$/.test(key)) {
          const slot = idxToSlot.get(Number(key));
          if (slot !== undefined && !matched[slot]) {
            matched[slot] = domNodes[d];
            usedDom.add(d);
          }
        }
      }
      // 2. Align remaining DOM nodes from the tail (Antigravity lazily loads older turns upward).
      const remainingDom = domNodes.filter((_, d) => !usedDom.has(d));
      const freeSlots = [];
      for (let s = 0; s < turnList.length; s++) {
        if (!matched[s]) freeSlots.push(s);
      }
      const tailOffset = Math.max(0, freeSlots.length - remainingDom.length);
      for (let k = 0; k < remainingDom.length && tailOffset + k < freeSlots.length; k++) {
        matched[freeSlots[tailOffset + k]] = remainingDom[k];
      }

      return turnList.map((t, i) => {
        const dom = matched[i];
        const summary = dom
          ? firstLineSummary(dom.userMsg, i)
          : (t.summary || `#${i + 1}`);
        const createdAtMs = t.createdAtMs > 0 ? t.createdAtMs : (dom ? readFiberTimestamp(dom.turnWrap) : 0);
        return {
          index: i,
          userMsg: dom?.userMsg || null,
          turnKey: String(t.idx),
          accent: dom ? dom.accent : (t.accent || ''),
          createdAtMs,
          summary,
        };
      });
    }

    return domNodes.map((dom, i) => {
      const createdAtMs = (turnList?.[i]?.createdAtMs > 0 ? turnList[i].createdAtMs : 0) || readFiberTimestamp(dom.turnWrap);
      return {
        index: i,
        userMsg: dom.userMsg,
        turnKey: dom.turnKey,
        accent: dom.accent,
        createdAtMs,
        summary: firstLineSummary(dom.userMsg, i),
      };
    });
  };

  const sync = () => {
    if (typeof document.querySelectorAll !== 'function') return;
    if (!enabled) {
      if (panes.size > 0 || tipEl) destroyAll();
      return;
    }
    ensureStyle();
    if (!resizeObserver && typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(schedulePosition);
    }

    const activeViews = new Set();
    const views = document.querySelectorAll('[data-testid="conversation-view"][data-cascade-id]');
    for (const view of views) {
      const convId = view.getAttribute('data-cascade-id') || '';
      if (!/^[0-9a-f-]{36}$/i.test(convId)) continue;
      const userMsgs = view.querySelectorAll('[data-testid="user-message"]');
      const turnList = serverTurns.get(convId) || null;
      if (!userMsgs.length && !(turnList && turnList.length)) continue;

      activeViews.add(view);
      const descriptors = buildDescriptors(userMsgs, turnList);
      let sigParts = `${convId}|${descriptors.length}|${userMsgs.length}|${themeAccent}`;
      for (const d of descriptors) {
        sigParts += `|${d.turnKey}:${d.accent}:${d.createdAtMs}:${d.userMsg ? 1 : 0}`;
      }

      let pane = panes.get(view);
      if (!pane) {
        const railEl = document.createElement('nav');
        railEl.className = 'agy-tl-rail';
        railEl.setAttribute('data-agy-timeline', 'true');
        railEl.setAttribute('aria-label', 'Conversation timeline');
        railEl.setAttribute('translate', 'no');
        const listEl = document.createElement('div');
        listEl.className = 'agy-tl-list';
        railEl.appendChild(listEl);
        railEl.addEventListener('mouseleave', () => {
          if (hoveredPane === pane) hideTip();
        });
        railEl.addEventListener('wheel', (e) => {
          if (railEl.scrollHeight <= railEl.clientHeight + 2) return;
          e.preventDefault();
          e.stopPropagation();
          railEl.scrollTop += e.deltaY;
        }, { passive: false });
        document.body.appendChild(railEl);
        pane = { convId, railEl, listEl, sig: '', items: [], io: null, activeIdx: descriptors.length - 1, visibleSet: new Set() };
        panes.set(view, pane);
        try { resizeObserver?.observe(view); } catch {}
      }

      positionRail(view, pane);
      if (pane.sig === sigParts) continue;

      pane.convId = convId;
      pane.sig = sigParts;
      pane.visibleSet.clear();
      try { pane.io?.disconnect(); } catch {}
      pane.io = null;
      if (hoveredPane === pane) hideTip();

      const frag = document.createDocumentFragment();
      const nextItems = [];
      for (const desc of descriptors) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'agy-tl-item';
        btn.setAttribute('data-tl-index', String(desc.index));
        btn.style.setProperty('--agy-tl-active-color', desc.accent || themeAccent);
        if (desc.accent) {
          btn.style.setProperty('--agy-tl-bar-color', desc.accent);
          btn.setAttribute('data-colored', 'true');
        }
        const bar = document.createElement('span');
        bar.className = 'agy-tl-bar';
        bar.setAttribute('aria-hidden', 'true');
        btn.appendChild(bar);

        const item = {
          index: desc.index,
          btn,
          userMsg: desc.userMsg,
          createdAtMs: desc.createdAtMs,
          summary: desc.summary,
        };
        btn.setAttribute('aria-label', item.summary);
        btn.addEventListener('mouseenter', () => showTip(pane, item));
        btn.addEventListener('focus', () => showTip(pane, item));
        btn.addEventListener('blur', () => {
          if (hoveredItem === item) hideTip();
        });
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          pane.activeIdx = item.index;
          updateActiveVisual(pane);
          navigateToItem(view, pane, item.index);
        });
        nextItems.push(item);
        frag.appendChild(btn);
      }

      pane.listEl.textContent = '';
      pane.listEl.appendChild(frag);
      pane.items = nextItems;
      if (pane.activeIdx >= nextItems.length) pane.activeIdx = nextItems.length - 1;
      pane.needsScrollSync = true;
      updateActiveVisual(pane);

      if (typeof IntersectionObserver === 'function') {
        const indexByEl = new Map();
        for (const it of nextItems) {
          if (it.userMsg) indexByEl.set(it.userMsg, it.index);
        }
        if (indexByEl.size > 0) {
          pane.io = new IntersectionObserver((entries) => {
            for (const entry of entries) {
              const idx = indexByEl.get(entry.target);
              if (idx === undefined) continue;
              if (entry.isIntersecting) pane.visibleSet.add(idx);
              else pane.visibleSet.delete(idx);
            }
            updateActiveVisual(pane);
          }, { threshold: 0.1 });
          for (const el of indexByEl.keys()) pane.io.observe(el);
        }
      }
    }

    for (const [view, pane] of [...panes.entries()]) {
      if (!activeViews.has(view) || !view.isConnected) destroyPane(view, pane);
    }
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
    if (!enabled || rafId || syncTimer) return;
    const elapsed = Date.now() - lastSyncAt;
    const trigger = () => {
      if (!enabled) return;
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

  const RELEVANT_SELECTOR = '[data-testid="conversation-view"], [data-testid="user-message"]';
  const IGNORED_SELECTOR = '[data-agy-timeline], .agy-tl-tip, .agy-turn-color-btn, .agy-turn-color-pop, .agy-turn-pill-tip';
  const isRelevantNode = (node) => {
    if (!node || node.nodeType !== 1) return false;
    if (node.matches?.(IGNORED_SELECTOR)) return false;
    if (node.matches?.(RELEVANT_SELECTOR)) return true;
    return Boolean(node.querySelector?.(RELEVANT_SELECTOR));
  };

  if (typeof MutationObserver === 'function' && document.body) {
    observer = new MutationObserver((mutations) => {
      if (!enabled) return;
      for (const m of mutations) {
        if (m.target?.closest?.(IGNORED_SELECTOR)) continue;
        if (m.type === 'attributes' && m.attributeName === 'data-agy-turn-mark') {
          scheduleSync();
          return;
        }
        if (m.type === 'childList') {
          for (const n of m.addedNodes) {
            if (isRelevantNode(n)) {
              scheduleSync();
              return;
            }
          }
          for (const n of m.removedNodes) {
            if (isRelevantNode(n)) {
              scheduleSync();
              return;
            }
          }
        }
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-agy-turn-mark'],
    });
  }

  const onWindowResize = () => schedulePosition();
  window.addEventListener?.('resize', onWindowResize, { passive: true });

  const applyServerTimeline = (convId, turns, nextEnabled, accentHex) => {
    if (typeof nextEnabled === 'boolean') enabled = nextEnabled;
    if (typeof accentHex === 'string' && accentHex) themeAccent = accentHex;
    if (typeof convId === 'string' && convId && Array.isArray(turns)) {
      serverTurns.set(convId, turns);
    }
    sync();
    return true;
  };

  const dispose = () => {
    if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    if (posRafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(posRafId);
    if (syncTimer && typeof clearTimeout === 'function') clearTimeout(syncTimer);
    rafId = 0;
    posRafId = 0;
    syncTimer = 0;
    observer?.disconnect();
    observer = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    window.removeEventListener?.('resize', onWindowResize);
    destroyAll();
    styleEl?.remove();
    styleEl = null;
  };

  return { sync, applyServerTimeline, dispose };
}
