import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowUpDown,
  Check,
  CheckSquare,
  ClipboardPaste,
  Copy,
  Download,
  FolderOpen,
  Link2,
  MoreHorizontal,
  Play,
  Scissors,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type { FileCategory, FileEntry, PermissionSet } from '../../api/types';
import { extractDroppedFiles, type UploadCandidate } from '../../api/uploader';
import { useExplorerStore } from '../../stores/explorerStore';
import { formatBytes, formatDate } from '../../utils/format';
import { categoryLabel, FileIcon } from '../common/FileIcon';
import type { ContextMenuState } from './ContextMenu';

interface FileViewportProps {
  mountId: string;
  entries: FileEntry[];
  loading: boolean;
  permissions: PermissionSet;
  onOpenFolder: (path: string) => void;
  onOpenPreview: (entry: FileEntry) => void;
  onOpenEdit: (entry: FileEntry) => void;
  onOpenContextMenu: (menu: ContextMenuState) => void;
  onUploadDropped: (candidates: UploadCandidate[], targetDir?: string) => void;
  onMoveItems: (paths: string[], dstDir: string) => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onDownloadZip: () => void;
  onShare: (entry: FileEntry) => void;
  onTrash: () => void;
  onCompress: () => void;
}

export function FileViewport({
  mountId,
  entries,
  loading,
  permissions,
  onOpenFolder,
  onOpenPreview,
  onOpenEdit,
  onOpenContextMenu,
  onUploadDropped,
  onMoveItems,
  onCopy,
  onCut,
  onPaste,
  onDownloadZip,
  onShare,
  onTrash,
  onCompress,
}: FileViewportProps) {
  const {
    currentPath,
    viewMode,
    sortBy,
    sortDir,
    setSort,
    selectedPaths,
    lastSelectedIndex,
    setSelection,
    toggleSelect,
    clearSelection,
    clipboard,
    setClipboard,
  } = useExplorerStore();

  const [categoryFilter, setCategoryFilter] = useState<'all' | FileCategory>('all');
  const [mobileSelectMode, setMobileSelectMode] = useState(false);
  const [mobileSortOpen, setMobileSortOpen] = useState(false);
  const [osDragActive, setOsDragActive] = useState(false);
  const [dragTargetFolder, setDragTargetFolder] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());

  useEffect(() => {
    setMobileSelectMode(false);
    setMobileSortOpen(false);
  }, [mountId, currentPath]);

  const isMobileSelecting = mobileSelectMode || selectedPaths.length > 0;

  const visibleEntries =
    categoryFilter === 'all'
      ? entries
      : entries.filter((e) => e.category === categoryFilter);

  const selectedEntries = entries.filter((e) => selectedPaths.includes(e.path));
  const selectedTotalSize = selectedEntries.reduce((acc, e) => acc + (e.isDir ? 0 : e.size), 0);

  const handleRowClick = (e: React.MouseEvent, entry: FileEntry, idx: number) => {
    e.stopPropagation();
    const isMobileViewport = typeof window !== 'undefined' && window.innerWidth < 768;
    if (isMobileViewport) {
      if (isMobileSelecting) {
        toggleSelect(entry.path, idx);
      } else {
        handleDoubleClick(entry);
      }
      return;
    }
    if (e.shiftKey && lastSelectedIndex >= 0) {
      const start = Math.min(lastSelectedIndex, idx);
      const end = Math.max(lastSelectedIndex, idx);
      const range = visibleEntries.slice(start, end + 1).map((x) => x.path);
      setSelection(range, lastSelectedIndex);
    } else if (e.ctrlKey || e.metaKey) {
      toggleSelect(entry.path, idx);
    } else {
      setSelection([entry.path], idx);
    }
  };

  const handleDoubleClick = (entry: FileEntry) => {
    if (entry.isDir) {
      onOpenFolder(entry.path);
    } else if (['code', 'text', 'subtitle'].includes(entry.category)) {
      onOpenEdit(entry);
    } else {
      onOpenPreview(entry);
    }
  };

  const handleContextMenu = (e: React.MouseEvent, entry: FileEntry, idx: number) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedPaths.includes(entry.path)) {
      setSelection([entry.path], idx);
    }
    onOpenContextMenu({ x: e.clientX, y: e.clientY, entry, mode: 'desktop' });
  };

  // Drag-and-drop from Host OS into viewport
  const handleContainerDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('Files') && permissions.write) {
      e.preventDefault();
      setOsDragActive(true);
    }
  };

  const handleContainerDrop = async (e: React.DragEvent) => {
    setOsDragActive(false);
    setDragTargetFolder(null);
    if (e.dataTransfer.types.includes('Files') && permissions.write) {
      e.preventDefault();
      const dropped = await extractDroppedFiles(e.dataTransfer.items);
      if (dropped.length > 0) {
        onUploadDropped(dropped, currentPath);
      }
    }
  };

  // Marquee drag selection on empty canvas
  const handleMouseDownCanvas = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-file-item="true"]')) return;
    clearSelection();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x1 = e.clientX - rect.left + (containerRef.current?.scrollLeft || 0);
    const y1 = e.clientY - rect.top + (containerRef.current?.scrollTop || 0);
    setMarquee({ x1, y1, x2: x1, y2: y1 });

    const onMove = (ev: MouseEvent) => {
      const r = containerRef.current?.getBoundingClientRect();
      if (!r) return;
      const x2 = ev.clientX - r.left + (containerRef.current?.scrollLeft || 0);
      const y2 = ev.clientY - r.top + (containerRef.current?.scrollTop || 0);
      setMarquee({ x1, y1, x2, y2 });

      const left = Math.min(x1, x2);
      const right = Math.max(x1, x2);
      const top = Math.min(y1, y2);
      const bottom = Math.max(y1, y2);

      const hits: string[] = [];
      itemRefs.current.forEach((el, itemPath) => {
        const ir = el.getBoundingClientRect();
        const il = ir.left - r.left + (containerRef.current?.scrollLeft || 0);
        const it = ir.top - r.top + (containerRef.current?.scrollTop || 0);
        if (il < right && il + ir.width > left && it < bottom && it + ir.height > top) {
          hits.push(itemPath);
        }
      });
      setSelection(hits, -1);
    };

    const onUp = () => {
      setMarquee(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const isCutItem = (p: string) =>
    clipboard?.mode === 'cut' && clipboard.mountId === mountId && clipboard.paths.includes(p);

  const sortIndicator = (col: typeof sortBy) => (sortBy === col ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '');

  const filterChips = [
    ['all', 'All'],
    ['video', 'Video'],
    ['image', 'Photos'],
    ['subtitle', 'Subs'],
    ['code', 'Code'],
    ['archive', 'Archive'],
  ] as const;

  return (
    <div
      className="flex-1 flex flex-col min-w-0 h-full bg-[var(--bg-main)] relative overflow-hidden"
      onDragOver={handleContainerDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setOsDragActive(false);
        }
      }}
      onDrop={handleContainerDrop}
    >
      {/* Mobile Compact Filter + Sort + Multi-Select Strip */}
      <div className="relative flex md:hidden items-center justify-between gap-1.5 px-2.5 h-8.5 border-b border-[var(--border-subtle)] bg-[var(--bg-main)] shrink-0">
        <div className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
          {filterChips.map(([key, label]) => (
            <button
              key={key}
              onClick={() => setCategoryFilter(key)}
              className={`px-2 py-0.5 rounded-[4px] text-[10.5px] font-medium shrink-0 transition-colors ${
                categoryFilter === key
                  ? 'bg-[var(--cta-bg)] text-[var(--cta-fg)] font-semibold'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {key === 'all' ? `All (${entries.length})` : label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 pl-1.5 border-l border-[var(--border-subtle)] shrink-0">
          <div className="relative">
            <button
              onClick={() => setMobileSortOpen((v) => !v)}
              aria-label="Sort files"
              className={`h-6 px-1.5 rounded-[4px] border font-mono-code text-[9.5px] font-medium flex items-center gap-1 ${
                mobileSortOpen
                  ? 'bg-[var(--bg-selected)] border-[var(--accent-border)] text-[var(--accent)]'
                  : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              <ArrowUpDown className="w-2.5 h-2.5" />
              <span>{sortBy === 'modified' ? 'Date' : sortBy.charAt(0).toUpperCase() + sortBy.slice(1)}</span>
              <span>{sortDir === 'asc' ? '↑' : '↓'}</span>
            </button>
            {mobileSortOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMobileSortOpen(false)} />
                <div className="absolute right-0 mt-1 w-36 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl p-1 z-50">
                  {(
                    [
                      ['name', 'Name'],
                      ['modified', 'Modified'],
                      ['size', 'Size'],
                      ['type', 'Type'],
                    ] as const
                  ).map(([col, lbl]) => (
                    <button
                      key={col}
                      onClick={() => {
                        setSort(col);
                        setMobileSortOpen(false);
                      }}
                      className={`w-full h-7 px-2 rounded-[5px] flex items-center justify-between text-[11px] ${
                        sortBy === col
                          ? 'bg-[var(--bg-selected)] text-[var(--accent)] font-semibold'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <span>{lbl}</span>
                      {sortBy === col && <span className="font-mono-code text-[10px]">{sortDir === 'asc' ? '↑' : '↓'}</span>}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <button
            onClick={() => {
              if (isMobileSelecting) {
                setMobileSelectMode(false);
                clearSelection();
              } else {
                setMobileSelectMode(true);
              }
            }}
            aria-label="Toggle multi-select"
            title={isMobileSelecting ? 'Exit select mode' : 'Select multiple'}
            className={`h-6 px-1.5 rounded-[4px] border text-[10px] font-medium flex items-center gap-1 ${
              isMobileSelecting
                ? 'bg-[var(--bg-selected)] border-[var(--accent-border)] text-[var(--accent)] font-semibold'
                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            <CheckSquare className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Mobile Batch Selection Bar */}
      {isMobileSelecting && (
        <div className="flex md:hidden items-center justify-between gap-1.5 px-2.5 h-9 border-b border-[var(--accent-border)] bg-[var(--bg-selected)]/85 shrink-0">
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => {
                if (selectedPaths.length === visibleEntries.length && visibleEntries.length > 0) clearSelection();
                else setSelection(visibleEntries.map((e) => e.path));
              }}
              className="h-6 px-2 rounded-[4px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] font-mono-code text-[10px] font-semibold text-[var(--text-primary)]"
            >
              {selectedPaths.length === visibleEntries.length && visibleEntries.length > 0 ? 'None' : 'All'}
            </button>
            <span className="font-mono-code text-[10.5px] font-bold text-[var(--accent)]">
              {selectedEntries.length}
            </span>
          </div>

          <div className="flex items-center gap-1 overflow-x-auto">
            {selectedEntries.length > 0 && (
              <>
                <button
                  onClick={onDownloadZip}
                  title="Download ZIP"
                  className="h-6 px-2 rounded-[4px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[10.5px] font-medium flex items-center gap-1 shrink-0"
                >
                  <Download className="w-3 h-3" />
                </button>
                <button
                  onClick={() => {
                    onCopy();
                    setMobileSelectMode(false);
                  }}
                  title="Copy selected"
                  className="h-6 px-2 rounded-[4px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[10.5px] font-medium flex items-center gap-1 shrink-0"
                >
                  <Copy className="w-3 h-3" />
                </button>
                {permissions.write && (
                  <>
                    <button
                      onClick={() => {
                        onCut();
                        setMobileSelectMode(false);
                      }}
                      title="Cut selected"
                      className="h-6 px-2 rounded-[4px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[10.5px] font-medium flex items-center gap-1 shrink-0"
                    >
                      <Scissors className="w-3 h-3" />
                    </button>
                    <button
                      onClick={onCompress}
                      title="Compress to ZIP"
                      className="h-6 px-2 rounded-[4px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[10.5px] font-medium flex items-center gap-1 shrink-0"
                    >
                      <Archive className="w-3 h-3" />
                    </button>
                  </>
                )}
                {permissions.delete && (
                  <button
                    onClick={onTrash}
                    title="Move to Recycle Bin"
                    className="h-6 px-2 rounded-[4px] bg-rose-500/15 border border-rose-500/35 text-rose-400 text-[10.5px] font-medium flex items-center gap-1 shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </>
            )}
            <button
              onClick={() => {
                setMobileSelectMode(false);
                clearSelection();
              }}
              aria-label="Cancel selection"
              className="h-6 w-6 rounded-[4px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-muted)] flex items-center justify-center shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* Mobile Clipboard Paste Banner */}
      {clipboard && permissions.write && (
        <div className="flex md:hidden items-center justify-between gap-2 px-3 h-8.5 border-b border-[var(--accent-border)] bg-[var(--accent-soft)] shrink-0">
          <span className="font-mono-code text-[10.5px] text-[var(--accent)] truncate">
            {clipboard.paths.length} item{clipboard.paths.length === 1 ? '' : 's'} ({clipboard.mode})
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={onPaste}
              className="h-6 px-2.5 rounded-[4px] bg-[var(--accent)] text-[#09090B] text-[10.5px] font-semibold flex items-center gap-1"
            >
              <ClipboardPaste className="w-3 h-3" />
              Paste Here
            </button>
            <button
              onClick={() => setClipboard(null)}
              aria-label="Clear clipboard"
              className="w-6 h-6 rounded-[4px] border border-[var(--accent-border)] text-[var(--accent)] flex items-center justify-center"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* Desktop Compact 34px Selection, Action & Filter Bar */}
      <div className="hidden md:flex items-center justify-between h-[34px] px-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/60 shrink-0 text-[11px] gap-3">
        <div className="flex items-center gap-1.5 min-w-0">
          {selectedEntries.length > 0 ? (
            <>
              <span className="h-[22px] px-2 rounded-[5px] bg-[var(--bg-selected)] text-[var(--accent)] border border-[var(--accent-border)] font-mono-code text-[10px] font-bold flex items-center shrink-0">
                {selectedEntries.length} selected
                {selectedTotalSize > 0 ? ` · ${formatBytes(selectedTotalSize)}` : ''}
              </span>
              {selectedEntries.length === 1 && !selectedEntries[0].isDir && (
                <button
                  onClick={() => onOpenPreview(selectedEntries[0])}
                  className="h-[22px] px-2 rounded-[5px] bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[10.5px] font-semibold flex items-center gap-1 transition-colors"
                >
                  <Play className="w-2.5 h-2.5 fill-current" />
                  {selectedEntries[0].category === 'video' ? 'Play' : 'Preview'}
                </button>
              )}
              <button
                onClick={onDownloadZip}
                className="h-[22px] px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[10.5px] font-medium flex items-center gap-1 transition-colors"
              >
                <Download className="w-3 h-3" />
                Download
              </button>
              {permissions.write && (
                <button
                  onClick={onCompress}
                  className="h-[22px] px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[10.5px] font-medium flex items-center gap-1 transition-colors"
                >
                  <Archive className="w-3 h-3" />
                  Zip
                </button>
              )}
              {selectedEntries.length === 1 && permissions.share && (
                <button
                  onClick={() => onShare(selectedEntries[0])}
                  className="h-[22px] px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[10.5px] font-medium flex items-center gap-1 transition-colors"
                >
                  <Link2 className="w-3 h-3" />
                  Share
                </button>
              )}
              {permissions.delete && (
                <button
                  onClick={onTrash}
                  className="h-[22px] px-2 rounded-[5px] bg-rose-500/10 border border-rose-500/30 hover:bg-rose-500/20 text-rose-400 text-[10.5px] font-medium flex items-center gap-1 transition-colors"
                >
                  <Trash2 className="w-3 h-3" />
                  Trash
                </button>
              )}
            </>
          ) : (
            <span className="font-mono-code text-[10.5px] text-[var(--text-muted)] truncate">
              {visibleEntries.length} item{visibleEntries.length === 1 ? '' : 's'}
              {permissions.write ? ' · Drop files or folders to upload' : ' · Read-only'}
            </span>
          )}

          {clipboard && permissions.write && (
            <button
              onClick={onPaste}
              className="h-[22px] px-2 rounded-[5px] bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] hover:brightness-110 text-[10.5px] font-medium flex items-center gap-1 shrink-0"
            >
              <ClipboardPaste className="w-3 h-3" />
              Paste {clipboard.paths.length} ({clipboard.mode})
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Inline Quick Category Filter */}
          <div className="hidden xl:flex items-center gap-0.5">
            {filterChips.slice(0, 5).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setCategoryFilter(key)}
                className={`h-5 px-2 rounded-[4px] text-[10px] font-medium transition-colors ${
                  categoryFilter === key
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="hidden xl:block w-px h-3.5 bg-[var(--border-subtle)]" />

          <button
            onClick={() => setSort(sortBy)}
            className="font-mono-code text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
          >
            Sort: {sortBy.charAt(0).toUpperCase() + sortBy.slice(1)} {sortDir === 'asc' ? '↑' : '↓'}
          </button>
        </div>
      </div>

      {/* Compact 28px Details Column Headers (Desktop List Mode) */}
      {viewMode === 'list' && (
        <div className="hidden md:flex items-center h-7 px-3.5 gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] font-mono-code text-[9.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase shrink-0 select-none">
          <button
            onClick={() => {
              if (selectedPaths.length === visibleEntries.length && visibleEntries.length > 0) clearSelection();
              else setSelection(visibleEntries.map((e) => e.path));
            }}
            aria-label="Select all"
            className={`w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center transition-colors ${
              selectedPaths.length > 0 && selectedPaths.length === visibleEntries.length
                ? 'bg-[var(--accent)] border-[var(--accent)] text-[#09090B]'
                : 'border-[var(--border-strong)] hover:border-[var(--text-secondary)]'
            }`}
          >
            {selectedPaths.length > 0 && selectedPaths.length === visibleEntries.length && (
              <Check className="w-2.5 h-2.5 stroke-[3]" />
            )}
          </button>
          <button onClick={() => setSort('name')} className="flex-1 text-left hover:text-[var(--text-primary)]">
            Name{sortIndicator('name')}
          </button>
          <button onClick={() => setSort('modified')} className="w-32 text-left hover:text-[var(--text-primary)]">
            Modified{sortIndicator('modified')}
          </button>
          <button onClick={() => setSort('type')} className="w-24 text-left hover:text-[var(--text-primary)]">
            Type{sortIndicator('type')}
          </button>
          <button onClick={() => setSort('size')} className="w-20 text-right hover:text-[var(--text-primary)]">
            Size{sortIndicator('size')}
          </button>
        </div>
      )}

      {/* Main Scrollable Viewport */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDownCanvas}
        className={`flex-1 overflow-y-auto relative select-none ${
          viewMode === 'list' ? 'pb-16 md:pb-6' : 'p-2.5 md:p-3 pb-20 md:pb-8'
        }`}
      >
        {loading ? (
          <div className="divide-y divide-[var(--border-subtle)]/50">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div key={i} className="h-[34px] px-3.5 flex items-center gap-3">
                <div className="w-3.5 h-3.5 rounded bg-[var(--bg-hover)] animate-pulse" />
                <div className="w-5 h-5 rounded bg-[var(--bg-hover)] animate-pulse" />
                <div className="h-3 w-48 rounded bg-[var(--bg-hover)] animate-pulse" />
                <div className="ml-auto h-3 w-16 rounded bg-[var(--bg-hover)] animate-pulse" />
              </div>
            ))}
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center gap-2.5 px-4 text-[var(--text-muted)]">
            <div className="w-12 h-12 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
              <FolderOpen className="w-5 h-5 opacity-60" />
            </div>
            <div>
              <p className="text-[13px] font-semibold text-[var(--text-primary)]">
                {categoryFilter === 'all' ? 'This folder is empty' : `No ${categoryFilter} files here`}
              </p>
              <p className="text-[11.5px] mt-0.5">
                {categoryFilter !== 'all'
                  ? 'Try switching back to the All filter above.'
                  : permissions.write
                    ? 'Drop files or folders anywhere here, or click Upload.'
                    : 'No readable items in this directory.'}
              </p>
            </div>
          </div>
        ) : viewMode === 'list' ? (
          /* Ultra-Compact Flat Hairline List Rows (34px desktop, 44px mobile) */
          <div className="divide-y divide-[var(--border-subtle)]/55">
            {visibleEntries.map((entry, idx) => {
              const selected = selectedPaths.includes(entry.path);
              const cut = isCutItem(entry.path);
              const isDropTarget = dragTargetFolder === entry.path;

              return (
                <div
                  key={entry.path}
                  ref={(el) => {
                    if (el) itemRefs.current.set(entry.path, el);
                    else itemRefs.current.delete(entry.path);
                  }}
                  data-file-item="true"
                  draggable={permissions.write}
                  onDragStart={(e) => {
                    const dragPaths = selected ? selectedPaths : [entry.path];
                    e.dataTransfer.setData('application/x-filger-paths', JSON.stringify(dragPaths));
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragOver={(e) => {
                    if (entry.isDir && permissions.write) {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragTargetFolder(entry.path);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragTargetFolder === entry.path) setDragTargetFolder(null);
                  }}
                  onDrop={async (e) => {
                    if (!entry.isDir || !permissions.write) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDragTargetFolder(null);
                    setOsDragActive(false);

                    const internal = e.dataTransfer.getData('application/x-filger-paths');
                    if (internal) {
                      try {
                        const paths = JSON.parse(internal) as string[];
                        if (!paths.includes(entry.path)) onMoveItems(paths, entry.path);
                      } catch {
                        // ignore
                      }
                      return;
                    }
                    if (e.dataTransfer.types.includes('Files')) {
                      const dropped = await extractDroppedFiles(e.dataTransfer.items);
                      if (dropped.length > 0) onUploadDropped(dropped, entry.path);
                    }
                  }}
                  onClick={(e) => handleRowClick(e, entry, idx)}
                  onDoubleClick={() => handleDoubleClick(entry)}
                  onContextMenu={(e) => handleContextMenu(e, entry, idx)}
                  className={`relative group flex items-center gap-3 px-3.5 h-[44px] md:h-[34px] cursor-pointer transition-colors ${
                    cut ? 'opacity-45' : ''
                  } ${
                    isDropTarget
                      ? 'bg-[var(--accent-soft)] ring-1 ring-inset ring-[var(--accent)]'
                      : selected
                        ? 'bg-[var(--bg-selected)]'
                        : 'bg-transparent hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {/* Neon Mint 2px Left Selection Rail */}
                  {selected && (
                    <span className="pointer-events-none absolute left-0 top-0 bottom-0 w-[2px] bg-[var(--accent)]" />
                  )}

                  {/* Desktop Checkbox (also shown on Mobile in Select Mode) */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelect(entry.path, idx);
                    }}
                    aria-label={`Select ${entry.name}`}
                    className={`${
                      isMobileSelecting ? 'flex' : 'hidden md:flex'
                    } w-4 h-4 md:w-3.5 md:h-3.5 rounded-[3px] border items-center justify-center shrink-0 transition-colors ${
                      selected
                        ? 'bg-[var(--accent)] border-[var(--accent)] text-[#09090B]'
                        : 'border-[var(--border-strong)] opacity-70 md:opacity-45 group-hover:opacity-100'
                    }`}
                  >
                    {selected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </button>

                  {/* Icon + Name + Micro-Badges */}
                  <div className="flex-1 flex items-center gap-2.5 min-w-0">
                    <FileIcon category={entry.category} ext={entry.ext} size="xs" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`text-[12px] truncate ${
                            selected || entry.isDir
                              ? 'font-semibold text-[var(--text-primary)]'
                              : 'font-medium text-[var(--text-primary)]/95'
                          }`}
                        >
                          {entry.name}
                        </span>
                        {entry.category === 'video' && (
                          <span className="hidden sm:inline-flex px-1.5 py-[1px] rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] font-mono-code text-[8.5px] font-bold leading-tight shrink-0">
                            DIRECT
                          </span>
                        )}
                        {entry.hasSubtitle && (
                          <span className="hidden sm:inline-flex px-1 py-[1px] rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] font-mono-code text-[8.5px] font-bold leading-tight shrink-0">
                            CC
                          </span>
                        )}
                        {cut && (
                          <span className="px-1 py-[1px] rounded bg-amber-500/15 text-amber-400 text-[8.5px] font-mono-code font-bold leading-tight">
                            CUT
                          </span>
                        )}
                      </div>
                      {/* Mobile secondary meta line */}
                      <div className="md:hidden font-mono-code text-[10px] text-[var(--text-muted)] truncate leading-tight mt-0.5">
                        {!entry.isDir ? `${formatBytes(entry.size)} · ` : ''}
                        {categoryLabel(entry.category, entry.ext)}
                        {entry.hasSubtitle ? ' · CC' : ''} · {formatDate(entry.modTime)}
                      </div>
                    </div>

                    {/* Desktop Hover Quick Actions */}
                    <div className="hidden md:flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0 pr-1">
                      {!entry.isDir && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenPreview(entry);
                          }}
                          title={entry.category === 'video' ? 'Direct Play' : 'Preview'}
                          className="w-5 h-5 rounded bg-[var(--bg-active)] border border-[var(--border-strong)] hover:border-[var(--accent-border)] text-[var(--text-primary)] flex items-center justify-center"
                        >
                          <Play className="w-2.5 h-2.5 fill-current" />
                        </button>
                      )}
                      {permissions.share && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onShare(entry);
                          }}
                          title="Share Link"
                          className="w-5 h-5 rounded bg-[var(--bg-active)] border border-[var(--border-strong)] hover:border-[var(--accent-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center"
                        >
                          <Link2 className="w-2.5 h-2.5" />
                        </button>
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelection([entry.path], idx);
                          onOpenContextMenu({ x: e.clientX, y: e.clientY, entry, mode: 'desktop' });
                        }}
                        title="More actions"
                        className="w-5 h-5 rounded bg-[var(--bg-active)] border border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center"
                      >
                        <MoreHorizontal className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {/* Desktop Columns (Tabular Mono) */}
                  <div className="hidden md:block w-32 font-mono-code text-[11px] text-[var(--text-muted)] truncate">
                    {formatDate(entry.modTime)}
                  </div>
                  <div className="hidden md:block w-24 text-[11px] text-[var(--text-muted)] truncate">
                    {categoryLabel(entry.category, entry.ext)}
                  </div>
                  <div
                    className={`hidden md:block w-20 text-right font-mono-code text-[11px] ${
                      selected ? 'text-[var(--accent)] font-semibold' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {entry.isDir ? '—' : formatBytes(entry.size)}
                  </div>

                  {/* Mobile Touch Action Sheet trigger */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelection([entry.path], idx);
                      onOpenContextMenu({ x: 0, y: 0, entry, mode: 'mobile' });
                    }}
                    className="md:hidden w-7 h-7 rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] flex items-center justify-center shrink-0"
                    aria-label="Item actions"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          /* Compact Dense Media Grid View (up to 6 cols on wide screens) */
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2.5">
            {visibleEntries.map((entry, idx) => {
              const selected = selectedPaths.includes(entry.path);
              const cut = isCutItem(entry.path);
              return (
                <div
                  key={entry.path}
                  ref={(el) => {
                    if (el) itemRefs.current.set(entry.path, el);
                    else itemRefs.current.delete(entry.path);
                  }}
                  data-file-item="true"
                  draggable={permissions.write}
                  onDragStart={(e) => {
                    const dragPaths = selected ? selectedPaths : [entry.path];
                    e.dataTransfer.setData('application/x-filger-paths', JSON.stringify(dragPaths));
                  }}
                  onClick={(e) => handleRowClick(e, entry, idx)}
                  onDoubleClick={() => handleDoubleClick(entry)}
                  onContextMenu={(e) => handleContextMenu(e, entry, idx)}
                  className={`group rounded-lg border p-1.5 cursor-pointer transition-colors flex flex-col gap-1.5 ${
                    cut ? 'opacity-45' : ''
                  } ${
                    selected
                      ? 'bg-[var(--bg-selected)] border-[var(--accent)]'
                      : 'bg-[var(--bg-sidebar)] border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <div className="relative aspect-[16/10] rounded-[6px] overflow-hidden bg-[var(--bg-shell)] border border-[var(--border-subtle)] flex items-center justify-center">
                    {entry.category === 'image' || entry.category === 'video' ? (
                      <>
                        <img
                          src={api.thumbUrl(mountId, entry.path)}
                          alt={entry.name}
                          loading="lazy"
                          className="w-full h-full object-cover"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = 'none';
                          }}
                        />
                        {entry.category === 'video' && (
                          <>
                            <div className="absolute inset-0 bg-black/25 group-hover:bg-black/35 flex items-center justify-center transition-colors">
                              <div className="w-8 h-8 rounded-full bg-black/75 border border-white/35 flex items-center justify-center">
                                <Play className="w-3.5 h-3.5 text-white fill-white ml-0.5" />
                              </div>
                            </div>
                            <span className="absolute bottom-1.5 left-1.5 px-1.5 py-[1px] rounded bg-[#091B14]/90 border border-[#00E599]/40 text-[#00E599] font-mono-code text-[8.5px] font-bold">
                              DIRECT{entry.hasSubtitle ? ' · CC' : ''}
                            </span>
                          </>
                        )}
                      </>
                    ) : (
                      <FileIcon category={entry.category} ext={entry.ext} size="lg" />
                    )}

                    {isMobileSelecting && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSelect(entry.path, idx);
                        }}
                        aria-label={`Select ${entry.name}`}
                        className={`md:hidden absolute top-1.5 left-1.5 w-5 h-5 rounded border flex items-center justify-center ${
                          selected
                            ? 'bg-[var(--accent)] border-[var(--accent)] text-[#09090B]'
                            : 'bg-black/65 border-white/40 text-transparent'
                        }`}
                      >
                        <Check className="w-3 h-3 stroke-[3]" />
                      </button>
                    )}

                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelection([entry.path], idx);
                        onOpenContextMenu({
                          x: e.clientX,
                          y: e.clientY,
                          entry,
                          mode: window.innerWidth < 768 ? 'mobile' : 'desktop',
                        });
                      }}
                      className="absolute top-1.5 right-1.5 w-6 h-6 rounded bg-black/70 border border-white/15 text-white opacity-90 md:opacity-0 md:group-hover:opacity-100 flex items-center justify-center transition-opacity"
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="px-1 pb-0.5 min-w-0">
                    <div className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate leading-snug">
                      {entry.name}
                    </div>
                    <div
                      className={`font-mono-code text-[9.5px] truncate mt-0.5 ${
                        selected ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {entry.isDir ? 'Folder' : `${formatBytes(entry.size)} · ${categoryLabel(entry.category, entry.ext)}`}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Marquee Selection Box */}
        {marquee && (
          <div
            style={{
              left: Math.min(marquee.x1, marquee.x2),
              top: Math.min(marquee.y1, marquee.y2),
              width: Math.abs(marquee.x2 - marquee.x1),
              height: Math.abs(marquee.y2 - marquee.y1),
            }}
            className="absolute pointer-events-none rounded border border-[var(--accent)] bg-[var(--accent-soft)] z-20"
          />
        )}
      </div>

      {/* Full-viewport OS Drag-and-Drop Upload Overlay */}
      {osDragActive && (
        <div className="absolute inset-2.5 z-40 rounded-lg border border-dashed border-[var(--accent)] bg-[#06120E]/90 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-white pointer-events-none">
          <UploadCloud className="w-9 h-9 text-[var(--accent)]" />
          <div className="text-[13.5px] font-semibold">Drop files or folders to upload</div>
          <div className="font-mono-code text-[11px] text-[var(--accent)]/85">
            Resumable 16 MB chunked upload · Cloudflare Tunnel safe
          </div>
        </div>
      )}
    </div>
  );
}
