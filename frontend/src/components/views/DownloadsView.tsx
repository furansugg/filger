import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  DownloadCloud,
  FolderOpen,
  Loader2,
  MonitorPlay,
  Pause,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../../api/client';
import type { DownloadStatusInfo, DownloadTask, Mount, User } from '../../api/types';
import { useExplorerStore } from '../../stores/explorerStore';
import { useToastStore } from '../../stores/toastStore';
import { formatBytes, formatDate, formatDuration } from '../../utils/format';
import { ExtensionModal } from '../modals/ExtensionModal';
import { VPSBrowserModal } from '../modals/VPSBrowserModal';

interface DownloadsViewProps {
  user: User;
  mounts: Mount[];
  defaultMount: string;
  defaultPath: string;
  downloads: DownloadTask[];
  status: DownloadStatusInfo | null;
  loading: boolean;
  showAll: boolean;
  onToggleShowAll: (all: boolean) => void;
  onOpenNewModal: (prefillUrl?: string) => void;
  onOpenInExplorer: (mountId: string, targetDir: string, resultPath?: string) => void;
  onRefresh: () => void;
}

type FilterTab = 'all' | 'active' | 'done' | 'failed';

const YTDLP_INSTALL_CMD = 'sudo apt update && sudo apt install -y yt-dlp';

function engineLabel(engine: string): string {
  switch (engine) {
    case 'http':
      return 'HTTP';
    case 'ffmpeg':
    case 'stream':
      return 'FFMPEG';
    case 'ytdlp':
      return 'YT-DLP';
    default:
      return (engine || 'AUTO').toUpperCase();
  }
}

