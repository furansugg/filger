/* Filger Media Grabber — Popup Controller (Chromium & Firefox MV3) */

const ext = globalThis.browser ?? globalThis.chrome;

const $ = (id) => document.getElementById(id);

let activeTab = null;
let currentSettings = null;
let capturedItems = [];
let selectedSubIds = new Set();
let queueTimer = null;
let activeView = 'grabber';

function sendBg(payload) {
  return new Promise((resolve) => {
    try {
      const ret = ext.runtime.sendMessage(payload, (resp) => {
        if (ext.runtime.lastError) {
          resolve({ ok: false, error: ext.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false, error: 'No response' });
      });
      if (ret && typeof ret.then === 'function') {
        ret.then((r) => resolve(r || { ok: false })).catch((e) => resolve({ ok: false, error: e?.message }));
      }
    } catch (e) {
      resolve({ ok: false, error: e?.message || String(e) });
    }
  });
}

function showToast(msg, type = 'ok') {
  const el = $('toast');
  el.textContent = msg;
  el.className = `toast ${type}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => {
    el.className = 'toast hidden';
  }, 3200);
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatSpeed(bps) {
  const s = formatBytes(bps);
  return s ? `${s}/s` : '';
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function parseQuickConnect(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  // Format 1: filger-connect:<base64json>
  if (trimmed.startsWith('filger-connect:')) {
    try {
      const b64 = trimmed.slice('filger-connect:'.length).trim();
      const json = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
      const obj = JSON.parse(json);
      if (obj?.url && obj?.token) {
        return { url: String(obj.url), token: String(obj.token), mount: obj.mount || '', dir: obj.dir || '/' };
      }
    } catch {
      return null;
    }
  }
  // Format 2: raw JSON { "url": "...", "token": "..." }
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj?.url && obj?.token) {
        return { url: String(obj.url), token: String(obj.token), mount: obj.mount || '', dir: obj.dir || '/' };
      }
    } catch {
      return null;
    }
  }
  // Format 3: url|flg_token
  const pipe = trimmed.indexOf('|flg_');
  if (pipe > 0) {
    return { url: trimmed.slice(0, pipe).trim(), token: trimmed.slice(pipe + 1).trim(), mount: '', dir: '/' };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Permissions check (especially important for Firefox MV3 host permissions)
// ---------------------------------------------------------------------------

async function checkHostPermissions() {
  if (!ext.permissions?.contains) return;
  try {
    const granted = await ext.permissions.contains({ origins: ['http://*/*', 'https://*/*'] });
    $('permBanner').classList.toggle('hidden', !!granted);
  } catch {
    $('permBanner').classList.add('hidden');
  }
}

$('btnGrantPerm').addEventListener('click', async () => {
  try {
    const ok = await ext.permissions.request({ origins: ['http://*/*', 'https://*/*'] });
    if (ok) {
      $('permBanner').classList.add('hidden');
      showToast('Media sniffing enabled! Reload or play your video.', 'ok');
    }
  } catch (err) {
    showToast(err?.message || 'Permission denied', 'err');
  }
});

// ---------------------------------------------------------------------------
// Tabs Navigation
// ---------------------------------------------------------------------------

function switchTab(name) {
  activeView = name;
  document.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === name);
  });
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${name}`);
  });

  clearInterval(queueTimer);
  queueTimer = null;
  if (name === 'queue') {
    loadQueue();
    queueTimer = setInterval(loadQueue, 2000);
  }
}

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

$('btnGoSettings').addEventListener('click', () => switchTab('settings'));

$('btnOpenFilger').addEventListener('click', async () => {
  const res = await sendBg({ type: 'OPEN_FILGER', path: '' });
  if (!res.ok) {
    switchTab('settings');
    showToast('Set your Filger Server URL first', 'err');
  }
});

// ---------------------------------------------------------------------------
// Settings & Connection
// ---------------------------------------------------------------------------

