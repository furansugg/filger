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

  const aggregateSpeed = useMemo(
    () =>
      downloads
        .filter((d) => d.status === 'running')
        .reduce((acc, d) => acc + (d.speedBps || 0), 0),
    [downloads],
  );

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
      {/* Compact Header Strip */}
      <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-main)] flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center gap-2.5 flex-wrap min-w-0">
          <h2 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)] flex items-center gap-2 shrink-0">
            <DownloadCloud className="w-4 h-4 text-[var(--accent)]" />
            Remote Downloads
          </h2>

          {/* Compact Engine Readiness Pills */}
          {status && (
            <div className="flex flex-wrap items-center gap-1.5 font-mono-code text-[9.5px]">
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                HTTP
              </span>
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-semibold ${
                  status.ffmpegReady
                    ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-400'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${status.ffmpegReady ? 'bg-[var(--accent)]' : 'bg-amber-400'}`} />
                FFmpeg {status.ffmpegReady ? (status.ffmpegVersion ? status.ffmpegVersion.split('-')[0] : 'Ready') : 'Missing'}
              </span>
              {status.ytdlpReady ? (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] font-semibold">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                  yt-dlp {status.ytdlpVersion || 'Ready'}
                  {user.role === 'admin' && (
                    <button
                      type="button"
                      disabled={installingYtdlp}
                      onClick={handleInstallYtdlp}
                      title="Update managed yt-dlp binary"
                      className="ml-1 pl-1 border-l border-[var(--accent-border)] hover:underline inline-flex items-center gap-0.5 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-2.5 h-2.5 ${installingYtdlp ? 'animate-spin' : ''}`} />
                      {installingYtdlp ? '...' : 'Update'}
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
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--cta-bg)] text-[var(--cta-fg)] font-semibold disabled:opacity-50"
                    >
                      {installingYtdlp ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <DownloadCloud className="w-2.5 h-2.5" />}
                      {installingYtdlp ? 'Installing...' : 'Install yt-dlp'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowInstallTip((v) => !v)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <Terminal className="w-2.5 h-2.5 text-sky-400" />
                    CLI Tip
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          {user.role === 'admin' && (
            <label className="h-7 inline-flex items-center gap-1.5 px-2 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showAll}
                onChange={(e) => onToggleShowAll(e.target.checked)}
                className="accent-emerald-500 rounded"
              />
              All Users
            </label>
          )}
          <button
            onClick={onRefresh}
            title="Refresh downloads"
            className="w-7 h-7 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {counts.done + counts.failed > 0 && (
            <button
              onClick={handleClearFinished}
              className="h-7 px-2.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Clear Finished
            </button>
          )}
          <button
            type="button"
            onClick={() => setVpsBrowserOpen(true)}
            disabled={!writableMount}
            className="h-7 px-2.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[11px] font-medium flex items-center gap-1.5 disabled:opacity-45 transition-colors"
            title="Open interactive headless Chromium on your VPS to click Play & sniff IP-locked streams"
          >
            <MonitorPlay className="w-3.5 h-3.5 text-sky-400" />
            VPS Browser
          </button>
          <button
            type="button"
            onClick={() => setExtensionModalOpen(true)}
            className="h-7 px-2.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[11px] font-medium flex items-center gap-1.5 transition-colors"
            title="Install Chrome / Edge / Brave / Firefox Media Grabber extension"
          >
            <Puzzle className="w-3.5 h-3.5 text-violet-400" />
            Extension
          </button>
          <button
            onClick={() => onOpenNewModal()}
            disabled={!writableMount}
            className="h-7 px-2.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[11px] font-semibold flex items-center gap-1 disabled:opacity-45 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Advanced
          </button>
        </div>
      </div>

      {showInstallTip && status && !status.ytdlpReady && (
        <div className="px-4 py-2 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11.5px]">
          <div className="min-w-0">
            <span className="text-[var(--text-secondary)]">Install yt-dlp on VPS: </span>
            <code className="font-mono-code text-[var(--accent)]">$ {YTDLP_INSTALL_CMD}</code>
          </div>
          <button
            type="button"
            onClick={copyInstallCmd}
            className="h-6 px-2 rounded bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1 shrink-0 self-start sm:self-center"
          >
            {copiedTip ? <Check className="w-3 h-3 text-[var(--accent)]" /> : <Copy className="w-3 h-3" />}
            {copiedTip ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}

      {/* Compact Quick Queue Bar */}
      <form
        onSubmit={handleQuickAdd}
        className="px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex flex-col sm:flex-row gap-1.5 shrink-0"
      >
        <div className="flex-1 flex items-center gap-2 min-w-0 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] focus-within:border-[var(--accent)] px-2.5 h-7.5 transition-colors">
          <DownloadCloud className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <input
            type="url"
            value={quickUrl}
            onChange={(e) => setQuickUrl(e.target.value)}
            placeholder="Paste direct URL, .m3u8, .mpd, or video link..."
            className="flex-1 min-w-0 bg-transparent text-[11.5px] font-mono-code text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {writableMount && (
            <span className="hidden lg:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] font-mono-code text-[var(--text-muted)] shrink-0 max-w-[180px] truncate">
              <FolderOpen className="w-2.5 h-2.5 text-amber-400 shrink-0" />
              {writableMount.name}:{defaultPath || '/'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onOpenNewModal(quickUrl.trim())}
            disabled={!writableMount}
            title="Probe quality, pick folder, subtitles, or custom headers"
            className="h-7.5 px-2.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 disabled:opacity-45 transition-colors"
          >
            <SlidersHorizontal className="w-3 h-3 text-[var(--text-secondary)]" />
            Probe & Options
          </button>
          <button
            type="submit"
            disabled={!quickUrl.trim() || !writableMount || quickSubmitting}
            className="h-7.5 px-3 rounded-md bg-[var(--accent-soft)] border border-[var(--accent-border)] hover:brightness-110 text-[var(--accent)] text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-40 transition-all"
          >
            {quickSubmitting ? <Loader2 className="w-3 h-3 animate-spin" /> : <DownloadCloud className="w-3 h-3" />}
            Queue Now
          </button>
        </div>
      </form>

      {/* Underlined Filter Tabs + Live Aggregate Speed */}
      <div className="px-4 h-[34px] border-b border-[var(--border-subtle)] bg-[var(--bg-main)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-4 h-full overflow-x-auto">
          {(
            [
              ['all', 'All', counts.all],
              ['active', 'Active', counts.active],
              ['done', 'Completed', counts.done],
              ['failed', 'Failed', counts.failed],
            ] as const
          ).map(([id, label, count]) => {
            const isSel = filter === id;
            return (
              <button
                key={id}
                onClick={() => setFilter(id)}
                className={`relative h-full flex items-center gap-1.5 text-[11.5px] shrink-0 transition-colors ${
                  isSel
                    ? 'text-[var(--text-primary)] font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)] font-medium'
                }`}
              >
                {label}
                <span className="font-mono-code text-[10px] opacity-75">({count})</span>
                {isSel && (
                  <span className="absolute bottom-0 inset-x-0 h-[2px] bg-[var(--accent)]" />
                )}
              </button>
            );
          })}
        </div>

        <div className="hidden md:flex items-center gap-2 font-mono-code text-[10px] shrink-0">
          {aggregateSpeed > 0 && (
            <span className="text-[var(--accent)] font-semibold">
              ● {formatBytes(aggregateSpeed)}/s aggregate
            </span>
          )}
          {status && (
            <span className="text-[var(--text-muted)]">
              {aggregateSpeed > 0 ? ' · ' : ''}Max {status.maxConcurrent} workers
              {status.maxFileSizeMb > 0
                ? ` · Cap ${(status.maxFileSizeMb / 1024).toFixed(status.maxFileSizeMb >= 1024 ? 1 : 2)} GB`
                : ''}
            </span>
          )}
        </div>
      </div>

      {/* Desktop Column Headers */}
      <div className="hidden lg:grid grid-cols-[minmax(0,1fr)_140px_240px_140px_110px] items-center h-7 px-4 gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] font-mono-code text-[9.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase shrink-0">
        <div>Task / Target Path</div>
        <div>Engine · Quality</div>
        <div>Progress</div>
        <div>Speed / ETA</div>
        <div className="text-right">Actions</div>
      </div>

      {/* Compact Hairline Queue Table */}
      <div className="flex-1 overflow-y-auto pb-20 md:pb-6">
        {loading && downloads.length === 0 ? (
          <div className="p-8 text-center font-mono-code text-[11px] text-[var(--text-muted)]">
            Loading remote downloads...
          </div>
        ) : filtered.length === 0 ? (
          <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center text-[var(--text-muted)] gap-2 px-4">
            <div className="w-10 h-10 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
              <DownloadCloud className="w-4 h-4 opacity-50" />
            </div>
            <p className="text-[13px] font-semibold text-[var(--text-primary)]">
              {downloads.length === 0 ? 'No remote downloads yet' : 'No downloads in this filter'}
            </p>
            <p className="text-[11.5px] max-w-md">
              Paste any HTTP/HTTPS file link, DASH (.mpd) / HLS (.m3u8) stream, or media URL above to download server-side on your VPS.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]/65">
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
                  className={`relative px-4 py-2.5 lg:grid lg:grid-cols-[minmax(0,1fr)_140px_240px_140px_110px] lg:items-center gap-3 flex flex-col transition-colors ${
                    task.status === 'running'
                      ? 'bg-[var(--bg-selected)]/60'
                      : task.status === 'failed'
                        ? 'bg-rose-500/[0.04]'
                        : 'hover:bg-[var(--bg-hover)]/60'
                  }`}
                >
                  {/* 2px Left Status Rail */}
                  {task.status === 'running' && (
                    <span className="pointer-events-none absolute left-0 top-0 bottom-0 w-[2px] bg-[var(--accent)]" />
                  )}
                  {task.status === 'failed' && (
                    <span className="pointer-events-none absolute left-0 top-0 bottom-0 w-[2px] bg-rose-400" />
                  )}
                  {isPaused && (
                    <span className="pointer-events-none absolute left-0 top-0 bottom-0 w-[2px] bg-amber-400" />
                  )}

                  {/* Col 1: File / Target / URL */}
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {task.status === 'running' && <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin shrink-0" />}
                      {task.status === 'queued' && <Clock className="w-3.5 h-3.5 text-sky-400 shrink-0" />}
                      {isPaused && <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                      {isDone && <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                      {task.status === 'failed' && <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />}
                      {task.status === 'canceled' && <XCircle className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />}
                      <span
                        className={`text-[12px] font-semibold truncate ${
                          task.status === 'failed' ? 'text-rose-300' : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {task.filename || task.url}
                      </span>
                      {(task.subtitleLangs || task.subtitleUrl || (task.subtitleTargets && task.subtitleTargets.length > 0)) && (
                        <span className="px-1 py-[1px] rounded font-mono-code text-[8.5px] font-bold bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] shrink-0">
                          CC
                        </span>
                      )}
                    </div>
                    <div className="font-mono-code text-[10px] text-[var(--text-muted)] truncate">
                      {task.error ? (
                        <span className="text-rose-400/90">{task.error}</span>
                      ) : (
                        <>
                          <span className="text-[var(--text-secondary)]">
                            {task.mountName || task.mountId}:{task.resultPath || task.targetDir}
                          </span>
                          {' · '}
                          <span>{task.url}</span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Col 2: Engine + Quality Pill */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`px-1.5 py-0.5 rounded font-mono-code text-[9.5px] font-semibold border ${
                        task.status === 'failed'
                          ? 'bg-rose-500/10 border-rose-500/30 text-rose-400'
                          : (task.resolvedEngine || task.engine) === 'ytdlp'
                            ? 'bg-violet-500/12 border-violet-500/30 text-violet-300'
                            : (task.resolvedEngine || task.engine) === 'ffmpeg' || (task.resolvedEngine || task.engine) === 'stream'
                              ? 'bg-sky-500/12 border-sky-500/30 text-sky-300'
                              : 'bg-[var(--bg-elevated)] border-[var(--border-strong)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {engineLabel(task.resolvedEngine || task.engine)}
                      {task.quality && task.quality !== 'best' ? ` · ${task.quality}` : ''}
                    </span>
                  </div>

                  {/* Col 3: Progress / Status */}
                  <div className="min-w-0">
                    {isActive || isPaused ? (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 font-mono-code text-[10px]">
                          <span className={`font-bold ${isPaused ? 'text-amber-400' : 'text-[var(--accent)]'}`}>
                            {pct > 0 ? `${pct}%` : task.status === 'queued' ? 'Queued' : '...'}
                          </span>
                          <span className="text-[var(--text-secondary)] truncate">
                            {formatBytes(task.downloadedBytes)}
                            {task.totalBytes > 0 ? ` / ${formatBytes(task.totalBytes)}` : ''}
                          </span>
                        </div>
                        <div className="h-[3.5px] rounded-full bg-[var(--border-subtle)] overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              isPaused
                                ? 'bg-amber-400'
                                : task.status === 'running' && task.totalBytes === 0 && pct === 0
                                  ? 'bg-[var(--accent)] w-1/3 animate-pulse'
                                  : 'bg-[var(--accent)]'
                            }`}
                            style={
                              task.status === 'running' && task.totalBytes === 0 && pct === 0
                                ? undefined
                                : { width: `${pct}%` }
                            }
                          />
                        </div>
                      </div>
                    ) : isDone ? (
                      <div className="font-mono-code text-[10.5px] text-[var(--accent)] font-medium">
                        ● Completed{task.downloadedBytes > 0 ? ` · ${formatBytes(task.downloadedBytes)}` : ''}
                      </div>
                    ) : (
                      <div className="font-mono-code text-[10.5px] text-rose-400 font-medium capitalize">
                        ✕ {task.status}
                      </div>
                    )}
                  </div>

                  {/* Col 4: Speed / ETA / Timestamp */}
                  <div className="font-mono-code text-[10.5px]">
                    {task.status === 'running' ? (
                      <div>
                        <div className="text-[var(--accent)] font-semibold">
                          {task.speedBps > 0 ? `${formatBytes(task.speedBps)}/s` : 'Starting...'}
                        </div>
                        {task.etaSec > 0 && (
                          <div className="text-[9.5px] text-[var(--text-muted)]">ETA {formatDuration(task.etaSec)}</div>
                        )}
                      </div>
                    ) : task.status === 'queued' ? (
                      <span className="text-[var(--text-muted)]">Waiting slot</span>
                    ) : isPaused ? (
                      <span className="text-amber-400">PAUSED</span>
                    ) : (
                      <span className="text-[var(--text-muted)] text-[10px]">
                        {formatDate(task.completedAt || task.updatedAt || task.createdAt)}
                      </span>
                    )}
                  </div>

                  {/* Col 5: Compact Actions */}
                  <div className="flex items-center lg:justify-end gap-1 shrink-0">
                    {canPause && (
                      <button
                        disabled={isBusy}
                        onClick={() => runAction(task.id, () => api.downloadsPause(task.id), 'Pause')}
                        title="Pause"
                        className="w-6.5 h-6.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:border-amber-500/40 text-amber-400 flex items-center justify-center disabled:opacity-40"
                      >
                        <Pause className="w-3 h-3" />
                      </button>
                    )}

                    {isPaused && (
                      <button
                        disabled={isBusy}
                        onClick={() => runAction(task.id, () => api.downloadsResume(task.id), 'Resume')}
                        title="Resume"
                        className="w-6.5 h-6.5 rounded-[5px] bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] flex items-center justify-center disabled:opacity-40"
                      >
                        <Play className="w-3 h-3 fill-current" />
                      </button>
                    )}

                    {(isActive || isPaused) && (
                      <button
                        disabled={isBusy}
                        onClick={() => runAction(task.id, () => api.downloadsCancel(task.id), 'Cancel')}
                        title="Cancel"
                        className="w-6.5 h-6.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:border-rose-500/40 hover:text-rose-400 text-[var(--text-muted)] flex items-center justify-center disabled:opacity-40"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}

                    {isFailed && (
                      <button
                        disabled={isBusy}
                        onClick={() => runAction(task.id, () => api.downloadsRetry(task.id), 'Retry')}
                        className="h-6.5 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[10.5px] font-medium flex items-center gap-1 disabled:opacity-40"
                      >
                        <RotateCcw className="w-3 h-3" /> Retry
                      </button>
                    )}

                    {isDone && (
                      <button
                        onClick={() => onOpenInExplorer(task.mountId, task.targetDir, task.resultPath)}
                        className="h-6.5 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:border-[var(--accent-border)] hover:text-[var(--accent)] text-[var(--text-primary)] text-[10.5px] font-medium flex items-center gap-1 transition-colors"
                      >
                        <FolderOpen className="w-3 h-3" /> Open
                      </button>
                    )}

                    {(isDone || isFailed) && (
                      <button
                        disabled={isBusy}
                        onClick={() => runAction(task.id, () => api.downloadsDelete(task.id), 'Remove')}
                        title="Remove from history (keeps saved file)"
                        className="w-6.5 h-6.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-rose-500/40 hover:text-rose-400 text-[var(--text-muted)] flex items-center justify-center disabled:opacity-40"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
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
