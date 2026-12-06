/* Filger Media Grabber — Background Service Worker / Event Page (Chromium & Firefox MV3) */

const ext = globalThis.browser ?? globalThis.chrome;
const sessionStore = ext.storage?.session ?? ext.storage?.local;

const DEFAULT_SETTINGS = {
  serverUrl: '',
  apiToken: '',
  defaultMount: '',
  defaultTargetDir: '/',
  floatingButton: true,
  autoPairSubtitles: true,
  includeCookies: false,
  filterSegments: true,
  cachedMounts: [],
  cachedUser: null,
  cachedStatus: null,
};

const MAX_ITEMS_PER_TAB = 80;
const MAX_TRACKED_TABS = 40;
const MAX_REQ_HEADERS = 400;

const YTDLP_FRIENDLY_HOSTS = [
  'youtube.com', 'youtu.be', 'music.youtube.com',
  'bilibili.com', 'bilibili.tv',
  'tiktok.com', 'twitter.com', 'x.com',
  'vimeo.com', 'twitch.tv', 'dailymotion.com',
  'facebook.com', 'fb.watch', 'instagram.com',
  'reddit.com', 'soundcloud.com', 'nicovideo.jp',
  'rumble.com', 'odysee.com', 'kick.com',
];

const STREAM_EXTS = new Set(['m3u8', 'mpd']);
const VIDEO_EXTS = new Set(['mp4', 'mkv', 'webm', 'mov', 'm4v', 'flv', 'avi', 'ogv', 'ts']);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'flac', 'ogg', 'opus', 'aac', 'wav']);
const SUB_EXTS = new Set(['ass', 'ssa', 'vtt', 'srt']);
const SEGMENT_EXTS = new Set(['m4s', 'm4f', 'cmfv', 'cmfa', 'f4f', 'chk', 'key']);

const GENERIC_STEMS = new Set([
  'master', 'index', 'playlist', 'manifest', 'stream', 'video', 'media',
  'play', 'chunklist', 'prog_index', 'dash', 'hls', 'main', 'source',
  'file', 'download', 'get', 'watch', 'embed', 'player', 'v', 's',
]);

const KNOWN_LANGS = [
  ['indonesian', 'id'], ['bahasa', 'id'], ['indo', 'id'], ['ind', 'id'], ['id', 'id'],
  ['english', 'en'], ['eng', 'en'], ['en', 'en'],
  ['japanese', 'ja'], ['jpn', 'ja'], ['jap', 'ja'], ['ja', 'ja'],
  ['chinese', 'zh'], ['zho', 'zh'], ['chi', 'zh'], ['zh', 'zh'],
  ['korean', 'ko'], ['kor', 'ko'], ['ko', 'ko'],
  ['malay', 'ms'], ['msa', 'ms'], ['may', 'ms'], ['ms', 'ms'],
  ['spanish', 'es'], ['spa', 'es'], ['es', 'es'],
  ['french', 'fr'], ['fra', 'fr'], ['fre', 'fr'], ['fr', 'fr'],
  ['german', 'de'], ['deu', 'de'], ['ger', 'de'], ['de', 'de'],
  ['arabic', 'ar'], ['ara', 'ar'], ['ar', 'ar'],
  ['portuguese', 'pt'], ['por', 'pt'], ['pt', 'pt'],
  ['russian', 'ru'], ['rus', 'ru'], ['ru', 'ru'],
  ['vietnamese', 'vi'], ['vie', 'vi'], ['vi', 'vi'],
  ['thai', 'th'], ['tha', 'th'], ['th', 'th'],
];

let settingsCache = { ...DEFAULT_SETTINGS };
let tabMedia = new Map(); // tabId -> { pageUrl, pageTitle, items: [] }
let reqHeadersCache = new Map(); // requestId -> { Referer, Origin, 'User-Agent', Cookie }
const manifestEnrichInFlight = new Set();
let persistTimer = null;
let readyPromise = null;

// ---------------------------------------------------------------------------
// Initialization & Persistence
// ---------------------------------------------------------------------------

async function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      try {
        const stored = await ext.storage.local.get('filger_settings');
        if (stored?.filger_settings) {
          settingsCache = { ...DEFAULT_SETTINGS, ...stored.filger_settings };
        }
      } catch {
        // ignore storage read error
      }
      try {
        const sess = await sessionStore.get('filger_tab_media');
        if (sess?.filger_tab_media && typeof sess.filger_tab_media === 'object') {
          for (const [k, v] of Object.entries(sess.filger_tab_media)) {
            const tabId = Number(k);
            if (!Number.isNaN(tabId) && v && Array.isArray(v.items)) {
              tabMedia.set(tabId, v);
            }
          }
        }
      } catch {
        // ignore session cache read error
      }
    })();
  }
  return readyPromise;
}

function schedulePersistTabs() {
  if (persistTimer) return;
  persistTimer = setTimeout(async () => {
    persistTimer = null;
    try {
      // Trim to most recent MAX_TRACKED_TABS
      if (tabMedia.size > MAX_TRACKED_TABS) {
        const keys = Array.from(tabMedia.keys());
        for (let i = 0; i < keys.length - MAX_TRACKED_TABS; i++) {
          tabMedia.delete(keys[i]);
        }
      }
      const obj = {};
      for (const [k, v] of tabMedia.entries()) {
        obj[String(k)] = v;
      }
      await sessionStore.set({ filger_tab_media: obj });
    } catch {
      // ignore quota/session write errors
    }
  }, 350);
}

function normalizeServerUrl(url) {
  let u = String(url || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) {
    u = 'https://' + u;
  }
  return u.replace(/\/+$/, '');
}

function getServerOrigin() {
  try {
    if (!settingsCache.serverUrl) return '';
    return new URL(normalizeServerUrl(settingsCache.serverUrl)).origin.toLowerCase();
  } catch {
    return '';
  }
}

function isFilgerOwnUrl(rawUrl) {
  const srvOrigin = getServerOrigin();
  if (!srvOrigin || !rawUrl) return false;
  try {
    return new URL(rawUrl).origin.toLowerCase() === srvOrigin;
  } catch {
    return false;
  }
}

function isYtdlpFriendlyHost(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return YTDLP_FRIENDLY_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Media & Subtitle Classification
// ---------------------------------------------------------------------------

function extractHeader(headers, name) {
  if (!Array.isArray(headers)) return '';
  const target = name.toLowerCase();
  for (const h of headers) {
    if (h?.name && h.name.toLowerCase() === target) {
      return String(h.value || '').trim();
    }
  }
  return '';
}

function parseContentDispositionFilename(cd) {
  if (!cd) return '';
  const utf8Match = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return utf8Match[1].trim();
    }
  }
  const match = cd.match(/filename\s*=\s*("?)([^";]+)\1/i);
  return match ? match[2].trim() : '';
}