function populateMountSelects(mounts, selectedMount) {
  const writable = (mounts || []).filter((m) => !m.readOnly && (m.permissions ? m.permissions.write : true));
  const destSel = $('destMount');
  const cfgSel = $('cfgDefaultMount');

  destSel.innerHTML = '';
  cfgSel.innerHTML = '<option value="">Auto (first writable mount)</option>';

  if (writable.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = currentSettings?.serverUrl ? 'No writable mounts' : 'Not connected';
    destSel.appendChild(opt);
  } else {
    for (const m of writable) {
      const o1 = document.createElement('option');
      o1.value = m.id;
      o1.textContent = m.name || m.id;
      destSel.appendChild(o1);

      const o2 = document.createElement('option');
      o2.value = m.id;
      o2.textContent = m.name || m.id;
      cfgSel.appendChild(o2);
    }
  }

  if (selectedMount && writable.some((m) => m.id === selectedMount)) {
    destSel.value = selectedMount;
    cfgSel.value = selectedMount;
  } else if (writable.length > 0) {
    destSel.value = writable[0].id;
  }
}

function renderConnectionUI(settings) {
  currentSettings = settings;
  const connected = !!(settings?.serverUrl && settings?.apiToken);
  const statusEl = $('connStatus');
  const statusText = $('connStatusText');

  if (connected && settings.cachedUser) {
    statusEl.className = 'conn-status online';
    statusText.textContent = `${settings.cachedUser.username} @ ${hostOf(settings.serverUrl)}`;
  } else if (connected) {
    statusEl.className = 'conn-status online';
    statusText.textContent = hostOf(settings.serverUrl);
  } else {
    statusEl.className = 'conn-status offline';
    statusText.textContent = 'Not connected';
  }

  $('setupPrompt').classList.toggle('hidden', connected);
  $('cfgServerUrl').value = settings?.serverUrl || '';
  $('cfgApiToken').value = settings?.apiToken || '';
  $('cfgDefaultDir').value = settings?.defaultTargetDir || '/';
  $('destDir').value = settings?.defaultTargetDir || '/';
  $('optCookies').checked = !!settings?.includeCookies;
  $('cfgFloatingBtn').checked = settings?.floatingButton !== false;
  $('cfgAutoPairSubs').checked = settings?.autoPairSubtitles !== false;
  $('cfgIncludeCookies').checked = !!settings?.includeCookies;
  $('cfgFilterSegments').checked = settings?.filterSegments !== false;

  populateMountSelects(settings?.cachedMounts || [], settings?.defaultMount || '');

  const engBox = $('engineStatusBox');
  if (settings?.cachedStatus) {
    const st = settings.cachedStatus;
    const parts = [];
    parts.push(st.ytdlpReady ? `yt-dlp ${st.ytdlpVersion || 'ready'} (${st.concurrentFragments || 8}× DASH/HLS)` : 'yt-dlp not installed');
    parts.push(st.ffmpegReady ? 'FFmpeg ready' : 'FFmpeg missing');
    engBox.textContent = `Connected • ${parts.join(' • ')}`;
    engBox.classList.remove('hidden');
  } else {
    engBox.classList.add('hidden');
  }
}

async function runTestAndSave(override = null) {
  const btn = $('btnTestSave');
  btn.disabled = true;
  btn.textContent = 'Testing...';
  try {
    const serverUrl = override?.url ?? $('cfgServerUrl').value.trim();
    const apiToken = override?.token ?? $('cfgApiToken').value.trim();
    const defaultMount = override?.mount ?? $('cfgDefaultMount').value;
    const res = await sendBg({
      type: 'TEST_CONNECTION',
      serverUrl,
      apiToken,
      defaultMount,
    });
    if (!res.ok) {
      showToast(res.error || 'Connection failed', 'err');
      return false;
    }
    if (override?.dir) {
      await sendBg({ type: 'SAVE_SETTINGS', settings: { defaultTargetDir: override.dir } });
      res.settings.defaultTargetDir = override.dir;
    }
    renderConnectionUI(res.settings);
    showToast(`Connected as ${res.user?.username || 'user'}!`, 'ok');
    return true;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test & Save Connection';
  }
}

$('btnTestSave').addEventListener('click', () => runTestAndSave());

$('btnApplyQuick').addEventListener('click', async () => {
  const parsed = parseQuickConnect($('quickConnect').value);
  if (!parsed) {
    showToast('Invalid Quick-Connect code', 'err');
    return;
  }
  $('cfgServerUrl').value = parsed.url;
  $('cfgApiToken').value = parsed.token;
  $('quickConnect').value = '';
  const ok = await runTestAndSave(parsed);
  if (ok) switchTab('grabber');
});

