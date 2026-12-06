/* Filger Media Grabber — Content Script (DOM Media/Subtitle Scanner + Optional Floating Pill) */

(() => {
  if (globalThis.__filgerGrabberInjected) return;
  globalThis.__filgerGrabberInjected = true;

  const ext = globalThis.browser ?? globalThis.chrome;
  let enabled = true;
  let dismissedForPage = false;
  let activeVideo = null;
  let hostEl = null;
  let shadow = null;
  let pillEl = null;
  let popoverEl = null;
  let popoverOpen = false;
  let hideTimer = null;
  let lastDomSentKey = '';

  function sendMsg(payload) {
    return new Promise((resolve) => {
      try {
        const ret = ext.runtime.sendMessage(payload, (resp) => {
          if (ext.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(resp || null);
        });
        if (ret && typeof ret.then === 'function') {
          ret.then((r) => resolve(r || null)).catch(() => resolve(null));
        }
      } catch {
        resolve(null);
      }
    });
  }

  function resolveAbsUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('blob:') || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) {
      return '';
    }
    try {
      const u = new URL(trimmed, location.href);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch {
      // ignore invalid URL
    }
    return '';
  }

  function scanDomMedia() {
    const found = [];
    const seen = new Set();

    const push = (url, category, extHint, lang, label) => {
      const abs = resolveAbsUrl(url);
      if (!abs || seen.has(abs)) return;
      seen.add(abs);
      found.push({ url: abs, category, ext: extHint || '', lang: lang || '', label: label || '' });
    };

    document.querySelectorAll('video').forEach((v) => {
      push(v.currentSrc || v.src, 'video');
      v.querySelectorAll('source').forEach((s) => push(s.src, 'video'));
      v.querySelectorAll('track').forEach((t) => {
        const kind = (t.kind || '').toLowerCase();
        if (!kind || kind === 'subtitles' || kind === 'captions') {
          push(t.src, 'subtitle', '', t.srclang || '', t.label || '');
        }
      });
    });

    document.querySelectorAll('audio').forEach((a) => {
      push(a.currentSrc || a.src, 'audio');
      a.querySelectorAll('source').forEach((s) => push(s.src, 'audio'));
    });

    return found;
  }

  async function reportDomMedia(force = false) {
    const items = scanDomMedia();
    if (items.length === 0) return items;
    const key = items.map((i) => i.url).sort().join('|');
    if (!force && key === lastDomSentKey) return items;
    lastDomSentKey = key;
    await sendMsg({ type: 'DOM_MEDIA_DISCOVERED', pageUrl: location.href, items });
    return items;
  }

  // Listen for on-demand DOM scan requests from Popup
  ext.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'SCAN_DOM') {
      reportDomMedia(true).then((items) => sendResponse({ ok: true, count: items.length }));
      return true;
    }
    if (msg?.type === 'SETTINGS_UPDATED') {
      enabled = msg.floatingButton !== false;
      if (!enabled) removeOverlay();
    }
  });

  // -------------------------------------------------------------------------
  // Optional Floating Grabber Pill (Shadow DOM isolated)
  // -------------------------------------------------------------------------

  function ensureOverlay() {
    if (hostEl && shadow) return;
    hostEl = document.createElement('div');
    hostEl.id = 'filger-grabber-host';
    hostEl.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
    shadow = hostEl.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; }
      .fg-pill {
        position: fixed;
        pointer-events: auto;
        display: none;
        align-items: center;
        gap: 6px;
        padding: 5px 8px 5px 7px;
        border-radius: 10px;
        background: rgba(11, 17, 32, 0.9);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        border: 1px solid rgba(59, 130, 246, 0.45);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
        color: #f1f5f9;
        font-size: 12px;
        font-weight: 600;
        user-select: none;
        transition: opacity 0.15s ease, transform 0.15s ease;
      }
      .fg-pill.visible { display: inline-flex; }
      .fg-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background: none;
        border: none;
        color: #f8fafc;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        padding: 0;
      }
      .fg-btn:hover { color: #93c5fd; }
      .fg-badge {
        background: linear-gradient(135deg, #3b82f6, #6366f1);
        color: #fff;
        font-size: 10px;
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 99px;
      }
      .fg-close {
        background: none;
        border: none;
        color: #94a3b8;
        font-size: 14px;
        line-height: 1;
        cursor: pointer;
        padding: 0 2px;
        margin-left: 2px;
      }
      .fg-close:hover { color: #f87171; }
      .fg-pop {
        position: fixed;
        pointer-events: auto;
        display: none;
        width: 310px;
        max-height: 320px;
        overflow-y: auto;
        border-radius: 12px;
        background: #0f172a;
        border: 1px solid rgba(148, 163, 184, 0.25);
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65);
        color: #e2e8f0;
        padding: 10px;
      }
      .fg-pop.open { display: block; }
      .fg-pop-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;
        font-size: 12px;
        font-weight: 700;
        color: #f8fafc;
      }
      .fg-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 7px 8px;
        border-radius: 8px;
        background: #1e293b;
        border: 1px solid rgba(148, 163, 184, 0.14);
        margin-bottom: 6px;
      }
      .fg-meta { min-width: 0; flex: 1; }
      .fg-name {
        font-size: 11px;
        font-weight: 600;
        color: #f1f5f9;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fg-sub {
        font-size: 10px;
        color: #94a3b8;
        margin-top: 2px;
      }
      .fg-tag {
        display: inline-block;
        font-size: 9px;
        font-weight: 700;
        padding: 1px 4px;
        border-radius: 4px;
        margin-right: 4px;
        background: rgba(59, 130, 246, 0.22);
        color: #93c5fd;
      }
      .fg-tag.ass { background: rgba(168, 85, 247, 0.25); color: #d8b4fe; }
      .fg-send {
        flex-shrink: 0;
        padding: 5px 9px;
        border-radius: 7px;
        border: none;
        background: #2563eb;
        color: #fff;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
      }
      .fg-send:hover { background: #3b82f6; }
      .fg-send:disabled { opacity: 0.6; cursor: default; }
      .fg-send.ok { background: #059669; }
      .fg-send.err { background: #dc2626; }
      .fg-note { font-size: 11px; color: #94a3b8; padding: 6px 2px; }
    `;
    shadow.appendChild(style);

    pillEl = document.createElement('div');
    pillEl.className = 'fg-pill';
    pillEl.innerHTML = `
      <button class="fg-btn" type="button" title="Send video to Filger">
        <svg width="14" height="14" viewBox="0 0 64 64" fill="none">
          <rect width="64" height="64" rx="16" fill="#3B82F6"/>
          <path d="M14 23c0-2.8 2.2-5 5-5h9l4 4h13c2.8 0 5 2.2 5 5v15c0 2.8-2.2 5-5 5H19c-2.8 0-5-2.2-5-5V23z" fill="#fff"/>
        </svg>
        <span>Filger</span>
        <span class="fg-badge" style="display:none">0</span>
      </button>
      <button class="fg-close" type="button" title="Hide on this page">&times;</button>
    `;

    popoverEl = document.createElement('div');
    popoverEl.className = 'fg-pop';

    shadow.appendChild(pillEl);
    shadow.appendChild(popoverEl);
    (document.body || document.documentElement).appendChild(hostEl);

    const openBtn = pillEl.querySelector('.fg-btn');
    const closeBtn = pillEl.querySelector('.fg-close');

    pillEl.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    pillEl.addEventListener('mouseleave', () => {
      if (!popoverOpen) scheduleHide();
    });
    popoverEl.addEventListener('mouseenter', () => clearTimeout(hideTimer));

    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dismissedForPage = true;
      removeOverlay();
    });

    openBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (popoverOpen) {
        closePopover();
        return;
      }
      await openQuickPopover();
    });

    document.addEventListener('click', (e) => {
      if (popoverOpen && !hostEl.contains(e.target)) {
        closePopover();
      }
    });
  }

  function removeOverlay() {
    popoverOpen = false;
    activeVideo = null;
    if (hostEl && hostEl.parentNode) {
      hostEl.parentNode.removeChild(hostEl);
    }
    hostEl = null;
    shadow = null;
    pillEl = null;
    popoverEl = null;
  }

  function closePopover() {
    popoverOpen = false;
    if (popoverEl) popoverEl.classList.remove('open');
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!popoverOpen && pillEl) {
        pillEl.classList.remove('visible');
        activeVideo = null;
      }
    }, 350);
  }

  function positionOverlay(video) {
    if (!pillEl || !video) return;
    const rect = video.getBoundingClientRect();
    if (rect.width < 240 || rect.height < 140 || rect.bottom < 0 || rect.top > window.innerHeight) {
      pillEl.classList.remove('visible');
      return;
    }
    const top = Math.max(8, Math.min(window.innerHeight - 40, rect.top + 10));
    const right = Math.max(8, window.innerWidth - rect.right + 10);
    pillEl.style.top = `${top}px`;
    pillEl.style.right = `${right}px`;
    pillEl.classList.add('visible');

    if (popoverEl && popoverOpen) {
      popoverEl.style.top = `${Math.min(window.innerHeight - 330, top + 34)}px`;
      popoverEl.style.right = `${right}px`;
    }
  }

  async function refreshBadgeCount() {
    if (!pillEl) return;
    const res = await sendMsg({ type: 'GET_TAB_MEDIA' });
    const badge = pillEl.querySelector('.fg-badge');
    if (!badge) return;
    if (res?.ok && Array.isArray(res.items)) {
      const n = res.items.length;
      const topItem = res.items.find((i) => i.category !== 'subtitle' && (i.quality || i.height > 0));
      const qTag = topItem
        ? (topItem.height >= 2160 ? '4K' : topItem.height > 0 ? `${topItem.height}p` : topItem.quality)
        : '';
      badge.textContent = qTag ? `${qTag} · ${n}` : String(n);
      badge.style.display = n > 0 ? 'inline-block' : 'none';
    }
  }

  async function openQuickPopover() {
    if (!popoverEl || !activeVideo) return;
    await reportDomMedia(true);
    const res = await sendMsg({ type: 'GET_TAB_MEDIA' });
    popoverOpen = true;
    positionOverlay(activeVideo);

    const items = res?.ok && Array.isArray(res.items) ? res.items : [];
    const videos = items.filter((i) => i.category !== 'subtitle');
    const subs = items.filter((i) => i.category === 'subtitle');
    const autoPair = res?.settings?.autoPairSubtitles !== false;

    popoverEl.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'fg-pop-head';
    head.innerHTML = `<span>Send to Filger</span><button class="fg-close" type="button">&times;</button>`;
    head.querySelector('.fg-close').addEventListener('click', closePopover);
    popoverEl.appendChild(head);

    if (!res?.settings?.serverUrl || !res?.settings?.apiToken) {
      const note = document.createElement('div');
      note.className = 'fg-note';
      note.textContent = 'Connect your Filger server first by clicking the Filger icon in your browser toolbar.';
      popoverEl.appendChild(note);
      popoverEl.classList.add('open');
      return;
    }

    const buildRow = (title, metaHtml, sendFn, btnText = 'Send') => {
      const row = document.createElement('div');
      row.className = 'fg-item';
      const meta = document.createElement('div');
      meta.className = 'fg-meta';
      const nameEl = document.createElement('div');
      nameEl.className = 'fg-name';
      nameEl.textContent = title;
      nameEl.title = title;
      const subEl = document.createElement('div');
      subEl.className = 'fg-sub';
      subEl.innerHTML = metaHtml;
      meta.appendChild(nameEl);
      meta.appendChild(subEl);

      const btn = document.createElement('button');
      btn.className = 'fg-send';
      btn.type = 'button';
      btn.textContent = btnText;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = '...';
        const r = await sendFn();
        if (r?.ok) {
          btn.classList.add('ok');
          btn.textContent = 'Queued!';
        } else {
          btn.classList.add('err');
          btn.textContent = 'Error';
          btn.title = r?.error || 'Failed';
          setTimeout(() => {
            btn.classList.remove('err');
            btn.disabled = false;
            btn.textContent = btnText;
          }, 2200);
        }
      });

      row.appendChild(meta);
      row.appendChild(btn);
      popoverEl.appendChild(row);
    };

    const pairedSubs = autoPair
      ? subs.slice(0, 4).map((s) => ({ lang: s.lang || 'und', url: s.url, ext: s.ext }))
      : [];

    if (res?.isYtdlpFriendly || videos.length === 0) {
      buildRow(
        document.title || location.hostname,
        `<span class="fg-tag">YT-DLP</span>Current page URL`,
        () => sendMsg({
          type: 'SEND_DOWNLOAD',
          payload: { url: location.href, engine: 'ytdlp', pageUrl: location.href },
        }),
        'Send Page',
      );
    }

    for (const item of videos.slice(0, 5)) {
      const subBadge = pairedSubs.length > 0 ? ` • +${pairedSubs.length} sub` : '';
      const qBadge = item.quality ? ` • ${item.quality}` : '';
      buildRow(
        item.suggestedName || item.filename || item.url,
        `<span class="fg-tag">${escapeHtml(item.format)}</span>${escapeHtml(qBadge.replace(/^ • /, ''))}${escapeHtml(subBadge)}`,
        () => sendMsg({
          type: 'SEND_DOWNLOAD',
          payload: {
            url: item.url,
            engine: item.engine || 'auto',
            filename: item.suggestedName || '',
            headers: item.headers || {},
            pageUrl: location.href,
            subtitleTargets: pairedSubs,
          },
        }),
        pairedSubs.length > 0 ? `Send +${pairedSubs.length}` : 'Send',
      );
    }

    if (subs.length > 0) {
      const note = document.createElement('div');
      note.className = 'fg-note';
      note.textContent = `${subs.length} subtitle(s) detected (${subs.map((s) => s.format).slice(0, 3).join(', ')}) — ${autoPair ? 'auto-paired with video.' : 'open toolbar popup to pair.'}`;
      popoverEl.appendChild(note);
    }

    popoverEl.classList.add('open');
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function isLargeVideo(el) {
    if (!el || el.tagName !== 'VIDEO') return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 240 && rect.height >= 140;
  }

  function findVideoUnderPointer(x, y) {
    const videos = document.querySelectorAll('video');
    for (const v of videos) {
      if (!isLargeVideo(v)) continue;
      const r = v.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        return v;
      }
    }
    return null;
  }

  async function init() {
    const res = await sendMsg({ type: 'GET_TAB_MEDIA' });
    if (!res?.ok) return;
    if (res.isFilgerOwn) {
      enabled = false;
      return;
    }
    enabled = res.settings?.floatingButton !== false;

    // Initial lightweight DOM scan
    setTimeout(() => reportDomMedia(false), 1200);

    // Watch for newly added video/track tags
    let obsTimer = null;
    const obs = new MutationObserver(() => {
      if (obsTimer) return;
      obsTimer = setTimeout(() => {
        obsTimer = null;
        reportDomMedia(false);
      }, 1500);
    });
    if (document.body) {
      obs.observe(document.body, { childList: true, subtree: true });
    }

    // Hover detection for floating button (throttled)
    let moveTick = 0;
    document.addEventListener(
      'mousemove',
      (e) => {
        if (!enabled || dismissedForPage) return;
        const now = Date.now();
        if (now - moveTick < 120) return;
        moveTick = now;

        const v = findVideoUnderPointer(e.clientX, e.clientY);
        if (v) {
          clearTimeout(hideTimer);
          const changed = v !== activeVideo;
          activeVideo = v;
          ensureOverlay();
          positionOverlay(v);
          if (changed) refreshBadgeCount();
        } else if (activeVideo && !popoverOpen) {
          scheduleHide();
        }
      },
      { passive: true },
    );

    window.addEventListener(
      'scroll',
      () => {
        if (activeVideo && pillEl?.classList.contains('visible')) {
          positionOverlay(activeVideo);
        }
      },
      { passive: true },
    );
  }

  init();
})();
