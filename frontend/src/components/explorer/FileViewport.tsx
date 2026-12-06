import { useRef, useState } from 'react';
import {
  Archive,
  Check,
  ClipboardPaste,
  Download,
  FolderOpen,
  Link2,
  MoreHorizontal,
  Play,
  Trash2,
  UploadCloud,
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
  } = useExplorerStore();

  const [mobileFilter, setMobileFilter] = useState<'all' | FileCategory>('all');
  const [osDragActive, setOsDragActive] = useState(false);
  const [dragTargetFolder, setDragTargetFolder] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());

  const visibleEntries =
    mobileFilter === 'all'
      ? entries
      : entries.filter((e) => (mobileFilter === 'image' ? e.category === 'image' : e.category === mobileFilter));

  const selectedEntries = entries.filter((e) => selectedPaths.includes(e.path));
  const selectedTotalSize = selectedEntries.reduce((acc, e) => acc + (e.isDir ? 0 : e.size), 0);

  const handleRowClick = (e: React.MouseEvent, entry: FileEntry, idx: number) => {
    e.stopPropagation();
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
      {/* Mobile Filter Chips */}
      <div className="flex md:hidden items-center gap-2 px-3 py-2 border-b border-[var(--border-subtle)] overflow-x-auto bg-[var(--bg-main)] shrink-0">
        {(
          [
            ['all', `All (${entries.length})`],
            ['video', 'Videos'],
            ['image', 'Photos'],
            ['code', 'Code'],
            ['pdf', 'Docs'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setMobileFilter(key)}
            className={`px-3 py-1 rounded-full text-[11px] font-semibold shrink-0 border transition-colors ${
              mobileFilter === key
                ? 'bg-[var(--bg-selected)] text-blue-400 border-blue-500/50'
                : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Desktop Selection & Action Bar */}
      <div className="hidden md:flex items-center justify-between h-11 px-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50 shrink-0 text-xs">
        <div className="flex items-center gap-2">
          {selectedEntries.length > 0 ? (
            <>
              <span className="px-2.5 py-1 rounded-md bg-[var(--bg-selected)] text-blue-500 dark:text-blue-300 border border-blue-500/40 font-semibold">
                {selectedEntries.length} selected
                {selectedTotalSize > 0 ? ` • ${formatBytes(selectedTotalSize)}` : ''}
              </span>
              {selectedEntries.length === 1 && !selectedEntries[0].isDir && (
                <button
                  onClick={() => onOpenPreview(selectedEntries[0])}
                  className="px-2.5 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-semibold flex items-center gap-1.5"
                >
                  <Play className="w-3 h-3" />
                  {selectedEntries[0].category === 'video' ? 'Play' : 'Preview'}
                </button>
              )}
              <button
                onClick={onDownloadZip}
                className="px-2.5 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-semibold flex items-center gap-1.5"
              >
                <Download className="w-3 h-3" />
                Download ZIP
              </button>
              {permissions.write && (
                <button
                  onClick={onCompress}
                  className="px-2.5 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-semibold flex items-center gap-1.5"
                >
                  <Archive className="w-3 h-3" />
                  Zip
                </button>
              )}
              {selectedEntries.length === 1 && permissions.share && (
                <button
                  onClick={() => onShare(selectedEntries[0])}
                  className="px-2.5 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-semibold flex items-center gap-1.5"
                >
                  <Link2 className="w-3 h-3" />
                  Share
                </button>
              )}
              {permissions.delete && (
                <button
                  onClick={onTrash}
                  className="px-2.5 py-1 rounded-md bg-rose-500/15 border border-rose-500/35 hover:bg-rose-500/25 text-rose-400 font-semibold flex items-center gap-1.5"
                >
                  <Trash2 className="w-3 h-3" />
                  Trash
                </button>
              )}
            </>
          ) : (
            <span className="text-[var(--text-muted)]">
              {entries.length} item{entries.length === 1 ? '' : 's'}
              {permissions.write ? ' • Drag & drop files or folders here to upload' : ' • Read-only'}
            </span>
          )}

          {clipboard && permissions.write && (
            <button
              onClick={onPaste}
              className="px-2.5 py-1 rounded-md bg-blue-600/20 border border-blue-500/40 text-blue-400 hover:bg-blue-600/30 font-semibold flex items-center gap-1.5"
            >
              <ClipboardPaste className="w-3 h-3" />
              Paste {clipboard.paths.length} ({clipboard.mode})
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
          <button onClick={() => setSort(sortBy)} className="hover:text-[var(--text-primary)] font-semibold">
            Sort: {sortBy.charAt(0).toUpperCase() + sortBy.slice(1)} {sortDir === 'asc' ? '↑' : '↓'}
          </button>
        </div>
      </div>

      {/* Details List Column Headers (Desktop only) */}
      {viewMode === 'list' && (
        <div className="hidden md:flex items-center h-9 px-4 gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-shell)] text-[10px] font-bold tracking-wider text-[var(--text-muted)] uppercase shrink-0 select-none">
          <button
            onClick={() => {
              if (selectedPaths.length === visibleEntries.length && visibleEntries.length > 0) clearSelection();
              else setSelection(visibleEntries.map((e) => e.path));
            }}
            className={`w-4 h-4 rounded border flex items-center justify-center ${
              selectedPaths.length > 0 && selectedPaths.length === visibleEntries.length
                ? 'bg-blue-600 border-blue-600 text-white'
                : 'border-[var(--border-strong)]'
            }`}
          >
            {selectedPaths.length > 0 && selectedPaths.length === visibleEntries.length && <Check className="w-3 h-3" />}
          </button>
          <button onClick={() => setSort('name')} className="flex-1 text-left hover:text-[var(--text-primary)]">
            Name{sortIndicator('name')}
          </button>
          <button onClick={() => setSort('modified')} className="w-36 text-left hover:text-[var(--text-primary)]">
            Modified{sortIndicator('modified')}
          </button>
          <button onClick={() => setSort('type')} className="w-28 text-left hover:text-[var(--text-primary)]">
            Type{sortIndicator('type')}
          </button>
          <button onClick={() => setSort('size')} className="w-24 text-right hover:text-[var(--text-primary)]">
            Size{sortIndicator('size')}
          </button>
        </div>
      )}

      {/* Main Scrollable Viewport */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDownCanvas}
        className="flex-1 overflow-y-auto p-2.5 md:p-3 pb-24 md:pb-12 relative select-none"
      >
        {loading ? (
          <div className="space-y-2 p-2">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-12 rounded-xl bg-[var(--bg-hover)]/50 animate-pulse" />
            ))}
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center gap-3 text-[var(--text-muted)]">
            <div className="w-16 h-16 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
              <FolderOpen className="w-7 h-7 opacity-60" />
            </div>
            <div>
              <p className="text-sm font-semibold text-[var(--text-primary)]">This folder is empty</p>
              <p className="text-xs mt-1">
                {permissions.write
                  ? 'Drop files or folders anywhere here, or click Upload to add content.'
                  : 'No readable items in this directory.'}
              </p>
            </div>
          </div>
        ) : viewMode === 'list' ? (
          <div className="space-y-1">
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
                  className={`group flex items-center gap-3 px-3 py-2.5 md:py-2 rounded-xl md:rounded-lg cursor-pointer transition-colors border ${
                    cut ? 'opacity-50' : ''
                  } ${
                    isDropTarget
                      ? 'bg-blue-500/20 border-blue-500'
                      : selected
                        ? 'bg-[var(--bg-selected)] border-blue-500/50'
                        : 'bg-[var(--bg-sidebar)] md:bg-transparent border-[var(--border-subtle)] md:border-transparent hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {/* Desktop Checkbox */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelect(entry.path, idx);
                    }}
                    className={`hidden md:flex w-4 h-4 rounded border items-center justify-center shrink-0 ${
                      selected
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'border-[var(--border-strong)] opacity-60 group-hover:opacity-100'
                    }`}
                  >
                    {selected && <Check className="w-3 h-3" />}
                  </button>

                  {/* Icon + Name + Badges */}
                  <div className="flex-1 flex items-center gap-3 min-w-0">
                    <FileIcon category={entry.category} ext={entry.ext} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`text-[13px] truncate ${
                            selected || entry.isDir
                              ? 'font-semibold text-[var(--text-primary)]'
                              : 'font-medium text-[var(--text-primary)]'
                          }`}
                        >
                          {entry.name}
                        </span>
                        {entry.category === 'video' && (
                          <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded bg-purple-500/15 border border-purple-500/35 text-purple-400 font-mono-code text-[10px] font-bold shrink-0">
                            HLS
                          </span>
                        )}
                        {entry.hasSubtitle && (
                          <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 font-mono-code text-[10px] font-bold shrink-0">
                            CC
                          </span>
                        )}
                        {cut && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 text-[10px] font-mono-code">
                            CUT
                          </span>
                        )}
                      </div>
                      {/* Mobile secondary meta line */}
                      <div className="md:hidden text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                        {categoryLabel(entry.category, entry.ext)}
                        {!entry.isDir ? ` • ${formatBytes(entry.size)}` : ''} • {formatDate(entry.modTime)}
                      </div>
                    </div>
                  </div>

                  {/* Desktop Columns */}
                  <div className="hidden md:block w-36 text-xs text-[var(--text-secondary)] truncate">
                    {formatDate(entry.modTime)}
                  </div>
                  <div className="hidden md:block w-28 text-xs text-[var(--text-secondary)] truncate">
                    {categoryLabel(entry.category, entry.ext)}
                  </div>
                  <div className="hidden md:block w-24 text-right font-mono-code text-xs text-[var(--text-secondary)]">
                    {entry.isDir ? '—' : formatBytes(entry.size)}
                  </div>

                  {/* Mobile Touch Action Sheet trigger */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelection([entry.path], idx);
                      onOpenContextMenu({ x: 0, y: 0, entry, mode: 'mobile' });
                    }}
                    className="md:hidden p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    aria-label="Item actions"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          /* Media Grid View */
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5 p-1">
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
                  className={`group rounded-2xl border p-2.5 cursor-pointer transition-all flex flex-col gap-2.5 ${
                    cut ? 'opacity-50' : ''
                  } ${
                    selected
                      ? 'bg-[var(--bg-selected)] border-blue-500 ring-1 ring-blue-500/40'
                      : 'bg-[var(--bg-sidebar)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="relative aspect-[16/10] rounded-xl overflow-hidden bg-[var(--bg-shell)] border border-[var(--border-subtle)] flex items-center justify-center">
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
                            <div className="absolute inset-0 bg-black/20 flex items-center justify-center">
                              <div className="w-9 h-9 rounded-full bg-black/70 border border-white/40 flex items-center justify-center">
                                <Play className="w-4 h-4 text-white fill-white ml-0.5" />
                              </div>
                            </div>
                            <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white font-mono-code text-[10px] font-bold">
                              HLS
                            </span>
                          </>
                        )}
                      </>
                    ) : (
                      <FileIcon category={entry.category} ext={entry.ext} size="lg" />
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
                      className="absolute top-1.5 right-1.5 p-1 rounded-lg bg-black/60 text-white opacity-90 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="px-0.5 min-w-0">
                    <div className="text-xs font-semibold text-[var(--text-primary)] truncate">{entry.name}</div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                      {entry.isDir ? 'Folder' : `${formatBytes(entry.size)} • ${categoryLabel(entry.category, entry.ext)}`}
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
            className="absolute pointer-events-none rounded border border-blue-500 bg-blue-500/15 z-20"
          />
        )}
      </div>

      {/* Full-viewport OS Drag-and-Drop Upload Overlay */}
      {osDragActive && (
        <div className="absolute inset-3 z-40 rounded-2xl border-2 border-dashed border-blue-500 bg-blue-950/75 backdrop-blur-xs flex flex-col items-center justify-center gap-3 text-white pointer-events-none">
          <UploadCloud className="w-12 h-12 text-blue-400" />
          <div className="text-base font-bold">Drop files or folders to upload</div>
          <div className="text-xs text-blue-200">Resumable 16 MB chunked upload • Cloudflare Tunnel safe</div>
        </div>
      )}
    </div>
  );
}