$('quickConnect').addEventListener('paste', () => {
  setTimeout(async () => {
    const parsed = parseQuickConnect($('quickConnect').value);
    if (parsed) {
      $('cfgServerUrl').value = parsed.url;
      $('cfgApiToken').value = parsed.token;
      $('quickConnect').value = '';
      const ok = await runTestAndSave(parsed);
      if (ok) switchTab('grabber');
    }
  }, 50);
});

$('btnToggleToken').addEventListener('click', () => {
  const inp = $('cfgApiToken');
  const isPwd = inp.type === 'password';
  inp.type = isPwd ? 'text' : 'password';
  $('btnToggleToken').textContent = isPwd ? 'Hide' : 'Show';
});

$('btnSavePrefs').addEventListener('click', async () => {
  const res = await sendBg({
    type: 'SAVE_SETTINGS',
    settings: {
      defaultMount: $('cfgDefaultMount').value,
      defaultTargetDir: $('cfgDefaultDir').value.trim() || '/',
      floatingButton: $('cfgFloatingBtn').checked,
      autoPairSubtitles: $('cfgAutoPairSubs').checked,
      includeCookies: $('cfgIncludeCookies').checked,
      filterSegments: $('cfgFilterSegments').checked,
    },
  });
  if (res.ok) {
    renderConnectionUI(res.settings);
    showToast('Preferences saved', 'ok');
    if (activeTab?.id) {
      try {
        ext.tabs.sendMessage(activeTab.id, {
          type: 'SETTINGS_UPDATED',
          floatingButton: res.settings.floatingButton,
        });
      } catch {
        // ignore tabs without content script
      }
    }
  }
});

// Sync quick mount/dir changes in Grabber bar back to settings
$('destMount').addEventListener('change', async () => {
  $('dirDropdown').classList.add('hidden');
  await sendBg({ type: 'SAVE_SETTINGS', settings: { defaultMount: $('destMount').value } });
});

$('destDir').addEventListener('change', async () => {
  const dir = $('destDir').value.trim() || '/';
  $('destDir').value = dir;
  await sendBg({ type: 'SAVE_SETTINGS', settings: { defaultTargetDir: dir } });
});

$('optCustomName').addEventListener('change', () => {
  $('customNameRow').classList.toggle('hidden', !$('optCustomName').checked);
  if ($('optCustomName').checked) $('customFilename').focus();
});

// Quick Subfolder Picker
$('btnBrowseDirs').addEventListener('click', async () => {
  const dd = $('dirDropdown');
  if (!dd.classList.contains('hidden')) {
    dd.classList.add('hidden');
    return;
  }
  const mount = $('destMount').value;
  if (!mount) {
    showToast('Connect & select a mount first', 'err');
    return;
  }
  dd.innerHTML = '<div class="muted" style="padding:6px">Loading folders...</div>';
  dd.classList.remove('hidden');

  const curDir = $('destDir').value.trim() || '/';
  const res = await sendBg({ type: 'LIST_DIRS', mount, path: curDir });
  dd.innerHTML = '';

  const addDirRow = (label, pathVal) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dir-item';
    b.textContent = label;
    b.addEventListener('click', async () => {
      $('destDir').value = pathVal;
      dd.classList.add('hidden');
      await sendBg({ type: 'SAVE_SETTINGS', settings: { defaultTargetDir: pathVal } });
    });
    dd.appendChild(b);
  };

  if (curDir !== '/') {
    addDirRow('/ (Mount Root)', '/');
    const parts = curDir.replace(/\/+$/, '').split('/').filter(Boolean);
    if (parts.length > 1) {
      const parent = '/' + parts.slice(0, -1).join('/');
      addDirRow(`.. (${parent})`, parent);
    }
  }

  if (!res.ok) {
    const errDiv = document.createElement('div');
    errDiv.className = 'muted';
    errDiv.style.padding = '6px';
    errDiv.textContent = res.error || 'Failed to load folders';
    dd.appendChild(errDiv);
    return;
  }

  const nodes = res.nodes || [];
  if (nodes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.padding = '6px';
    empty.textContent = 'No subfolders here';
    dd.appendChild(empty);
    return;
  }

  for (const n of nodes) {
    addDirRow(`📁 ${n.name}`, n.path);
  }
});

// ---------------------------------------------------------------------------
// Grabber Tab Rendering & Actions
// ---------------------------------------------------------------------------

