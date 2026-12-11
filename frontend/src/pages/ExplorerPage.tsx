import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { BackgroundJob, DownloadTask, FileEntry, PermissionSet, SearchResult, User } from '../api/types';
import { enqueueChunkedUploads, type UploadCandidate } from '../api/uploader';
import { ContextMenu, type ContextMenuState } from '../components/explorer/ContextMenu';
import { FileViewport } from '../components/explorer/FileViewport';
import { InspectorDrawer } from '../components/explorer/InspectorDrawer';
import { Sidebar } from '../components/layout/Sidebar';
import { Toolbar } from '../components/layout/Toolbar';
import { NameDialog } from '../components/modals/DialogModals';
import { DownloadModal } from '../components/modals/DownloadModal';
import { SearchModal } from '../components/modals/SearchModal';
import { ShareModal } from '../components/modals/ShareModal';
import { UploadDrawer } from '../components/modals/UploadDrawer';
import { CodeEditorModal } from '../components/preview/CodeEditorModal';
import { PreviewModal } from '../components/preview/PreviewModal';
import { DownloadsView } from '../components/views/DownloadsView';
import { SharesView } from '../components/views/SharesView';
import { TrashView } from '../components/views/TrashView';
import { useExplorerStore } from '../stores/explorerStore';
import { useToastStore } from '../stores/toastStore';
import { formatBytes } from '../utils/format';

interface ExplorerPageProps {
  user: User;
  onLogout: () => void;
}

const emptyPerms: PermissionSet = { read: false, write: false, delete: false, share: false, extract: false };