export function DownloadsView({
  user,
  mounts,
  defaultMount,
  defaultPath,
  downloads,
  status,
  loading,
  showAll,
  onToggleShowAll,
  onOpenNewModal,
  onOpenInExplorer,
  onRefresh,
}: DownloadsViewProps) {
  const pushToast = useToastStore((s) => s.push);
  const { upsertDownload, removeDownload, setDownloads } = useExplorerStore();

  const [filter, setFilter] = useState<FilterTab>('all');
  const [quickUrl, setQuickUrl] = useState('');
  const [quickSubmitting, setQuickSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [installingYtdlp, setInstallingYtdlp] = useState(false);
  const [showInstallTip, setShowInstallTip] = useState(false);
  const [copiedTip, setCopiedTip] = useState(false);
  const [extensionModalOpen, setExtensionModalOpen] = useState(false);
  const [vpsBrowserOpen, setVpsBrowserOpen] = useState(false);

  const writableMount = useMemo(() => {
    const writable = mounts.filter((m) => !m.readOnly && (m.permissions ? m.permissions.write : true));
    return writable.find((m) => m.id === defaultMount) || writable[0] || null;
  }, [mounts, defaultMount]);

  const counts = useMemo(() => {
    let active = 0;
    let done = 0;
    let failed = 0;
    for (const d of downloads) {
      if (d.status === 'running' || d.status === 'queued' || d.status === 'paused') active++;
      else if (d.status === 'done') done++;
      else failed++;
    }
    return { all: downloads.length, active, done, failed };
  }, [downloads]);

  const filtered = useMemo(() => {
    return downloads.filter((d) => {
      if (filter === 'active') return d.status === 'running' || d.status === 'queued' || d.status === 'paused';
      if (filter === 'done') return d.status === 'done';
      if (filter === 'failed') return d.status === 'failed' || d.status === 'canceled';
      return true;
    });
  }, [downloads, filter]);

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickUrl.trim();
    if (!trimmed) return;
    if (!writableMount) {
      pushToast('No writable mount available', 'error');
      return;
    }
    setQuickSubmitting(true);
    try {
      const res = await api.downloadsCreate({
        mount: writableMount.id,
        targetDir: defaultPath || '/',
        url: trimmed,
        engine: 'auto',
      });
      for (const t of res.downloads || []) {
        upsertDownload(t);
      }
      setQuickUrl('');
      pushToast('Download queued', 'success', res.download?.filename || trimmed);
    } catch (err) {
      pushToast('Download rejected', 'error', err instanceof Error ? err.message : '');
    } finally {
      setQuickSubmitting(false);
    }
  };

  const runAction = async (id: string, fn: () => Promise<{ download?: DownloadTask } | { ok?: boolean }>, label: string) => {
    setBusyId(id);
    try {
      const res = await fn();
      if ('download' in res && res.download) {
        upsertDownload(res.download);
      } else {
        removeDownload(id);
      }
    } catch (err) {
      pushToast(`${label} failed`, 'error', err instanceof Error ? err.message : '');
    } finally {
      setBusyId(null);
    }
  };

  const handleClearFinished = async () => {
    try {
      const res = await api.downloadsClear(showAll);
      pushToast('History cleared', 'success', `${res.cleared} finished item(s) removed`);
      onRefresh();
    } catch (err) {
      pushToast('Clear failed', 'error', err instanceof Error ? err.message : '');
    }
  };

  const copyInstallCmd = async () => {
    try {
      await navigator.clipboard.writeText(YTDLP_INSTALL_CMD);
      setCopiedTip(true);
      setTimeout(() => setCopiedTip(false), 1800);
    } catch {
      pushToast('Copy failed', 'error');
    }
  };

  const handleInstallYtdlp = async () => {
    setInstallingYtdlp(true);
    try {
      const res = await api.downloadsInstallYtdlp();
      setDownloads(downloads, res.status);
      setShowInstallTip(false);
      pushToast(
        'yt-dlp installed & activated',
        'success',
        `yt-dlp ${res.status.ytdlpVersion || 'ready'} (${res.status.concurrentFragments}× parallel DASH/HLS)`,
      );
      onRefresh();
    } catch (err) {
      pushToast('yt-dlp installation failed', 'error', err instanceof Error ? err.message : '');
    } finally {
      setInstallingYtdlp(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-[var(--bg-main)] overflow-hidden">
      {/* Header */}
      <div className="px-4 md:px-6 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
              <DownloadCloud className="w-4 h-4 text-blue-400" />
              Remote Downloads
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Fetch direct files, DASH/HLS streams, and media links on the server directly into your Filger folders.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {user.role === 'admin' && (
              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showAll}
                  onChange={(e) => onToggleShowAll(e.target.checked)}
                  className="accent-blue-500 rounded"
                />
                All Users
              </label>
            )}
            <button
              onClick={onRefresh}
              title="Refresh downloads"
              className="p-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {counts.done + counts.failed > 0 && (
              <button
                onClick={handleClearFinished}
                className="px-3 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Clear Finished
              </button>
            )}
            <button
              type="button"
              onClick={() => setVpsBrowserOpen(true)}
              disabled={!writableMount}
              className="px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45"
              title="Open interactive headless Chromium on your VPS to click Play & sniff IP-locked streams"
            >
              <MonitorPlay className="w-3.5 h-3.5" />
              VPS Browser
            </button>
            <button
              type="button"
              onClick={() => setExtensionModalOpen(true)}
              className="px-3 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-indigo-300 hover:text-white text-xs font-semibold flex items-center gap-1.5"
              title="Install Chrome / Edge / Brave / Firefox Media Grabber extension"
            >
              <Puzzle className="w-3.5 h-3.5" />
              Browser Extension
            </button>
            <button
              onClick={() => onOpenNewModal()}
              disabled={!writableMount}
              className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm disabled:opacity-45"
            >
              <Plus className="w-3.5 h-3.5" />
              New Download...
            </button>
          </div>
        </div>

        {/* Engine Readiness Strip */}
        {status && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              Direct HTTP Ready
            </span>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-semibold ${
                status.ffmpegReady
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${status.ffmpegReady ? 'bg-emerald-400' : 'bg-amber-400'}`} />
              DASH/HLS {status.ffmpegReady ? `FFmpeg ${status.ffmpegVersion || 'Ready'}` : 'FFmpeg Missing'}
            </span>
            {status.ytdlpReady ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                yt-dlp {status.ytdlpVersion || 'Ready'} • {status.concurrentFragments}× DASH/HLS
                {user.role === 'admin' && (
                  <button
                    type="button"
                    disabled={installingYtdlp}
                    onClick={handleInstallYtdlp}
                    title="Update managed yt-dlp binary to latest official release"
                    className="ml-1 pl-1.5 border-l border-emerald-500/30 text-[10px] text-emerald-300 hover:text-white inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-2.5 h-2.5 ${installingYtdlp ? 'animate-spin' : ''}`} />
                    {installingYtdlp ? 'Updating...' : 'Update'}
                  </button>
                )}
              </span>
            ) : (
              <>
                {user.role === 'admin' && (
                  <button
                    type="button"
                    disabled={installingYtdlp}
                    onClick={handleInstallYtdlp}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-600 hover:bg-blue-500 text-white font-semibold shadow-xs disabled:opacity-60"
                  >
                    {installingYtdlp ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <DownloadCloud className="w-3 h-3" />
                    )}
                    {installingYtdlp ? 'Installing yt-dlp...' : 'Install yt-dlp (1-Click)'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowInstallTip((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--bg-shell)] border border-[var(--border-strong)] hover:border-blue-500/50 text-[var(--text-secondary)] font-semibold"
                >
                  <Terminal className="w-3 h-3 text-sky-400" />
                  yt-dlp CLI Tip
                </button>
              </>
            )}
            <span className="text-[var(--text-muted)] font-mono-code ml-auto hidden md:inline">
              Max {status.maxConcurrent} concurrent •{' '}
              {status.maxFileSizeMb > 0 ? `Limit ${(status.maxFileSizeMb / 1024).toFixed(status.maxFileSizeMb >= 1024 ? 1 : 2)} GB` : 'No size cap'}
            </span>
          </div>
        )}

        {showInstallTip && status && !status.ytdlpReady && (
          <div className="rounded-xl bg-[var(--bg-shell)] border border-[var(--border-strong)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="space-y-0.5 min-w-0">
              <div className="font-semibold text-[var(--text-primary)]">
                Optional: Install <code className="font-mono-code text-sky-400">yt-dlp</code> on your VPS for YouTube, TikTok, IG, X &amp; 4× faster DASH/HLS
              </div>
              <code className="block font-mono-code text-[11px] text-emerald-400 truncate">$ {YTDLP_INSTALL_CMD}</code>
            </div>
            <button
              type="button"
              onClick={copyInstallCmd}
              className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs font-semibold text-blue-400 flex items-center gap-1 shrink-0 self-start sm:self-center"
            >
              {copiedTip ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedTip ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}

        {/* Quick Paste URL Bar */}
        <form onSubmit={handleQuickAdd} className="flex flex-col sm:flex-row gap-2">
          <div className="flex-1 flex items-center gap-2 min-w-0 rounded-xl bg-[var(--bg-shell)] border border-[var(--border-strong)] focus-within:border-blue-500 px-3 h-10">
            <DownloadCloud className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
            <input
              type="url"
              value={quickUrl}
              onChange={(e) => setQuickUrl(e.target.value)}
              placeholder="Paste direct file URL, .m3u8, .mpd, or video link..."
              className="flex-1 min-w-0 bg-transparent text-xs font-mono-code text-[var(--text-primary)] focus:outline-none"
            />
            {writableMount && (
              <span className="hidden lg:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] font-mono-code text-[var(--text-muted)] shrink-0 max-w-[180px] truncate">
                <FolderOpen className="w-3 h-3 text-amber-400 shrink-0" />
                {writableMount.name}:{defaultPath || '/'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onOpenNewModal(quickUrl.trim())}
              disabled={!writableMount}
              title="Inspect URL, pick quality, folder, or custom headers"
              className="h-10 px-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 disabled:opacity-45"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
              Options
            </button>
            <button
              type="submit"
              disabled={!quickUrl.trim() || !writableMount || quickSubmitting}
              className="h-10 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-45"
            >
              {quickSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <DownloadCloud className="w-3.5 h-3.5" />}
              Download
            </button>
          </div>
        </form>

        {/* Filter Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {(
            [
              ['all', 'All', counts.all],
              ['active', 'Active', counts.active],
              ['done', 'Completed', counts.done],
              ['failed', 'Failed / Canceled', counts.failed],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              onClick={() => setFilter(id)}
              className={`px-3 py-1 rounded-lg text-xs font-semibold flex items-center gap-1.5 shrink-0 transition-colors ${
                filter === id
                  ? 'bg-[var(--bg-selected)] text-blue-400 border border-blue-500/45'
                  : 'bg-[var(--bg-shell)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
              }`}
            >
              {label}
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono-code bg-black/15 dark:bg-white/10">
                {count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Download Tasks List */}
      <div className="flex-1 overflow-y-auto p-4 pb-24 md:pb-6">
        {loading && downloads.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--text-muted)]">Loading remote downloads...</div>
        ) : filtered.length === 0 ? (
          <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center text-[var(--text-muted)] gap-2 px-4">
            <DownloadCloud className="w-10 h-10 opacity-30" />
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              {downloads.length === 0 ? 'No remote downloads yet' : 'No downloads in this filter'}
            </p>
            <p className="text-xs max-w-md">
              Paste any HTTP/HTTPS file link, DASH (.mpd) / HLS (.m3u8) stream, or media URL above to save it straight into your sandboxed folders.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5 max-w-5xl mx-auto">
            {filtered.map((task) => {
              const isActive = task.status === 'running' || task.status === 'queued';
              const isPaused = task.status === 'paused';
              const isDone = task.status === 'done';
              const isFailed = task.status === 'failed' || task.status === 'canceled';
              const isBusy = busyId === task.id;
              const canPause = task.status === 'running' && (task.resolvedEngine === 'http' || task.engine === 'http');
              const pct =
                task.progress > 0
                  ? Math.min(100, task.progress)
                  : task.totalBytes > 0
                    ? Math.min(100, Math.round((task.downloadedBytes / task.totalBytes) * 100))
                    : isDone
                      ? 100
                      : 0;

              return (
                <div
                  key={task.id}
                  className="rounded-xl bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] p-4 space-y-2.5"
                >
                  {/* Top Row: Title + Badges + Actions */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        {task.status === 'running' && <Loader2 className="w-4 h-4 text-blue-400 animate-spin shrink-0" />}
                        {task.status === 'queued' && <Clock className="w-4 h-4 text-sky-400 shrink-0" />}
                        {isPaused && <Pause className="w-4 h-4 text-amber-400 shrink-0" />}
                        {isDone && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
                        {task.status === 'failed' && <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />}
                        {task.status === 'canceled' && <XCircle className="w-4 h-4 text-[var(--text-muted)] shrink-0" />}

                        <span className="text-sm font-bold text-[var(--text-primary)] truncate max-w-[420px]">
                          {task.filename || task.url}
                        </span>

                        <span className="px-1.5 py-0.5 rounded font-mono-code text-[10px] font-bold bg-[var(--bg-shell)] border border-[var(--border-strong)] text-sky-400">
                          {engineLabel(task.resolvedEngine || task.engine)}
                        </span>

                        {task.quality && task.quality !== 'best' && (
                          <span className="px-1.5 py-0.5 rounded font-mono-code text-[10px] font-semibold bg-purple-500/15 border border-purple-500/30 text-purple-300">
                            {task.quality}
                          </span>
                        )}

                        {(task.subtitleLangs || task.subtitleUrl || (task.subtitleTargets && task.subtitleTargets.length > 0)) && (
                          <span className="px-1.5 py-0.5 rounded font-mono-code text-[10px] font-semibold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                            CC
                          </span>
                        )}

                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold capitalize ${
                            task.status === 'running'
                              ? 'bg-blue-500/15 text-blue-300'
                              : task.status === 'queued'
                                ? 'bg-sky-500/15 text-sky-300'
                                : isPaused
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : isDone
                                    ? 'bg-emerald-500/15 text-emerald-400'
                                    : task.status === 'failed'
                                      ? 'bg-rose-500/15 text-rose-400'
                                      : 'bg-[var(--bg-hover)] text-[var(--text-muted)]'
                          }`}
                        >
                          {task.status}
                        </span>
                      </div>

                      <div className="text-[11px] font-mono-code text-sky-400 truncate">
                        {task.mountName || task.mountId} • {task.resultPath || task.targetDir}
                      </div>
                      <div className="text-[11px] font-mono-code text-[var(--text-muted)] truncate">{task.url}</div>
                    </div>

                    {/* Action Controls */}
                    <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                      {canPause && (
                        <button
                          disabled={isBusy}
                          onClick={() => runAction(task.id, () => api.downloadsPause(task.id), 'Pause')}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/35 hover:bg-amber-500/25 text-amber-300 text-xs font-semibold flex items-center gap-1 disabled:opacity-45"
                        >
                          <Pause className="w-3.5 h-3.5" /> Pause
                        </button>
                      )}

                      {isPaused && (
                        <button
                          disabled={isBusy}
                          onClick={() => runAction(task.id, () => api.downloadsResume(task.id), 'Resume')}
                          className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-45"
                        >
                          <Play className="w-3.5 h-3.5" /> Resume
                        </button>
                      )}

                      {(isActive || isPaused) && (
                        <button
                          disabled={isBusy}
                          onClick={() => runAction(task.id, () => api.downloadsCancel(task.id), 'Cancel')}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 hover:bg-rose-500/25 text-rose-400 text-xs font-semibold flex items-center gap-1 disabled:opacity-45"
                        >
                          <X className="w-3.5 h-3.5" /> Cancel
                        </button>
                      )}

                      {isFailed && (
                        <button
                          disabled={isBusy}
                          onClick={() => runAction(task.id, () => api.downloadsRetry(task.id), 'Retry')}
                          className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-45"
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> Retry
                        </button>
                      )}

                      {isDone && (
                        <button
                          onClick={() => onOpenInExplorer(task.mountId, task.targetDir, task.resultPath)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5"
                        >
                          <FolderOpen className="w-3.5 h-3.5" /> Open in Explorer
                        </button>
                      )}

                      {(isDone || isFailed) && (
                        <button
                          disabled={isBusy}
                          onClick={() => runAction(task.id, () => api.downloadsDelete(task.id), 'Remove')}
                          title="Remove from download history (keeps saved file)"
                          className="p-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-rose-500/15 hover:text-rose-400 text-[var(--text-muted)] disabled:opacity-45"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Progress Bar */}
                  {(isActive || isPaused) && (
                    <div className="space-y-1">
                      <div className="h-2 rounded-full bg-[var(--bg-hover)] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            isPaused
                              ? 'bg-amber-500'
                              : task.status === 'running' && task.totalBytes === 0 && pct === 0
                                ? 'bg-blue-500/80 w-1/3 animate-pulse'
                                : 'bg-gradient-to-r from-blue-500 to-sky-400'
                          }`}
                          style={
                            task.status === 'running' && task.totalBytes === 0 && pct === 0
                              ? undefined
                              : { width: `${pct}%` }
                          }
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-code text-[var(--text-secondary)]">
                        <span>
                          {formatBytes(task.downloadedBytes)}
                          {task.totalBytes > 0 ? ` / ${formatBytes(task.totalBytes)}` : ''}
                          {pct > 0 ? ` (${pct}%)` : ''}
                        </span>
                        <span className="text-[var(--text-muted)]">
                          {task.status === 'running' && task.speedBps > 0 ? `${formatBytes(task.speedBps)}/s` : ''}
                          {task.status === 'running' && task.etaSec > 0 ? ` • ETA ${formatDuration(task.etaSec)}` : ''}
                          {task.status === 'queued' ? 'Waiting for worker slot...' : ''}
                          {isPaused ? 'Paused (partial file preserved)' : ''}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Footer Metadata / Error */}
                  {task.error ? (
                    <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300 break-words">
                      {task.error}
                    </div>
                  ) : (
                    !isActive &&
                    !isPaused && (
                      <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center gap-2">
                        {task.downloadedBytes > 0 && (
                          <span className="font-mono-code text-[var(--text-secondary)]">
                            {formatBytes(task.downloadedBytes)}
                          </span>
                        )}
                        <span>•</span>
                        <span>
                          {task.completedAt
                            ? `Completed ${formatDate(task.completedAt)}`
                            : `Updated ${formatDate(task.updatedAt || task.createdAt)}`}
                        </span>
                      </div>
                    )
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ExtensionModal
        open={extensionModalOpen}
        defaultMount={writableMount?.id || defaultMount}
        defaultPath={defaultPath || '/'}
        onClose={() => setExtensionModalOpen(false)}
      />

      <VPSBrowserModal
        open={vpsBrowserOpen}
        mounts={mounts}
        defaultMount={writableMount?.id || defaultMount}
        defaultPath={defaultPath || '/'}
        initialUrl={quickUrl.trim()}
        onClose={() => setVpsBrowserOpen(false)}
        onDownloadQueued={onRefresh}
      />
    </div>
  );
}