function getSelectedSubTargets() {
  return capturedItems
    .filter((i) => i.category === 'subtitle' && selectedSubIds.has(i.id))
    .map((s) => ({ lang: s.lang || 'und', url: s.url, ext: s.ext }));
}

function updateSendButtonLabels() {
  const subCount = selectedSubIds.size;
  document.querySelectorAll('[data-send-media]').forEach((btn) => {
    if (btn.dataset.sent === '1') return;
    btn.textContent = subCount > 0 ? `Send +${subCount}` : 'Send';
  });
}

function renderCapturedMedia(data) {
  capturedItems = Array.isArray(data?.items) ? data.items : [];
  const videos = capturedItems.filter((i) => i.category !== 'subtitle');
  const subs = capturedItems.filter((i) => i.category === 'subtitle');

  const countBadge = $('tabGrabCount');
  countBadge.textContent = String(capturedItems.length);
  countBadge.classList.toggle('hidden', capturedItems.length === 0);

  // Highlight yt-dlp button on YouTube/Bilibili/TikTok/Twitter etc.
  const pageBtn = $('btnSendPage');
  pageBtn.classList.toggle('featured', !!data?.isYtdlpFriendly);
  $('btnSendPageText').textContent = data?.isYtdlpFriendly ? 'Download Page (yt-dlp)' : 'Send Page (yt-dlp)';

  if (data?.isFilgerOwn) {
    $('filgerSelfNotice').classList.remove('hidden');
    $('mediaSection').classList.add('hidden');
    $('subSection').classList.add('hidden');
    $('emptyGrabber').classList.add('hidden');
    return;
  }
  $('filgerSelfNotice').classList.add('hidden');

  // Auto-select detected subtitles by default when autoPairSubtitles is ON
  const autoPair = currentSettings?.autoPairSubtitles !== false;
  const validSubIds = new Set(subs.map((s) => s.id));
  for (const id of Array.from(selectedSubIds)) {
    if (!validSubIds.has(id)) selectedSubIds.delete(id);
  }
  if (autoPair && selectedSubIds.size === 0 && subs.length > 0) {
    // Prefer ASS/SSA first, otherwise select detected subs (up to 4)
    const assSubs = subs.filter((s) => s.ext === 'ass' || s.ext === 'ssa');
    const pick = assSubs.length > 0 ? assSubs.slice(0, 4) : subs.slice(0, 4);
    for (const s of pick) selectedSubIds.add(s.id);
  }

  // Render Videos & Streams
  const mediaList = $('mediaList');
  mediaList.innerHTML = '';
  $('mediaSection').classList.toggle('hidden', videos.length === 0);
  $('mediaCountLabel').textContent = String(videos.length);

  for (const item of videos) {
    const card = document.createElement('div');
    card.className = 'media-card';

    const info = document.createElement('div');
    info.className = 'media-info';

    const title = document.createElement('div');
    title.className = 'media-title';
    title.textContent = item.suggestedName || item.filename || item.url;
    title.title = item.url;

    const meta = document.createElement('div');
    meta.className = 'media-meta';

    const fmtBadge = document.createElement('span');
    fmtBadge.className = `badge ${
      item.format === 'HLS'
        ? 'badge-hls'
        : item.format === 'DASH'
          ? 'badge-dash'
          : item.category === 'audio'
            ? 'badge-audio'
            : 'badge-video'
    }`;
    fmtBadge.textContent = item.format;
    meta.appendChild(fmtBadge);

    if (item.quality) {
      const q = document.createElement('span');
      q.className = 'badge badge-quality';
      q.textContent = item.quality;
      meta.appendChild(q);
    }
    if (item.size > 0) {
      const sz = document.createElement('span');
      sz.textContent = formatBytes(item.size);
      meta.appendChild(sz);
    }
    if (item.headers?.Referer || item.headers?.Origin) {
      const refBadge = document.createElement('span');
      refBadge.className = 'badge badge-hdr';
      refBadge.textContent = item.headers?.Cookie ? 'REF+CK' : 'REF';
      refBadge.title = [
        item.headers?.Referer ? `Referer: ${item.headers.Referer}` : '',
        item.headers?.Origin ? `Origin: ${item.headers.Origin}` : '',
        item.headers?.Cookie ? 'Cookie captured (enable Cookies/Auth to forward)' : '',
      ].filter(Boolean).join('\n');
      meta.appendChild(refBadge);
    }
    const hostSpan = document.createElement('span');
    hostSpan.textContent = hostOf(item.url);
    meta.appendChild(hostSpan);

    info.appendChild(title);
    info.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-ghost btn-xs';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(item.url);
        copyBtn.textContent = 'Copied';
        setTimeout(() => (copyBtn.textContent = 'Copy'), 1200);
      } catch {
        showToast('Clipboard copy failed', 'err');
      }
    });

    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'btn btn-primary btn-xs';
    sendBtn.dataset.sendMedia = item.id;
    sendBtn.textContent = selectedSubIds.size > 0 ? `Send +${selectedSubIds.size}` : 'Send';
    sendBtn.addEventListener('click', async () => {
      await handleSendItem(item, sendBtn, true);
    });

    actions.appendChild(copyBtn);
    actions.appendChild(sendBtn);
    card.appendChild(info);
    card.appendChild(actions);
    mediaList.appendChild(card);
  }

  // Render Subtitles
  const subList = $('subList');
  subList.innerHTML = '';
  $('subSection').classList.toggle('hidden', subs.length === 0);

  for (const sub of subs) {
    const card = document.createElement('div');
    card.className = 'media-card';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'sub-check';
    cb.checked = selectedSubIds.has(sub.id);
    cb.title = 'Pair this subtitle with the video download';
    cb.addEventListener('change', () => {
      if (cb.checked) selectedSubIds.add(sub.id);
      else selectedSubIds.delete(sub.id);
      updateSendButtonLabels();
    });

    const info = document.createElement('div');
    info.className = 'media-info';

    const title = document.createElement('div');
    title.className = 'media-title';
    title.textContent = sub.filename || sub.url;
    title.title = sub.url;

    const meta = document.createElement('div');
    meta.className = 'media-meta';

    const fmtBadge = document.createElement('span');
    fmtBadge.className = `badge ${sub.ext === 'ass' || sub.ext === 'ssa' ? 'badge-ass' : 'badge-sub'}`;
    fmtBadge.textContent = sub.format;
    meta.appendChild(fmtBadge);

    if (sub.lang && sub.lang !== 'und') {
      const langEl = document.createElement('span');
      langEl.className = 'badge badge-quality';
      langEl.textContent = sub.lang.toUpperCase();
      meta.appendChild(langEl);
    }
    const hostSpan = document.createElement('span');
    hostSpan.textContent = hostOf(sub.url);
    meta.appendChild(hostSpan);

    info.appendChild(title);
    info.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-ghost btn-xs';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(sub.url);
        copyBtn.textContent = 'Copied';
        setTimeout(() => (copyBtn.textContent = 'Copy'), 1200);
      } catch {
        showToast('Clipboard copy failed', 'err');
      }
    });

    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'btn btn-ghost btn-xs';
    sendBtn.textContent = 'Save Sub';
    sendBtn.addEventListener('click', async () => {
      await handleSendItem(sub, sendBtn, false);
    });

    actions.appendChild(copyBtn);
    actions.appendChild(sendBtn);
    card.appendChild(cb);
    card.appendChild(info);
    card.appendChild(actions);
    subList.appendChild(card);
  }

  $('emptyGrabber').classList.toggle('hidden', capturedItems.length > 0);
}