export function ExplorerPage({ user, onLogout }: ExplorerPageProps) {
  const qc = useQueryClient();
  const pushToast = useToastStore((s) => s.push);

  const {
    activeSection,
    currentMount,
    currentPath,
    sortBy,
    sortDir,
    showHidden,
    inspectorOpen,
    setInspectorOpen,
    selectedPaths,
    setSelection,
    clearSelection,
    clipboard,
    setClipboard,
    navigate,
    goUp,
    upsertJob,
    setJobs,
    downloads,
    downloadStatus,
    setDownloads,
    upsertDownload,
  } = useExplorerStore();

  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [editorEntry, setEditorEntry] = useState<FileEntry | null>(null);
  const [shareEntry, setShareEntry] = useState<FileEntry | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [downloadModalInitialUrl, setDownloadModalInitialUrl] = useState('');
  const [showAllDownloads, setShowAllDownloads] = useState(false);
  const prevDownloadStatusRef = useRef<Record<string, string>>({});
  const lastSseDownloadAtRef = useRef<number>(0);
  const downloadsHydratedRef = useRef<boolean>(false);

  const [dialog, setDialog] = useState<
    | null
    | { type: 'mkdir' }
    | { type: 'touch' }
    | { type: 'rename'; entry: FileEntry }
    | { type: 'compress'; paths: string[] }
  >(null);

  // Mounts query
  const mountsQuery = useQuery({
    queryKey: ['mounts'],
    queryFn: () => api.listMounts(),
  });
  const mounts = mountsQuery.data?.mounts || [];

  // Auto-select first mount on boot
  useEffect(() => {
    if (!currentMount && mounts.length > 0) {
      navigate(mounts[0].id, '/');
    }
  }, [currentMount, mounts, navigate]);

  const currentMountObj = mounts.find((m) => m.id === currentMount);

  // Current directory listing
  const dirQuery = useQuery({
    queryKey: ['dir', currentMount, currentPath, showHidden, sortBy, sortDir],
    queryFn: () =>
      api.listDir({
        mount: currentMount,
        path: currentPath,
        showHidden,
        sortBy,
        sortDir,
      }),
    enabled: !!currentMount && activeSection === 'files',
  });

  const entries = dirQuery.data?.entries || [];
  const permissions = dirQuery.data?.permissions || emptyPerms;

  // Trash, Shares & Downloads queries (also used for sidebar counters)
  const trashQuery = useQuery({
    queryKey: ['trash'],
    queryFn: () => api.listTrash(),
  });
  const sharesQuery = useQuery({
    queryKey: ['shares'],
    queryFn: () => api.listShares(),
  });
  const activeDownloadCount = useMemo(
    () => downloads.filter((d) => d.status === 'running' || d.status === 'queued').length,
    [downloads],
  );
  const activeDownloadSpeed = useMemo(
    () =>
      downloads
        .filter((d) => d.status === 'running')
        .reduce((acc, d) => acc + (d.speedBps || 0), 0),
    [downloads],
  );
  const folderTotalSize = useMemo(
    () => entries.reduce((acc, e) => acc + (e.isDir ? 0 : e.size), 0),
    [entries],
  );

  const refreshDir = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['dir'] });
    qc.invalidateQueries({ queryKey: ['mounts'] });
  }, [qc]);

  const downloadsQuery = useQuery({
    queryKey: ['downloads', showAllDownloads],
    queryFn: () => api.downloadsList(showAllDownloads),
  });

  // Automatic 1s fallback polling while downloads are active and SSE is silent/buffered by a VPS proxy
  useEffect(() => {
    if (activeDownloadCount === 0) return;
    const timer = window.setInterval(() => {
      if (Date.now() - lastSseDownloadAtRef.current >= 2000) {
        qc.invalidateQueries({ queryKey: ['downloads'] });
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeDownloadCount, qc]);

  useEffect(() => {
    if (!downloadsQuery.data) return;
    const list = downloadsQuery.data.downloads || [];
    const wasHydrated = downloadsHydratedRef.current;
    downloadsHydratedRef.current = true;

    let anyCompleted = false;
    for (const d of list) {
      const prev = prevDownloadStatusRef.current[d.id];
      prevDownloadStatusRef.current[d.id] = d.status;
      if (wasHydrated && prev && prev !== d.status) {
        if (d.status === 'done') {
          pushToast('Download completed', 'success', d.filename || d.resultPath || d.url);
          anyCompleted = true;
        } else if (d.status === 'failed') {
          pushToast('Download failed', 'error', d.error || d.filename || d.url);
        }
      }
    }
    setDownloads(list, downloadsQuery.data.status || null);
    if (anyCompleted) {
      refreshDir();
    }
  }, [downloadsQuery.data, setDownloads, pushToast, refreshDir]);

  // SSE subscription for real-time archive/background job & remote download progress
  useEffect(() => {
    api.listJobs().then((r) => setJobs(r.jobs || [])).catch(() => {});
    const es = new EventSource('/api/v1/events', { withCredentials: true });
    es.addEventListener('job', (ev) => {
      try {
        const job = JSON.parse((ev as MessageEvent).data) as BackgroundJob;
        upsertJob(job);
        if (job.status === 'done') {
          pushToast(job.title, 'success', job.message);
          refreshDir();
        } else if (job.status === 'failed') {
          pushToast(job.title + ' failed', 'error', job.error);
        }
      } catch {
        // ignore parse errors
      }
    });
    es.addEventListener('download', (ev) => {
      try {
        lastSseDownloadAtRef.current = Date.now();
        const task = JSON.parse((ev as MessageEvent).data) as DownloadTask;
        const prev = prevDownloadStatusRef.current[task.id];
        prevDownloadStatusRef.current[task.id] = task.status;
        upsertDownload(task);
        if (task.status === 'done' && prev !== 'done') {
          pushToast('Download completed', 'success', task.filename || task.resultPath || task.url);
          refreshDir();
        } else if (task.status === 'failed' && prev !== 'failed') {
          pushToast('Download failed', 'error', task.error || task.filename || task.url);
        }
      } catch {
        // ignore parse errors
      }
    });
    return () => es.close();
  }, [upsertJob, upsertDownload, setJobs, pushToast, refreshDir]);

  const primarySelected = useMemo(() => {
    if (selectedPaths.length === 0) return null;
    return entries.find((e) => e.path === selectedPaths[0]) || null;
  }, [entries, selectedPaths]);

  // File operation actions
  const handleUploadFiles = (fileList: FileList) => {
    if (!currentMount) return;
    const candidates: UploadCandidate[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      candidates.push({ file: f, relativePath: rel });
    }
    enqueueChunkedUploads(currentMount, currentPath, candidates, () => {
      refreshDir();
      pushToast('Upload finished', 'success', `${candidates.length} file(s) uploaded`);
    });
  };

  const handleUploadDropped = (candidates: UploadCandidate[], targetDir?: string) => {
    if (!currentMount) return;
    enqueueChunkedUploads(currentMount, targetDir || currentPath, candidates, () => {
      refreshDir();
      pushToast('Upload finished', 'success', `${candidates.length} file(s) uploaded`);
    });
  };

  const handleMoveItems = async (paths: string[], dstDir: string, dstMount?: string) => {
    if (!currentMount || paths.length === 0) return;
    try {
      await api.move(currentMount, paths, dstMount || currentMount, dstDir);
      pushToast('Moved successfully', 'success', `${paths.length} item(s)`);
      clearSelection();
      refreshDir();
    } catch (err) {
      pushToast('Move failed', 'error', err instanceof Error ? err.message : '');
    }
  };

  const handlePaste = useCallback(async () => {
    if (!clipboard || !currentMount || !permissions.write) return;
    try {
      if (clipboard.mode === 'cut') {
        await api.move(clipboard.mountId, clipboard.paths, currentMount, currentPath);
        setClipboard(null);
      } else {
        await api.copy(clipboard.mountId, clipboard.paths, currentMount, currentPath);
      }
      pushToast(clipboard.mode === 'cut' ? 'Moved items' : 'Copied items', 'success');
      refreshDir();
    } catch (err) {
      pushToast('Paste failed', 'error', err instanceof Error ? err.message : '');
    }
  }, [clipboard, currentMount, currentPath, permissions.write, setClipboard, pushToast, refreshDir]);

  const handleTrash = useCallback(
    async (permanent = false) => {
      if (!currentMount || selectedPaths.length === 0 || !permissions.delete) return;
      if (permanent && !window.confirm(`Permanently delete ${selectedPaths.length} item(s)? This cannot be undone.`)) {
        return;
      }
      try {
        await api.moveToTrash(currentMount, selectedPaths, permanent);
        pushToast(permanent ? 'Permanently deleted' : 'Moved to Recycle Bin', 'success', `${selectedPaths.length} item(s)`);
        clearSelection();
        refreshDir();
        qc.invalidateQueries({ queryKey: ['trash'] });
      } catch (err) {
        pushToast('Delete failed', 'error', err instanceof Error ? err.message : '');
      }
    },
    [currentMount, selectedPaths, permissions.delete, clearSelection, pushToast, refreshDir, qc],
  );

  const handleDownloadZip = async () => {
    if (!currentMount || selectedPaths.length === 0) return;
    try {
      await api.downloadZip(currentMount, selectedPaths);
    } catch (err) {
      pushToast('ZIP download failed', 'error', err instanceof Error ? err.message : '');
    }
  };

  const handleExtract = async (entry: FileEntry, password?: string) => {
    if (!currentMount) return;
    try {
      await api.extract(currentMount, entry.path, currentPath, true, password || '');
      pushToast('Extraction started', 'info', entry.name);
    } catch (err) {
      pushToast('Extract failed', 'error', err instanceof Error ? err.message : '');
    }
  };

  // Global Desktop OS Keyboard Shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (inInput || previewEntry || editorEntry || shareEntry || dialog || searchOpen || downloadModalOpen) return;
      if (activeSection !== 'files') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelection(entries.map((x) => x.path));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedPaths.length > 0) {
        e.preventDefault();
        setClipboard({ mode: 'copy', mountId: currentMount, paths: selectedPaths });
        pushToast('Copied to clipboard', 'info', `${selectedPaths.length} item(s)`);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x' && selectedPaths.length > 0 && permissions.write) {
        e.preventDefault();
        setClipboard({ mode: 'cut', mountId: currentMount, paths: selectedPaths });
        pushToast('Cut to clipboard', 'info', `${selectedPaths.length} item(s)`);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        handlePaste();
      } else if (e.key === 'F2' && primarySelected && permissions.write) {
        e.preventDefault();
        setDialog({ type: 'rename', entry: primarySelected });
      } else if (e.key === 'Delete' && selectedPaths.length > 0 && permissions.delete) {
        e.preventDefault();
        handleTrash(e.shiftKey);
      } else if (e.key === ' ' && primarySelected && !primarySelected.isDir) {
        e.preventDefault();
        setPreviewEntry(primarySelected);
      } else if (e.key === 'Enter' && primarySelected) {
        e.preventDefault();
        if (primarySelected.isDir) navigate(currentMount, primarySelected.path);
        else setPreviewEntry(primarySelected);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        goUp();
      } else if (e.key === 'Escape') {
        clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    activeSection,
    entries,
    selectedPaths,
    primarySelected,
    currentMount,
    permissions,
    previewEntry,
    editorEntry,
    shareEntry,
    dialog,
    searchOpen,
    downloadModalOpen,
    setSelection,
    setClipboard,
    clearSelection,
    pushToast,
    handlePaste,
    handleTrash,
    navigate,
    goUp,
  ]);

  const handleSelectSearchResult = (res: SearchResult) => {
    if (res.entry.isDir) {
      navigate(res.mountId, res.entry.path);
    } else {
      const parts = res.entry.path.split('/').filter(Boolean);
      parts.pop();
      const parentDir = parts.length ? '/' + parts.join('/') : '/';
      navigate(res.mountId, parentDir);
      setTimeout(() => {
        setSelection([res.entry.path]);
        if (['code', 'text', 'subtitle'].includes(res.entry.category)) {
          setEditorEntry(res.entry);
        } else {
          setPreviewEntry(res.entry);
        }
      }, 150);
    }
  };

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[var(--bg-shell)]">
      <Toolbar
        user={user}
        currentMountObj={currentMountObj}
        permissions={permissions}
        activeDownloadCount={activeDownloadCount}
        shareCount={(sharesQuery.data?.shares || []).filter((s) => !s.revokedAt).length}
        trashCount={trashQuery.data?.items?.length || 0}
        onOpenSearch={() => setSearchOpen(true)}
        onNewFolder={() => setDialog({ type: 'mkdir' })}
        onNewFile={() => setDialog({ type: 'touch' })}
        onOpenDownloadModal={() => {
          setDownloadModalInitialUrl('');
          setDownloadModalOpen(true);
        }}
        onUploadFiles={handleUploadFiles}
        onLogout={onLogout}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Sidebar
          user={user}
          mounts={mounts}
          trashCount={trashQuery.data?.items?.length || 0}
          shareCount={(sharesQuery.data?.shares || []).filter((s) => !s.revokedAt).length}
          activeDownloadCount={activeDownloadCount}
          onMoveDrop={(paths, dstMount, dstDir) => handleMoveItems(paths, dstDir, dstMount)}
        />

        {activeSection === 'downloads' ? (
          <DownloadsView
            user={user}
            mounts={mounts}
            defaultMount={currentMount}
            defaultPath={currentPath}
            downloads={downloads}
            status={downloadStatus}
            loading={downloadsQuery.isLoading || downloadsQuery.isFetching}
            showAll={showAllDownloads}
            onToggleShowAll={setShowAllDownloads}
            onOpenNewModal={(prefill) => {
              setDownloadModalInitialUrl(prefill || '');
              setDownloadModalOpen(true);
            }}
            onOpenInExplorer={(mountId, targetDir, resultPath) => {
              navigate(mountId, targetDir || '/');
              if (resultPath) {
                setTimeout(() => {
                  setSelection([resultPath]);
                }, 180);
              }
            }}
            onRefresh={() => qc.invalidateQueries({ queryKey: ['downloads'] })}
          />
        ) : activeSection === 'trash' ? (
          <TrashView
            items={trashQuery.data?.items || []}
            loading={trashQuery.isLoading}
            onRestore={async (ids) => {
              try {
                await api.restoreTrash(ids);
                pushToast('Restored from Recycle Bin', 'success');
                qc.invalidateQueries({ queryKey: ['trash'] });
                refreshDir();
              } catch (err) {
                pushToast('Restore failed', 'error', err instanceof Error ? err.message : '');
              }
            }}
            onDeletePermanent={async (id) => {
              await api.deleteTrashItem(id);
              pushToast('Deleted permanently', 'success');
              qc.invalidateQueries({ queryKey: ['trash'] });
            }}
            onEmptyTrash={async () => {
              const res = await api.emptyTrash();
              pushToast('Recycle Bin emptied', 'success', `${res.purged} item(s) removed`);
              qc.invalidateQueries({ queryKey: ['trash'] });
            }}
          />
        ) : activeSection === 'shares' ? (
          <SharesView
            shares={sharesQuery.data?.shares || []}
            loading={sharesQuery.isLoading}
            onRevoke={async (id, permanent) => {
              await api.revokeShare(id, permanent);
              pushToast(permanent ? 'Share removed' : 'Share link revoked', 'success');
              qc.invalidateQueries({ queryKey: ['shares'] });
            }}
          />
        ) : (
          <>
            <FileViewport
              mountId={currentMount}
              entries={entries}
              loading={dirQuery.isLoading || mountsQuery.isLoading}
              permissions={permissions}
              onOpenFolder={(p) => navigate(currentMount, p)}
              onOpenPreview={(e) => setPreviewEntry(e)}
              onOpenEdit={(e) => setEditorEntry(e)}
              onOpenContextMenu={(m) => setCtxMenu(m)}
              onUploadDropped={handleUploadDropped}
              onMoveItems={(paths, dstDir) => handleMoveItems(paths, dstDir)}
              onCopy={() => {
                setClipboard({ mode: 'copy', mountId: currentMount, paths: selectedPaths });
                pushToast('Copied', 'info', `${selectedPaths.length} item(s)`);
              }}
              onCut={() => {
                setClipboard({ mode: 'cut', mountId: currentMount, paths: selectedPaths });
                pushToast('Cut', 'info', `${selectedPaths.length} item(s)`);
              }}
              onPaste={handlePaste}
              onDownloadZip={handleDownloadZip}
              onShare={(e) => setShareEntry(e)}
              onTrash={() => handleTrash(false)}
              onCompress={() => setDialog({ type: 'compress', paths: selectedPaths })}
            />

            {inspectorOpen && (
              <InspectorDrawer
                mountId={currentMount}
                entry={primarySelected}
                selectedCount={selectedPaths.length}
                permissions={permissions}
                onClose={() => setInspectorOpen(false)}
                onPreview={(e) => setPreviewEntry(e)}
                onEdit={(e) => setEditorEntry(e)}
                onShare={(e) => setShareEntry(e)}
              />
            )}
          </>
        )}
      </div>

      {/* Context Menu / Mobile Action Sheet */}
      <ContextMenu
        menu={ctxMenu}
        selectedCount={selectedPaths.length}
        permissions={permissions}
        onClose={() => setCtxMenu(null)}
        onOpenFolder={(p) => navigate(currentMount, p)}
        onPreview={(e) => setPreviewEntry(e)}
        onEdit={(e) => setEditorEntry(e)}
        onDownload={(e) => {
          window.location.href = api.rawUrl(currentMount, e.path, true);
        }}
        onDownloadZip={handleDownloadZip}
        onRename={(e) => setDialog({ type: 'rename', entry: e })}
        onCopy={() => {
          setClipboard({ mode: 'copy', mountId: currentMount, paths: selectedPaths });
          pushToast('Copied', 'info', `${selectedPaths.length} item(s)`);
        }}
        onCut={() => {
          setClipboard({ mode: 'cut', mountId: currentMount, paths: selectedPaths });
          pushToast('Cut', 'info', `${selectedPaths.length} item(s)`);
        }}
        onCompress={() => setDialog({ type: 'compress', paths: selectedPaths })}
        onExtract={handleExtract}
        onShare={(e) => setShareEntry(e)}
        onTrash={() => handleTrash(false)}
      />

      {/* Preview & Code Editor Modals */}
      <PreviewModal
        mountId={currentMount}
        entry={previewEntry}
        siblings={entries}
        canExtract={permissions.extract && permissions.write}
        onClose={() => setPreviewEntry(null)}
        onSelectEntry={(next) => setPreviewEntry(next)}
        onOpenEditor={(e) => setEditorEntry(e)}
        onShare={permissions.share ? (e) => setShareEntry(e) : undefined}
        onExtract={handleExtract}
      />

      <CodeEditorModal
        mountId={currentMount}
        entry={editorEntry}
        siblings={entries}
        onClose={() => setEditorEntry(null)}
        onSelectEntry={(next) => setEditorEntry(next)}
        onSaved={refreshDir}
      />

      {/* Share, Search & Name Dialogs */}
      <ShareModal
        mountId={currentMount}
        entry={shareEntry}
        onClose={() => setShareEntry(null)}
        onCreated={() => qc.invalidateQueries({ queryKey: ['shares'] })}
      />

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectResult={handleSelectSearchResult}
      />

      <DownloadModal
        open={downloadModalOpen}
        mounts={mounts}
        defaultMount={currentMount}
        defaultPath={currentPath}
        downloadStatus={downloadStatus}
        initialUrl={downloadModalInitialUrl}
        onClose={() => setDownloadModalOpen(false)}
        onCreated={(tasks) => {
          for (const t of tasks) {
            prevDownloadStatusRef.current[t.id] = t.status;
            upsertDownload(t);
          }
          qc.invalidateQueries({ queryKey: ['downloads'] });
        }}
      />

      <NameDialog
        open={dialog?.type === 'mkdir'}
        title="Create New Folder"
        label="Folder Name"
        placeholder="e.g. 2026 Releases"
        confirmLabel="Create Folder"
        onClose={() => setDialog(null)}
        onConfirm={async (name) => {
          try {
            await api.mkdir(currentMount, currentPath, name);
            pushToast('Folder created', 'success', name);
            refreshDir();
          } catch (err) {
            pushToast('Failed to create folder', 'error', err instanceof Error ? err.message : '');
          }
        }}
      />

      <NameDialog
        open={dialog?.type === 'touch'}
        title="Create New Text File"
        label="File Name"
        placeholder="e.g. notes.md"
        confirmLabel="Create File"
        onClose={() => setDialog(null)}
        onConfirm={async (name) => {
          try {
            const res = await api.touch(currentMount, currentPath, name);
            pushToast('File created', 'success', name);
            refreshDir();
            setEditorEntry(res.entry);
          } catch (err) {
            pushToast('Failed to create file', 'error', err instanceof Error ? err.message : '');
          }
        }}
      />

      <NameDialog
        open={dialog?.type === 'rename'}
        title="Rename Item"
        label="New Name"
        initialValue={dialog?.type === 'rename' ? dialog.entry.name : ''}
        confirmLabel="Rename"
        onClose={() => setDialog(null)}
        onConfirm={async (newName) => {
          if (dialog?.type !== 'rename') return;
          try {
            await api.rename(currentMount, dialog.entry.path, newName);
            pushToast('Renamed', 'success', newName);
            refreshDir();
          } catch (err) {
            pushToast('Rename failed', 'error', err instanceof Error ? err.message : '');
          }
        }}
      />

      <NameDialog
        open={dialog?.type === 'compress'}
        title="Compress Selection to ZIP"
        label="Archive Filename"
        initialValue="archive.zip"
        confirmLabel="Compress"
        onClose={() => setDialog(null)}
        onConfirm={async (archiveName) => {
          if (dialog?.type !== 'compress') return;
          try {
            await api.compress(currentMount, dialog.paths, currentPath, archiveName);
            pushToast('Compression started', 'info', archiveName);
          } catch (err) {
            pushToast('Compression failed', 'error', err instanceof Error ? err.message : '');
          }
        }}
      />

      {/* Compact 26px Desktop Console Status Bar */}
      <footer className="hidden md:flex items-center justify-between h-[26px] px-3.5 shrink-0 bg-[var(--bg-shell)] border-t border-[var(--border-subtle)] font-mono-code text-[10px] text-[var(--text-muted)] select-none">
        <div className="flex items-center gap-3 min-w-0">
          <span className="inline-flex items-center gap-1.5 text-[var(--accent)] shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
            {typeof window !== 'undefined' ? window.location.host : 'localhost'}
          </span>
          <span className="text-[var(--border-strong)]">|</span>
          <span className="truncate">
            {activeSection === 'files'
              ? `${entries.length} item${entries.length === 1 ? '' : 's'}${folderTotalSize > 0 ? ` · ${formatBytes(folderTotalSize)}` : ''}${
                  selectedPaths.length > 0 ? ` · ${selectedPaths.length} selected` : ''
                }`
              : activeSection === 'downloads'
                ? `${downloads.length} download task${downloads.length === 1 ? '' : 's'}`
                : activeSection === 'shares'
                  ? `${(sharesQuery.data?.shares || []).filter((s) => !s.revokedAt).length} active share link(s)`
                  : `${trashQuery.data?.items?.length || 0} item(s) in Recycle Bin`}
          </span>
          {currentMountObj && activeSection === 'files' && (
            <>
              <span className="text-[var(--border-strong)]">|</span>
              <span>{currentMountObj.readOnly ? 'Sandbox RO' : 'Sandbox RW'}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span>Direct Play Default</span>
          {activeDownloadCount > 0 && (
            <>
              <span className="text-[var(--border-strong)]">|</span>
              <span className="text-[var(--accent)]">
                ↓ {activeDownloadCount} active{activeDownloadSpeed > 0 ? ` (${formatBytes(activeDownloadSpeed)}/s)` : ''}
              </span>
            </>
          )}
          <span className="text-[var(--border-strong)]">|</span>
          <span>ASS Styled</span>
        </div>
      </footer>

      {/* Floating Chunked Upload & Background Jobs Drawer */}
      <UploadDrawer />
    </div>
  );
}
