/* Filger Media Grabber — Popup Controller (Chromium & Firefox MV3) */

const ext = globalThis.browser ?? globalThis.chrome;

const $ = (id) => document.getElementById(id);

let activeTab = null;
let currentSettings = null;
let capturedItems = [];
let selectedSubIds = new Set();
let selectedPageQuality = 'best';
const expandedItemIds = new Set();
const selectedVariantByItem = new Map();
let autoExpandedOnce = false;
let activeProbe = null; // { url, headers, loading, error, result, selectedId, includeSubs }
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

function formatBitrate(bps) {
  const n = Number(bps) || 0;
  if (n <= 0) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} Mbps`;
  return `${Math.round(n / 1000)} kbps`;
}

function formatDuration(sec) {
  const s = Math.round(Number(sec) || 0);
  if (s <= 0) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

function shortQualityLabel(qId) {
  switch (String(qId || 'best')) {
    case '2160p':
    case '4k':
      return '4K';
    case '1440p':
      return '1440p';
    case '1080p':
      return '1080p';
    case '720p':
      return '720p';
    case '480p':
      return '480p';
    case '360p':
      return '360p';
    case 'audio-mp3':
      return 'MP3';
    case 'audio-m4a':
      return 'M4A';
    default:
      return 'Best';
  }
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
  const headerPills = $('headerEnginePills');
  const pillYtdlp = $('pillYtdlp');
  const pillFfmpeg = $('pillFfmpeg');
  if (settings?.cachedStatus) {
    const st = settings.cachedStatus;
    const parts = [];
    parts.push(st.ytdlpReady ? `yt-dlp ${st.ytdlpVersion || 'ready'} (${st.concurrentFragments || 8}× DASH/HLS)` : 'yt-dlp not installed');
    parts.push(st.ffmpegReady ? 'FFmpeg ready' : 'FFmpeg missing');
    engBox.textContent = `Connected • ${parts.join(' • ')}`;
    engBox.classList.remove('hidden');
    if (headerPills && pillYtdlp && pillFfmpeg) {
      headerPills.classList.toggle('hidden', !connected || (!st.ytdlpReady && !st.ffmpegReady));
      pillYtdlp.classList.toggle('hidden', !st.ytdlpReady);
      pillFfmpeg.classList.toggle('hidden', !st.ffmpegReady);
    }
  } else {
    engBox.classList.add('hidden');
    if (headerPills) headerPills.classList.add('hidden');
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
    const qLbl = btn.dataset.qualityLabel || '';
    const base = qLbl ? `Send ${qLbl}` : 'Send';
    btn.textContent = subCount > 0 ? `${base} +${subCount}` : base;
  });
}

function updatePageQualityUI() {
  document.querySelectorAll('[data-page-quality]').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.pageQuality === selectedPageQuality);
  });
  const qLbl = shortQualityLabel(selectedPageQuality);
  $('btnSendPageText').textContent = `Send Page (${qLbl})`;
}

document.querySelectorAll('[data-page-quality]').forEach((chip) => {
  chip.addEventListener('click', () => {
    selectedPageQuality = chip.dataset.pageQuality || 'best';
    updatePageQualityUI();
  });
});

function renderProbePanel() {
  const panel = $('probePanel');
  if (!panel) return;
  if (!activeProbe) {
    panel.classList.add('hidden');
    panel.innerHTML = '';
    return;
  }
  panel.classList.remove('hidden');
  panel.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'probe-head';
  const titleEl = document.createElement('div');
  titleEl.className = 'probe-title';
  titleEl.textContent = activeProbe.loading
    ? 'Probing video quality on server...'
    : activeProbe.error
      ? 'Server Probe Failed'
      : `Server Quality Probe · ${activeProbe.result?.title || activeProbe.result?.filename || 'Media'}`;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn-ghost btn-xs';
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', () => {
    activeProbe = null;
    renderProbePanel();
  });
  head.appendChild(titleEl);
  head.appendChild(closeBtn);
  panel.appendChild(head);

  if (activeProbe.loading) {
    const sub = document.createElement('div');
    sub.className = 'probe-subline';
    sub.textContent = 'Inspecting available resolutions, codecs, bitrates, sizes & subtitles...';
    panel.appendChild(sub);
    return;
  }

  if (activeProbe.error) {
    const err = document.createElement('div');
    err.className = 'probe-subline';
    err.style.color = '#fda4af';
    err.textContent = activeProbe.error;
    panel.appendChild(err);
    return;
  }

  const r = activeProbe.result;
  if (!r) return;

  const summaryParts = [];
  if (r.extractor) summaryParts.push(r.extractor);
  else if (r.engine) summaryParts.push(r.engine);
  if (r.width > 0 && r.height > 0) summaryParts.push(`${r.width}×${r.height}`);
  if (r.fps >= 50) summaryParts.push(`${Math.round(r.fps)}fps`);
  if (r.videoCodec) summaryParts.push(r.audioCodec ? `${r.videoCodec}/${r.audioCodec}` : r.videoCodec);
  if (r.durationSec > 0) summaryParts.push(formatDuration(r.durationSec));
  if (r.totalBytes > 0) summaryParts.push(formatBytes(r.totalBytes));

  if (summaryParts.length > 0) {
    const strip = document.createElement('div');
    strip.className = 'quality-meta-strip';
    const left = document.createElement('span');
    left.textContent = summaryParts.join(' • ');
    strip.appendChild(left);
    panel.appendChild(strip);
  }

  const qualities = Array.isArray(r.qualities) ? r.qualities : [];
  if (qualities.length > 0) {
    const list = document.createElement('div');
    list.className = 'variant-list';
    for (const q of qualities.slice(0, 7)) {
      const isSelected = activeProbe.selectedId === q.id;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `variant-row${isSelected ? ' selected' : ''}`;

      const left = document.createElement('span');
      left.className = 'variant-row-left';
      left.textContent = `${isSelected ? '●' : '○'} ${q.label || q.id}`;

      const specs = [];
      if (q.bitrateBps > 0) specs.push(formatBitrate(q.bitrateBps));
      if (q.codec) specs.push(q.codec);
      else if (q.audioCodec) specs.push(q.audioCodec);
      if (q.sizeBytes > 0) specs.push(`~${formatBytes(q.sizeBytes)}`);

      const right = document.createElement('span');
      right.className = 'variant-row-right';
      right.textContent = specs.join(' · ');

      row.appendChild(left);
      row.appendChild(right);
      row.addEventListener('click', () => {
        activeProbe.selectedId = q.id;
        renderProbePanel();
      });
      list.appendChild(row);
    }
    panel.appendChild(list);
  }

  const probeSubs = Array.isArray(r.subtitles) ? r.subtitles : [];
  const foot = document.createElement('div');
  foot.className = 'media-card-footer';

  const subInfo = document.createElement('span');
  subInfo.className = 'sub-pair-hint';
  if (probeSubs.length > 0) {
    const langs = probeSubs.slice(0, 3).map((s) => s.lang.toUpperCase()).join(', ');
    subInfo.textContent = `Subtitles: ${langs}`;
  } else {
    subInfo.textContent = 'Downloads 100% on Filger VPS';
  }

  const chosen = qualities.find((q) => q.id === activeProbe.selectedId) || qualities[0] || null;
  const sendBtn = document.createElement('button');
  sendBtn.type = 'button';
  sendBtn.className = 'btn btn-primary btn-xs';
  const sendLbl = chosen ? shortQualityLabel(chosen.id) : 'Best';
  const szHint = chosen?.sizeBytes > 0 ? ` (~${formatBytes(chosen.sizeBytes)})` : '';
  sendBtn.textContent = `Send ${sendLbl} to VPS${szHint}`;
  sendBtn.addEventListener('click', async () => {
    sendBtn.disabled = true;
    sendBtn.textContent = 'Sending...';
    const chosenId = chosen?.id || 'best';
    const isAudio = chosenId === 'audio-mp3' || chosenId === 'audio-m4a';
    const targetUrl = chosen?.url || activeProbe.url;
    const subLangs = probeSubs.length > 0 && !isAudio
      ? probeSubs.slice(0, 2).map((s) => s.lang).join(',')
      : '';
    const customName = $('optCustomName').checked ? $('customFilename').value.trim() : '';
    const res = await sendBg({
      type: 'SEND_DOWNLOAD',
      payload: {
        mount: $('destMount').value,
        targetDir: $('destDir').value.trim() || '/',
        url: targetUrl,
        engine: chosen?.url ? 'auto' : (r.engine || 'auto'),
        quality: chosen?.url ? '' : chosenId,
        audioOnly: isAudio,
        subtitleLangs: subLangs,
        subtitleAuto: probeSubs.some((s) => s.auto),
        filename: customName || (r.filename || ''),
        headers: activeProbe.headers || {},
        pageUrl: activeTab?.url || '',
        includeCookies: $('optCookies').checked,
        subtitleTargets: isAudio ? [] : getSelectedSubTargets(),
        tabId: activeTab?.id,
      },
    });
    if (res.ok) {
      sendBtn.className = 'btn btn-ok btn-xs';
      sendBtn.textContent = 'Queued!';
      showToast(`Queued ${sendLbl} on Filger server!`, 'ok');
    } else {
      sendBtn.disabled = false;
      sendBtn.textContent = `Send ${sendLbl} to VPS${szHint}`;
      showToast(res.error || 'Failed to send download', 'err');
    }
  });

  foot.appendChild(subInfo);
  foot.appendChild(sendBtn);
  panel.appendChild(foot);
}

async function runServerProbe(targetUrl, headers = {}) {
  if (!currentSettings?.serverUrl || !currentSettings?.apiToken) {
    switchTab('settings');
    showToast('Connect your Filger server first', 'err');
    return;
  }
  activeProbe = {
    url: targetUrl,
    headers,
    loading: true,
    error: '',
    result: null,
    selectedId: 'best',
    includeSubs: true,
  };
  renderProbePanel();

  const res = await sendBg({
    type: 'PROBE_URL',
    url: targetUrl,
    headers,
    pageUrl: activeTab?.url || '',
    includeCookies: $('optCookies').checked,
  });

  if (!activeProbe || activeProbe.url !== targetUrl) return;
  if (!res.ok || !res.probe) {
    activeProbe.loading = false;
    activeProbe.error = res.error || 'Server probe returned no metadata';
    renderProbePanel();
    return;
  }
  activeProbe.loading = false;
  activeProbe.result = res.probe;
  const qs = Array.isArray(res.probe.qualities) ? res.probe.qualities : [];
  const rec1080 = qs.find((q) => q.id === '1080p');
  activeProbe.selectedId = rec1080 ? '1080p' : (qs[0]?.id || 'best');
  renderProbePanel();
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
  updatePageQualityUI();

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
    const assSubs = subs.filter((s) => s.ext === 'ass' || s.ext === 'ssa');
    const pick = assSubs.length > 0 ? assSubs.slice(0, 4) : subs.slice(0, 4);
    for (const s of pick) selectedSubIds.add(s.id);
  }

  // Auto-expand the first multi-quality HLS/DASH stream once so variants are immediately visible
  if (!autoExpandedOnce) {
    const firstMulti = videos.find((v) => Array.isArray(v.variants) && v.variants.length > 1);
    if (firstMulti) {
      expandedItemIds.add(firstMulti.id);
      autoExpandedOnce = true;
    }
  }

  // Render Videos & Streams
  const mediaList = $('mediaList');
  mediaList.innerHTML = '';
  $('mediaSection').classList.toggle('hidden', videos.length === 0);
  $('mediaCountLabel').textContent = String(videos.length);

  const selectedSubs = getSelectedSubTargets();

  for (const item of videos) {
    const variants = Array.isArray(item.variants) ? item.variants : [];
    const hasVariants = variants.length > 1;
    const isExpanded = hasVariants && expandedItemIds.has(item.id);
    const chosenVarIdx = selectedVariantByItem.has(item.id)
      ? Math.min(selectedVariantByItem.get(item.id), Math.max(0, variants.length - 1))
      : 0;
    const chosenVariant = variants[chosenVarIdx] || null;

    const card = document.createElement('div');
    card.className = `media-card-rich${hasVariants ? ' has-variants' : ''}`;

    // Top row: filename + variant count toggle / file size
    const topRow = document.createElement('div');
    topRow.className = 'media-card-top';

    const title = document.createElement('div');
    title.className = 'media-title';
    title.textContent = item.suggestedName || item.filename || item.url;
    title.title = item.url;
    topRow.appendChild(title);

    if (hasVariants) {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'variant-toggle-pill';
      toggleBtn.textContent = `${variants.length} Qualities ${isExpanded ? '▲' : '▾'}`;
      toggleBtn.addEventListener('click', () => {
        if (expandedItemIds.has(item.id)) expandedItemIds.delete(item.id);
        else expandedItemIds.add(item.id);
        renderCapturedMedia(data);
      });
      topRow.appendChild(toggleBtn);
    } else if (item.size > 0 || item.estSizeBytes > 0) {
      const szTop = document.createElement('span');
      szTop.style.fontSize = '10.5px';
      szTop.style.fontWeight = '700';
      szTop.style.color = '#e2e8f0';
      szTop.style.whiteSpace = 'nowrap';
      szTop.textContent = item.size > 0 ? formatBytes(item.size) : `~${formatBytes(item.estSizeBytes)}`;
      topRow.appendChild(szTop);
    }
    card.appendChild(topRow);

    // Badges row: format, resolution/fps, codec, REF/CK, +sub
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

    const activeHeight = chosenVariant?.height || item.height || 0;
    const activeFps = chosenVariant?.fps || item.fps || 0;
    const qText = activeHeight > 0
      ? `${activeHeight >= 2160 ? '4K · 2160p' : `${activeHeight}p`}${activeFps >= 50 ? ` · ${Math.round(activeFps)}fps` : ''}`
      : (item.quality || '');

    if (qText) {
      const q = document.createElement('span');
      q.className = `badge ${activeHeight >= 2160 || qText.includes('4K') ? 'badge-res-4k' : 'badge-res-hi'}`;
      q.textContent = qText;
      meta.appendChild(q);
    }

    const vCodec = chosenVariant?.codec || item.videoCodec || '';
    const aCodec = chosenVariant?.audioCodec || item.audioCodec || '';
    if (vCodec) {
      const cb = document.createElement('span');
      cb.className = 'badge badge-codec';
      cb.textContent = aCodec ? `${vCodec} / ${aCodec}` : vCodec;
      meta.appendChild(cb);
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

    if (selectedSubs.length > 0) {
      const subBadge = document.createElement('span');
      subBadge.className = 'badge badge-ass';
      subBadge.textContent = `+${selectedSubs.length} SUB`;
      meta.appendChild(subBadge);
    }

    const hostSpan = document.createElement('span');
    hostSpan.textContent = hostOf(item.url);
    meta.appendChild(hostSpan);
    card.appendChild(meta);

    // Quality Metadata Strip (resolution, bitrate, duration, est. size)
    const activeW = chosenVariant?.width || item.width || 0;
    const activeBps = chosenVariant?.bitrateBps || item.bitrateBps || 0;
    const activeDur = item.durationSec || 0;
    const activeSz = chosenVariant?.sizeBytes || item.size || item.estSizeBytes || 0;
    const stripSpecs = [];
    if (activeW > 0 && activeHeight > 0) stripSpecs.push(`${activeW}×${activeHeight}`);
    if (activeBps > 0) stripSpecs.push(formatBitrate(activeBps));
    if (activeDur > 0) stripSpecs.push(formatDuration(activeDur));

    if (stripSpecs.length > 0 || activeSz > 0) {
      const strip = document.createElement('div');
      strip.className = 'quality-meta-strip';
      const left = document.createElement('span');
      left.textContent = stripSpecs.join('  •  ') || hostOf(item.url);
      const right = document.createElement('strong');
      right.textContent = activeSz > 0 ? `${item.size > 0 ? '' : '~'}${formatBytes(activeSz)}` : '';
      strip.appendChild(left);
      if (right.textContent) strip.appendChild(right);
      card.appendChild(strip);
    }

    // Inline Expandable Quality Variant Radio List
    if (isExpanded) {
      const vList = document.createElement('div');
      vList.className = 'variant-list';
      variants.slice(0, 6).forEach((v, vIdx) => {
        const isSel = vIdx === chosenVarIdx;
        const row = document.createElement('button');
        row.type = 'button';
        row.className = `variant-row${isSel ? ' selected' : ''}`;

        const left = document.createElement('span');
        left.className = 'variant-row-left';
        const bestTag = vIdx === 0 ? ' (Best)' : '';
        left.textContent = `${isSel ? '●' : '○'} ${v.label}${bestTag}`;

        const rightParts = [];
        if (v.bitrateBps > 0) rightParts.push(formatBitrate(v.bitrateBps));
        if (v.codec) rightParts.push(v.codec);
        if (v.sizeBytes > 0) rightParts.push(`~${formatBytes(v.sizeBytes)}`);

        const right = document.createElement('span');
        right.className = 'variant-row-right';
        right.textContent = rightParts.join(' · ');

        row.appendChild(left);
        row.appendChild(right);
        row.addEventListener('click', () => {
          selectedVariantByItem.set(item.id, vIdx);
          renderCapturedMedia(data);
        });
        vList.appendChild(row);
      });
      card.appendChild(vList);
    }

    // Footer: paired subtitle note + Probe / Copy / Send CTA
    const footer = document.createElement('div');
    footer.className = 'media-card-footer';

    const subHint = document.createElement('span');
    subHint.className = 'sub-pair-hint';
    if (selectedSubs.length > 0) {
      const firstLang = selectedSubs[0].lang && selectedSubs[0].lang !== 'und'
        ? selectedSubs[0].lang.toUpperCase()
        : selectedSubs[0].ext?.toUpperCase() || 'SUB';
      subHint.textContent = selectedSubs.length === 1
        ? `Auto-pair: ${firstLang} (.${selectedSubs[0].ext || 'vtt'})`
        : `Auto-pair: ${selectedSubs.length} subtitles`;
    } else {
      subHint.textContent = '';
    }
    footer.appendChild(subHint);

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const probeBtn = document.createElement('button');
    probeBtn.type = 'button';
    probeBtn.className = 'btn btn-ghost btn-xs';
    probeBtn.textContent = 'Probe';
    probeBtn.title = 'Inspect exact quality, codecs & size on Filger server';
    probeBtn.addEventListener('click', () => {
      runServerProbe(chosenVariant?.url || item.url, item.headers || {});
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-ghost btn-xs';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(chosenVariant?.url || item.url);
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
    const btnQLbl = chosenVariant?.height > 0
      ? (chosenVariant.height >= 2160 ? '4K' : `${chosenVariant.height}p`)
      : '';
    sendBtn.dataset.qualityLabel = btnQLbl;
    const baseTxt = btnQLbl ? `Send ${btnQLbl}` : 'Send';
    sendBtn.textContent = selectedSubIds.size > 0 ? `${baseTxt} +${selectedSubIds.size}` : baseTxt;
    sendBtn.addEventListener('click', async () => {
      const targetItem = chosenVariant?.url
        ? { ...item, url: chosenVariant.url }
        : chosenVariant?.id
          ? { ...item, selectedQuality: chosenVariant.id }
          : item;
      await handleSendItem(targetItem, sendBtn, true);
    });

    actions.appendChild(probeBtn);
    actions.appendChild(copyBtn);
    actions.appendChild(sendBtn);
    footer.appendChild(actions);
    card.appendChild(footer);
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
      quality: item.selectedQuality || '',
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
  const isAudio = selectedPageQuality === 'audio-mp3' || selectedPageQuality === 'audio-m4a';
  const res = await sendBg({
    type: 'SEND_DOWNLOAD',
    payload: {
      mount: $('destMount').value,
      targetDir: $('destDir').value.trim() || '/',
      url: activeTab.url,
      engine: 'ytdlp',
      quality: selectedPageQuality || 'best',
      audioOnly: isAudio,
      filename: customName,
      pageUrl: activeTab.url,
      includeCookies: $('optCookies').checked,
      subtitleTargets: isAudio ? [] : getSelectedSubTargets(),
      tabId: activeTab.id,
    },
  });
  btn.disabled = false;
  $('btnSendPageText').textContent = orig;
  if (res.ok) {
    showToast(`Page queued (${shortQualityLabel(selectedPageQuality)}) in Filger!`, 'ok');
  } else {
    showToast(res.error || 'Failed to send page', 'err');
  }
});

$('btnProbePage').addEventListener('click', () => {
  if (!activeTab?.url || !/^https?:\/\//i.test(activeTab.url)) {
    showToast('Active tab is not an HTTP/HTTPS page', 'err');
    return;
  }
  runServerProbe(activeTab.url, {});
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
    // Background-enrich any HLS/DASH stream whose manifest hasn't been parsed yet
    const hasUnparsed = (res.items || []).some((i) => i.category === 'stream' && !i.manifestParsed);
    if (hasUnparsed && activeTab?.id) {
      const enriched = await sendBg({ type: 'ENRICH_TAB_STREAMS', tabId: activeTab.id });
      if (enriched.ok) {
        const refreshed = await sendBg({ type: 'GET_TAB_MEDIA', tabId: activeTab.id });
        if (refreshed.ok) renderCapturedMedia(refreshed);
      }
    }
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