async function handleSendItem(item, btn, pairSubs) {
  const customName = $('optCustomName').checked ? $('customFilename').value.trim() : '';
  const selectedEngine = $('optEngine')?.value || 'auto';
  const resolvedEngine = !pairSubs ? 'http' : selectedEngine !== 'auto' ? selectedEngine : item.engine || 'auto';
  const subtitleTargets = pairSubs ? getSelectedSubTargets() : [];
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '...';

  const res = await sendBg({
    type: 'SEND_DOWNLOAD',
    payload: {
      mount: $('destMount').value,
      targetDir: $('destDir').value.trim() || '/',
      url: item.url,
      engine: resolvedEngine,
      filename: customName || (pairSubs ? item.suggestedName || '' : item.filename || ''),
      headers: item.headers || {},
      pageUrl: activeTab?.url || '',
      includeCookies: $('optCookies').checked,
      subtitleTargets,
      tabId: activeTab?.id,
    },
  });

  if (res.ok) {
    btn.dataset.sent = '1';
    btn.className = 'btn btn-ok btn-xs';
    btn.textContent = 'Queued!';
    const subTxt = subtitleTargets.length > 0 ? ` (+${subtitleTargets.length} sub)` : '';
    showToast(`Queued in Filger${subTxt}`, 'ok');
  } else {
    btn.disabled = false;
    btn.textContent = origText;
    showToast(res.error || 'Failed to send download', 'err');
  }
}

