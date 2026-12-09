import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ASS from 'assjs';
import Hls from 'hls.js';
import {
  ArrowLeft,
  Check,
  Folder,
  FolderOpen,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Settings,
  Subtitles,
  Type,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type { FileEntry, QualityOption, SubtitleFont, SubtitleTrack, TrickplayMeta, VideoInfo } from '../../api/types';
import { extractAssFontNames, matchAssFonts, mergeSubtitleFonts, toCssFontFamilyString } from '../../utils/assFonts';
import { formatBitrate, formatDuration } from '../../utils/format';

interface VideoPlayerProps {
  mountId?: string;
  filePath: string;
  fileName: string;
  publicShareToken?: string;
}

const SMART_AUTO_STORAGE_KEY = 'filger_video_smart_auto';

function loadSmartAutoPref(): boolean {
  try {
    return window.localStorage.getItem(SMART_AUTO_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function detectSmartInitialQuality(info: VideoInfo): string {
  const qualities = info.qualities;
  const first = qualities[0];
  if (!first) return 'original';

  const conn = (navigator as unknown as {
    connection?: { effectiveType?: string; downlink?: number; saveData?: boolean };
  }).connection;
  const isMobile = window.innerWidth < 768;
  const verySlow =
    conn?.saveData === true ||
    conn?.effectiveType === '2g' ||
    conn?.effectiveType === '3g' ||
    (typeof conn?.downlink === 'number' && conn.downlink > 0 && conn.downlink < 2.5);

  if (verySlow && qualities.some((q) => q.id === '360p')) return '360p';

  // Prefer zero-CPU Direct Play / Smart Remux whenever available so Desktop & fast WiFi start
  // instantaneously. Only auto-downscale on mobile when the source is 4K or >6 Mbps.
  if (first.mode === 'direct' || first.mode === 'remux') {
    const heavyForMobile = isMobile && (info.height > 1080 || info.bitrateKbps > 6000);
    if (heavyForMobile && qualities.some((q) => q.id === '480p')) return '480p';
    return first.id;
  }

  // If the original stream itself requires full transcoding, start at 720p on mobile to keep startup snappy.
  if (isMobile && qualities.some((q) => q.id === '720p')) return '720p';
  return first.id;
}

function buildHLSPlaylistURL(baseUrl: string, startSec: number, prevQuality?: string): string {
  const sep = baseUrl.includes('?') ? '&' : '?';
  const params = new URLSearchParams();
  if (startSec > 1) params.set('start', String(Math.floor(startSec)));
  if (prevQuality) params.set('prev', prevQuality);
  const qs = params.toString();
  return qs ? `${baseUrl}${sep}${qs}` : baseUrl;
}

export function VideoPlayer({ mountId, filePath, fileName, publicShareToken }: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const assContainerRef = useRef<HTMLDivElement>(null);
  const assInstanceRef = useRef<ASS | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);

  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [trickplay, setTrickplay] = useState<TrickplayMeta | null>(null);
  const [rawUrl, setRawUrl] = useState('');
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [fallbackNotice, setFallbackNotice] = useState('');

  const [selectedQuality, setSelectedQuality] = useState<string>('original');
  const [smartAuto, setSmartAuto] = useState<boolean>(loadSmartAutoPref);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);

  const toggleSmartAuto = useCallback(() => {
    setSmartAuto((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SMART_AUTO_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);

  const [activeSubId, setActiveSubId] = useState<string>('off');
  const [subMenuOpen, setSubMenuOpen] = useState(false);
  const [customSubtitles, setCustomSubtitles] = useState<SubtitleTrack[]>([]);
  const [extraFonts, setExtraFonts] = useState<SubtitleFont[]>([]);
  const [fontStatus, setFontStatus] = useState<{
    requested: number;
    matchedFamilies: number;
    loadedFaces: number;
    loadedNames: string[];
    missingNames: string[];
  } | null>(null);
  const [subPickerOpen, setSubPickerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<'subtitle' | 'fonts'>('subtitle');
  const [subPickerDir, setSubPickerDir] = useState('/');
  const [subPickerEntries, setSubPickerEntries] = useState<FileEntry[]>([]);
  const [subPickerLoading, setSubPickerLoading] = useState(false);
  const [subPickerError, setSubPickerError] = useState('');
  const [loadingFontFolder, setLoadingFontFolder] = useState(false);
  const [assRenderMode, setAssRenderMode] = useState<'styled' | 'vtt'>('styled');
  const [assFallbackVtt, setAssFallbackVtt] = useState(false);
  const fontBufferCacheRef = useRef<Map<string, { buf: ArrayBuffer; mime: string }>>(new Map());
  const customSubFontsCacheRef = useRef<Map<string, SubtitleFont[]>>(new Map());

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [switchingQuality, setSwitchingQuality] = useState(false);
  const hideTimerRef = useRef<number | null>(null);
  const directFallbackTriedRef = useRef('');
  const fallbackTimerRef = useRef<number | null>(null);

  const showFallbackNotice = useCallback((msg: string) => {
    setFallbackNotice(msg);
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
    }
    fallbackTimerRef.current = window.setTimeout(() => {
      setFallbackNotice('');
      fallbackTimerRef.current = null;
    }, 7000);
  }, []);

  // Hover / Touch Scrubber Preview State
  const [hoverState, setHoverState] = useState<{
    time: number;
    percent: number;
    px: number;
    trackWidth: number;
  } | null>(null);

  // Load video metadata, quality ladder, subtitles & trickplay
  useEffect(() => {
    let active = true;
    setLoadingInfo(true);
    setErrorMsg('');
    setFallbackNotice('');
    setCustomSubtitles([]);
    setExtraFonts([]);
    setFontStatus(null);
    setSubPickerOpen(false);
    fontBufferCacheRef.current.clear();
    customSubFontsCacheRef.current.clear();
    directFallbackTriedRef.current = '';

    const fetcher = publicShareToken
      ? api.publicShareVideoInfo(publicShareToken, filePath)
      : api.videoInfo(mountId || '', filePath);

    fetcher
      .then((res) => {
        if (!active) return;
        setInfo(res.video);
        setTrickplay(res.trickplay);
        setRawUrl(res.rawUrl);
        setDuration(res.video.duration || 0);

        const directOpt = res.video.qualities.find((q) => q.mode === 'direct');
        const initialQ = smartAuto
          ? detectSmartInitialQuality(res.video)
          : directOpt?.id || res.video.qualities[0]?.id || 'original';
        setSelectedQuality(initialQ);

        if (res.video.subtitles.length > 0) {
          setActiveSubId(res.video.subtitles[0].id);
        } else {
          setActiveSubId('off');
        }
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : 'Failed to inspect video');
      })
      .finally(() => {
        if (active) setLoadingInfo(false);
      });

    return () => {
      active = false;
    };
  }, [mountId, filePath, publicShareToken]);

  // Poll trickplay sprite readiness if still generating in background
  useEffect(() => {
    if (!trickplay || trickplay.ready || !trickplay.generating) return;
    let alive = true;
    const timer = setInterval(async () => {
      try {
        const res = publicShareToken
          ? await api.publicShareTrickplay(publicShareToken, filePath)
          : await api.videoTrickplay(mountId || '', filePath);
        if (alive && res.trickplay.ready) {
          setTrickplay(res.trickplay);
          clearInterval(timer);
        }
      } catch {
        // ignore transient poll error
      }
    }, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [trickplay, mountId, filePath, publicShareToken]);

  const activeQualityObj = useMemo(
    () => info?.qualities.find((q) => q.id === selectedQuality) || info?.qualities[0] || null,
    [info, selectedQuality],
  );

  const activeKeyRef = useRef('');
  const activeModeRef = useRef<string>('direct');
  useEffect(() => {
    activeKeyRef.current = info?.key || '';
  }, [info]);
  useEffect(() => {
    activeModeRef.current = activeQualityObj?.mode || 'direct';
  }, [activeQualityObj]);

  const stopActiveTranscode = useCallback(
    (quality = '') => {
      const key = activeKeyRef.current;
      if (!key) return;
      if (publicShareToken) {
        api.publicShareVideoStop(publicShareToken, key, quality);
      } else {
        api.videoStop(key, quality);
      }
    },
    [publicShareToken],
  );

  // Attach media source (Direct Play or hls.js) while preserving playback timestamp!
  const attachSource = useCallback(
    (qualityOpt: QualityOption, resumeTime: number, shouldPlay: boolean, prevQuality?: string) => {
      const video = videoRef.current;
      if (!video) return;

      setErrorMsg('');
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }

      const restorePosition = () => {
        if (resumeTime > 0.5) {
          try {
            video.currentTime = resumeTime;
          } catch {
            // ignore
          }
        }
        video.playbackRate = speed;
        setSwitchingQuality(false);
        if (shouldPlay) {
          video.play().catch(() => {});
        }
      };

      if (qualityOpt.mode === 'direct') {
        if (prevQuality) {
          stopActiveTranscode(prevQuality);
        }
        video.src = qualityOpt.playlistUrl || rawUrl;
        video.load();
        video.addEventListener('loadedmetadata', restorePosition, { once: true });
        return;
      }

      const playlistUrl = buildHLSPlaylistURL(qualityOpt.playlistUrl, resumeTime, prevQuality);

      // HLS stream via hls.js (or native Safari HLS)
      if (Hls.isSupported()) {
        const hls = new Hls({
          startPosition: resumeTime > 0.5 ? resumeTime : 0,
          enableWorker: true,
          lowLatencyMode: false,
          maxBufferLength: 16,
          maxMaxBufferLength: 30,
          maxBufferHole: 0.5,
          nudgeMaxRetry: 5,
          fragLoadingTimeOut: 30000,
          fragLoadingMaxRetry: 4,
          xhrSetup: (xhr) => {
            xhr.withCredentials = true;
          },
        });
        hlsRef.current = hls;
        hls.loadSource(playlistUrl);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          restorePosition();
        });
        hls.on(Hls.Events.ERROR, (_ev, data) => {
          if (data.fatal) {
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              hls.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
            } else {
              setSwitchingQuality(false);
              setErrorMsg('Stream playback error; try switching quality or Original.');
            }
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = playlistUrl;
        video.load();
        video.addEventListener('loadedmetadata', restorePosition, { once: true });
      } else {
        // Fallback to raw direct stream
        video.src = rawUrl;
        video.load();
        video.addEventListener('loadedmetadata', restorePosition, { once: true });
      }
    },
    [rawUrl, speed, stopActiveTranscode],
  );

  // Initial attachment once video metadata resolves
  const initializedForKey = useRef('');
  useEffect(() => {
    if (!info || !activeQualityObj) return;
    if (initializedForKey.current === info.key) return;
    initializedForKey.current = info.key;
    attachSource(activeQualityObj, 0, true);
  }, [info, activeQualityObj, attachSource]);

  useEffect(() => {
    return () => {
      if (fallbackTimerRef.current !== null) {
        window.clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (activeModeRef.current !== 'direct') {
        stopActiveTranscode();
      }
    };
  }, [stopActiveTranscode]);

  // Switch quality preserving exact currentTime
  const handleSelectQuality = (opt: QualityOption) => {
    if (opt.id === selectedQuality) {
      setQualityMenuOpen(false);
      return;
    }
    const prevQ = selectedQuality;
    const video = videoRef.current;
    const savedTime = video ? video.currentTime : currentTime;
    const wasPlaying = video ? !video.paused : playing;
    setErrorMsg('');
    setFallbackNotice('');
    setSwitchingQuality(true);
    setSelectedQuality(opt.id);
    setQualityMenuOpen(false);
    attachSource(opt, savedTime, wasPlaying, prevQ);
  };

  // Automatic fallback if browser natively rejects Direct Play container/codec
  const handleVideoError = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const video = e.currentTarget;
      const errCode = video.error?.code;
      if (!errCode || errCode === 1) return; // MEDIA_ERR_ABORTED
      if (!info || activeQualityObj?.mode !== 'direct') return;

      if (errCode === 2) {
        setSwitchingQuality(false);
        setErrorMsg('Network error while streaming video.');
        return;
      }

      // MEDIA_ERR_DECODE (3) or MEDIA_ERR_SRC_NOT_SUPPORTED (4)
      const fallbackOpt =
        info.qualities.find((q) => q.id === 'remux' || q.id === 'transcode') ||
        info.qualities.find((q) => q.mode !== 'direct');

      if (fallbackOpt && directFallbackTriedRef.current !== info.key) {
        directFallbackTriedRef.current = info.key;
        const savedTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        setSwitchingQuality(true);
        setSelectedQuality(fallbackOpt.id);
        showFallbackNotice(
          `Direct Play unsupported by browser for this format — switched to ${
            fallbackOpt.mode === 'remux' ? 'Smart Remux' : 'HLS Transcode'
          }.`,
        );
        attachSource(fallbackOpt, savedTime, true);
        return;
      }

      setSwitchingQuality(false);
      if (fallbackOpt) {
        setErrorMsg('This browser cannot Direct Play this format; switch to Smart Remux or HLS in Quality settings.');
      } else {
        setErrorMsg(
          `This browser cannot Direct Play this video format${info.container ? ` (${info.container})` : ''}. Install FFmpeg on the server or download the file to play locally.`,
        );
      }
    },
    [info, activeQualityObj, attachSource, showFallbackNotice],
  );

  const allSubtitles = useMemo(() => {
    const base = info?.subtitles || [];
    if (customSubtitles.length === 0) return base;
    const seen = new Set(base.map((s) => s.relPath));
    return [...base, ...customSubtitles.filter((s) => !seen.has(s.relPath))];
  }, [info, customSubtitles]);

  const allSubtitleFonts = useMemo(
    () => mergeSubtitleFonts(info?.subtitleFonts, extraFonts),
    [info, extraFonts],
  );

  const activeSubtitle = useMemo(
    () => allSubtitles.find((s) => s.id === activeSubId) || null,
    [allSubtitles, activeSubId],
  );
  const isAssTrack = activeSubtitle ? activeSubtitle.format === 'ass' || activeSubtitle.format === 'ssa' : false;
  const useStyledAss = isAssTrack && assRenderMode === 'styled' && !assFallbackVtt;

  const parentDirOfPath = useCallback((p: string) => {
    const cleaned = (p || '/').replace(/\/+$/, '');
    const idx = cleaned.lastIndexOf('/');
    if (idx <= 0) return '/';
    return cleaned.slice(0, idx);
  }, []);

  const loadSubPickerDir = useCallback(
    async (targetDir: string, mode: 'subtitle' | 'fonts' = 'subtitle') => {
      if (!mountId) return;
      setSubPickerLoading(true);
      setSubPickerError('');
      try {
        const res = await api.listDir({ mount: mountId, path: targetDir || '/' });
        setSubPickerDir(res.path || '/');
        const filtered = (res.entries || []).filter((entry) => {
          if (entry.isDir) return true;
          const ext = (entry.ext || '').toLowerCase();
          if (mode === 'fonts') {
            return ext === '.ttf' || ext === '.otf' || ext === '.woff' || ext === '.woff2' || ext === '.ttc' || ext === '.otc';
          }
          return ext === '.ass' || ext === '.ssa' || ext === '.srt' || ext === '.vtt';
        });
        setSubPickerEntries(filtered);
      } catch (err) {
        setSubPickerError(err instanceof Error ? err.message : 'Failed to browse folder');
      } finally {
        setSubPickerLoading(false);
      }
    },
    [mountId],
  );

  const openSubPicker = useCallback(() => {
    if (!mountId || publicShareToken) return;
    setSubMenuOpen(false);
    setQualityMenuOpen(false);
    setPickerMode('subtitle');
    setSubPickerOpen(true);
    loadSubPickerDir(parentDirOfPath(filePath), 'subtitle');
  }, [mountId, publicShareToken, loadSubPickerDir, parentDirOfPath, filePath]);

  const openFontPicker = useCallback(() => {
    if (!mountId || publicShareToken) return;
    setSubMenuOpen(false);
    setQualityMenuOpen(false);
    setPickerMode('fonts');
    setSubPickerOpen(true);
    loadSubPickerDir(parentDirOfPath(filePath), 'fonts');
  }, [mountId, publicShareToken, loadSubPickerDir, parentDirOfPath, filePath]);

  const handleUseFontFolder = useCallback(
    async (targetDir: string) => {
      if (!mountId || publicShareToken) return;
      setLoadingFontFolder(true);
      setSubPickerError('');
      try {
        const res = await api.videoDiscoverFonts(mountId, targetDir || '/');
        const found = res.fonts || [];
        if (found.length === 0) {
          setSubPickerError('No .ttf / .otf / .woff / .woff2 / .ttc font files found in this folder.');
          return;
        }
        setExtraFonts((prev) => mergeSubtitleFonts(prev, found));
        setSubPickerOpen(false);
      } catch (err) {
        setSubPickerError(err instanceof Error ? err.message : 'Failed to scan font folder');
      } finally {
        setLoadingFontFolder(false);
      }
    },
    [mountId, publicShareToken],
  );

  const handlePickSubtitleFile = useCallback((entry: FileEntry) => {
    const ext = (entry.ext || '').toLowerCase().replace(/^\./, '');
    const format = ext || 'srt';
    const trackId = `custom:${entry.path}`;
    const folderLabel = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) || '/' : '/';
    const newTrack: SubtitleTrack = {
      id: trackId,
      label: entry.name,
      lang: 'und',
      fileName: entry.name,
      relPath: entry.path,
      format,
    };
    setCustomSubtitles((prev) => {
      if (prev.some((t) => t.relPath === entry.path)) return prev;
      return [...prev, newTrack];
    });
    const existing = info?.subtitles.find((s) => s.relPath === entry.path);
    setAssFallbackVtt(false);
    if (format === 'ass' || format === 'ssa') {
      setAssRenderMode('styled');
    }
    setActiveSubId(existing ? existing.id : trackId);
    setSubPickerOpen(false);
    void folderLabel;
  }, [info]);

  useEffect(() => {
    setAssFallbackVtt(false);
  }, [activeSubId]);

  // Mount & sync Full Styled ASS/SSA renderer (assjs) with external font preloading & WebVTT fallback
  useEffect(() => {
    if (assInstanceRef.current) {
      try {
        assInstanceRef.current.destroy();
      } catch {
        // ignore cleanup error
      }
      assInstanceRef.current = null;
    }

    if (!useStyledAss || !activeSubtitle) {
      setFontStatus(null);
      return;
    }
    const video = videoRef.current;
    const container = assContainerRef.current;
    if (!video || !container) return;

    const controller = new AbortController();
    const rawSubUrl = publicShareToken
      ? api.publicShareSubtitleUrl(publicShareToken, activeSubtitle.relPath, true)
      : api.videoSubtitleUrl(mountId || '', activeSubtitle.relPath, true);

    let rafId: number | null = null;
    let detachReadyListeners: (() => void) | null = null;
    let detachSeekListener: (() => void) | null = null;
    let fontStyleEl: HTMLStyleElement | null = null;
    const createdBlobUrls: string[] = [];

    const cleanupRegisteredFonts = () => {
      if (fontStyleEl) {
        fontStyleEl.remove();
        fontStyleEl = null;
      }
      for (const url of createdBlobUrls) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore revoke error
        }
      }
      createdBlobUrls.length = 0;
    };

    const fetchCustomSubFonts = async (): Promise<SubtitleFont[]> => {
      if (!activeSubtitle.id.startsWith('custom:') || !mountId || publicShareToken) {
        return [];
      }
      const cached = customSubFontsCacheRef.current.get(activeSubtitle.relPath);
      if (cached) return cached;
      try {
        const res = await api.videoDiscoverFonts(mountId, activeSubtitle.relPath);
        const found = res.fonts || [];
        customSubFontsCacheRef.current.set(activeSubtitle.relPath, found);
        return found;
      } catch {
        return [];
      }
    };

    const preloadMatchedFonts = async (assContent: string, candidateFonts: SubtitleFont[]) => {
      const requested = extractAssFontNames(assContent);
      const matchRes = matchAssFonts(requested, candidateFonts);
      if (matchRes.matched.length === 0 || typeof document === 'undefined') {
        return {
          requested: requested.length,
          matchedFamilies: 0,
          loadedFaces: 0,
          loadedNames: [] as string[],
          missingNames: matchRes.missing,
        };
      }

      const fetchFontAsset = async (font: SubtitleFont): Promise<{ buf: ArrayBuffer; mime: string }> => {
        const cacheKey = `${font.relPath}#${font.collectionIndex || 0}`;
        const cached = fontBufferCacheRef.current.get(cacheKey);
        if (cached) return cached;

        const fontUrl = publicShareToken
          ? api.publicShareFontUrl(publicShareToken, font.relPath, font.collectionIndex || 0)
          : api.videoFontUrl(mountId || '', font.relPath, font.collectionIndex || 0);
        const res = await fetch(fontUrl, { credentials: 'include', signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        const mime = (res.headers.get('content-type') || 'font/ttf').split(';')[0].trim();
        const asset = { buf, mime };
        fontBufferCacheRef.current.set(cacheKey, asset);
        return asset;
      };

      // Fetch unique matched font binaries in parallel and create Blob URLs for standard CSS @font-face rules.
      // Using CSS @font-face guarantees 1:1 family-name matching with assjs's `font-family:"<fn>"` across
      // Chrome, Firefox, and Safari (including spaces, leading digits, CJK, and `@` vertical font names).
      const uniqueFonts = new Map<string, SubtitleFont>();
      for (const group of matchRes.matched) {
        for (const font of group.fonts) {
          uniqueFonts.set(font.id, font);
        }
      }

      const blobUrlByFontId = new Map<string, string>();
      await Promise.allSettled(
        Array.from(uniqueFonts.values()).map(async (font) => {
          try {
            const { buf, mime } = await fetchFontAsset(font);
            if (controller.signal.aborted) return;
            const blobUrl = URL.createObjectURL(new Blob([buf], { type: mime }));
            createdBlobUrls.push(blobUrl);
            blobUrlByFontId.set(font.id, blobUrl);
          } catch (err) {
            if (!controller.signal.aborted) {
              console.warn(`Failed to fetch subtitle font ${font.fileName}:`, err);
            }
          }
        }),
      );

      if (controller.signal.aborted) {
        cleanupRegisteredFonts();
        return {
          requested: requested.length,
          matchedFamilies: 0,
          loadedFaces: 0,
          loadedNames: [] as string[],
          missingNames: requested,
        };
      }

      const cssRules: string[] = [];
      const loadChecks: { requestedName: string; descriptor: string }[] = [];

      for (const group of matchRes.matched) {
        const cssFamily = toCssFontFamilyString(group.requestedName);
        for (const font of group.fonts) {
          const blobUrl = blobUrlByFontId.get(font.id);
          if (!blobUrl) continue;
          const weight = font.weight || 400;
          const style = font.italic ? 'italic' : 'normal';
          cssRules.push(
            `@font-face{font-family:${cssFamily};src:url("${blobUrl}");font-weight:${weight};font-style:${style};font-display:block;}`,
          );
          loadChecks.push({
            requestedName: group.requestedName,
            descriptor: `${style} ${weight} 16px ${cssFamily}`,
          });
        }
      }

      if (cssRules.length === 0) {
        return {
          requested: requested.length,
          matchedFamilies: 0,
          loadedFaces: 0,
          loadedNames: [] as string[],
          missingNames: requested,
        };
      }

      const styleEl = document.createElement('style');
      styleEl.setAttribute('data-filger-ass-fonts', '1');
      styleEl.textContent = cssRules.join('\n');
      document.head.appendChild(styleEl);
      fontStyleEl = styleEl;

      const loadedFamilySet = new Set<string>();
      const loadedFaceSet = new Set<FontFace>();

      if (document.fonts && typeof document.fonts.load === 'function') {
        const loadJobs = loadChecks.map(async (chk) => {
          try {
            const faces = await document.fonts.load(chk.descriptor);
            if (controller.signal.aborted) return;
            for (const f of faces) {
              if (f.status === 'loaded') {
                loadedFaceSet.add(f);
                loadedFamilySet.add(chk.requestedName);
              }
            }
          } catch (err) {
            if (!controller.signal.aborted) {
              console.warn(`Failed to decode subtitle font ${chk.requestedName}:`, err);
            }
          }
        });

        let timeoutId: number | null = null;
        const timeoutPromise = new Promise<void>((resolve) => {
          timeoutId = window.setTimeout(resolve, 8000);
        });
        await Promise.race([Promise.allSettled(loadJobs), timeoutPromise]);
        if (timeoutId !== null) window.clearTimeout(timeoutId);
      } else {
        for (const chk of loadChecks) {
          loadedFamilySet.add(chk.requestedName);
        }
      }

      const loadedNames = Array.from(loadedFamilySet);
      const missingNames = requested.filter((name) => !loadedFamilySet.has(name));
      return {
        requested: requested.length,
        matchedFamilies: loadedNames.length,
        loadedFaces: loadedFaceSet.size || (loadedNames.length > 0 ? loadChecks.length : 0),
        loadedNames,
        missingNames,
      };
    };

    Promise.all([
      fetch(rawSubUrl, { credentials: 'include', signal: controller.signal }).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      }),
      fetchCustomSubFonts(),
    ])
      .then(async ([content, customSubFonts]) => {
        if (controller.signal.aborted || !videoRef.current || !assContainerRef.current) return;

        // Preload matching custom font files BEFORE constructing ASS so assjs measures true font metrics.
        const candidateFonts = mergeSubtitleFonts(allSubtitleFonts, customSubFonts);
        const status = await preloadMatchedFonts(content, candidateFonts);
        if (controller.signal.aborted || !videoRef.current || !assContainerRef.current) {
          cleanupRegisteredFonts();
          return;
        }
        setFontStatus(status);

        const v = videoRef.current;
        let mounted = false;

        const clearReadyListeners = () => {
          v.removeEventListener('loadedmetadata', tryMountAss);
          v.removeEventListener('loadeddata', tryMountAss);
          v.removeEventListener('canplay', tryMountAss);
          v.removeEventListener('resize', tryMountAss);
        };
        detachReadyListeners = clearReadyListeners;

        const onSeeked = () => {
          const inst = assInstanceRef.current;
          if (!inst) return;
          inst.delay = inst.delay;
          if (!v.paused && !v.ended) {
            v.dispatchEvent(new Event('playing'));
          }
        };

        const tryMountAss = () => {
          if (mounted || controller.signal.aborted || !videoRef.current || !assContainerRef.current) return;
          const vid = videoRef.current;
          const host = assContainerRef.current;
          if (vid.readyState < 1 || vid.videoWidth <= 0 || vid.clientWidth <= 0) return;

          mounted = true;
          clearReadyListeners();

          if (assInstanceRef.current) {
            try {
              assInstanceRef.current.destroy();
            } catch {
              // ignore cleanup error
            }
            assInstanceRef.current = null;
          }
          try {
            const instance = new ASS(content, vid, {
              container: host,
              resampling: 'video_height',
            });
            assInstanceRef.current = instance;

            // assjs only starts its frame callback loop on 'play'/'playing' events.
            // If playback already started (autoplay, switching tracks, or toggling Simple VTT -> Styled),
            // kick off the render loop immediately so cues advance and clear properly.
            if (!vid.paused && !vid.ended) {
              vid.dispatchEvent(new Event('playing'));
            }
          } catch (err) {
            console.warn('Styled ASS renderer failed, falling back to WebVTT:', err);
            setAssFallbackVtt(true);
          }
        };

        v.addEventListener('seeked', onSeeked);
        detachSeekListener = () => v.removeEventListener('seeked', onSeeked);

        if (v.readyState >= 1 && v.videoWidth > 0 && v.clientWidth > 0) {
          tryMountAss();
        } else {
          v.addEventListener('loadedmetadata', tryMountAss);
          v.addEventListener('loadeddata', tryMountAss);
          v.addEventListener('canplay', tryMountAss);
          v.addEventListener('resize', tryMountAss);
          rafId = window.requestAnimationFrame(() => tryMountAss());
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        console.warn('Styled ASS renderer failed, falling back to WebVTT:', err);
        setAssFallbackVtt(true);
      });

    return () => {
      controller.abort();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      if (detachReadyListeners) {
        detachReadyListeners();
      }
      if (detachSeekListener) {
        detachSeekListener();
      }
      if (assInstanceRef.current) {
        try {
          assInstanceRef.current.destroy();
        } catch {
          // ignore cleanup error
        }
        assInstanceRef.current = null;
      }
      cleanupRegisteredFonts();
    };
  }, [useStyledAss, activeSubtitle, mountId, publicShareToken, allSubtitleFonts]);

  // Sync native HTML5 <track> mode (hidden whenever styled ASS overlay is active to prevent double captions)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks = video.textTracks;
    for (let i = 0; i < tracks.length; i++) {
      const tr = tracks[i];
      const match = allSubtitles[i];
      tr.mode = !useStyledAss && match && match.id === activeSubId ? 'showing' : 'hidden';
    }
  }, [activeSubId, allSubtitles, useStyledAss]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }, []);

  const seekBy = useCallback((delta: number) => {
    const v = videoRef.current;
    if (!v) return;
    const maxDur = duration || v.duration || 0;
    v.currentTime = Math.max(0, Math.min(maxDur, v.currentTime + delta));
  }, [duration]);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!el) return;

    const fsEl = doc.fullscreenElement || doc.webkitFullscreenElement;
    if (!fsEl) {
      if (el.requestFullscreen) {
        el.requestFullscreen().catch(() => {
          v?.webkitEnterFullscreen?.();
        });
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      } else if (v?.webkitEnterFullscreen) {
        // iOS Safari fallback where div.requestFullscreen is unavailable
        v.webkitEnterFullscreen();
      }
    } else {
      if (doc.exitFullscreen) {
        doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
      }
    }
  }, []);

  useEffect(() => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    const onFs = () => {
      const active = !!(doc.fullscreenElement || doc.webkitFullscreenElement);
      setIsFullscreen(active);
      setControlsVisible(true);
    };
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs);
    };
  }, []);

  // Auto-hide floating HUD & cursor after inactivity while playing in fullscreen
  const bumpControlsVisibility = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (isFullscreen && playing && !qualityMenuOpen && !subMenuOpen && !subPickerOpen && !hoverState) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 2800);
    }
  }, [isFullscreen, playing, qualityMenuOpen, subMenuOpen, subPickerOpen, hoverState]);

  useEffect(() => {
    if (!isFullscreen || !playing || qualityMenuOpen || subMenuOpen || subPickerOpen || hoverState) {
      setControlsVisible(true);
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      return;
    }
    bumpControlsVisibility();
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [isFullscreen, playing, qualityMenuOpen, subMenuOpen, subPickerOpen, hoverState, bumpControlsVisibility]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      switch (e.key) {
        case ' ':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          seekBy(-5);
          break;
        case 'ArrowRight':
          e.preventDefault();
          seekBy(5);
          break;
        case 'f':
        case 'F':
          e.preventDefault();
          toggleFullscreen();
          break;
        case 'm':
        case 'M':
          e.preventDefault();
          if (videoRef.current) {
            videoRef.current.muted = !videoRef.current.muted;
            setMuted(videoRef.current.muted);
          }
          break;
        case 'q':
        case 'Q':
          e.preventDefault();
          setQualityMenuOpen((v) => !v);
          break;
        case 'c':
        case 'C':
          if (allSubtitles.length) {
            e.preventDefault();
            setActiveSubId((cur) => (cur === 'off' ? allSubtitles[0].id : 'off'));
          }
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, seekBy, toggleFullscreen, allSubtitles]);

  // Scrubber hover / touch calculation
  const computeScrubFromClientX = (clientX: number) => {
    const el = scrubberRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const px = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const percent = rect.width > 0 ? px / rect.width : 0;
    const totalDur = duration || videoRef.current?.duration || 0;
    return {
      time: percent * totalDur,
      percent,
      px,
      trackWidth: rect.width,
    };
  };

  const handleScrubSeek = (clientX: number) => {
    const calc = computeScrubFromClientX(clientX);
    if (!calc || !videoRef.current) return;
    videoRef.current.currentTime = calc.time;
    setCurrentTime(calc.time);
  };

  // Compute CSS sprite offset for 16:9 hover thumbnail box
  const spriteStyle = useMemo(() => {
    if (!hoverState || !trickplay?.ready || !trickplay.spriteUrl) return null;
    const idx = Math.max(
      0,
      Math.min(
        trickplay.frameCount - 1,
        Math.floor(hoverState.time / Math.max(0.5, trickplay.intervalSec)),
      ),
    );
    const col = idx % trickplay.cols;
    const row = Math.floor(idx / trickplay.cols);
    const displayW = 200;
    const displayH = 112;
    const scaleX = displayW / trickplay.tileWidth;
    const scaleY = displayH / trickplay.tileHeight;
    return {
      width: `${displayW}px`,
      height: `${displayH}px`,
      backgroundImage: `url(${trickplay.spriteUrl})`,
      backgroundSize: `${trickplay.cols * trickplay.tileWidth * scaleX}px ${trickplay.rows * trickplay.tileHeight * scaleY}px`,
      backgroundPosition: `-${col * displayW}px -${row * displayH}px`,
    };
  }, [hoverState, trickplay]);

  const effectiveDuration = duration || videoRef.current?.duration || 0;
  const playedPct = effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;
  const bufferedPct = effectiveDuration > 0 ? Math.min(100, (bufferedEnd / effectiveDuration) * 100) : 0;

  const badgeText = useMemo(() => {
    if (!activeQualityObj) return 'Loading...';
    if (activeQualityObj.mode === 'direct') {
      return activeQualityObj.height > 0 ? `Direct Play • ${activeQualityObj.height}p` : 'Direct Play';
    }
    if (activeQualityObj.mode === 'remux') {
      const res = activeQualityObj.height > 0 ? ` • ${activeQualityObj.height}p` : '';
      return `Smart Remux${res} • 0% Video CPU`;
    }
    const tierLabel =
      activeQualityObj.id === 'transcode' || activeQualityObj.id === 'original'
        ? activeQualityObj.height > 0
          ? `${activeQualityObj.height}p`
          : 'Original'
        : activeQualityObj.id;
    const enc = info?.activeEncoder && info.activeEncoder !== 'libx264' ? ` • ${info.activeEncoder.toUpperCase()}` : '';
    return `HLS Transcode • ${tierLabel}${enc}`;
  }, [activeQualityObj, info]);

  const qualityButtonLabel = useMemo(() => {
    if (selectedQuality === 'original') {
      return info?.height ? `${info.height}p` : 'Direct';
    }
    if (selectedQuality === 'remux') {
      return info?.height ? `${info.height}p Remux` : 'Remux';
    }
    if (selectedQuality === 'transcode') {
      return info?.height ? `${info.height}p HLS` : 'HLS';
    }
    return selectedQuality;
  }, [selectedQuality, info]);

  const hudVisible = !isFullscreen || controlsVisible || !playing || qualityMenuOpen || subMenuOpen || subPickerOpen || !!hoverState;

  return (
    <div
      ref={containerRef}
      onMouseMove={isFullscreen ? bumpControlsVisibility : undefined}
      onTouchStart={isFullscreen ? bumpControlsVisibility : undefined}
      className={
        isFullscreen
          ? `relative w-screen h-screen bg-black text-white select-none overflow-hidden ${hudVisible ? '' : 'cursor-none'}`
          : 'relative flex flex-col w-full h-full bg-black text-white select-none'
      }
    >
      {/* Top Status Strip inside Player (floating overlay in Fullscreen) */}
      <div
        className={
          isFullscreen
            ? `absolute inset-x-0 top-0 z-20 flex flex-wrap items-center justify-between gap-2 px-5 pt-4 pb-10 bg-gradient-to-b from-black/85 via-black/45 to-transparent text-xs transition-opacity duration-300 ${
                hudVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`
            : 'flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5 bg-[#09090B] border-b border-[#1D1D22] text-xs'
        }
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11.5px] font-medium truncate text-zinc-200">{fileName}</span>
          {info && info.width > 0 && (
            <span className="hidden sm:inline font-mono-code text-[10px] text-zinc-500">
              {info.width}×{info.height} · {info.videoCodec.toUpperCase()}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[5px] font-mono-code text-[10px] font-semibold ${
              activeQualityObj?.mode === 'direct'
                ? 'bg-[#0B1E17] border border-[#00E599]/40 text-[#00E599]'
                : 'bg-violet-500/15 border border-violet-500/35 text-violet-300'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                activeQualityObj?.mode === 'direct' ? 'bg-[#00E599]' : 'bg-violet-400'
              }`}
            />
            {badgeText}
          </span>
          {allSubtitles.length > 0 && (
            <span
              title={
                useStyledAss && fontStatus && fontStatus.requested > 0
                  ? `ASS fonts (${fontStatus.matchedFamilies}/${fontStatus.requested}): ${
                      fontStatus.loadedNames.join(', ') || 'none'
                    }${fontStatus.missingNames.length ? ` · Fallback: ${fontStatus.missingNames.join(', ')}` : ''}`
                  : undefined
              }
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] bg-[#0B1E17] border border-[#00E599]/35 text-[#00E599] font-mono-code text-[10px] font-semibold"
            >
              {useStyledAss
                ? fontStatus && fontStatus.loadedFaces > 0
                  ? `ASS Styled · ${fontStatus.loadedFaces} font${fontStatus.loadedFaces > 1 ? 's' : ''}`
                  : 'ASS Styled'
                : `CC (${allSubtitles.length})`}
            </span>
          )}
        </div>
      </div>

      {/* Video Stage */}
      <div
        className={
          isFullscreen
            ? 'relative w-full h-full bg-black flex items-center justify-center overflow-hidden'
            : 'relative flex-1 bg-black flex items-center justify-center min-h-[240px] overflow-hidden'
        }
      >
        <div
          className={
            isFullscreen
              ? 'relative w-full h-full'
              : 'relative w-full h-[56vh] sm:h-[65vh] min-h-[240px]'
          }
        >
          <video
            ref={videoRef}
            onClick={() => {
              togglePlay();
              if (isFullscreen) bumpControlsVisibility();
            }}
            onDoubleClick={toggleFullscreen}
            onError={handleVideoError}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              setCurrentTime(v.currentTime);
              if (v.buffered.length > 0) {
                setBufferedEnd(v.buffered.end(v.buffered.length - 1));
              }
            }}
            onDurationChange={(e) => {
              if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
                setDuration(e.currentTarget.duration);
              }
            }}
            playsInline
            preload="auto"
            crossOrigin="use-credentials"
            className={
              isFullscreen
                ? `w-full h-full max-w-none max-h-none object-contain ${hudVisible ? 'cursor-pointer' : 'cursor-none'}`
                : 'w-full h-full object-contain cursor-pointer'
            }
          >
            {allSubtitles.map((sub) => (
              <track
                key={sub.id}
                kind="subtitles"
                label={sub.label}
                srcLang={sub.lang}
                src={
                  publicShareToken
                    ? api.publicShareSubtitleUrl(publicShareToken, sub.relPath)
                    : api.videoSubtitleUrl(mountId || '', sub.relPath)
                }
                default={!useStyledAss && sub.id === activeSubId}
              />
            ))}
          </video>
          <div
            ref={assContainerRef}
            className="pointer-events-none absolute inset-0 overflow-hidden z-10"
          />
        </div>

        {(loadingInfo || switchingQuality) && (
          <div className="absolute inset-0 bg-black/65 flex flex-col items-center justify-center gap-2 pointer-events-none">
            <div className="w-7 h-7 border-2 border-[#00E599] border-t-transparent rounded-full animate-spin" />
            <span className="font-mono-code text-[11px] font-medium text-zinc-200">
              {switchingQuality ? `Switching to ${selectedQuality}...` : 'Analyzing video stream...'}
            </span>
          </div>
        )}

        {fallbackNotice && !errorMsg && (
          <button
            type="button"
            onClick={() => setFallbackNotice('')}
            className="absolute inset-x-6 top-5 z-20 rounded-md bg-amber-950/90 border border-amber-500/40 px-3.5 py-2 text-[11.5px] text-amber-200 text-center hover:bg-amber-950 transition-colors"
          >
            {fallbackNotice}
          </button>
        )}

        {errorMsg && (
          <div className="absolute inset-x-6 top-5 rounded-md bg-rose-950/90 border border-rose-500/45 px-3.5 py-2.5 text-[11.5px] text-rose-200 text-center">
            {errorMsg}
          </div>
        )}

        {/* Desktop Quality Selector Popover */}
        {qualityMenuOpen && info && (
          <div
            className={`hidden md:block absolute right-4 ${
              isFullscreen ? 'bottom-24' : 'bottom-3'
            } z-30 w-72 rounded-lg border border-[#2A2A32] bg-[#0C0C0E]/95 backdrop-blur-md p-2 shadow-2xl`}
          >
            <div className="flex items-center justify-between px-2 pb-1.5 mb-1 border-b border-[#1D1D22]">
              <span className="font-mono-code text-[9.5px] font-bold tracking-wider text-zinc-400 uppercase">Video Quality</span>
              <span className="font-mono-code text-[9.5px] text-zinc-500">
                Source: {info.height ? `${info.height}p` : 'Original'}
              </span>
            </div>
            <div className="space-y-0.5">
              {info.qualities.map((q) => {
                const active = q.id === selectedQuality;
                return (
                  <button
                    key={q.id}
                    onClick={() => handleSelectQuality(q)}
                    className={`w-full flex items-center justify-between px-2 py-1.5 rounded-[5px] text-[11.5px] transition-colors ${
                      active
                        ? 'bg-[#0B1A15] border border-[#00E599]/40 text-[#00E599] font-semibold'
                        : 'hover:bg-[#17171C] text-zinc-300 border border-transparent'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <Check className={`w-3 h-3 text-[#00E599] ${active ? 'opacity-100' : 'opacity-0'}`} />
                      {q.label}
                    </span>
                    <span className="font-mono-code text-[10px] text-zinc-500">
                      {formatBitrate(q.bitrateKbps)}
                    </span>
                  </button>
                );
              })}
            </div>
            {activeQualityObj?.mode === 'direct' && !info.directPlayable && info.transcodeAvailable && (
              <p className="px-2 pt-1.5 text-[10px] text-zinc-500">
                Direct Play active (0% VPS CPU). Switch to Smart Remux / HLS if audio or video has issues.
              </p>
            )}
            {!info.transcodeAvailable && (
              <p className="px-2 pt-1.5 text-[10px] text-amber-300/90">
                Install FFmpeg on host to enable 720p / 480p / 360p downscaling.
              </p>
            )}
            <div className="mt-1.5 pt-1.5 border-t border-[#1D1D22] flex items-center justify-between px-2">
              <span className="text-[11px] font-medium text-zinc-300">Smart Auto Quality (Mobile)</span>
              <button
                onClick={toggleSmartAuto}
                className={`w-8 h-4.5 rounded-full p-0.5 transition-colors flex items-center ${
                  smartAuto ? 'bg-[#00E599] justify-end' : 'bg-zinc-700 justify-start'
                }`}
              >
                <span className="w-3.5 h-3.5 rounded-full bg-[#09090B]" />
              </button>
            </div>
            <div className="px-2 pt-1 font-mono-code text-[9.5px] text-zinc-500">
              Position {formatDuration(currentTime)} preserved on switch
            </div>
          </div>
        )}

        {/* Subtitle Picker Popover */}
        {subMenuOpen && info && (
          <div
            className={`absolute right-4 sm:right-28 ${
              isFullscreen ? 'bottom-24' : 'bottom-3'
            } z-30 w-72 rounded-lg border border-[#2A2A32] bg-[#0C0C0E]/95 backdrop-blur-md p-2 shadow-2xl`}
          >
            <div className="px-2 pb-1.5 mb-1 border-b border-[#1D1D22] font-mono-code text-[9.5px] font-bold tracking-wider text-zinc-400 uppercase">
              Subtitles (Auto + Subs/ + Fonts/)
            </div>
            <div className="max-h-56 overflow-y-auto space-y-0.5">
              <button
                onClick={() => {
                  setActiveSubId('off');
                  setSubMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between px-2 py-1.5 rounded-[5px] text-[11.5px] ${
                  activeSubId === 'off'
                    ? 'bg-[#0B1A15] border border-[#00E599]/40 text-[#00E599] font-semibold'
                    : 'text-zinc-400 hover:bg-[#17171C] border border-transparent'
                }`}
              >
                <span>Off</span>
                {activeSubId === 'off' && <Check className="w-3.5 h-3.5 text-[#00E599]" />}
              </button>
              {allSubtitles.map((sub) => {
                const isAss = sub.format === 'ass' || sub.format === 'ssa';
                const subFolderHint = sub.id.startsWith('custom:')
                  ? parentDirOfPath(sub.relPath)
                  : sub.id.includes('/')
                    ? sub.id.slice(0, sub.id.lastIndexOf('/'))
                    : '';
                return (
                  <button
                    key={sub.id}
                    onClick={() => {
                      setActiveSubId(sub.id);
                      setSubMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[5px] text-[11.5px] ${
                      activeSubId === sub.id
                        ? 'bg-[#0B1A15] border border-[#00E599]/40 text-[#00E599] font-semibold'
                        : 'text-zinc-300 hover:bg-[#17171C] border border-transparent'
                    }`}
                  >
                    <span className="min-w-0 text-left">
                      <span className="block truncate">{sub.label}</span>
                      {subFolderHint && (
                        <span className="block truncate font-mono-code text-[9px] text-zinc-500">
                          {subFolderHint}
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`px-1.5 py-[1px] rounded font-mono-code text-[8.5px] uppercase font-bold ${
                          isAss
                            ? 'bg-violet-500/15 text-violet-300 border border-violet-500/30'
                            : 'bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {sub.format}
                      </span>
                      {activeSubId === sub.id && <Check className="w-3.5 h-3.5 text-[#00E599]" />}
                    </span>
                  </button>
                );
              })}
              {allSubtitles.length === 0 && (
                <div className="px-2 py-2 text-[11px] text-zinc-500">
                  No sidecar subtitles found in this folder or its subfolders.
                </div>
              )}
            </div>
            {isAssTrack && (
              <>
                <div className="mt-1.5 pt-1.5 border-t border-[#1D1D22] flex items-center justify-between px-1 text-[10.5px]">
                  <span className="text-zinc-500">ASS Mode</span>
                  <div className="inline-flex rounded-[5px] bg-[#09090B] border border-[#1D1D22] p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setAssFallbackVtt(false);
                        setAssRenderMode('styled');
                      }}
                      className={`px-2 py-0.5 rounded-[4px] text-[10px] font-semibold ${
                        useStyledAss
                          ? 'bg-[#0B1E17] border border-[#00E599]/45 text-[#00E599]'
                          : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                      }`}
                    >
                      ASS Styled
                    </button>
                    <button
                      type="button"
                      onClick={() => setAssRenderMode('vtt')}
                      className={`px-2 py-0.5 rounded-[4px] text-[10px] font-semibold ${
                        !useStyledAss
                          ? 'bg-[#1C1C22] border border-[#2E2E36] text-white'
                          : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                      }`}
                    >
                      Simple VTT
                    </button>
                  </div>
                </div>
                <div className="mt-1.5 pt-1.5 border-t border-[#1D1D22] flex items-center justify-between gap-2 px-1 text-[10.5px]">
                  <span className="text-zinc-500 flex items-center gap-1 shrink-0">
                    <Type className="w-3 h-3" />
                    Fonts
                  </span>
                  <span
                    title={
                      fontStatus && fontStatus.requested > 0
                        ? `Loaded: ${fontStatus.loadedNames.join(', ') || 'none'}${
                            fontStatus.missingNames.length ? `\nFallback: ${fontStatus.missingNames.join(', ')}` : ''
                          }`
                        : `${allSubtitleFonts.length} font file(s) detected`
                    }
                    className={`font-mono-code text-[9.5px] font-semibold truncate ${
                      fontStatus && fontStatus.loadedFaces > 0
                        ? fontStatus.missingNames.length === 0
                          ? 'text-[#00E599]'
                          : 'text-amber-300'
                        : allSubtitleFonts.length > 0
                          ? 'text-zinc-300'
                          : 'text-zinc-500'
                    }`}
                  >
                    {useStyledAss && fontStatus
                      ? fontStatus.loadedFaces > 0
                        ? `${fontStatus.matchedFamilies}/${fontStatus.requested} loaded (${fontStatus.loadedFaces})`
                        : allSubtitleFonts.length > 0
                          ? `0/${fontStatus.requested} matched (${allSubtitleFonts.length} found)`
                          : 'System fallback'
                      : `${allSubtitleFonts.length} detected`}
                  </span>
                </div>
              </>
            )}
            {!publicShareToken && mountId && (
              <div className="mt-1.5 pt-1.5 border-t border-[#1D1D22] grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={openSubPicker}
                  className="flex items-center justify-center gap-1.5 px-2 h-7 rounded-[5px] bg-[#111114] hover:bg-[#17171C] border border-[#26262E] text-[10.5px] font-medium text-[#00E599]"
                >
                  <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Load sub...</span>
                </button>
                <button
                  type="button"
                  onClick={openFontPicker}
                  className="flex items-center justify-center gap-1.5 px-2 h-7 rounded-[5px] bg-[#111114] hover:bg-[#17171C] border border-[#26262E] text-[10.5px] font-medium text-zinc-200 hover:text-[#00E599]"
                >
                  <Type className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Fonts dir...</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Manual Server Subtitle / Fonts Folder Picker Overlay */}
        {subPickerOpen && !publicShareToken && mountId && (
          <div className="absolute inset-0 z-40 bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-4">
            <div className="w-full max-w-md rounded-lg border border-[#2A2A32] bg-[#0C0C0E] shadow-2xl overflow-hidden flex flex-col max-h-[82%]">
              <div className="h-px w-full bg-[#00E599]/50 shrink-0" />
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-[#09090B] border-b border-[#1D1D22]">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-zinc-100">
                    {pickerMode === 'fonts' ? 'Choose Subtitle Fonts Folder' : 'Choose Subtitle File'}
                  </div>
                  <div className="font-mono-code text-[10px] text-zinc-500 truncate">{subPickerDir}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setSubPickerOpen(false)}
                  className="w-6.5 h-6.5 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-zinc-400 flex items-center justify-center"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="px-3 py-1.5 border-b border-[#1D1D22] flex items-center justify-between gap-2 bg-[#0C0C0E]">
                <button
                  type="button"
                  disabled={subPickerDir === '/' || subPickerLoading}
                  onClick={() => loadSubPickerDir(parentDirOfPath(subPickerDir), pickerMode)}
                  className="h-6.5 px-2 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] disabled:opacity-40 text-[11px] font-medium text-zinc-200 flex items-center gap-1"
                >
                  <ArrowLeft className="w-3 h-3" /> Up
                </button>
                {pickerMode === 'fonts' ? (
                  <button
                    type="button"
                    disabled={loadingFontFolder || subPickerLoading}
                    onClick={() => handleUseFontFolder(subPickerDir)}
                    className="h-6.5 px-2.5 rounded-[5px] bg-[#0B1E17] border border-[#00E599]/50 hover:bg-[#0E291F] disabled:opacity-40 text-[11px] font-semibold text-[#00E599]"
                  >
                    {loadingFontFolder ? 'Scanning...' : 'Use This Folder'}
                  </button>
                ) : (
                  <span className="font-mono-code text-[9.5px] text-zinc-500">.ass · .ssa · .srt · .vtt</span>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                {subPickerLoading ? (
                  <div className="py-8 text-center font-mono-code text-[11px] text-zinc-500">Loading folder...</div>
                ) : subPickerError ? (
                  <div className="py-6 px-3 text-center text-xs text-rose-300">{subPickerError}</div>
                ) : subPickerEntries.length === 0 ? (
                  <div className="py-8 text-center text-[11.5px] text-zinc-500">
                    {pickerMode === 'fonts'
                      ? 'No subfolders or font files (.ttf/.otf/.woff/.woff2/.ttc) here.'
                      : 'No folders or subtitle files here.'}
                  </div>
                ) : (
                  subPickerEntries.map((entry) => {
                    const ext = (entry.ext || '').toLowerCase().replace(/^\./, '');
                    const isAss = ext === 'ass' || ext === 'ssa';
                    return (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => {
                          if (entry.isDir) {
                            loadSubPickerDir(entry.path, pickerMode);
                          } else if (pickerMode === 'fonts') {
                            handleUseFontFolder(subPickerDir);
                          } else {
                            handlePickSubtitleFile(entry);
                          }
                        }}
                        className="w-full h-8 flex items-center justify-between gap-2 px-2.5 rounded-[5px] text-left text-[12px] text-zinc-200 hover:bg-[#17171C] transition-colors"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          {entry.isDir ? (
                            <Folder className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          ) : pickerMode === 'fonts' ? (
                            <Type className="w-3.5 h-3.5 text-violet-300 shrink-0" />
                          ) : (
                            <Subtitles className="w-3.5 h-3.5 text-[#00E599] shrink-0" />
                          )}
                          <span className="truncate">{entry.name}</span>
                        </span>
                        {!entry.isDir && (
                          <span
                            className={`px-1.5 py-[1px] rounded font-mono-code text-[9px] uppercase font-bold shrink-0 ${
                              isAss || pickerMode === 'fonts'
                                ? 'bg-violet-500/15 text-violet-300 border border-violet-500/30'
                                : 'bg-zinc-800 text-zinc-400'
                            }`}
                          >
                            {ext}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Compact Cinema Controls Deck + Neon Mint Timeline Scrubber */}
      <div
        className={
          isFullscreen
            ? `absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-6 pt-10 pb-4 space-y-2 transition-opacity duration-300 ${
                hudVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`
            : 'bg-[#09090B] border-t border-[#1D1D22] px-3.5 py-2.5 space-y-2'
        }
      >
        {/* Custom Timeline Scrubber */}
        <div
          ref={scrubberRef}
          onMouseMove={(e) => setHoverState(computeScrubFromClientX(e.clientX))}
          onMouseLeave={() => setHoverState(null)}
          onClick={(e) => handleScrubSeek(e.clientX)}
          onTouchStart={(e) => {
            if (e.touches[0]) {
              setHoverState(computeScrubFromClientX(e.touches[0].clientX));
            }
          }}
          onTouchMove={(e) => {
            if (e.touches[0]) {
              setHoverState(computeScrubFromClientX(e.touches[0].clientX));
            }
          }}
          onTouchEnd={(e) => {
            if (hoverState && videoRef.current) {
              videoRef.current.currentTime = hoverState.time;
              setCurrentTime(hoverState.time);
            }
            setHoverState(null);
          }}
          className="relative h-5 flex items-center cursor-pointer group"
        >
          {/* Floating 16:9 Hover Thumbnail Preview Box right above Slider */}
          {hoverState && (
            <div
              style={{
                left: `${Math.max(
                  104,
                  Math.min(hoverState.trackWidth - 104, hoverState.px),
                )}px`,
              }}
              className="absolute bottom-7 -translate-x-1/2 z-40 pointer-events-none flex flex-col items-center"
            >
              <div className="rounded-lg border border-[#00E599]/60 bg-[#0C0C0E]/95 p-1 shadow-2xl">
                {spriteStyle ? (
                  <div className="rounded-[5px] overflow-hidden bg-black" style={spriteStyle} />
                ) : (
                  <div className="w-36 h-20 rounded-[5px] bg-[#09090B] flex flex-col items-center justify-center text-[10px] text-zinc-400 px-2 text-center">
                    <span className="font-mono-code font-bold text-white text-xs">
                      {formatDuration(hoverState.time)}
                    </span>
                    <span className="mt-1">
                      {trickplay?.generating ? 'Building preview...' : 'Click to seek'}
                    </span>
                  </div>
                )}
                {spriteStyle && (
                  <div className="flex items-center justify-between px-1.5 pt-1">
                    <span className="font-mono-code text-[11px] font-bold text-white">
                      {formatDuration(hoverState.time)}
                    </span>
                    <span className="font-mono-code text-[9.5px] text-[#00E599]">Seek</span>
                  </div>
                )}
              </div>
              <div className="w-0 h-0 border-l-[5px] border-l-transparent border-r-[5px] border-r-transparent border-t-[5px] border-t-[#00E599]" />
            </div>
          )}

          {/* Track Bar */}
          <div className="relative w-full h-1 group-hover:h-1.5 rounded-full bg-[#1D1D22] transition-all overflow-visible">
            {/* Buffered */}
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-[#2E2E36]"
              style={{ width: `${bufferedPct}%` }}
            />
            {/* Hover highlight range */}
            {hoverState && (
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-white/15"
                style={{ width: `${hoverState.percent * 100}%` }}
              />
            )}
            {/* Played Neon Mint bar */}
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-[#00E599]"
              style={{ width: `${playedPct}%` }}
            />
            {/* Hover tick */}
            {hoverState && (
              <div
                className="absolute top-1/2 -translate-y-1/2 w-0.5 h-3 bg-white rounded-full shadow"
                style={{ left: `${hoverState.percent * 100}%` }}
              />
            )}
            {/* Playhead knob */}
            <div
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-[#FAFAFA] border-2 border-[#00E599] shadow"
              style={{ left: `${playedPct}%` }}
            />
          </div>
        </div>

        {/* Transport & Quality Controls Row */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            <button
              onClick={togglePlay}
              className="w-8 h-7 rounded-md bg-[#FAFAFA] hover:bg-[#E4E4E7] flex items-center justify-center text-[#09090B] transition-colors"
              aria-label={playing ? 'Pause' : 'Play'}
            >
              {playing ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
            </button>
            <button
              onClick={() => seekBy(-10)}
              className="h-7 px-2 rounded-md bg-[#111114] border border-[#222228] hover:bg-[#18181D] font-mono-code text-[10.5px] font-medium text-zinc-300 flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" /> 10s
            </button>
            <button
              onClick={() => seekBy(10)}
              className="h-7 px-2 rounded-md bg-[#111114] border border-[#222228] hover:bg-[#18181D] font-mono-code text-[10.5px] font-medium text-zinc-300 flex items-center gap-1"
            >
              10s <RotateCw className="w-3 h-3" />
            </button>

            <div className="hidden sm:flex items-center gap-1.5 ml-1">
              <button
                onClick={() => {
                  if (!videoRef.current) return;
                  videoRef.current.muted = !muted;
                  setMuted(!muted);
                }}
                className="p-1 text-zinc-400 hover:text-zinc-100"
              >
                {muted || volume === 0 ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setVolume(val);
                  setMuted(val === 0);
                  if (videoRef.current) {
                    videoRef.current.volume = val;
                    videoRef.current.muted = val === 0;
                  }
                }}
                className="w-16 accent-[#00E599] cursor-pointer"
              />
            </div>

            <span className="font-mono-code text-[11px] text-zinc-300 ml-1">
              {formatDuration(currentTime)} <span className="text-zinc-600">/</span> {formatDuration(effectiveDuration)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {info && (allSubtitles.length > 0 || (!publicShareToken && !!mountId)) && (
              <button
                onClick={() => {
                  setSubMenuOpen((v) => !v);
                  setQualityMenuOpen(false);
                }}
                className={`h-7 px-2.5 rounded-md border font-mono-code text-[10.5px] font-semibold flex items-center gap-1 transition-colors ${
                  activeSubId !== 'off'
                    ? 'bg-[#0B1E17] border-[#00E599]/45 text-[#00E599]'
                    : 'bg-[#111114] border-[#26262E] text-zinc-300 hover:bg-[#18181D]'
                }`}
              >
                <Subtitles className="w-3.5 h-3.5" />
                CC
              </button>
            )}

            <button
              onClick={() => {
                setQualityMenuOpen((v) => !v);
                setSubMenuOpen(false);
              }}
              className={`h-7 px-2.5 rounded-md border font-mono-code text-[10.5px] font-semibold flex items-center gap-1.5 transition-colors ${
                activeQualityObj?.mode === 'direct' || qualityMenuOpen
                  ? 'bg-[#0B1E17] border-[#00E599]/45 text-[#00E599]'
                  : 'bg-[#111114] border-[#26262E] hover:border-[#3F3F46] text-zinc-200'
              }`}
            >
              <Settings className="w-3 h-3" />
              {qualityButtonLabel}
            </button>

            <button
              onClick={() => {
                const speeds = [0.5, 1, 1.25, 1.5, 2];
                const next = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
                setSpeed(next);
                if (videoRef.current) videoRef.current.playbackRate = next;
              }}
              className="h-7 px-2 rounded-md bg-[#111114] border border-[#26262E] hover:bg-[#18181D] font-mono-code text-[10.5px] font-medium text-zinc-300"
            >
              {speed}x
            </button>

            <button
              onClick={() => {
                const v = videoRef.current as HTMLVideoElement & { requestPictureInPicture?: () => Promise<void> };
                v?.requestPictureInPicture?.().catch(() => {});
              }}
              title="Picture-in-Picture"
              className="hidden sm:flex w-7 h-7 rounded-md bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-zinc-300 items-center justify-center"
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={toggleFullscreen}
              title="Fullscreen (F)"
              className="w-7 h-7 rounded-md bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-zinc-300 flex items-center justify-center"
            >
              {isFullscreen ? <Minimize className="w-3.5 h-3.5" /> : <Maximize className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Quality Bottom Sheet */}
      {qualityMenuOpen && info && (
        <div
          className={
            isFullscreen
              ? 'md:hidden absolute inset-x-0 bottom-0 z-40 bg-[#0C0C0E]/95 backdrop-blur-md border-t border-[#26262E] p-3 space-y-1.5 max-h-72 overflow-y-auto'
              : 'md:hidden bg-[#0C0C0E] border-t border-[#1D1D22] p-3 space-y-1.5 max-h-72 overflow-y-auto'
          }
        >
          <div className="flex items-center justify-between text-xs pb-1">
            <span className="font-mono-code text-[10px] font-bold tracking-wider uppercase text-zinc-400">
              Stream Quality
            </span>
            <span className="font-mono-code text-[10px] text-zinc-500">Source: {info.height}p</span>
          </div>
          {info.qualities.map((q) => {
            const active = q.id === selectedQuality;
            return (
              <button
                key={q.id}
                onClick={() => handleSelectQuality(q)}
                className={`w-full flex items-center justify-between px-2.5 py-2 rounded-md border text-[11.5px] ${
                  active
                    ? 'bg-[#0B1A15] border-[#00E599]/50 text-[#00E599] font-semibold'
                    : 'bg-[#111114] border-[#1D1D22] text-zinc-300'
                }`}
              >
                <span>
                  {active ? '✓ ' : ''}
                  {q.label}
                </span>
                <span className="font-mono-code text-[10px] text-zinc-500">{formatBitrate(q.bitrateKbps)}</span>
              </button>
            );
          })}
          {activeQualityObj?.mode === 'direct' && !info.directPlayable && info.transcodeAvailable && (
            <p className="px-1 pt-0.5 text-[10px] text-zinc-500">
              Direct Play active (0% VPS CPU). Switch to Smart Remux / HLS if audio or video has issues.
            </p>
          )}
          <div className="pt-2 border-t border-[#1D1D22] flex items-center justify-between px-1">
            <span className="text-[11px] font-medium text-zinc-300">Smart Auto Quality (Mobile)</span>
            <button
              onClick={toggleSmartAuto}
              className={`w-8 h-4.5 rounded-full p-0.5 transition-colors flex items-center ${
                smartAuto ? 'bg-[#00E599] justify-end' : 'bg-zinc-700 justify-start'
              }`}
            >
              <span className="w-3.5 h-3.5 rounded-full bg-[#09090B]" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
