import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  DownloadCloud,
  Film,
  FolderOpen,
  Globe,
  Layers,
  Loader2,
  Music,
  Search,
  ShieldCheck,
  Subtitles,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type {
  DownloadProbeResult,
  DownloadProbeSubtitle,
  DownloadStatusInfo,
  DownloadSubtitleTarget,
  DownloadTask,
  Mount,
} from '../../api/types';
import { useToastStore } from '../../stores/toastStore';
import { formatBytes, formatDuration } from '../../utils/format';

interface DownloadModalProps {
  open: boolean;
  mounts: Mount[];
  defaultMount: string;
  defaultPath: string;
  downloadStatus: DownloadStatusInfo | null;
  initialUrl?: string;
  onClose: () => void;
  onCreated: (tasks: DownloadTask[]) => void;
}

const DEFAULT_QUALITY_OPTIONS = [
  { id: 'best', label: 'Best Quality (MP4)' },
  { id: '1080p', label: '1080p Full HD (MP4)' },
  { id: '720p', label: '720p HD (MP4)' },
  { id: '480p', label: '480p SD (MP4)' },
  { id: '360p', label: '360p Compact (MP4)' },
  { id: 'audio-mp3', label: 'Audio Only (MP3)' },
  { id: 'audio-m4a', label: 'Audio Only (M4A)' },
];

function looksLikeStreamOrMedia(rawUrl: string): boolean {
  const lower = rawUrl.trim().toLowerCase();
  if (!lower) return false;
  if (lower.includes('.m3u8') || lower.includes('.mpd')) return true;
  const mediaHosts = [
    'youtube.com',
    'youtu.be',
    'tiktok.com',
    'instagram.com',
    'twitter.com',
    'x.com',
    'vimeo.com',
    'twitch.tv',
    'facebook.com',
    'fb.watch',
    'reddit.com',
    'soundcloud.com',
    'bilibili.com',
    'dailymotion.com',
  ];
  return mediaHosts.some((h) => lower.includes(h));
}