function extractUrlExtension(u) {
  const pathParts = u.pathname.split('/');
  const last = decodeSafe(pathParts[pathParts.length - 1] || '');
  const dot = last.lastIndexOf('.');
  if (dot > 0 && dot < last.length - 1) {
    const extStr = last.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (extStr.length >= 2 && extStr.length <= 5) {
      return { ext: extStr, filename: last };
    }
  }
  // Check common filename query params
  for (const key of ['filename', 'file', 'name', 'title', 'f', 'sub', 'subtitle']) {
    const val = u.searchParams.get(key);
    if (val) {
      const qDot = val.lastIndexOf('.');
      if (qDot > 0 && qDot < val.length - 1) {
        const extStr = val.slice(qDot + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
        if (extStr.length >= 2 && extStr.length <= 5) {
          return { ext: extStr, filename: val };
        }
      }
    }
  }
  return { ext: '', filename: last };
}

function decodeSafe(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function detectQualityHint(urlStr) {
  const m = urlStr.match(/(?:^|[^0-9a-z])(2160p|1440p|1080p|720p|540p|480p|360p|240p|4k|uhd|fhd|hd)(?:[^0-9a-z]|$)/i);
  if (m) return m[1].toUpperCase().replace('P', 'p');
  const dim = urlStr.match(/(?:^|[^0-9])(3840x2160|2560x1440|1920x1080|1280x720|854x480|640x360)(?:[^0-9]|$)/i);
  if (dim) {
    const h = dim[1].split('x')[1];
    return `${h}p`;
  }
  return '';
}

function detectSubtitleLang(urlStr, filename) {
  const combined = `${filename} ${urlStr}`.toLowerCase();
  // Try explicit lang query params first
  try {
    const u = new URL(urlStr);
    for (const k of ['lang', 'language', 'srclang', 'locale', 'l']) {
      const v = (u.searchParams.get(k) || '').trim().toLowerCase();
      if (v && v.length <= 16) {
        for (const [token, code] of KNOWN_LANGS) {
          if (v === token || v.startsWith(token + '-') || v.startsWith(token + '_')) {
            return code;
          }
        }
        return v.replace(/[^a-z0-9-]/g, '').slice(0, 8);
      }
    }
  } catch {
    // ignore
  }
  // Check dot/underscore/dash bounded tokens in filename or path
  const tokens = combined.split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const tok = tokens[i];
    if (SUB_EXTS.has(tok)) continue;
    for (const [match, code] of KNOWN_LANGS) {
      if (tok === match) return code;
    }
  }
  return 'und';
}

function isLikelyStoryboardVtt(urlStr, filename) {
  const s = `${filename} ${urlStr}`.toLowerCase();
  return /(thumb|thumbnail|storyboard|sprite|trickplay|preview|bif|seek|chapters?)/.test(s);
}

function isLikelyMediaSegment(u, extStr, mime, contentLength, contentRange) {
  const lowerUrl = u.href.toLowerCase();
  const lowerPath = u.pathname.toLowerCase();
  const host = u.hostname.toLowerCase();

  // Skip YouTube adaptive chunk traffic (yt-dlp handles page URL far better)
  if (host.endsWith('googlevideo.com') && lowerPath.includes('videoplayback')) {
    return true;
  }

  if (SEGMENT_EXTS.has(extStr)) return true;
  if (mime === 'video/iso.segment') return true;

  // .ts or video/mp2t segments are almost always HLS chunks
  if (extStr === 'ts' || mime === 'video/mp2t') {
    // Only keep .ts if it's clearly a large standalone transport stream (>= 15 MB)
    if (!contentLength || contentLength < 15 * 1024 * 1024) {
      return true;
    }
  }

  // Common DASH/HLS mp4 chunk patterns (init.mp4, seg_001.mp4, chunk-1.mp4)
  if (/(^|[\/_\-.])(init|seg|segment|chunk|frag|fragment|part)[_\-.]?\d*\.(mp4|m4v|m4a|webm)$/i.test(lowerPath)) {
    return true;
  }

  // Range-chunked DASH URLs with small byte slices
  if ((u.searchParams.has('range') || u.searchParams.has('bytestart') || u.searchParams.has('sq')) && contentLength > 0 && contentLength < 2 * 1024 * 1024) {
    return true;
  }

  // Tiny partial video fragments (< 300 KB) with explicit byte-range slices that don't report a large total
  if (contentRange) {
    const totalMatch = contentRange.match(/\/(\d+)$/);
    if (totalMatch) {
      const total = Number(totalMatch[1]);
      if (total > 0 && total < 256 * 1024) return true;
    }
  }

  return false;
}

function sanitizeFilenameBase(name) {
  return String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function suggestFilename(urlFilename, extStr, category, tabTitle) {
  const cleanUrlName = sanitizeFilenameBase(urlFilename);
  const dot = cleanUrlName.lastIndexOf('.');
  const stem = dot > 0 ? cleanUrlName.slice(0, dot) : cleanUrlName;
  const stemLower = stem.toLowerCase();

  const isGeneric =
    !stem ||
    stem.length < 3 ||
    GENERIC_STEMS.has(stemLower) ||
    /^[0-9a-f]{16,}$/i.test(stem) ||
    /^[a-z0-9_-]{24,}$/i.test(stem) && !stem.includes(' ');

  const targetExt = category === 'stream' ? 'mp4' : (extStr || (category === 'audio' ? 'm4a' : category === 'subtitle' ? 'vtt' : 'mp4'));

  if (!isGeneric && cleanUrlName) {
    if (category === 'stream') {
      return `${stem}.mp4`;
    }
    return dot > 0 ? cleanUrlName : `${cleanUrlName}.${targetExt}`;
  }

  if (tabTitle) {
    const cleanTitle = sanitizeFilenameBase(
      tabTitle
        .replace(/\s*[-|–—]\s*(Watch Online|Streaming|YouTube|Bilibili|Episode|Sub Indo|Anime).*$/i, '')
        .trim() || tabTitle,
    );
    if (cleanTitle.length >= 2) {
      return `${cleanTitle}.${targetExt}`;
    }
  }

  return cleanUrlName || `media.${targetExt}`;
}

function classifyResponse(rawUrl, responseHeaders, statusCode, filterSegments) {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;
  if (isFilgerOwnUrl(rawUrl)) return null;
  if (statusCode && (statusCode < 200 || statusCode >= 300)) return null;

  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }

  const contentTypeRaw = extractHeader(responseHeaders, 'content-type').toLowerCase();
  const mime = contentTypeRaw.split(';')[0].trim();
  const contentLengthStr = extractHeader(responseHeaders, 'content-length');
  const contentRange = extractHeader(responseHeaders, 'content-range');
  const contentDisp = extractHeader(responseHeaders, 'content-disposition');

  let size = Number(contentLengthStr) || 0;
  if (contentRange) {
    const m = contentRange.match(/\/(\d+)$/);
    if (m && Number(m[1]) > size) {
      size = Number(m[1]);
    }
  }

  let { ext: extStr, filename } = extractUrlExtension(u);
  const cdName = parseContentDispositionFilename(contentDisp);
  if (cdName) {
    filename = cdName;
    const dot = cdName.lastIndexOf('.');
    if (dot > 0) {
      extStr = cdName.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
    }
  }

  // 1. Subtitles (.ass, .ssa, .vtt, .srt)
  const isSubExt = SUB_EXTS.has(extStr);
  const isSubMime =
    mime === 'text/vtt' ||
    mime === 'text/x-ssa' ||
    mime === 'text/x-ass' ||
    mime === 'application/x-subrip' ||
    mime === 'text/srt' ||
    mime === 'application/x-ass';

  if (isSubExt || isSubMime) {
    const resolvedExt = isSubExt
      ? extStr
      : mime.includes('ssa')
        ? 'ssa'
        : mime.includes('ass')
          ? 'ass'
          : mime.includes('subrip') || mime.includes('srt')
            ? 'srt'
            : 'vtt';

    if (resolvedExt === 'vtt' && isLikelyStoryboardVtt(rawUrl, filename)) {
      return null;
    }

    return {
      category: 'subtitle',
      format: resolvedExt.toUpperCase(),
      ext: resolvedExt,
      mime: mime || `text/${resolvedExt}`,
      size,
      filename: filename || `subtitle.${resolvedExt}`,
      lang: detectSubtitleLang(rawUrl, filename),
      quality: '',
      engine: 'http',
    };
  }

  // 2. Streams (HLS .m3u8 & DASH .mpd)
  const isHLS =
    extStr === 'm3u8' ||
    mime === 'application/vnd.apple.mpegurl' ||
    mime === 'application/x-mpegurl' ||
    mime === 'audio/mpegurl' ||
    mime === 'audio/x-mpegurl';
  const isDASH = extStr === 'mpd' || mime === 'application/dash+xml';

  if (isHLS || isDASH) {
    const fmt = isHLS ? 'HLS' : 'DASH';
    const isMaster = /master|index|manifest|main|playlist/i.test(u.pathname) && !detectQualityHint(rawUrl);
    return {
      category: 'stream',
      format: fmt,
      ext: isHLS ? 'm3u8' : 'mpd',
      mime: mime || (isHLS ? 'application/vnd.apple.mpegurl' : 'application/dash+xml'),
      size,
      filename: filename || (isHLS ? 'master.m3u8' : 'manifest.mpd'),
      lang: '',
      quality: detectQualityHint(rawUrl) || (isMaster ? 'Master' : ''),
      engine: 'auto',
    };
  }

  // 3. Direct Videos
  const isVideoMime = mime.startsWith('video/');
  const isVideoExt = VIDEO_EXTS.has(extStr);
  if (isVideoMime || isVideoExt) {
    if (filterSegments && isLikelyMediaSegment(u, extStr, mime, size, contentRange)) {
      return null;
    }
    // Skip tiny UI animation clips (< 200 KB) unless explicitly named video file with size unknown
    if (size > 0 && size < 200 * 1024 && !isVideoExt) {
      return null;
    }
    const resolvedExt = isVideoExt
      ? extStr
      : mime.includes('webm')
        ? 'webm'
        : mime.includes('matroska')
          ? 'mkv'
          : mime.includes('quicktime')
            ? 'mov'
            : 'mp4';

    return {
      category: 'video',
      format: resolvedExt.toUpperCase(),
      ext: resolvedExt,
      mime: mime || `video/${resolvedExt}`,
      size,
      filename: filename || `video.${resolvedExt}`,
      lang: '',
      quality: detectQualityHint(rawUrl),
      engine: 'http',
    };
  }

  // 4. Direct Audio
  const isAudioMime = mime.startsWith('audio/');
  const isAudioExt = AUDIO_EXTS.has(extStr);
  if (isAudioMime || isAudioExt) {
    if (filterSegments && isLikelyMediaSegment(u, extStr, mime, size, contentRange)) {
      return null;
    }
    // Skip tiny UI click/notification sounds (< 100 KB)
    if (size > 0 && size < 100 * 1024) {
      return null;
    }
    const resolvedExt = isAudioExt
      ? extStr
      : mime.includes('mpeg')
        ? 'mp3'
        : mime.includes('ogg')
          ? 'ogg'
          : mime.includes('flac')
            ? 'flac'
            : mime.includes('wav')
              ? 'wav'
              : 'm4a';

    return {
      category: 'audio',
      format: resolvedExt.toUpperCase(),
      ext: resolvedExt,
      mime: mime || `audio/${resolvedExt}`,
      size,
      filename: filename || `audio.${resolvedExt}`,
      lang: '',
      quality: '',
      engine: 'http',
    };
  }

  return null;
}

function dedupeKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    // Collapse identical range-request fetches of the same video file
    if (u.searchParams.has('range')) {
      u.searchParams.delete('range');
    }
    return u.href;
  } catch {
    return rawUrl;
  }
}

