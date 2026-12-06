import { Archive, CheckCircle2, ChevronDown, ChevronUp, Loader2, X, XCircle } from 'lucide-react';
import { cancelUploadTask } from '../../api/uploader';
import { useExplorerStore } from '../../stores/explorerStore';
import { formatBytes } from '../../utils/format';

export function UploadDrawer() {
  const { uploads, jobs, uploadDrawerOpen, setUploadDrawerOpen, clearCompletedUploads } = useExplorerStore();

  const activeUploads = uploads.filter((u) => u.status === 'uploading' || u.status === 'queued').length;
  const activeJobs = jobs.filter((j) => j.status === 'running').length;
  const totalItems = uploads.length + jobs.length;

  if (totalItems === 0) return null;

  return (
    <div className="fixed bottom-20 md:bottom-4 right-4 z-40 w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden">
      {/* Header */}
      <div
        onClick={() => setUploadDrawerOpen(!uploadDrawerOpen)}
        className="flex items-center justify-between px-3.5 py-2.5 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] cursor-pointer select-none"
      >
        <div className="flex items-center gap-2 text-xs font-bold text-[var(--text-primary)]">
          {activeUploads + activeJobs > 0 ? (
            <Loader2 className="w-3.5 h-3.5 text-blue-400 animate-spin" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          )}
          <span>
            Transfers & Jobs {activeUploads + activeJobs > 0 ? `• ${activeUploads + activeJobs} active` : '• Complete'}
          </span>
        </div>
        <div className="flex items-center gap-1">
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
        <div className="max-h-64 overflow-y-auto p-2.5 space-y-2">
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
