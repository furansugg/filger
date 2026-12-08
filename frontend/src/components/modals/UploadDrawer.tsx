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
    <div className="fixed bottom-16 md:bottom-8 right-3 z-40 w-[320px] max-w-[calc(100vw-1.5rem)] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-sidebar)] shadow-2xl overflow-hidden">
      <div className="h-px w-full bg-[var(--accent)]/45" />
      {/* Compact Header */}
      <div
        onClick={() => setUploadDrawerOpen(!uploadDrawerOpen)}
        className="flex items-center justify-between px-3 h-8 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] cursor-pointer select-none"
      >
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
          {totalActive > 0 ? (
            <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)]" />
          )}
          <span>
            Transfers {totalActive > 0 ? `· ${totalActive} active` : '· Done'}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {visibleDownloads.length > 0 && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setActiveSection('downloads');
              }}
              className="font-mono-code text-[10px] text-[var(--accent)] hover:underline px-1"
            >
              Queue
            </button>
          )}
          {uploads.some((u) => u.status === 'done' || u.status === 'error' || u.status === 'canceled') && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                clearCompletedUploads();
              }}
              className="font-mono-code text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1"
            >
              Clear
            </button>
          )}
          {uploadDrawerOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          )}
        </div>
      </div>

      {uploadDrawerOpen && (
        <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border-subtle)]/65 bg-[var(--bg-shell)]">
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
              <div key={d.id} className="px-3 py-2 space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="flex items-center gap-1.5 font-medium text-[var(--text-primary)] truncate">
                    <DownloadCloud className="w-3 h-3 text-[var(--accent)] shrink-0" />
                    <span className="truncate">{d.filename || d.url}</span>
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {d.status === 'done' ? (
                      <span className="font-mono-code text-[var(--accent)] font-semibold text-[10px]">✓ Done</span>
                    ) : d.status === 'failed' || d.status === 'canceled' ? (
                      <XCircle className="w-3.5 h-3.5 text-rose-400" />
                    ) : (
                      <>
                        <span className="font-mono-code text-[10px] font-bold text-[var(--accent)]">
                          {d.status === 'paused' ? 'Paused' : `${pct}%`}
                        </span>
                        {canPause && (
                          <button
                            onClick={() => api.downloadsPause(d.id).then((r) => upsertDownload(r.download)).catch(() => {})}
                            className="text-[var(--text-muted)] hover:text-amber-400"
                            title="Pause download"
                          >
                            <Pause className="w-3 h-3" />
                          </button>
                        )}
                        {d.status === 'paused' && (
                          <button
                            onClick={() => api.downloadsResume(d.id).then((r) => upsertDownload(r.download)).catch(() => {})}
                            className="text-[var(--text-muted)] hover:text-[var(--accent)]"
                            title="Resume download"
                          >
                            <Play className="w-3 h-3" />
                          </button>
                        )}
                        <button
                          onClick={() => api.downloadsCancel(d.id).then((r) => upsertDownload(r.download)).catch(() => {})}
                          className="text-[var(--text-muted)] hover:text-rose-400"
                          title="Cancel download"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {(d.status === 'running' || d.status === 'queued' || d.status === 'paused') && (
                  <div className="h-[3px] rounded-full bg-[var(--border-subtle)] overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        d.status === 'paused'
                          ? 'bg-amber-400'
                          : d.status === 'running' && d.totalBytes === 0 && pct === 0
                            ? 'bg-[var(--accent)] w-1/3 animate-pulse'
                            : 'bg-[var(--accent)]'
                      }`}
                      style={
                        d.status === 'running' && d.totalBytes === 0 && pct === 0
                          ? undefined
                          : { width: `${pct}%` }
                      }
                    />
                  </div>
                )}
                <div className="font-mono-code text-[9.5px] text-[var(--text-muted)] truncate">
                  {d.error ? (
                    <span className="text-rose-400">{d.error}</span>
                  ) : d.status === 'done' ? (
                    `${formatBytes(d.downloadedBytes)} · ${d.targetDir}`
                  ) : (
                    `${formatBytes(d.downloadedBytes)}${d.totalBytes > 0 ? ` / ${formatBytes(d.totalBytes)}` : ''}${
                      d.speedBps > 0 ? ` · ${formatBytes(d.speedBps)}/s` : ''
                    }${d.etaSec > 0 ? ` · ETA ${formatDuration(d.etaSec)}` : ''}`
                  )}
                </div>
              </div>
            );
          })}

          {/* Background Archive Jobs (SSE) */}
          {jobs.slice(0, 5).map((j) => (
            <div key={j.id} className="px-3 py-2 space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="flex items-center gap-1.5 font-medium text-[var(--text-primary)] truncate">
                  <Archive className="w-3 h-3 text-amber-400 shrink-0" />
                  {j.title}
                </span>
                <span className="font-mono-code text-[10px] font-bold text-[var(--accent)] shrink-0">
                  {j.status === 'done' ? '✓' : j.status === 'failed' ? '✕' : `${j.progress}%`}
                </span>
              </div>
              {j.status === 'running' && (
                <div className="h-[3px] rounded-full bg-[var(--border-subtle)] overflow-hidden">
                  <div className="h-full bg-amber-400 rounded-full transition-all" style={{ width: `${j.progress}%` }} />
                </div>
              )}
              <div className="font-mono-code text-[9.5px] text-[var(--text-muted)] truncate">
                {j.error ? <span className="text-rose-400">{j.error}</span> : j.message || j.status}
              </div>
            </div>
          ))}

          {/* Chunked Uploads */}
          {uploads.map((u) => {
            const pct = u.totalBytes > 0 ? Math.min(100, Math.round((u.uploadedBytes / u.totalBytes) * 100)) : u.status === 'done' ? 100 : 0;
            return (
              <div key={u.id} className="px-3 py-2 space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-[var(--text-primary)] truncate">↑ {u.fileName}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    {u.status === 'done' ? (
                      <span className="font-mono-code text-[var(--accent)] font-semibold text-[10px]">✓ Done</span>
                    ) : u.status === 'error' || u.status === 'canceled' ? (
                      <XCircle className="w-3.5 h-3.5 text-rose-400" />
                    ) : (
                      <>
                        <span className="font-mono-code text-[10px] font-bold text-[var(--accent)]">{pct}%</span>
                        <button
                          onClick={() => cancelUploadTask(u.id)}
                          className="text-[var(--text-muted)] hover:text-rose-400"
                          title="Cancel upload"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {(u.status === 'uploading' || u.status === 'queued') && (
                  <div className="h-[3px] rounded-full bg-[var(--border-subtle)] overflow-hidden">
                    <div className="h-full bg-[var(--accent)] rounded-full transition-all" style={{ width: `${pct}%` }} />
                  </div>
                )}
                <div className="font-mono-code text-[9.5px] text-[var(--text-muted)] truncate">
                  {u.error ? (
                    <span className="text-rose-400">{u.error}</span>
                  ) : u.status === 'done' ? (
                    `${formatBytes(u.totalBytes)} · Uploaded`
                  ) : (
                    `Chunk ${u.chunkIndex}/${u.totalChunks} · ${formatBytes(u.speedBps)}/s`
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
