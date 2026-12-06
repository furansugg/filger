import {
  Archive,
  Copy,
  Download,
  Edit3,
  Eye,
  FolderArchive,
  Link2,
  Pencil,
  Play,
  Scissors,
  Trash2,
} from 'lucide-react';
import type { FileEntry, PermissionSet } from '../../api/types';
import { formatBytes } from '../../utils/format';
import { isSupportedArchiveName } from '../preview/ArchivePreview';

export interface ContextMenuState {
  x: number;
  y: number;
  entry: FileEntry;
  mode: 'desktop' | 'mobile';
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  selectedCount: number;
  permissions: PermissionSet;
  onClose: () => void;
  onPreview: (entry: FileEntry) => void;
  onEdit: (entry: FileEntry) => void;
  onDownload: (entry: FileEntry) => void;
  onDownloadZip: () => void;
  onRename: (entry: FileEntry) => void;
  onCopy: () => void;
  onCut: () => void;
  onCompress: () => void;
  onExtract: (entry: FileEntry) => void;
  onShare: (entry: FileEntry) => void;
  onTrash: () => void;
}

export function ContextMenu({
  menu,
  selectedCount,
  permissions,
  onClose,
  onPreview,
  onEdit,
  onDownload,
  onDownloadZip,
  onRename,
  onCopy,
  onCut,
  onCompress,
  onExtract,
  onShare,
  onTrash,
}: ContextMenuProps) {
  if (!menu) return null;
  const { entry } = menu;
  const isEditable =
    !entry.isDir && ['code', 'text', 'subtitle'].includes(entry.category);
  const isExtractable = !entry.isDir && isSupportedArchiveName(entry.name);

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  if (menu.mode === 'mobile') {
    return (
      <div className="fixed inset-0 z-50 flex flex-col justify-end md:hidden">
        <div className="flex-1 bg-black/60 backdrop-blur-[2px]" onClick={onClose} />
        <div className="rounded-t-2xl border-t border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 pt-2.5 pb-6 shadow-2xl space-y-3">
          <div className="flex justify-center">
            <div className="w-10 h-1 rounded-full bg-slate-500/50" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-bold text-[var(--text-primary)] truncate">{entry.name}</span>
            <span className="text-xs font-mono-code text-[var(--text-muted)] shrink-0">
              {entry.isDir ? 'Folder' : formatBytes(entry.size)}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {!entry.isDir && (
              <button
                onClick={() => run(() => onPreview(entry))}
                className="h-11 rounded-xl bg-blue-600 text-white text-xs font-bold flex items-center justify-center gap-2"
              >
                {entry.category === 'video' ? <Play className="w-4 h-4 fill-white" /> : <Eye className="w-4 h-4" />}
                {entry.category === 'video' ? 'Stream (HLS)' : 'Preview'}
              </button>
            )}
            <button
              onClick={() => run(() => (entry.isDir ? onDownloadZip() : onDownload(entry)))}
              className="h-11 rounded-xl bg-[var(--bg-main)] border border-[var(--border-strong)] text-[var(--text-primary)] text-xs font-semibold flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              {entry.isDir ? 'Download ZIP' : 'Download'}
            </button>
            {isEditable && (
              <button
                onClick={() => run(() => onEdit(entry))}
                className="h-11 rounded-xl bg-[var(--bg-main)] border border-[var(--border-strong)] text-[var(--text-primary)] text-xs font-semibold flex items-center justify-center gap-2"
              >
                <Edit3 className="w-4 h-4 text-sky-400" />
                Edit Text
              </button>
            )}
            {permissions.share && (
              <button
                onClick={() => run(() => onShare(entry))}
                className="h-11 rounded-xl bg-[var(--bg-main)] border border-[var(--border-strong)] text-[var(--text-primary)] text-xs font-semibold flex items-center justify-center gap-2"
              >
                <Link2 className="w-4 h-4 text-emerald-400" />
                Share Link
              </button>
            )}
            {permissions.write && (
              <button
                onClick={() => run(() => onRename(entry))}
                className="h-11 rounded-xl bg-[var(--bg-main)] border border-[var(--border-strong)] text-[var(--text-primary)] text-xs font-semibold flex items-center justify-center gap-2"
              >
                <Pencil className="w-4 h-4" />
                Rename
              </button>
            )}
            {isExtractable && permissions.extract && permissions.write && (
              <button
                onClick={() => run(() => onExtract(entry))}
                className="h-11 rounded-xl bg-[var(--bg-main)] border border-[var(--border-strong)] text-[var(--text-primary)] text-xs font-semibold flex items-center justify-center gap-2"
              >
                <FolderArchive className="w-4 h-4 text-orange-400" />
                Extract Here
              </button>
            )}
          </div>

          {permissions.delete && (
            <button
              onClick={() => run(onTrash)}
              className="w-full h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400 text-xs font-semibold flex items-center justify-center gap-2"
            >
              <Trash2 className="w-4 h-4" />
              Move to Recycle Bin
            </button>
          )}
        </div>
      </div>
    );
  }

  // Clamp desktop floating menu inside viewport
  const menuW = 248;
  const menuH = 340;
  const left = Math.min(menu.x, window.innerWidth - menuW - 12);
  const top = Math.min(menu.y, window.innerHeight - menuH - 12);

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div
        style={{ left: Math.max(8, left), top: Math.max(8, top) }}
        className="fixed z-50 w-[248px] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 shadow-2xl text-xs select-none"
      >
        {!entry.isDir && (
          <button
            onClick={() => run(() => onPreview(entry))}
            className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg bg-[var(--bg-selected)] text-blue-500 dark:text-white font-semibold hover:brightness-110"
          >
            <span className="flex items-center gap-2">
              {entry.category === 'video' ? <Play className="w-3.5 h-3.5 fill-current" /> : <Eye className="w-3.5 h-3.5" />}
              {entry.category === 'video' ? 'Quick Look / Play' : 'Quick Look / Preview'}
            </span>
            <span className="font-mono-code text-[10px] opacity-75">Space</span>
          </button>
        )}

        {isEditable && (
          <button
            onClick={() => run(() => onEdit(entry))}
            className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Edit3 className="w-3.5 h-3.5 text-sky-400" />
              Open in Code Editor
            </span>
            <span className="font-mono-code text-[10px] text-[var(--text-muted)]">E</span>
          </button>
        )}

        {!entry.isDir && selectedCount <= 1 && (
          <button
            onClick={() => run(() => onDownload(entry))}
            className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Download className="w-3.5 h-3.5" />
              Download Original
            </span>
          </button>
        )}

        {(entry.isDir || selectedCount > 1) && (
          <button
            onClick={() => run(onDownloadZip)}
            className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Download className="w-3.5 h-3.5" />
              Download as ZIP ({selectedCount})
            </span>
          </button>
        )}

        {permissions.share && (
          <button
            onClick={() => run(() => onShare(entry))}
            className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Link2 className="w-3.5 h-3.5 text-emerald-400" />
              Create Public Share Link...
            </span>
          </button>
        )}

        <div className="my-1 border-t border-[var(--border-subtle)]" />

        {permissions.write && (
          <>
            <button
              onClick={() => run(() => onRename(entry))}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-2">
                <Pencil className="w-3.5 h-3.5" />
                Rename
              </span>
              <span className="font-mono-code text-[10px] text-[var(--text-muted)]">F2</span>
            </button>

            <button
              onClick={() => run(onCut)}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-2">
                <Scissors className="w-3.5 h-3.5" />
                Cut
              </span>
              <span className="font-mono-code text-[10px] text-[var(--text-muted)]">Ctrl+X</span>
            </button>
          </>
        )}

        <button
          onClick={() => run(onCopy)}
          className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span className="flex items-center gap-2">
            <Copy className="w-3.5 h-3.5" />
            Copy
          </span>
          <span className="font-mono-code text-[10px] text-[var(--text-muted)]">Ctrl+C</span>
        </button>

        {permissions.write && (
          <button
            onClick={() => run(onCompress)}
            className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Archive className="w-3.5 h-3.5 text-orange-400" />
              Compress to ZIP...
            </span>
          </button>
        )}

        {isExtractable && permissions.extract && permissions.write && (
          <button
            onClick={() => run(() => onExtract(entry))}
            className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <FolderArchive className="w-3.5 h-3.5 text-orange-400" />
              Extract Archive Here
            </span>
          </button>
        )}

        {permissions.delete && (
          <>
            <div className="my-1 border-t border-[var(--border-subtle)]" />
            <button
              onClick={() => run(onTrash)}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-rose-400 hover:bg-rose-500/10"
            >
              <span className="flex items-center gap-2">
                <Trash2 className="w-3.5 h-3.5" />
                Move to Recycle Bin
              </span>
              <span className="font-mono-code text-[10px] text-rose-400/70">Del</span>
            </button>
          </>
        )}
      </div>
    </>
  );
}