async function addCapturedItem(tabId, item) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  await ensureReady();

  let bucket = tabMedia.get(tabId);
  if (!bucket) {
    bucket = { pageUrl: '', pageTitle: '', items: [] };
    tabMedia.set(tabId, bucket);
  }

  // Fill page metadata if missing
  if (!bucket.pageTitle || !bucket.pageUrl) {
    try {
      const tab = await ext.tabs.get(tabId);
      if (tab) {
        bucket.pageUrl = tab.url || bucket.pageUrl;
        bucket.pageTitle = tab.title || bucket.pageTitle;
      }
    } catch {
      // tab might already be closed
    }
  }

  const key = dedupeKey(item.url);
  const existingIdx = bucket.items.findIndex((it) => it.key === key);

  const enriched = {
    id: item.id || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    key,
    url: item.url,
    category: item.category,
    format: item.format,
    ext: item.ext,
    mime: item.mime || '',
    size: item.size || 0,
    filename: item.filename || '',
    suggestedName: suggestFilename(item.filename, item.ext, item.category, bucket.pageTitle),
    lang: item.lang || '',
    quality: item.quality || '',
    engine: item.engine || 'auto',
    headers: item.headers || {},
    source: item.source || 'network',
    capturedAt: Date.now(),
  };

  if (existingIdx >= 0) {
    const prev = bucket.items[existingIdx];
    bucket.items[existingIdx] = {
      ...prev,
      ...enriched,
      id: prev.id,
      size: Math.max(prev.size || 0, enriched.size || 0),
      quality: enriched.quality || prev.quality || '',
      width: enriched.width || prev.width || 0,
      height: enriched.height || prev.height || 0,
      fps: enriched.fps || prev.fps || 0,
      bitrateBps: enriched.bitrateBps || prev.bitrateBps || 0,
      videoCodec: enriched.videoCodec || prev.videoCodec || '',
      audioCodec: enriched.audioCodec || prev.audioCodec || '',
      durationSec: enriched.durationSec || prev.durationSec || 0,
      estSizeBytes: enriched.estSizeBytes || prev.estSizeBytes || 0,
      variants: Array.isArray(prev.variants) && prev.variants.length > 0 ? prev.variants : (enriched.variants || []),
      manifestParsed: !!prev.manifestParsed,
      headers: { ...(prev.headers || {}), ...(enriched.headers || {}) },
    };
  } else {
    bucket.items.unshift(enriched);
    if (bucket.items.length > MAX_ITEMS_PER_TAB) {
      bucket.items.length = MAX_ITEMS_PER_TAB;
    }
  }

  const savedItem = existingIdx >= 0 ? bucket.items[existingIdx] : bucket.items[0];
  schedulePersistTabs();
  updateTabBadge(tabId);

  if (savedItem && savedItem.category === 'stream' && !savedItem.manifestParsed) {
    enrichStreamManifest(tabId, savedItem.id).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Lightweight HLS (.m3u8) & DASH (.mpd) Quality Metadata Parser
// ---------------------------------------------------------------------------

function friendlyCodecName(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'none') return '';
  if (s.startsWith('avc1') || s.startsWith('h264') || s.includes('avc')) return 'H.264';
  if (s.startsWith('hev1') || s.startsWith('hvc1') || s.startsWith('hevc') || s.includes('h265')) return 'HEVC';
  if (s.startsWith('vp09') || s.startsWith('vp9')) return 'VP9';
  if (s.startsWith('vp08') || s.startsWith('vp8')) return 'VP8';
  if (s.startsWith('av01') || s.startsWith('av1')) return 'AV1';
  if (s.startsWith('mp4a') || s.startsWith('aac')) return 'AAC';
  if (s.startsWith('opus')) return 'Opus';
  if (s.startsWith('vorbis')) return 'Vorbis';
  if (s.startsWith('mp3')) return 'MP3';
  if (s.startsWith('ac-3') || s.startsWith('ec-3') || s.startsWith('ac3')) return 'AC3';
  return s.split('.')[0].toUpperCase();
}

