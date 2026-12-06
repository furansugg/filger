import { Archive, CheckCircle2, ChevronDown, ChevronUp, DownloadCloud, Loader2, Pause, Play, X, XCircle } from 'lucide-react';
import { api } from '../../api/client';
import { cancelUploadTask } from '../../api/uploader';
import { useExplorerStore } from '../../stores/explorerStore';
import { formatBytes, formatDuration } from '../../utils/format';

export function UploadDrawer() {
  const {
    uploads,
    jobs,
    downloads,
    uploadDrawerOpen,
    setUploadDrawerOpen,
    clearCompletedUploads,
    upsertDownload,
    setActiveSection,
  } = useExplorerStore();

  const now = Date.now();
  const visibleDownloads = downloads
    .filter((d) => {
      if (d.status === 'running' || d.status === 'queued' || d.status === 'paused') return true;
      const updated = new Date(d.updatedAt || d.createdAt).getTime();
      return !Number.isNaN(updated) && now - updated < 5 * 60 * 1000;
    })
    .slice(0, 6);

  const activeUploads = uploads.filter((u) => u.status === 'uploading' || u.status === 'queued').length;
  const activeJobs = jobs.filter((j) => j.status === 'running').length;
  const activeDownloads = visibleDownloads.filter((d) => d.status === 'running' || d.status === 'queued').length;
  const totalActive = activeUploads + activeJobs + activeDownloads;
  const totalItems = uploads.length + jobs.length + visibleDownloads.length;

  if (totalItems === 0) return null;

  return (
    <div className="fixed bottom-20 md:bottom-4 right-4 z-40 w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden">
      {/* Header */}
      <div
        onClick={() => setUploadDrawerOpen(!uploadDrawerOpen)}
        className="flex items-center justify-between px-3.5 py-2.5 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] cursor-pointer select-none"
      >
        <div className="flex items-center gap-2 text-xs font-bold text-[var(--text-primary)]">
          {totalActive > 0 ? (
            <Loader2 className="w-3.5 h-3.5 text-blue-400 animate-spin" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          )}
          <span>
            Transfers & Jobs {totalActive > 0 ? `• ${totalActive} active` : '• Complete'}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {visibleDownloads.length > 0 && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setActiveSection('downloads');
              }}
              className="text-[10px] text-blue-400 hover:underline font-semibold px-1.5"
            >
              Downloads
            </button>
          )}
          {uploads.some((u) => u.status === 'done' || u.status === 'error' || u.status === 'canceled') && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                clearCompletedUploads();
              }}
              className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1.5"
            >
              Clear
            </button>
          )}
          {uploadDrawerOpen ? <ChevronDown className="w-4 h-4 text-[var(--text-muted)]" /> : <ChevronUp className="w-4 h-4 text-[var(--text-muted)]" />}
        </div>
      </div>

      {uploadDrawerOpen && (
        <div className="max-h-72 overflow-y-auto p-2.5 space-y-2">
          {/* Remote Downloads (SSE) */}
          {visibleDownloads.map((d) => {
            const pct =
              d.progress > 0
                ? Math.min(100, d.progress)
                : d.totalBytes > 0
                  ? Math.min(100, Math.round((d.downloadedBytes / d.totalBytes) * 100))
                  : d.status === 'done'
                    ? 100
                    : 0;
            const canPause = d.status === 'running' && (d.resolvedEngine === 'http' || d.engine === 'http');
            return (
              <div key={d.id} className="rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] p-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)] truncate">
                    <DownloadCloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">{d.filename || d.url}</span>
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {d.status === 'done' ? (
                      <span className="text-emerald-400 font-semibold text-[11px]">✓ Done</span>
                    ) : d.status === 'failed' || d.status === 'canceled' ? (
                      <XCircle className="w-3.5 h-3.5 text-rose-400" />
                    ) : (
                      <>
                        <span className="font-mono-code text-[11px] font-bold text-blue-400">
                          {d.status === 'paused' ? 'Paused' : `${pct}%`}
                        </span>
                        {canPause && (
                          <button
                            onClick={() => api.downloadsPause(d.id).then((r) => upsertDownload(r.download)).catch(() => {})}
                            className="text-[var(--text-muted)] hover:text-amber-400"
                            title="Pause download"
                          >
                            <Pause className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {d.status === 'paused' && (
                          <button
                            onClick={() => api.downloadsResume(d.id).then((r) => upsertDownload(r.download)).catch(() => {})}
                            className="text-[var(--text-muted)] hover:text-blue-400"
                            title="Resume download"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => api.downloadsCancel(d.id).then((r) => upsertDownload(r.download)).catch(() => {})}
                          className="text-[var(--text-muted)] hover:text-rose-400"
                          title="Cancel download"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {(d.status === 'running' || d.status === 'queued' || d.status === 'paused') && (
                  <div className="h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        d.status === 'paused'
                          ? 'bg-amber-500'
                          : d.status === 'running' && d.totalBytes === 0 && pct === 0
                            ? 'bg-emerald-500 w-1/3 animate-pulse'
                            : 'bg-emerald-500'
                      }`}
                      style={
                        d.status === 'running' && d.totalBytes === 0 && pct === 0
                          ? undefined
                          : { width: `${pct}%` }
                      }
                    />
                  </div>
                )}
                <div className="text-[10px] text-[var(--text-muted)] truncate">
                  {d.error ? (
                    <span className="text-rose-400">{d.error}</span>
                  ) : d.status === 'done' ? (
                    `${formatBytes(d.downloadedBytes)} • Saved to ${d.targetDir}`
                  ) : (
                    `${formatBytes(d.downloadedBytes)}${d.totalBytes > 0 ? ` / ${formatBytes(d.totalBytes)}` : ''}${
                      d.speedBps > 0 ? ` • ${formatBytes(d.speedBps)}/s` : ''
                    }${d.etaSec > 0 ? ` • ETA ${formatDuration(d.etaSec)}` : ''}`
                  )}
                </div>
              </div>
            );
          })}

          {/* Background Archive Jobs (SSE) */}
          {jobs.slice(0, 5).map((j) => (
            <div key={j.id} className="rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)] truncate">
                  <Archive className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                  {j.title}
                </span>
                <span className="font-mono-code text-[11px] font-bold text-blue-400 shrink-0">
                  {j.status === 'done' ? '✓' : j.status === 'failed' ? '✕' : `${j.progress}%`}
                </span>
              </div>
              {j.status === 'running' && (
                <div className="h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden">
                  <div className="h-full bg-orange-500 rounded-full transition-all" style={{ width: `${j.progress}%` }} />
                </div>
              )}
              <div className="text-[10px] text-[var(--text-muted)] truncate">
                {j.error ? <span className="text-rose-400">{j.error}</span> : j.message || j.status}
              </div>
            </div>
          ))}

          {/* Chunked Uploads */}
          {uploads.map((u) => {
            const pct = u.totalBytes > 0 ? Math.min(100, Math.round((u.uploadedBytes / u.totalBytes) * 100)) : u.status === 'done' ? 100 : 0;
            return (
              <div key={u.id} className="rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] p-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[var(--text-primary)] truncate">{u.fileName}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {u.status === 'done' ? (
                      <span className="text-emerald-400 font-semibold text-[11px]">✓ Done</span>
                    ) : u.status === 'error' || u.status === 'canceled' ? (
                      <XCircle className="w-3.5 h-3.5 text-rose-400" />
                    ) : (
                      <>
                        <span className="font-mono-code text-[11px] font-bold text-blue-400">{pct}%</span>
                        <button
                          onClick={() => cancelUploadTask(u.id)}
                          className="text-[var(--text-muted)] hover:text-rose-400"
                          title="Cancel upload"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {(u.status === 'uploading' || u.status === 'queued') && (
                  <div className="h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden">
                    <div className="h-full bg-blue-500 rounded-full transition-all" style={{ width: `${pct}%` }} />
                  </div>
                )}
                <div className="text-[10px] text-[var(--text-muted)] truncate">
                  {u.error ? (
                    <span className="text-rose-400">{u.error}</span>
                  ) : u.status === 'done' ? (
                    `${formatBytes(u.totalBytes)} • Uploaded`
                  ) : (
                    `Chunk ${u.chunkIndex}/${u.totalChunks} • ${formatBytes(u.speedBps)}/s • 16 MB chunks`
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