$('btnToggleAllSubs').addEventListener('click', () => {
  const subs = capturedItems.filter((i) => i.category === 'subtitle');
  const allSelected = subs.length > 0 && subs.every((s) => selectedSubIds.has(s.id));
  selectedSubIds.clear();
  if (!allSelected) {
    for (const s of subs) selectedSubIds.add(s.id);
  }
  document.querySelectorAll('.sub-check').forEach((el) => {
    el.checked = !allSelected;
  });
  updateSendButtonLabels();
});

$('btnSendPage').addEventListener('click', async () => {
  if (!activeTab?.url || !/^https?:\/\//i.test(activeTab.url)) {
    showToast('Active tab is not an HTTP/HTTPS page', 'err');
    return;
  }
  const btn = $('btnSendPage');
  const orig = $('btnSendPageText').textContent;
  btn.disabled = true;
  $('btnSendPageText').textContent = 'Sending...';
  const customName = $('optCustomName').checked ? $('customFilename').value.trim() : '';
  const res = await sendBg({
    type: 'SEND_DOWNLOAD',
    payload: {
      mount: $('destMount').value,
      targetDir: $('destDir').value.trim() || '/',
      url: activeTab.url,
      engine: 'ytdlp',
      filename: customName,
      pageUrl: activeTab.url,
      includeCookies: $('optCookies').checked,
      subtitleTargets: getSelectedSubTargets(),
      tabId: activeTab.id,
    },
  });
  btn.disabled = false;
  $('btnSendPageText').textContent = orig;
  if (res.ok) {
    showToast('Page URL queued in Filger (yt-dlp)!', 'ok');
  } else {
    showToast(res.error || 'Failed to send page', 'err');
  }
});

$('btnRescan').addEventListener('click', async () => {
  if (activeTab?.id) {
    try {
      await ext.tabs.sendMessage(activeTab.id, { type: 'SCAN_DOM' });
    } catch {
      // ignore pages where content script cannot run
    }
  }
  await refreshActiveTabMedia();
  showToast('Tab rescanned', 'ok');
});

$('btnClearTab').addEventListener('click', async () => {
  if (!activeTab?.id) return;
  await sendBg({ type: 'CLEAR_TAB_MEDIA', tabId: activeTab.id });
  selectedSubIds.clear();
  await refreshActiveTabMedia();
});

async function refreshActiveTabMedia() {
  const tabs = await ext.tabs.query({ active: true, currentWindow: true });
  activeTab = tabs?.[0] || null;
  const res = await sendBg({ type: 'GET_TAB_MEDIA', tabId: activeTab?.id });
  if (res.ok) {
    renderConnectionUI(res.settings);
    renderCapturedMedia(res);
  }
}

// ---------------------------------------------------------------------------
// Queue Tab (Live VPS Downloads)
// ---------------------------------------------------------------------------