function parseCodecPair(codecsAttr) {
  let videoCodec = '';
  let audioCodec = '';
  for (const part of String(codecsAttr || '').split(',')) {
    const name = friendlyCodecName(part);
    if (!name) continue;
    if (['H.264', 'HEVC', 'VP9', 'VP8', 'AV1'].includes(name)) {
      if (!videoCodec) videoCodec = name;
    } else if (['AAC', 'Opus', 'Vorbis', 'MP3', 'AC3'].includes(name)) {
      if (!audioCodec) audioCodec = name;
    }
  }
  return { videoCodec, audioCodec };
}

function parseIsoDurationSec(iso) {
  const m = String(iso || '').match(/PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?/i);
  if (!m) return 0;
  return (parseFloat(m[1] || '0') * 3600) + (parseFloat(m[2] || '0') * 60) + parseFloat(m[3] || '0');
}

function parseFrameRate(raw) {
  const s = String(raw || '').trim();
  if (!s) return 0;
  if (s.includes('/')) {
    const [a, b] = s.split('/').map(Number);
    if (a > 0 && b > 0 && a / b <= 240) return Math.round((a / b) * 100) / 100;
    return 0;
  }
  const n = parseFloat(s);
  return n > 0 && n <= 240 ? Math.round(n * 100) / 100 : 0;
}

function formatQualityBadge(height, fps) {
  if (!height || height <= 0) return '';
  const base = height >= 2160 ? '4K' : `${height}p`;
  return fps >= 50 ? `${base} · ${Math.round(fps)}fps` : base;
}

function parseHlsPlaylistMetadata(text, baseUrl) {
  const lines = String(text || '').split(/\r?\n/);
  const variants = [];
  let durationSec = 0;
  let pending = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const val = parseFloat(line.slice(8).split(',')[0]);
      if (val > 0) durationSec += val;
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrStr = line.slice('#EXT-X-STREAM-INF:'.length);
      const attrs = {};
      const re = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
      let m;
      while ((m = re.exec(attrStr)) !== null) {
        attrs[m[1]] = m[3] !== undefined ? m[3] : (m[4] || '');
      }
      let width = 0;
      let height = 0;
      if (attrs.RESOLUTION && attrs.RESOLUTION.includes('x')) {
        const [w, h] = attrs.RESOLUTION.toLowerCase().split('x').map((v) => parseInt(v, 10) || 0);
        width = w;
        height = h;
      }
      const bitrateBps = parseInt(attrs['AVERAGE-BANDWIDTH'] || attrs.BANDWIDTH || '0', 10) || 0;
      const fps = parseFrameRate(attrs['FRAME-RATE']);
      const { videoCodec, audioCodec } = parseCodecPair(attrs.CODECS);
      const label = height > 0
        ? `${height >= 2160 ? '4K 2160p' : `${height}p`}${fps >= 50 ? ` · ${Math.round(fps)}fps` : ''}`
        : bitrateBps > 0
          ? `${(bitrateBps / 1e6).toFixed(1)} Mbps`
          : 'Stream';

      pending = {
        id: height > 0 ? `${height}p` : `v${variants.length + 1}`,
        label,
        width,
        height,
        fps,
        bitrateBps,
        codec: videoCodec,
        audioCodec,
        url: '',
      };
      continue;
    }

    if (line.startsWith('#')) continue;
    if (pending) {
      try {
        pending.url = new URL(line, baseUrl).href;
      } catch {
        pending.url = line;
      }
      variants.push(pending);
      pending = null;
    }
  }

  variants.sort((a, b) => (b.height - a.height) || (b.bitrateBps - a.bitrateBps));
  // Deduplicate identical height + nearly identical bitrate variants
  const deduped = [];
  const seen = new Set();
  for (const v of variants) {
    const k = `${v.height}-${Math.round(v.bitrateBps / 150000)}-${v.codec}`;
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(v);
  }
  return { variants: deduped, durationSec: Math.round(durationSec) };
}

