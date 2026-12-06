import { Download, Edit3, Eye, Link2, Play, X } from 'lucide-react';
import { api } from '../../api/client';
import type { FileEntry, PermissionSet } from '../../api/types';
import { formatBytes, formatDate } from '../../utils/format';
import { categoryLabel, FileIcon } from '../common/FileIcon';

interface InspectorDrawerProps {
  mountId: string;
  entry: FileEntry | null;
  selectedCount: number;
  permissions: PermissionSet;
  onClose: () => void;
  onPreview: (entry: FileEntry) => void;
  onEdit: (entry: FileEntry) => void;
  onShare: (entry: FileEntry) => void;
}

export function InspectorDrawer({
  mountId,
  entry,
  selectedCount,
  permissions,
  onClose,
  onPreview,
  onEdit,
  onShare,
}: InspectorDrawerProps) {
  return (
    <aside className="hidden lg:flex w-72 shrink-0 flex-col h-full bg-[var(--bg-sidebar)] border-l border-[var(--border-subtle)] p-4 overflow-y-auto gap-4 select-none">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold tracking-widest text-[var(--text-muted)] uppercase">Properties</span>
        <button onClick={onClose} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
          <X className="w-4 h-4" />
        </button>
      </div>

      {!entry ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-4 text-xs text-[var(--text-muted)] gap-2">
          <div className="w-12 h-12 rounded-2xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] flex items-center justify-center">
            <Eye className="w-5 h-5 opacity-50" />
          </div>
          <p>Select a file or folder to inspect metadata, streaming info, and permissions.</p>
        </div>
      ) : (
        <>
          {/* Preview Banner */}
          <div
            onClick={() => !entry.isDir && onPreview(entry)}
            className="relative h-36 rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-shell)] flex items-center justify-center cursor-pointer group"
          >
            {entry.category === 'image' || entry.category === 'video' ? (
              <>
                <img
                  src={api.thumbUrl(mountId, entry.path)}
                  alt={entry.name}
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = 'none';
                  }}
                />
                {entry.category === 'video' && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/40 transition-colors">
                    <div className="w-11 h-11 rounded-full bg-black/70 border border-white/40 flex items-center justify-center">
                      <Play className="w-4 h-4 text-white fill-white ml-0.5" />
                    </div>
                  </div>
                )}
                {entry.hasSubtitle && (
                  <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-emerald-950/90 border border-emerald-500/40 text-emerald-300 font-mono-code text-[10px] font-bold">
                    CC .srt
                  </span>
                )}
              </>
            ) : (
              <FileIcon category={entry.category} ext={entry.ext} size="lg" />
            )}
          </div>

          {/* Name & Summary */}
          <div>
            <h3 className="text-sm font-bold text-[var(--text-primary)] break-all leading-snug">{entry.name}</h3>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              {categoryLabel(entry.category, entry.ext)}
              {!entry.isDir && ` • ${formatBytes(entry.size)}`}
              {selectedCount > 1 && ` (+${selectedCount - 1} more selected)`}
            </p>
          </div>

          {/* Quick Actions */}
          <div className="flex items-center gap-2">
            {!entry.isDir && (
              <button
                onClick={() => onPreview(entry)}
                className="flex-1 h-8.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
              >
                {entry.category === 'video' ? (
                  <>
                    <Play className="w-3.5 h-3.5 fill-white" /> Play Video
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5" /> Preview
                  </>
                )}
              </button>
            )}
            {!entry.isDir && ['code', 'text', 'subtitle'].includes(entry.category) && (
              <button
                onClick={() => onEdit(entry)}
                title="Edit in CodeMirror"
                className="h-8.5 px-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-xs font-semibold flex items-center gap-1"
              >
                <Edit3 className="w-3.5 h-3.5 text-sky-400" />
              </button>
            )}
            {permissions.share && (
              <button
                onClick={() => onShare(entry)}
                title="Create Public Share Link"
                className="h-8.5 px-3 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-xs font-semibold flex items-center gap-1.5"
              >
                <Link2 className="w-3.5 h-3.5" />
                Share
              </button>
            )}
            {!entry.isDir && (
              <a
                href={api.rawUrl(mountId, entry.path, true)}
                title="Download"
                className="h-8.5 px-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-center"
              >
                <Download className="w-3.5 h-3.5" />
              </a>
            )}
          </div>

          {/* Metadata Card */}
          <div className="rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-muted)]">Type</span>
              <span className="font-mono-code text-[11px] text-[var(--text-primary)] truncate">{entry.mimeType}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-muted)]">Modified</span>
              <span className="text-[11px] text-[var(--text-primary)]">{formatDate(entry.modTime)}</span>
            </div>
            {entry.category === 'video' && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-muted)]">Streaming</span>
                <span className="font-mono-code text-[11px] text-purple-400">Multi-Res HLS + Sprite</span>
              </div>
            )}
            <div className="pt-1 border-t border-[var(--border-subtle)]">
              <div className="text-[10px] text-[var(--text-muted)] mb-1">Sandboxed Virtual Path</div>
              <div className="font-mono-code text-[11px] text-sky-400 break-all">
                /{mountId}
                {entry.path}
              </div>
            </div>
          </div>

          {/* Effective Permissions */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-bold tracking-widest text-[var(--text-muted)] uppercase">
              Your Access Here
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['Read', permissions.read],
                  ['Write', permissions.write],
                  ['Share', permissions.share],
                  ['Extract', permissions.extract],
                  ['Delete', permissions.delete],
                ] as const
              ).map(([label, allowed]) => (
                <span
                  key={label}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                    allowed
                      ? 'bg-[var(--bg-selected)] text-blue-500 dark:text-blue-300 border-blue-500/40'
                      : 'bg-[var(--bg-shell)] text-[var(--text-muted)] border-[var(--border-subtle)] opacity-60'
                  }`}
                >
                  {allowed ? '✓' : '✕'} {label}
                </span>
              ))}
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
