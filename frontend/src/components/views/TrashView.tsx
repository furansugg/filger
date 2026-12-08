import { RotateCcw, Trash2 } from 'lucide-react';
import type { TrashItem } from '../../api/types';
import { formatBytes, formatDate } from '../../utils/format';
import { FileIcon } from '../common/FileIcon';

interface TrashViewProps {
  items: TrashItem[];
  loading: boolean;
  onRestore: (ids: string[]) => void;
  onDeletePermanent: (id: string) => void;
  onEmptyTrash: () => void;
}

export function TrashView({ items, loading, onRestore, onDeletePermanent, onEmptyTrash }: TrashViewProps) {
  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-[var(--bg-main)] overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-main)] shrink-0">
        <div>
          <h2 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)] flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-rose-400" />
            Recycle Bin
          </h2>
          <p className="text-[11px] text-[var(--text-muted)]">
            Deleted items are isolated in mount trash storage and can be restored anytime.
          </p>
        </div>
        {items.length > 0 && (
          <button
            onClick={() => {
              if (window.confirm(`Permanently delete all ${items.length} item(s) in Recycle Bin?`)) {
                onEmptyTrash();
              }
            }}
            className="h-7 px-2.5 rounded-md bg-rose-500/10 border border-rose-500/35 hover:bg-rose-500/20 text-rose-400 text-[11px] font-semibold flex items-center gap-1.5"
          >
            <Trash2 className="w-3 h-3" />
            Empty Trash
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto pb-20 md:pb-6">
        {loading ? (
          <div className="p-8 text-center font-mono-code text-[11px] text-[var(--text-muted)]">Loading Recycle Bin...</div>
        ) : items.length === 0 ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center text-[var(--text-muted)] gap-2 px-4">
            <div className="w-10 h-10 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
              <Trash2 className="w-4 h-4 opacity-50" />
            </div>
            <p className="text-[13px] font-semibold text-[var(--text-primary)]">Recycle Bin is empty</p>
            <p className="text-[11.5px]">Files you move to trash appear here before permanent removal.</p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]/65">
            {items.map((item) => (
              <div
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--bg-hover)]/60 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <FileIcon category={item.isDir ? 'folder' : 'other'} size="sm" />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">{item.originalName}</div>
                    <div className="font-mono-code text-[10px] text-[var(--text-muted)] truncate">
                      {item.mountName || item.mountId}:{item.originalRelPath} · {formatBytes(item.size)} · Deleted {formatDate(item.deletedAt)}
                      {item.deletedByName ? ` by ${item.deletedByName}` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => onRestore([item.id])}
                    className="h-7 px-2.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[11px] font-semibold flex items-center gap-1.5 transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" /> Restore
                  </button>
                  <button
                    onClick={() => {
                      if (window.confirm(`Permanently delete "${item.originalName}"?`)) {
                        onDeletePermanent(item.id);
                      }
                    }}
                    className="h-7 px-2.5 rounded-md bg-rose-500/10 border border-rose-500/30 hover:bg-rose-500/20 text-rose-400 text-[11px] font-medium"
                  >
                    Delete Forever
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