function parseDashManifestMetadata(text) {
  const str = String(text || '');
  const durMatch = str.match(/mediaPresentationDuration="([^"]+)"/i);
  const durationSec = durMatch ? Math.round(parseIsoDurationSec(durMatch[1])) : 0;
  const variants = [];
  const seen = new Set();
  const repRe = /<Representation\b([^>]+)>/gi;
  let m;
  while ((m = repRe.exec(str)) !== null) {
    const attrs = m[1];
    const getAttr = (name) => {
      const am = attrs.match(new RegExp(`${name}="([^"]*)"`, 'i'));
      return am ? am[1] : '';
    };
    const height = parseInt(getAttr('height'), 10) || 0;
    const width = parseInt(getAttr('width'), 10) || 0;
    if (height <= 0) continue;
    const bitrateBps = parseInt(getAttr('bandwidth'), 10) || 0;
    const fps = parseFrameRate(getAttr('frameRate'));
    const { videoCodec, audioCodec } = parseCodecPair(getAttr('codecs'));
    const k = `${height}-${Math.round(bitrateBps / 150000)}-${videoCodec}`;
    if (seen.has(k)) continue;
    seen.add(k);
    variants.push({
      id: `${height}p`,
      label: `${height >= 2160 ? '4K 2160p' : `${height}p`}${fps >= 50 ? ` · ${Math.round(fps)}fps` : ''}`,
      width,
      height,
      fps,
      bitrateBps,
      codec: videoCodec,
      audioCodec,
      sizeBytes: durationSec > 0 && bitrateBps > 0 ? Math.round((durationSec * bitrateBps) / 8) : 0,
      url: '',
    });
  }
  variants.sort((a, b) => (b.height - a.height) || (b.bitrateBps - a.bitrateBps));
  return { variants, durationSec };
}

async function enrichStreamManifest(tabId, itemId) {
  await ensureReady();
  const bucket = tabMedia.get(tabId);
  if (!bucket) return;
  const idx = bucket.items.findIndex((it) => it.id === itemId);
  if (idx < 0) return;
  const item = bucket.items[idx];
  if (!item || item.manifestParsed || (item.format !== 'HLS' && item.format !== 'DASH')) return;
  if (manifestEnrichInFlight.has(item.key)) return;
  manifestEnrichInFlight.add(item.key);

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5500);
    const resp = await fetch(item.url, {
      method: 'GET',
      credentials: 'include',
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return;
    const text = (await resp.text()).slice(0, 512 * 1024);
    const parsed = item.format === 'HLS' || text.includes('#EXTM3U')
      ? parseHlsPlaylistMetadata(text, resp.url || item.url)
      : parseDashManifestMetadata(text);

    // If HLS master playlist has variants, optionally inspect first variant playlist for total duration
    let durationSec = parsed.durationSec || 0;
    if (item.format === 'HLS' && durationSec <= 0 && parsed.variants.length > 0 && parsed.variants[0].url) {
      try {
        const c2 = new AbortController();
        const t2 = setTimeout(() => c2.abort(), 3500);
        const r2 = await fetch(parsed.variants[0].url, { credentials: 'include', signal: c2.signal });
        clearTimeout(t2);
        if (r2.ok) {
          const subText = (await r2.text()).slice(0, 512 * 1024);
          durationSec = parseHlsPlaylistMetadata(subText, r2.url || parsed.variants[0].url).durationSec || 0;
        }
      } catch {
        // ignore secondary duration fetch errors
      }
    }

    const variants = (parsed.variants || []).map((v) => ({
      ...v,
      sizeBytes: v.sizeBytes || (durationSec > 0 && v.bitrateBps > 0 ? Math.round((durationSec * v.bitrateBps) / 8) : 0),
    }));
    const top = variants[0] || null;

    const latestBucket = tabMedia.get(tabId);
    if (!latestBucket) return;
    const latestIdx = latestBucket.items.findIndex((it) => it.id === itemId);
    if (latestIdx < 0) return;
    const cur = latestBucket.items[latestIdx];
    latestBucket.items[latestIdx] = {
      ...cur,
      manifestParsed: true,
      variants,
      durationSec: durationSec || cur.durationSec || 0,
      width: top?.width || cur.width || 0,
      height: top?.height || cur.height || 0,
      fps: top?.fps || cur.fps || 0,
      bitrateBps: top?.bitrateBps || cur.bitrateBps || 0,
      videoCodec: top?.codec || cur.videoCodec || '',
      audioCodec: top?.audioCodec || cur.audioCodec || '',
      estSizeBytes: top?.sizeBytes || cur.estSizeBytes || 0,
      quality: top ? (formatQualityBadge(top.height, top.fps) || cur.quality) : cur.quality,
    };
    schedulePersistTabs();
  } catch {
    // Manifest might require different CORS/headers; user can still use Server Probe
  } finally {
    manifestEnrichInFlight.delete(item.key);
  }
}

async function updateTabBadge(tabId) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const bucket = tabMedia.get(tabId);
  const count = bucket ? bucket.items.length : 0;
  try {
    await ext.action.setBadgeText({
      tabId,
      text: count > 0 ? (count > 99 ? '99+' : String(count)) : '',
    });
    if (count > 0) {
      await ext.action.setBadgeBackgroundColor({ tabId, color: '#3B82F6' });
      if (ext.action.setBadgeTextColor) {
        await ext.action.setBadgeTextColor({ tabId, color: '#FFFFFF' });
      }
    }
  } catch {
    // ignore if tab closed
  }
}

