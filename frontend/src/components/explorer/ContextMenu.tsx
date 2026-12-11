import {
  Archive,
  Copy,
  Download,
  Edit3,
  Eye,
  FolderArchive,
  FolderOpen,
  Link2,
  Pencil,
  Play,
  Scissors,
  Trash2,
} from 'lucide-react';
import type { FileEntry, PermissionSet } from '../../api/types';
import { formatBytes, formatDate } from '../../utils/format';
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
  onOpenFolder?: (path: string) => void;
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
  onOpenFolder,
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
        <div className="flex-1 bg-black/70 backdrop-blur-[2px]" onClick={onClose} />
        <div className="rounded-t-xl border-t border-[var(--border-strong)] bg-[var(--bg-sidebar)] px-4 pt-2 pb-6 shadow-2xl space-y-2.5">
          <div className="flex justify-center">
            <div className="w-9 h-[3px] rounded-full bg-[var(--border-strong)]" />
          </div>
          <div className="pb-2 border-b border-[var(--border-subtle)]">
            <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate">{entry.name}</div>
            <div className="text-[10.5px] font-mono-code text-[var(--accent)] mt-0.5 truncate">
              {entry.isDir ? 'Folder' : formatBytes(entry.size)}
              {entry.category === 'video' ? ' · Direct Play Default' : ''}
              {entry.hasSubtitle ? ' · CC detected' : ''} · {formatDate(entry.modTime)}
            </div>
            <div className="text-[9.5px] font-mono-code text-[var(--text-muted)] truncate mt-0.5">{entry.path}</div>
          </div>

          {entry.isDir && onOpenFolder ? (
            <button
              onClick={() => run(() => onOpenFolder(entry.path))}
              className="w-full h-9 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[12px] font-semibold flex items-center justify-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Open Folder
            </button>
          ) : !entry.isDir ? (
            <button
              onClick={() => run(() => onPreview(entry))}
              className="w-full h-9 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[12px] font-semibold flex items-center justify-center gap-1.5"
            >
              {entry.category === 'video' ? <Play className="w-3.5 h-3.5 fill-current" /> : <Eye className="w-3.5 h-3.5" />}
              {entry.category === 'video' ? 'Direct Play Video' : 'Preview File'}
            </button>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => run(() => (entry.isDir ? onDownloadZip() : onDownload(entry)))}
              className="h-8.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {entry.isDir ? 'Download ZIP' : 'Download'}
            </button>
            {isEditable && (
              <button
                onClick={() => run(() => onEdit(entry))}
                className="h-8.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
              >
                <Edit3 className="w-3.5 h-3.5 text-sky-400" />
                Edit Text
              </button>
            )}
            {permissions.share && (
              <button
                onClick={() => run(() => onShare(entry))}
                className="h-8.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
              >
                <Link2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                Share Link
              </button>
            )}
            <button
              onClick={() => run(onCopy)}
              className="h-8.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy
            </button>
            {permissions.write && (
              <>
                <button
                  onClick={() => run(onCut)}
                  className="h-8.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
                >
                  <Scissors className="w-3.5 h-3.5" />
                  Cut
                </button>
                <button
                  onClick={() => run(() => onRename(entry))}
                  className="h-8.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Rename
                </button>
                <button
                  onClick={() => run(onCompress)}
                  className="h-8.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
                >
                  <Archive className="w-3.5 h-3.5 text-amber-400" />
                  Compress ZIP
                </button>
              </>
            )}
            {isExtractable && permissions.extract && permissions.write && (
              <button
                onClick={() => run(() => onExtract(entry))}
                className="h-8.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
              >
                <FolderArchive className="w-3.5 h-3.5 text-orange-400" />
                Extract Here
              </button>
            )}
          </div>

          {permissions.delete && (
            <button
              onClick={() => run(onTrash)}
              className="w-full h-8.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-rose-400 text-[11.5px] font-medium flex items-center justify-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Move to Recycle Bin
            </button>
          )}
        </div>
      </div>
    );
  }

  // Clamp compact Notion-style desktop popover inside viewport
  const menuW = 228;
  const menuH = 310;
  const left = Math.min(menu.x, window.innerWidth - menuW - 10);
  const top = Math.min(menu.y, window.innerHeight - menuH - 10);

  return (
    <>
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        style={{ left: Math.max(8, left), top: Math.max(8, top) }}
        className="fixed z-50 w-[228px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-2xl text-[11.5px] select-none"
      >
        {!entry.isDir && (
          <button
            onClick={() => run(() => onPreview(entry))}
            className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] bg-[var(--bg-selected)] text-[var(--accent)] font-medium hover:brightness-110 transition-all"
          >
            <span className="flex items-center gap-2">
              {entry.category === 'video' ? <Play className="w-3.5 h-3.5 fill-current" /> : <Eye className="w-3.5 h-3.5" />}
              {entry.category === 'video' ? 'Direct Play Video' : 'Quick Preview'}
            </span>
            <span className="font-mono-code text-[9.5px] opacity-80">Space</span>
          </button>
        )}

        {isEditable && (
          <button
            onClick={() => run(() => onEdit(entry))}
            className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Edit3 className="w-3.5 h-3.5 text-sky-400" />
              Open in Code Editor
            </span>
            <span className="font-mono-code text-[9.5px] text-[var(--text-muted)]">E</span>
          </button>
        )}

        {!entry.isDir && selectedCount <= 1 && (
          <button
            onClick={() => run(() => onDownload(entry))}
            className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Download className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
              Download Original
            </span>
          </button>
        )}

        {(entry.isDir || selectedCount > 1) && (
          <button
            onClick={() => run(onDownloadZip)}
            className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Download className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
              Download ZIP ({selectedCount})
            </span>
          </button>
        )}

        {permissions.share && (
          <button
            onClick={() => run(() => onShare(entry))}
            className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Link2 className="w-3.5 h-3.5 text-[var(--accent)]" />
              Create Public Share
            </span>
          </button>
        )}

        <div className="my-1 border-t border-[var(--border-subtle)]" />

        {permissions.write && (
          <>
            <button
              onClick={() => run(() => onRename(entry))}
              className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-2">
                <Pencil className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                Rename
              </span>
              <span className="font-mono-code text-[9.5px] text-[var(--text-muted)]">F2</span>
            </button>

            <button
              onClick={() => run(onCut)}
              className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-2">
                <Scissors className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                Cut
              </span>
              <span className="font-mono-code text-[9.5px] text-[var(--text-muted)]">Ctrl+X</span>
            </button>
          </>
        )}

        <button
          onClick={() => run(onCopy)}
          className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span className="flex items-center gap-2">
            <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            Copy
          </span>
          <span className="font-mono-code text-[9.5px] text-[var(--text-muted)]">Ctrl+C</span>
        </button>

        {permissions.write && (
          <button
            onClick={() => run(onCompress)}
            className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Archive className="w-3.5 h-3.5 text-amber-400" />
              Compress to ZIP...
            </span>
          </button>
        )}

        {isExtractable && permissions.extract && permissions.write && (
          <button
            onClick={() => run(() => onExtract(entry))}
            className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <FolderArchive className="w-3.5 h-3.5 text-orange-400" />
              Extract Here
            </span>
          </button>
        )}

        {permissions.delete && (
          <>
            <div className="my-1 border-t border-[var(--border-subtle)]" />
            <button
              onClick={() => run(onTrash)}
              className="w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-rose-400 hover:bg-rose-500/10"
            >
              <span className="flex items-center gap-2">
                <Trash2 className="w-3.5 h-3.5" />
                Move to Recycle Bin
              </span>
              <span className="font-mono-code text-[9.5px] text-rose-400/75">Del</span>
            </button>
          </>
        )}
      </div>
    </>
  );
}
