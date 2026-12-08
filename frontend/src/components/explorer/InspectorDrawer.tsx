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
    <aside className="hidden lg:flex w-[268px] shrink-0 flex-col h-full bg-[var(--bg-sidebar)] border-l border-[var(--border-subtle)] select-none overflow-hidden">
      {/* Compact 34px Inspector Header */}
      <div className="h-[34px] px-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0">
        <span className="font-mono-code text-[9.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
          Properties
        </span>
        <button
          onClick={onClose}
          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
          aria-label="Close properties panel"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {!entry ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-5 text-[11.5px] text-[var(--text-muted)] gap-2">
          <div className="w-10 h-10 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
            <Eye className="w-4 h-4 opacity-50" />
          </div>
          <p className="leading-relaxed">Select a file or folder to inspect metadata, streaming info, and permissions.</p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {/* Compact 16:9 Dark Preview Banner */}
          <div
            onClick={() => !entry.isDir && onPreview(entry)}
            className="relative aspect-[16/9] rounded-md overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-shell)] flex items-center justify-center cursor-pointer group"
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
                  <>
                    <div className="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/40 transition-colors">
                      <div className="w-9 h-9 rounded-full bg-black/75 border border-white/35 flex items-center justify-center">
                        <Play className="w-3.5 h-3.5 text-white fill-white ml-0.5" />
                      </div>
                    </div>
                    <span className="absolute bottom-1.5 left-1.5 px-1.5 py-[1px] rounded bg-[#091B14]/90 border border-[#00E599]/40 text-[#00E599] font-mono-code text-[8.5px] font-bold">
                      DIRECT PLAY
                    </span>
                  </>
                )}
                {entry.hasSubtitle && (
                  <span className="absolute bottom-1.5 right-1.5 px-1.5 py-[1px] rounded bg-black/85 border border-[#00E599]/40 text-[#00E599] font-mono-code text-[8.5px] font-bold">
                    CC
                  </span>
                )}
              </>
            ) : (
              <FileIcon category={entry.category} ext={entry.ext} size="lg" />
            )}
          </div>

          {/* Name & Summary */}
          <div>
            <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)] break-all leading-snug">
              {entry.name}
            </h3>
            <p className="font-mono-code text-[10px] text-[var(--text-muted)] mt-0.5">
              {categoryLabel(entry.category, entry.ext)}
              {!entry.isDir && ` · ${formatBytes(entry.size)}`}
              {selectedCount > 1 && ` (+${selectedCount - 1} more)`}
            </p>
          </div>

          {/* Compact 28px Quick Actions (Vercel Inverted Primary CTA) */}
          <div className="flex items-center gap-1.5">
            {!entry.isDir && (
              <button
                onClick={() => onPreview(entry)}
                className="flex-1 h-7 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
              >
                {entry.category === 'video' ? (
                  <>
                    <Play className="w-3 h-3 fill-current" /> Direct Play
                  </>
                ) : (
                  <>
                    <Eye className="w-3 h-3" /> Preview
                  </>
                )}
              </button>
            )}
            {!entry.isDir && ['code', 'text', 'subtitle'].includes(entry.category) && (
              <button
                onClick={() => onEdit(entry)}
                title="Edit in CodeMirror"
                className="h-7 px-2 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-[11px] font-medium flex items-center gap-1"
              >
                <Edit3 className="w-3 h-3 text-sky-400" />
              </button>
            )}
            {permissions.share && (
              <button
                onClick={() => onShare(entry)}
                title="Create Public Share Link"
                className="h-7 px-2.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-[11px] font-medium flex items-center gap-1"
              >
                <Link2 className="w-3 h-3" />
                Share
              </button>
            )}
            {!entry.isDir && (
              <a
                href={api.rawUrl(mountId, entry.path, true)}
                title="Download"
                className="h-7 w-7 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-center shrink-0"
              >
                <Download className="w-3 h-3" />
              </a>
            )}
          </div>

          <div className="border-t border-[var(--border-subtle)]" />

          {/* Flat Notion-Style Key-Value Properties */}
          <div className="space-y-2 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-muted)] shrink-0">MIME</span>
              <span className="font-mono-code text-[10.5px] text-[var(--text-primary)] truncate">{entry.mimeType}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-muted)] shrink-0">Modified</span>
              <span className="font-mono-code text-[10.5px] text-[var(--text-secondary)]">{formatDate(entry.modTime)}</span>
            </div>
            {entry.category === 'video' && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-muted)] shrink-0">Playback</span>
                  <span className="font-mono-code text-[10.5px] font-semibold text-[var(--accent)]">Direct Play (Default)</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-muted)] shrink-0">Fallback</span>
                  <span className="font-mono-code text-[10.5px] text-violet-400">Smart Remux / HLS</span>
                </div>
              </>
            )}
          </div>

          <div className="border-t border-[var(--border-subtle)]" />

          {/* Sandboxed Virtual Path */}
          <div className="space-y-1">
            <div className="font-mono-code text-[9.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
              Virtual Path
            </div>
            <div className="rounded-[5px] bg-[var(--bg-shell)] border border-[var(--border-subtle)] px-2 py-1.5 font-mono-code text-[10px] text-sky-400 break-all leading-relaxed">
              /{mountId}
              {entry.path}
            </div>
          </div>

          <div className="border-t border-[var(--border-subtle)]" />

          {/* Effective Permissions */}
          <div className="space-y-1.5">
            <div className="font-mono-code text-[9.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
              Access Permissions
            </div>
            <div className="flex flex-wrap gap-1">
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
                  className={`px-1.5 py-0.5 rounded-[4px] font-mono-code text-[9.5px] font-medium border ${
                    allowed
                      ? 'bg-[var(--bg-selected)] text-[var(--accent)] border-[var(--accent-border)]'
                      : 'bg-[var(--bg-shell)] text-[var(--text-muted)] border-[var(--border-subtle)] opacity-55'
                  }`}
                >
                  {allowed ? '✓' : '✕'} {label}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