async function flashSuccessBadge(tabId) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  try {
    await ext.action.setBadgeText({ tabId, text: 'OK' });
    await ext.action.setBadgeBackgroundColor({ tabId, color: '#10B981' });
    setTimeout(() => updateTabBadge(tabId), 2200);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Network Sniffer Listeners (Chrome/Edge/Brave & Firefox compatible)
// ---------------------------------------------------------------------------

function ensureRefererFormat(raw) {
  if (!raw || !/^https?:\/\//i.test(raw)) return '';
  try {
    const u = new URL(raw);
    if (!u.pathname || u.pathname === '') u.pathname = '/';
    return u.href;
  } catch {
    return raw;
  }
}

function onBeforeSendHeaders(details) {
  if (details.tabId < 0 || !details.requestHeaders) return;
  const prev = reqHeadersCache.get(details.requestId) || {};
  const captured = { ...prev };
  for (const h of details.requestHeaders) {
    if (!h?.name || !h.value) continue;
    const low = h.name.toLowerCase();
    if (low === 'referer') captured.Referer = h.value;
    else if (low === 'origin') captured.Origin = h.value;
    else if (low === 'user-agent') captured['User-Agent'] = h.value;
    else if (low === 'cookie') captured.Cookie = h.value;
    else if (low === 'authorization') captured.Authorization = h.value;
    else if (low === 'accept') captured.Accept = h.value;
    else if (low === 'accept-language') captured['Accept-Language'] = h.value;
  }
  if (Object.keys(captured).length > 0) {
    reqHeadersCache.set(details.requestId, captured);
    if (reqHeadersCache.size > MAX_REQ_HEADERS) {
      const oldest = reqHeadersCache.keys().next().value;
      reqHeadersCache.delete(oldest);
    }
  }
}

async function onHeadersReceived(details) {
  if (details.tabId < 0) return;
  if (details.method && details.method.toUpperCase() !== 'GET' && details.method.toUpperCase() !== 'HEAD') {
    return;
  }
  await ensureReady();

  // Keep reqHeadersCache intact across 301/302 redirects; cleaned up in onCompleted/onErrorOccurred.
  const reqHdrs = reqHeadersCache.get(details.requestId) || {};

  const classified = classifyResponse(
    details.url,
    details.responseHeaders,
    details.statusCode,
    settingsCache.filterSegments !== false,
  );
  if (!classified) return;

  // Preserve exact browser headers; when player is inside a cross-origin iframe,
  // derive Referer/Origin from Origin or details.documentUrl/initiator (never outer pageUrl).
  const headers = { ...reqHdrs };
  const initiator = details.documentUrl || details.initiator || '';
  if (!headers.Origin && /^https?:\/\//i.test(initiator)) {
    try {
      const initOrigin = new URL(initiator).origin;
      const reqOrigin = new URL(details.url).origin;
      if (initOrigin !== reqOrigin) {
        headers.Origin = initOrigin;
      }
    } catch {
      // ignore invalid URL
    }
  }
  if (!headers.Referer) {
    if (headers.Origin && /^https?:\/\//i.test(headers.Origin)) {
      headers.Referer = ensureRefererFormat(headers.Origin);
    } else if (/^https?:\/\//i.test(initiator)) {
      headers.Referer = ensureRefererFormat(initiator);
    }
  }

  await addCapturedItem(details.tabId, {
    ...classified,
    url: details.url,
    headers,
    source: 'network',
  });
}

function cleanupReqHeaders(details) {
  if (details?.requestId) {
    reqHeadersCache.delete(details.requestId);
  }
}

function registerWebRequestListeners() {
  if (!ext.webRequest) return;
  const filter = { urls: ['http://*/*', 'https://*/*'] };

  try {
    ext.webRequest.onBeforeSendHeaders.addListener(onBeforeSendHeaders, filter, ['requestHeaders', 'extraHeaders']);
  } catch {
    try {
      ext.webRequest.onBeforeSendHeaders.addListener(onBeforeSendHeaders, filter, ['requestHeaders']);
    } catch {
      // webRequest unavailable
    }
  }

  try {
    ext.webRequest.onHeadersReceived.addListener(onHeadersReceived, filter, ['responseHeaders', 'extraHeaders']);
  } catch {
    try {
      ext.webRequest.onHeadersReceived.addListener(onHeadersReceived, filter, ['responseHeaders']);
    } catch {
      // webRequest unavailable
    }
  }

  try {
    ext.webRequest.onCompleted.addListener(cleanupReqHeaders, filter);
    ext.webRequest.onErrorOccurred.addListener(cleanupReqHeaders, filter);
  } catch {
    // ignore
  }
}

registerWebRequestListeners();

// Clean up tab captures when navigating to a genuinely different page or closing tab
ext.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  await ensureReady();
  const bucket = tabMedia.get(tabId);
  if (changeInfo.title && bucket) {
    bucket.pageTitle = changeInfo.title;
    for (const item of bucket.items) {
      item.suggestedName = suggestFilename(item.filename, item.ext, item.category, changeInfo.title);
    }
    schedulePersistTabs();
  }
  if (changeInfo.status === 'loading' && changeInfo.url) {
    if (bucket && bucket.pageUrl) {
      try {
        const prev = new URL(bucket.pageUrl);
        const next = new URL(changeInfo.url);
        if (prev.origin !== next.origin || prev.pathname !== next.pathname || prev.search !== next.search) {
          tabMedia.set(tabId, { pageUrl: changeInfo.url, pageTitle: tab?.title || '', items: [] });
          schedulePersistTabs();
          updateTabBadge(tabId);
        }
      } catch {
        tabMedia.set(tabId, { pageUrl: changeInfo.url, pageTitle: tab?.title || '', items: [] });
        schedulePersistTabs();
        updateTabBadge(tabId);
      }
    } else if (bucket) {
      bucket.pageUrl = changeInfo.url;
    }
  }
});

ext.tabs.onRemoved.addListener(async (tabId) => {
  await ensureReady();
  if (tabMedia.delete(tabId)) {
    schedulePersistTabs();
  }
});

// ---------------------------------------------------------------------------
// Filger API Client
// ---------------------------------------------------------------------------