export function DownloadModal({
  open,
  mounts,
  defaultMount,
  defaultPath,
  downloadStatus,
  initialUrl = '',
  onClose,
  onCreated,
}: DownloadModalProps) {
  const pushToast = useToastStore((s) => s.push);

  const writableMounts = useMemo(
    () => mounts.filter((m) => !m.readOnly && (m.permissions ? m.permissions.write : true)),
    [mounts],
  );

  const [mode, setMode] = useState<'single' | 'batch'>('single');
  const [url, setUrl] = useState('');
  const [batchUrls, setBatchUrls] = useState('');
  const [mountId, setMountId] = useState('');
  const [targetDir, setTargetDir] = useState('/');
  const [filename, setFilename] = useState('');
  const [engine, setEngine] = useState<'auto' | 'http' | 'stream' | 'ytdlp'>('auto');
  const [quality, setQuality] = useState('best');

  const [showHeaders, setShowHeaders] = useState(false);
  const [headerReferer, setHeaderReferer] = useState('');
  const [headerUserAgent, setHeaderUserAgent] = useState('');
  const [headerCookie, setHeaderCookie] = useState('');
  const [headerAuth, setHeaderAuth] = useState('');

  const [selectedSubKeys, setSelectedSubKeys] = useState<string[]>([]);
  const [externalSubUrl, setExternalSubUrl] = useState('');

  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<DownloadProbeResult | null>(null);
  const [probeError, setProbeError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const lastAutoProbedRef = useRef('');

  const subKey = (s: DownloadProbeSubtitle) => `${s.auto ? 'auto' : 'sub'}:${s.lang}:${s.url || ''}`;

  // Reset modal state whenever opened
  useEffect(() => {
    if (!open) return;
    setMode('single');
    setUrl(initialUrl);
    setBatchUrls('');
    const preferredMount =
      writableMounts.find((m) => m.id === defaultMount)?.id || writableMounts[0]?.id || mounts[0]?.id || '';
    setMountId(preferredMount);
    setTargetDir(defaultPath || '/');
    setFilename('');
    setEngine('auto');
    setQuality('best');
    setShowHeaders(false);
    setHeaderReferer('');
    setHeaderUserAgent('');
    setHeaderCookie('');
    setHeaderAuth('');
    setSelectedSubKeys([]);
    setExternalSubUrl('');
    setProbe(null);
    setProbeError('');
    lastAutoProbedRef.current = '';
  }, [open, defaultMount, defaultPath, initialUrl, writableMounts, mounts]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const buildHeaders = useCallback((): Record<string, string> | undefined => {
    const h: Record<string, string> = {};
    if (headerReferer.trim()) h.Referer = headerReferer.trim();
    if (headerUserAgent.trim()) h['User-Agent'] = headerUserAgent.trim();
    if (headerCookie.trim()) h.Cookie = headerCookie.trim();
    if (headerAuth.trim()) h.Authorization = headerAuth.trim();
    return Object.keys(h).length > 0 ? h : undefined;
  }, [headerReferer, headerUserAgent, headerCookie, headerAuth]);

  const runProbe = useCallback(
    async (targetUrl: string) => {
      const trimmed = targetUrl.trim();
      if (!trimmed) return;
      setProbing(true);
      setProbeError('');
      setProbe(null);
      setSelectedSubKeys([]);
      try {
        const res = await api.downloadsProbe(trimmed, buildHeaders());
        setProbe(res.probe);
        if (res.probe.filename) {
          setFilename((prev) => (prev.trim() ? prev : res.probe.filename));
        }
        // Smart auto-select detected manual subtitles (all if <=3, else prioritize id/en)
        const subs = res.probe.subtitles || [];
        const manual = subs.filter((s) => !s.auto);
        if (manual.length > 0) {
          const picked =
            manual.length <= 3
              ? manual
              : manual.filter((s) => {
                  const base = s.lang.toLowerCase().split('-')[0];
                  return base === 'id' || base === 'ind' || base === 'en' || base === 'eng' || base === 'und';
                });
          setSelectedSubKeys((picked.length > 0 ? picked : manual.slice(0, 2)).map(subKey));
        }
      } catch (err) {
        setProbeError(err instanceof Error ? err.message : 'Failed to inspect URL');
      } finally {
        setProbing(false);
      }
    },
    [buildHeaders],
  );

  // Auto-inspect valid HTTP/HTTPS URLs shortly after paste/entry to detect metadata & subtitles immediately
  useEffect(() => {
    if (!open || mode !== 'single') return;
    const trimmed = url.trim();
    if (!/^https?:\/\/[^/\s]+\.[^/\s]+/i.test(trimmed)) return;
    if (lastAutoProbedRef.current === trimmed) return;
    const timer = window.setTimeout(() => {
      lastAutoProbedRef.current = trimmed;
      runProbe(trimmed);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [open, mode, url, runProbe]);

  if (!open) return null;

  const parsedBatchUrls = batchUrls
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  const showQualityPicker =
    engine === 'ytdlp' ||
    engine === 'stream' ||
    (probe !== null && probe.kind !== 'direct') ||
    (mode === 'single' && looksLikeStreamOrMedia(url));

  const qualityOptions = probe?.qualities && probe.qualities.length > 0 ? probe.qualities : DEFAULT_QUALITY_OPTIONS;

  const handleProbe = () => {
    lastAutoProbedRef.current = url.trim();
    runProbe(url);
  };

  const toggleSubKey = (key: string) => {
    setSelectedSubKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mountId) {
      pushToast('No writable mount selected', 'error');
      return;
    }

    const headers = buildHeaders();
    const isAudio = quality.startsWith('audio-');
    const cleanDir = targetDir.trim() ? (targetDir.trim().startsWith('/') ? targetDir.trim() : `/${targetDir.trim()}`) : '/';

    if (mode === 'single') {
      if (!url.trim()) return;
      const chosenSubs = (probe?.subtitles || []).filter((s) => selectedSubKeys.includes(subKey(s)));
      const subtitleLangs = Array.from(new Set(chosenSubs.map((s) => s.lang).filter((l) => l && l !== 'und'))).join(',');
      const subtitleAuto = chosenSubs.some((s) => s.auto);
      const subtitleTargets: DownloadSubtitleTarget[] = chosenSubs
        .filter((s) => !!s.url)
        .map((s) => ({
          lang: s.lang,
          url: s.url || '',
          ext: s.formats?.[0] || '',
        }));

      setSubmitting(true);
      try {
        const res = await api.downloadsCreate({
          mount: mountId,
          targetDir: cleanDir,
          url: url.trim(),
          engine,
          filename: filename.trim() || undefined,
          quality: showQualityPicker ? quality : 'best',
          audioOnly: showQualityPicker ? isAudio : false,
          subtitleLangs: !isAudio ? subtitleLangs || undefined : undefined,
          subtitleAuto: !isAudio ? subtitleAuto : false,
          subtitleUrl: !isAudio && externalSubUrl.trim() ? externalSubUrl.trim() : undefined,
          subtitleTargets: !isAudio && subtitleTargets.length > 0 ? subtitleTargets : undefined,
          headers,
        });
        const created = res.downloads || (res.download ? [res.download] : []);
        onCreated(created);
        pushToast('Download queued', 'success', created[0]?.filename || url.trim());
        onClose();
      } catch (err) {
        pushToast('Failed to start download', 'error', err instanceof Error ? err.message : '');
      } finally {
        setSubmitting(false);
      }
    } else {
      if (parsedBatchUrls.length === 0) return;
      if (parsedBatchUrls.length > 25) {
        pushToast('Batch limit exceeded', 'error', 'Maximum 25 URLs per batch.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await api.downloadsCreate({
          mount: mountId,
          targetDir: cleanDir,
          urls: parsedBatchUrls,
          engine,
          quality: showQualityPicker ? quality : 'best',
          audioOnly: showQualityPicker ? isAudio : false,
          headers,
        });
        const created = res.downloads || [];
        onCreated(created);
        pushToast('Batch download queued', 'success', `${created.length} task(s) added`);
        onClose();
      } catch (err) {
        pushToast('Failed to start batch download', 'error', err instanceof Error ? err.message : '');
      } finally {
        setSubmitting(false);
      }
    }
  };

  const canSubmit =
    !submitting &&
    writableMounts.length > 0 &&
    !!mountId &&
    (mode === 'single' ? url.trim().length > 0 : parsedBatchUrls.length > 0 && parsedBatchUrls.length <= 25);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl max-h-[92vh] flex flex-col rounded-lg border border-[var(--border-strong)] bg-[var(--bg-sidebar)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-md bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent)] shrink-0">
              <DownloadCloud className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-[var(--text-primary)]">Download from URL</h3>
              <p className="text-[11px] text-[var(--text-muted)] truncate">
                Server-side download directly into your Filger folder (Direct HTTP, DASH/HLS, Media Sites)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {writableMounts.length === 0 && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3 text-xs text-amber-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>You do not have write permission on any configured mount. Ask an admin to grant Write access.</span>
            </div>
          )}

          {/* Mode Tabs: Single vs Batch */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex p-0.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setMode('single')}
                className={`px-3 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                  mode === 'single'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
                Single URL
              </button>
              <button
                type="button"
                onClick={() => setMode('batch')}
                className={`px-3 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                  mode === 'batch'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                Batch URLs
              </button>
            </div>

            {downloadStatus && (
              <div className="hidden sm:flex items-center gap-1.5 text-[10px] font-mono-code text-[var(--text-muted)]">
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
                  HTTP
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded border ${
                    downloadStatus.ffmpegReady
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
                      : 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                  }`}
                >
                  DASH/HLS
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded border ${
                    downloadStatus.ytdlpReady
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
                      : 'bg-[var(--bg-shell)] text-[var(--text-muted)] border-[var(--border-subtle)]'
                  }`}
                >
                  yt-dlp {downloadStatus.ytdlpReady ? `${downloadStatus.concurrentFragments}× ✓` : 'off'}
                </span>
              </div>
            )}
          </div>

          {/* URL Input */}
          {mode === 'single' ? (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--text-secondary)]">Remote URL (HTTP / HTTPS)</label>
              <div className="flex gap-2">
                <input
                  type="url"
                  required
                  autoFocus
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    if (probe) setProbe(null);
                    if (probeError) setProbeError('');
                  }}
                  placeholder="https://example.com/file.zip, .m3u8, .mpd, or YouTube URL"
                  className="flex-1 min-w-0 h-8.5 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  onClick={handleProbe}
                  disabled={!url.trim() || probing}
                  className="h-9.5 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 shrink-0 disabled:opacity-45"
                >
                  {probing ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" /> : <Search className="w-3.5 h-3.5 text-[var(--accent)]" />}
                  Inspect
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-[var(--text-secondary)]">
                  URLs (one per line, max 25)
                </label>
                <span
                  className={`text-[10px] font-mono-code font-semibold ${
                    parsedBatchUrls.length > 25 ? 'text-rose-400' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {parsedBatchUrls.length} / 25 URLs
                </span>
              </div>
              <textarea
                rows={4}
                autoFocus
                value={batchUrls}
                onChange={(e) => setBatchUrls(e.target.value)}
                placeholder={'https://example.com/archive-1.zip\nhttps://example.com/stream.m3u8\nhttps://youtu.be/...'}
                className="w-full p-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] resize-y"
              />
            </div>
          )}

          {/* Probe Error */}
          {probeError && (
            <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 p-3 text-xs text-rose-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <div className="min-w-0 break-words">{probeError}</div>
            </div>
          )}

          {/* Probe Result Preview Card */}
          {probe && (
            <div className="rounded-xl bg-[var(--bg-shell)] border border-[var(--border-strong)] p-3 space-y-2.5">
              <div className="flex items-start gap-3">
                {probe.thumbnail ? (
                  <img
                    src={probe.thumbnail}
                    alt=""
                    className="w-20 h-12 rounded-lg object-cover border border-[var(--border-subtle)] shrink-0 bg-black/30"
                  />
                ) : (
                  <div className="w-9 h-9 rounded-md bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent)] shrink-0">
                    {probe.kind === 'direct' ? <DownloadCloud className="w-5 h-5" /> : <Film className="w-5 h-5" />}
                  </div>
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-xs font-bold text-[var(--text-primary)] truncate">
                    {probe.title || probe.filename}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span className="px-1.5 py-0.5 rounded font-mono-code font-bold uppercase bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]">
                      {probe.kind}
                    </span>
                    <span className="px-1.5 py-0.5 rounded font-mono-code font-semibold uppercase bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                      Engine: {probe.engine}
                    </span>
                    {probe.totalBytes > 0 && (
                      <span className="text-[var(--text-secondary)] font-mono-code">{formatBytes(probe.totalBytes)}</span>
                    )}
                    {probe.durationSec && probe.durationSec > 0 && (
                      <span className="text-[var(--text-secondary)] font-mono-code">{formatDuration(probe.durationSec)}</span>
                    )}
                    {probe.resumable && (
                      <span className="inline-flex items-center gap-0.5 text-emerald-400 font-semibold">
                        <CheckCircle2 className="w-3 h-3" /> Resumable
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {!probe.engineReady && probe.engineHint && (
                <div className="rounded-lg bg-amber-500/10 border border-amber-500/35 px-2.5 py-2 text-[11px] text-amber-300 flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{probe.engineHint}</span>
                </div>
              )}

              {/* Detected Subtitles Selector */}
              {probe.subtitles && probe.subtitles.length > 0 && !quality.startsWith('audio-') && (
                <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-emerald-400 flex items-center gap-1.5">
                      <Subtitles className="w-3.5 h-3.5" />
                      Subtitles Detected ({probe.subtitles.length}) • Auto-matched to video
                    </span>
                    <div className="flex items-center gap-2 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setSelectedSubKeys(probe.subtitles!.map(subKey))}
                        className="text-[var(--accent)] hover:underline font-semibold"
                      >
                        All
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedSubKeys([])}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        None
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {probe.subtitles.map((sub) => {
                      const key = subKey(sub);
                      const checked = selectedSubKeys.includes(key);
                      const topFmt = (sub.formats?.[0] || '').toUpperCase();
                      const isAss = topFmt === 'ASS' || topFmt === 'SSA';
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => toggleSubKey(key)}
                          className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] border transition-colors ${
                            checked
                              ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300 font-semibold'
                              : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3 text-emerald-400 shrink-0" />}
                          <span>{sub.label}</span>
                          {topFmt && (
                            <span
                              className={`px-1 py-0.2 rounded font-mono-code text-[9px] font-bold ${
                                isAss
                                  ? 'bg-purple-500/25 text-purple-300'
                                  : 'bg-black/20 dark:bg-white/10 text-[var(--text-muted)]'
                              }`}
                            >
                              {topFmt}
                            </span>
                          )}
                          {sub.auto && (
                            <span className="text-[9px] text-amber-300/90 font-mono-code">auto</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Destination Mount & Folder */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                <FolderOpen className="w-3.5 h-3.5 text-amber-400" />
                Destination Mount
              </label>
              <select
                value={mountId}
                onChange={(e) => setMountId(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              >
                {mounts.map((m) => {
                  const disabled = m.readOnly || (m.permissions ? !m.permissions.write : false);
                  return (
                    <option key={m.id} value={m.id} disabled={disabled}>
                      {m.name} {disabled ? '(Read-Only)' : ''}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--text-secondary)]">Target Folder</label>
              <input
                value={targetDir}
                onChange={(e) => setTargetDir(e.target.value)}
                placeholder="/"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          {/* Custom Filename (single mode) + Engine */}
          <div className={`grid grid-cols-1 ${mode === 'single' ? 'sm:grid-cols-2' : ''} gap-3`}>
            {mode === 'single' && (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[var(--text-secondary)]">Custom Filename (Optional)</label>
                <input
                  value={filename}
                  onChange={(e) => setFilename(e.target.value)}
                  placeholder={probe?.filename || 'Auto-detect from URL / server'}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--text-secondary)]">Download Engine</label>
              <select
                value={engine}
                onChange={(e) => setEngine(e.target.value as 'auto' | 'http' | 'stream' | 'ytdlp')}
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="auto">Auto Detect (Recommended)</option>
                <option value="http">Direct HTTP / HTTPS</option>
                <option value="stream">DASH (.mpd) / HLS (.m3u8) Stream</option>
                <option value="ytdlp">Media Site (yt-dlp)</option>
              </select>
            </div>
          </div>

          {/* Quality Picker (shown for streams / media sites) */}
          {showQualityPicker && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                {quality.startsWith('audio-') ? (
                  <Music className="w-3.5 h-3.5 text-purple-400" />
                ) : (
                  <Film className="w-3.5 h-3.5 text-sky-400" />
                )}
                Stream / Video Quality
              </label>
              <select
                value={quality}
                onChange={(e) => setQuality(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              >
                {qualityOptions.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Optional External Subtitle URL (single mode, non-audio) */}
          {mode === 'single' && !quality.startsWith('audio-') && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                <Subtitles className="w-3.5 h-3.5 text-purple-400" />
                External Subtitle URL (Optional — .ass / .srt / .vtt)
              </label>
              <input
                type="url"
                value={externalSubUrl}
                onChange={(e) => setExternalSubUrl(e.target.value)}
                placeholder="https://example.com/episode-01.id.ass (auto-renamed to match video)"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          )}

          {/* Collapsible Advanced Headers */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-shell)]/60 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowHeaders((v) => !v)}
              className="w-full flex items-center justify-between px-3.5 py-2.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>Advanced HTTP Headers (Referer, Cookie, User-Agent, Auth)</span>
              {showHeaders ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            {showHeaders && (
              <div className="px-3.5 pb-3.5 pt-1 grid grid-cols-1 sm:grid-cols-2 gap-2.5 border-t border-[var(--border-subtle)]">
                <div className="space-y-1">
                  <label className="text-[11px] text-[var(--text-muted)]">Referer</label>
                  <input
                    value={headerReferer}
                    onChange={(e) => setHeaderReferer(e.target.value)}
                    placeholder="https://origin.example.com/"
                    className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code text-[var(--text-primary)]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-[var(--text-muted)]">User-Agent</label>
                  <input
                    value={headerUserAgent}
                    onChange={(e) => setHeaderUserAgent(e.target.value)}
                    placeholder="Mozilla/5.0 ..."
                    className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code text-[var(--text-primary)]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-[var(--text-muted)]">Cookie</label>
                  <input
                    value={headerCookie}
                    onChange={(e) => setHeaderCookie(e.target.value)}
                    placeholder="session=abc; token=xyz"
                    className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code text-[var(--text-primary)]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-[var(--text-muted)]">Authorization</label>
                  <input
                    type="password"
                    value={headerAuth}
                    onChange={(e) => setHeaderAuth(e.target.value)}
                    placeholder="Bearer ..."
                    className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code text-[var(--text-primary)]"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-[var(--border-subtle)]">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                {downloadStatus?.allowPrivateIps
                  ? 'Private network IPs allowed by server config'
                  : 'SSRF Guard active • Private & metadata IPs blocked'}
              </span>
            </div>

            <div className="flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!canSubmit}
                className="h-8 px-3.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45"
              >
                {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <DownloadCloud className="w-3.5 h-3.5" />}
                {submitting
                  ? 'Starting...'
                  : mode === 'batch'
                    ? `Queue ${parsedBatchUrls.length || ''} Download${parsedBatchUrls.length === 1 ? '' : 's'}`
                    : 'Start Download'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
