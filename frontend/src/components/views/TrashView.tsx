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
      <div className="flex items-center justify-between px-4 md:px-6 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50">
        <div>
          <h2 className="text-base font-bold text-[var(--text-primary)]">Recycle Bin</h2>
          <p className="text-xs text-[var(--text-muted)]">
            Deleted items are isolated in hidden mount storage and can be restored anytime.
          </p>
        </div>
        {items.length > 0 && (
          <button
            onClick={() => {
              if (window.confirm(`Permanently delete all ${items.length} item(s) in Recycle Bin?`)) {
                onEmptyTrash();
              }
            }}
            className="px-3.5 py-2 rounded-lg bg-rose-500/15 border border-rose-500/40 hover:bg-rose-500/25 text-rose-400 text-xs font-bold flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Empty Trash
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 pb-24 md:pb-6">
        {loading ? (
          <div className="p-8 text-center text-xs text-[var(--text-muted)]">Loading Recycle Bin...</div>
        ) : items.length === 0 ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center text-[var(--text-muted)] gap-2">
            <Trash2 className="w-10 h-10 opacity-30" />
            <p className="text-sm font-semibold text-[var(--text-primary)]">Recycle Bin is empty</p>
            <p className="text-xs">Files you move to trash will appear here before permanent removal.</p>
          </div>
        ) : (
          <div className="space-y-2 max-w-5xl mx-auto">
            {items.map((item) => (
              <div
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-[var(--bg-sidebar)] border border-[var(--border-subtle)]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <FileIcon category={item.isDir ? 'folder' : 'other'} size="md" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--text-primary)] truncate">{item.originalName}</div>
                    <div className="text-[11px] font-mono-code text-[var(--text-muted)] truncate">
                      {item.mountName || item.mountId} • {item.originalRelPath}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                      {formatBytes(item.size)} • Deleted {formatDate(item.deletedAt)}
                      {item.deletedByName ? ` by ${item.deletedByName}` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => onRestore([item.id])}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Restore
                  </button>
                  <button
                    onClick={() => {
                      if (window.confirm(`Permanently delete "${item.originalName}"?`)) {
                        onDeletePermanent(item.id);
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 hover:bg-rose-500/25 text-rose-400 text-xs font-semibold"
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