async function filgerFetch(path, init = {}, overrideSettings = null) {
  await ensureReady();
  const cfg = overrideSettings ? { ...settingsCache, ...overrideSettings } : settingsCache;
  const base = normalizeServerUrl(cfg.serverUrl);
  const token = String(cfg.apiToken || '').trim();

  if (!base) throw new Error('Filger Server URL is not configured. Open Settings to connect.');
  if (!token) throw new Error('Filger API Token is not configured. Generate one in Filger -> Downloads -> Browser Extension.');

  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let res;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`Connection timed out reaching ${base}`);
    }
    throw new Error(`Cannot reach Filger server at ${base}: ${err?.message || 'network error'}`);
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const msg = data?.error || `Filger returned HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

function buildSafeRequestHeaders(capturedHeaders, pageUrl, includeCookies) {
  const out = {};
  if (capturedHeaders?.Referer) {
    out.Referer = capturedHeaders.Referer;
  } else if (capturedHeaders?.Origin && /^https?:\/\//i.test(capturedHeaders.Origin)) {
    out.Referer = ensureRefererFormat(capturedHeaders.Origin);
  } else if (pageUrl && /^https?:\/\//i.test(pageUrl)) {
    out.Referer = pageUrl;
  }

  if (capturedHeaders?.Origin) out.Origin = capturedHeaders.Origin;
  if (capturedHeaders?.['User-Agent']) out['User-Agent'] = capturedHeaders['User-Agent'];
  if (capturedHeaders?.Accept) out.Accept = capturedHeaders.Accept;
  if (capturedHeaders?.['Accept-Language']) out['Accept-Language'] = capturedHeaders['Accept-Language'];
  if (includeCookies) {
    if (capturedHeaders?.Cookie) out.Cookie = capturedHeaders.Cookie;
    if (capturedHeaders?.Authorization) out.Authorization = capturedHeaders.Authorization;
  }
  return out;
}

async function sendDownloadToFilger(payload) {
  await ensureReady();
  let mount = payload.mount || settingsCache.defaultMount;
  const targetDir = (payload.targetDir || settingsCache.defaultTargetDir || '/').trim() || '/';

  // If no mount saved yet, try fetching mounts and picking first writable mount
  if (!mount) {
    const mRes = await filgerFetch('/api/v1/mounts');
    const writable = (mRes?.mounts || []).find((m) => !m.readOnly && (m.permissions ? m.permissions.write : true));
    if (!writable) {
      throw new Error('No writable mount found in Filger. Choose a default mount in Settings.');
    }
    mount = writable.id;
    settingsCache.defaultMount = mount;
    settingsCache.cachedMounts = mRes.mounts || [];
    await ext.storage.local.set({ filger_settings: settingsCache });
  }

  const includeCookies = payload.includeCookies ?? settingsCache.includeCookies;
  const headers = buildSafeRequestHeaders(payload.headers, payload.pageUrl, includeCookies);

  const body = {
    mount,
    targetDir,
    url: payload.url,
    engine: payload.engine || 'auto',
    filename: payload.filename || '',
    headers,
  };
  if (payload.quality) body.quality = String(payload.quality);
  if (payload.audioOnly) body.audioOnly = true;
  if (payload.subtitleLangs) body.subtitleLangs = String(payload.subtitleLangs);
  if (payload.subtitleAuto) body.subtitleAuto = true;

  if (Array.isArray(payload.subtitleTargets) && payload.subtitleTargets.length > 0) {
    body.subtitleTargets = payload.subtitleTargets.map((s) => ({
      lang: s.lang || 'und',
      url: s.url,
      ext: s.ext ? (s.ext.startsWith('.') ? s.ext : `.${s.ext}`) : '',
    }));
  }
  if (payload.subtitleUrl) {
    body.subtitleUrl = payload.subtitleUrl;
  }

  const res = await filgerFetch('/api/v1/downloads', {
    method: 'POST',
    body: JSON.stringify(body),
  });

  if (typeof payload.tabId === 'number') {
    flashSuccessBadge(payload.tabId);
  }
  return res;
}

function showNotification(title, message) {
  if (!ext.notifications) return;
  try {
    ext.notifications.create({
      type: 'basic',
      iconUrl: ext.runtime.getURL('icons/icon128.png'),
      title,
      message,
    });
  } catch {
    // ignore notification permission errors
  }
}

// ---------------------------------------------------------------------------
// Context Menus (Right-Click Integration)
// ---------------------------------------------------------------------------

function setupContextMenus() {
  if (!ext.contextMenus) return;
  ext.contextMenus.removeAll(() => {
    const items = [
      { id: 'filger-send-link', title: 'Download Link with Filger', contexts: ['link'] },
      { id: 'filger-send-media', title: 'Download Media with Filger', contexts: ['video', 'audio', 'image'] },
      { id: 'filger-send-page', title: 'Send Page to Filger (yt-dlp)', contexts: ['page'] },
    ];
    for (const item of items) {
      try {
        ext.contextMenus.create(item);
      } catch {
        // ignore duplicate errors
      }
    }
  });
}

ext.runtime.onInstalled.addListener(() => setupContextMenus());
if (ext.runtime.onStartup) {
  ext.runtime.onStartup.addListener(() => setupContextMenus());
}
setupContextMenus();

if (ext.contextMenus?.onClicked) {
  ext.contextMenus.onClicked.addListener(async (info, tab) => {
    await ensureReady();
    const tabId = tab?.id;
    let url = '';
    let engine = 'auto';
    let filename = '';

    if (info.menuItemId === 'filger-send-link') {
      url = info.linkUrl || '';
    } else if (info.menuItemId === 'filger-send-media') {
      url = info.srcUrl || '';
    } else if (info.menuItemId === 'filger-send-page') {
      url = info.pageUrl || tab?.url || '';
      engine = 'ytdlp';
    }

    if (!url || !/^https?:\/\//i.test(url)) {
      showNotification('Filger Grabber', 'Cannot send non-HTTP URL (try clicking the Filger toolbar icon to pick the captured HLS/DASH stream).');
      return;
    }

    // Auto-pair captured subtitles from the same tab if sending video/media
    let subtitleTargets = [];
    if (info.menuItemId === 'filger-send-media' && settingsCache.autoPairSubtitles && typeof tabId === 'number') {
      const bucket = tabMedia.get(tabId);
      if (bucket) {
        subtitleTargets = bucket.items
          .filter((i) => i.category === 'subtitle')
          .slice(0, 4)
          .map((s) => ({ lang: s.lang || 'und', url: s.url, ext: s.ext }));
      }
    }

    try {
      const res = await sendDownloadToFilger({
        url,
        engine,
        filename,
        pageUrl: info.pageUrl || tab?.url || '',
        subtitleTargets,
        tabId,
      });
      const savedName = res?.download?.filename || url;
      const subNote = subtitleTargets.length > 0 ? ` (+${subtitleTargets.length} subtitle)` : '';
      showNotification('Queued in Filger', `${savedName}${subNote}`);
    } catch (err) {
      showNotification('Filger Download Failed', err?.message || 'Unknown error');
    }
  });
}

// ---------------------------------------------------------------------------
// Runtime Message Hub (Popup <-> Background <-> Content Script)
// ---------------------------------------------------------------------------

ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then((res) => sendResponse({ ok: true, ...res }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true; // keep message channel open for async response
});

async function handleMessage(msg, sender) {
  await ensureReady();
  const type = msg?.type;

  switch (type) {
    case 'GET_SETTINGS': {
      return { settings: { ...settingsCache } };
    }

    case 'SAVE_SETTINGS': {
      const next = {
        ...settingsCache,
        ...(msg.settings || {}),
      };
      next.serverUrl = normalizeServerUrl(next.serverUrl);
      next.apiToken = String(next.apiToken || '').trim();
      next.defaultTargetDir = String(next.defaultTargetDir || '/').trim() || '/';
      settingsCache = next;
      await ext.storage.local.set({ filger_settings: settingsCache });
      return { settings: { ...settingsCache } };
    }

    case 'TEST_CONNECTION': {
      const override = {
        serverUrl: normalizeServerUrl(msg.serverUrl ?? settingsCache.serverUrl),
        apiToken: String(msg.apiToken ?? settingsCache.apiToken).trim(),
      };
      const [meRes, mountsRes, statusRes] = await Promise.all([
        filgerFetch('/api/v1/auth/me', {}, override),
        filgerFetch('/api/v1/mounts', {}, override),
        filgerFetch('/api/v1/downloads/status', {}, override),
      ]);

      const mounts = mountsRes?.mounts || [];
      let defaultMount = msg.defaultMount ?? settingsCache.defaultMount;
      const writable = mounts.filter((m) => !m.readOnly && (m.permissions ? m.permissions.write : true));
      if (!writable.some((m) => m.id === defaultMount)) {
        defaultMount = writable[0]?.id || '';
      }

      settingsCache = {
        ...settingsCache,
        ...override,
        defaultMount,
        cachedMounts: mounts,
        cachedUser: meRes?.user || null,
        cachedStatus: statusRes?.status || null,
      };
      await ext.storage.local.set({ filger_settings: settingsCache });
      return {
        user: meRes?.user || null,
        mounts,
        status: statusRes?.status || null,
        settings: { ...settingsCache },
      };
    }

    case 'LIST_DIRS': {
      const mount = msg.mount || settingsCache.defaultMount;
      const dirPath = msg.path || '/';
      if (!mount) return { nodes: [] };
      const q = new URLSearchParams({ mount, path: dirPath });
      const res = await filgerFetch(`/api/v1/fs/tree?${q.toString()}`);
      return { nodes: res?.nodes || [] };
    }

    case 'GET_TAB_MEDIA': {
      const tabId = typeof msg.tabId === 'number' ? msg.tabId : sender?.tab?.id;
      let tab = null;
      if (typeof tabId === 'number') {
        try {
          tab = await ext.tabs.get(tabId);
        } catch {
          // ignore
        }
      }
      const bucket = typeof tabId === 'number' ? tabMedia.get(tabId) : null;
      const pageUrl = tab?.url || bucket?.pageUrl || '';
      const pageTitle = tab?.title || bucket?.pageTitle || '';
      const items = bucket ? bucket.items : [];
      return {
        tabId,
        pageUrl,
        pageTitle,
        isFilgerOwn: isFilgerOwnUrl(pageUrl),
        isYtdlpFriendly: isYtdlpFriendlyHost(pageUrl),
        items,
        settings: { ...settingsCache },
      };
    }

    case 'CLEAR_TAB_MEDIA': {
      const tabId = msg.tabId;
      if (typeof tabId === 'number') {
        const prev = tabMedia.get(tabId);
        tabMedia.set(tabId, { pageUrl: prev?.pageUrl || '', pageTitle: prev?.pageTitle || '', items: [] });
        schedulePersistTabs();
        updateTabBadge(tabId);
      }
      return { cleared: true };
    }

    case 'DOM_MEDIA_DISCOVERED': {
      const tabId = sender?.tab?.id;
      if (typeof tabId !== 'number' || !Array.isArray(msg.items)) return { added: 0 };
      const pageUrl = sender?.tab?.url || msg.pageUrl || '';
      if (isFilgerOwnUrl(pageUrl)) return { added: 0 };
      let added = 0;
      for (const raw of msg.items) {
        if (!raw?.url || !/^https?:\/\//i.test(raw.url)) continue;
        if (isFilgerOwnUrl(raw.url)) continue;
        const classified = classifyResponse(raw.url, [], 200, settingsCache.filterSegments !== false);
        const item = classified || (raw.category ? {
          category: raw.category,
          format: (raw.ext || raw.category).toUpperCase(),
          ext: raw.ext || (raw.category === 'subtitle' ? 'vtt' : 'mp4'),
          mime: raw.mime || '',
          size: 0,
          filename: raw.label || '',
          lang: raw.lang || detectSubtitleLang(raw.url, raw.label || ''),
          quality: detectQualityHint(raw.url),
          engine: 'auto',
        } : null);
        if (!item) continue;
        if (raw.lang && (!item.lang || item.lang === 'und')) {
          item.lang = raw.lang;
        }
        await addCapturedItem(tabId, {
          ...item,
          url: raw.url,
          headers: pageUrl ? { Referer: pageUrl } : {},
          source: 'dom',
        });
        added++;
      }
      return { added };
    }

    case 'SEND_DOWNLOAD': {
      const res = await sendDownloadToFilger({
        ...msg.payload,
        tabId: msg.payload?.tabId ?? sender?.tab?.id,
      });
      return { result: res };
    }

    case 'PROBE_URL': {
      const includeCookies = msg.includeCookies ?? settingsCache.includeCookies;
      const headers = buildSafeRequestHeaders(msg.headers, msg.pageUrl, includeCookies);
      const res = await filgerFetch('/api/v1/downloads/probe', {
        method: 'POST',
        body: JSON.stringify({
          url: msg.url,
          headers,
        }),
      });
      return { probe: res?.probe || null };
    }

    case 'ENRICH_TAB_STREAMS': {
      const tabId = typeof msg.tabId === 'number' ? msg.tabId : sender?.tab?.id;
      const bucket = typeof tabId === 'number' ? tabMedia.get(tabId) : null;
      if (bucket) {
        const targets = bucket.items
          .filter((i) => i.category === 'stream' && !i.manifestParsed)
          .slice(0, 4);
        await Promise.all(targets.map((it) => enrichStreamManifest(tabId, it.id)));
      }
      return { items: bucket ? bucket.items : [] };
    }

    case 'GET_QUEUE': {
      const res = await filgerFetch('/api/v1/downloads');
      return {
        downloads: res?.downloads || [],
        status: res?.status || null,
      };
    }

    case 'CONTROL_DOWNLOAD': {
      const { id, action } = msg;
      if (!id || !action) throw new Error('missing download id or action');
      if (action === 'delete') {
        const res = await filgerFetch(`/api/v1/downloads/${encodeURIComponent(id)}`, { method: 'DELETE' });
        return { result: res };
      }
      const res = await filgerFetch(`/api/v1/downloads/${encodeURIComponent(id)}/${encodeURIComponent(action)}`, {
        method: 'POST',
      });
      return { result: res };
    }

    case 'OPEN_FILGER': {
      const base = normalizeServerUrl(settingsCache.serverUrl);
      if (!base) throw new Error('Filger Server URL not set');
      const target = msg.path ? `${base}${msg.path}` : base;
      await ext.tabs.create({ url: target });
      return { opened: true };
    }

    default:
      throw new Error(`Unknown message type: ${type}`);
  }
}