async function loadQueue() {
  const listEl = $('queueList');
  const summaryEl = $('queueSummary');

  if (!currentSettings?.serverUrl || !currentSettings?.apiToken) {
    summaryEl.textContent = 'Not connected';
    listEl.innerHTML = '<div class="empty-box"><strong>Not connected</strong><span>Configure your Filger server in Settings to monitor live downloads.</span></div>';
    return;
  }

  const res = await sendBg({ type: 'GET_QUEUE' });
  if (!res.ok) {
    summaryEl.textContent = 'Failed to fetch queue';
    listEl.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'empty-box';
    const strong = document.createElement('strong');
    strong.textContent = 'Connection Error';
    const span = document.createElement('span');
    span.textContent = res.error || 'Unable to reach Filger';
    box.appendChild(strong);
    box.appendChild(span);
    listEl.appendChild(box);
    return;
  }

  const downloads = res.downloads || [];
  const activeCount = downloads.filter((d) => d.status === 'running' || d.status === 'queued' || d.status === 'paused').length;
  const qBadge = $('tabQueueCount');
  qBadge.textContent = String(activeCount);
  qBadge.classList.toggle('hidden', activeCount === 0);

  summaryEl.textContent = `${activeCount} active • ${downloads.length} total`;
  listEl.innerHTML = '';

  if (downloads.length === 0) {
    listEl.innerHTML = '<div class="empty-box"><strong>Queue is empty</strong><span>Sent videos and files will appear here with live progress.</span></div>';
    return;
  }

  for (const task of downloads.slice(0, 20)) {
    const card = document.createElement('div');
    card.className = 'queue-card';

    const top = document.createElement('div');
    top.className = 'queue-top';

    const name = document.createElement('div');
    name.className = 'media-title';
    name.textContent = task.filename || task.url;
    name.title = task.url;

    const statusBadge = document.createElement('span');
    statusBadge.className = `badge ${
      task.status === 'done'
        ? 'badge-audio'
        : task.status === 'failed' || task.status === 'canceled'
          ? 'badge-ass'
          : 'badge-hls'
    }`;
    statusBadge.textContent = (task.status || '').toUpperCase();

    top.appendChild(name);
    top.appendChild(statusBadge);

    const track = document.createElement('div');
    track.className = 'progress-track';
    const fill = document.createElement('div');
    const pct = Math.max(0, Math.min(100, Math.round(task.progress || (task.status === 'done' ? 100 : 0))));
    fill.className = `progress-fill ${task.status === 'done' ? 'done' : task.status === 'failed' ? 'failed' : ''}`;
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    const bottom = document.createElement('div');
    bottom.className = 'queue-bottom';

    const leftMeta = document.createElement('span');
    const bits = [`${pct}%`];
    if (task.speedBps > 0 && task.status === 'running') bits.push(formatSpeed(task.speedBps));
    if (task.totalBytes > 0) bits.push(`${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)}`);
    else if (task.downloadedBytes > 0) bits.push(formatBytes(task.downloadedBytes));
    if (task.error && task.status === 'failed') bits.push(task.error.slice(0, 48));
    leftMeta.textContent = bits.join(' • ');

    const btns = document.createElement('div');
    btns.className = 'card-actions';

    const mkCtrl = (label, action, danger = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn ${danger ? 'btn-danger' : 'btn-ghost'} btn-xs`;
      b.textContent = label;
      b.addEventListener('click', async () => {
        b.disabled = true;
        const r = await sendBg({ type: 'CONTROL_DOWNLOAD', id: task.id, action });
        if (!r.ok) showToast(r.error || 'Action failed', 'err');
        await loadQueue();
      });
      btns.appendChild(b);
    };

    if (task.status === 'running' && task.resumable) mkCtrl('Pause', 'pause');
    if (task.status === 'paused') mkCtrl('Resume', 'resume');
    if (task.status === 'running' || task.status === 'queued' || task.status === 'paused') mkCtrl('Cancel', 'cancel', true);
    if (task.status === 'failed' || task.status === 'canceled') mkCtrl('Retry', 'retry');

    bottom.appendChild(leftMeta);
    bottom.appendChild(btns);

    card.appendChild(top);
    card.appendChild(track);
    card.appendChild(bottom);
    listEl.appendChild(card);
  }
}

$('btnRefreshQueue').addEventListener('click', loadQueue);

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

(async () => {
  await checkHostPermissions();
  await refreshActiveTabMedia();
  // Also lightly trigger DOM scan on active tab
  if (activeTab?.id && /^https?:\/\//i.test(activeTab.url || '')) {
    try {
      await ext.tabs.sendMessage(activeTab.id, { type: 'SCAN_DOM' });
      await refreshActiveTabMedia();
    } catch {
      // ignore tabs without content script
    }
  }
  // Background check of queue badge count if already connected
  if (currentSettings?.serverUrl && currentSettings?.apiToken) {
    const q = await sendBg({ type: 'GET_QUEUE' });
    if (q.ok && Array.isArray(q.downloads)) {
      const activeCount = q.downloads.filter((d) => d.status === 'running' || d.status === 'queued' || d.status === 'paused').length;
      const qBadge = $('tabQueueCount');
      qBadge.textContent = String(activeCount);
      qBadge.classList.toggle('hidden', activeCount === 0);
    }
  }
})();
