import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronDown,
  ChevronRight,
  DownloadCloud,
  Folder,
  HardDrive,
  Link2,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type { Mount, TreeNode, User } from '../../api/types';
import { useExplorerStore } from '../../stores/explorerStore';
import { formatBytes } from '../../utils/format';

interface SidebarProps {
  user: User;
  mounts: Mount[];
  trashCount: number;
  shareCount: number;
  activeDownloadCount?: number;
  onMoveDrop?: (paths: string[], dstMount: string, dstDir: string) => void;
}

function FolderTreeBranch({
  mountId,
  node,
  depth,
  onMoveDrop,
}: {
  mountId: string;
  node: TreeNode;
  depth: number;
  onMoveDrop?: (paths: string[], dstMount: string, dstDir: string) => void;
}) {
  const { currentMount, currentPath, activeSection, navigate, showHidden } = useExplorerStore();
  const [expanded, setExpanded] = useState(false);
  const [children, setChildren] = useState<TreeNode[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const isActive = activeSection === 'files' && currentMount === mountId && currentPath === node.path;

  const toggleExpand = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!expanded && children === null) {
      setLoading(true);
      try {
        const res = await api.listTree(mountId, node.path, showHidden);
        setChildren(res.nodes || []);
      } catch {
        setChildren([]);
      } finally {
        setLoading(false);
      }
    }
    setExpanded(!expanded);
  };

  return (
    <div>
      <div
        onClick={() => navigate(mountId, node.path)}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('application/x-filger-paths')) {
            e.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          setDragOver(false);
          const raw = e.dataTransfer.getData('application/x-filger-paths');
          if (raw && onMoveDrop) {
            e.preventDefault();
            try {
              const paths = JSON.parse(raw) as string[];
              onMoveDrop(paths, mountId, node.path);
            } catch {
              // ignore
            }
          }
        }}
        style={{ paddingLeft: `${depth * 14 + 10}px` }}
        className={`group flex items-center gap-1.5 pr-2 py-1.5 rounded-lg cursor-pointer text-xs transition-colors ${
          dragOver
            ? 'bg-blue-500/20 border border-blue-500 text-blue-300'
            : isActive
              ? 'bg-[var(--bg-selected)] text-blue-500 dark:text-blue-300 font-semibold border border-blue-500/40'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
        }`}
      >
        <button
          onClick={toggleExpand}
          className={`w-4 h-4 flex items-center justify-center rounded hover:bg-black/10 dark:hover:bg-white/10 ${
            node.hasChildren ? 'opacity-80' : 'opacity-0 pointer-events-none'
          }`}
        >
          {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        </button>
        <Folder className="w-3.5 h-3.5 text-amber-500 shrink-0" />
        <span className="truncate">{node.name}</span>
      </div>

      {expanded && (
        <div>
          {loading && (
            <div style={{ paddingLeft: `${(depth + 1) * 14 + 24}px` }} className="text-[11px] text-[var(--text-muted)] py-1">
              Loading...
            </div>
          )}
          {children?.map((child) => (
            <FolderTreeBranch key={child.path} mountId={mountId} node={child} depth={depth + 1} onMoveDrop={onMoveDrop} />
          ))}
        </div>
      )}
    </div>
  );
}

export function Sidebar({ user, mounts, trashCount, shareCount, activeDownloadCount = 0, onMoveDrop }: SidebarProps) {
  const routerNav = useNavigate();
  const {
    currentMount,
    currentPath,
    activeSection,
    navigate,
    setActiveSection,
    showHidden,
    mobileDrawerOpen,
    setMobileDrawerOpen,
    uploads,
  } = useExplorerStore();

  const [expandedMounts, setExpandedMounts] = useState<Record<string, TreeNode[]>>({});
  const [openMounts, setOpenMounts] = useState<Record<string, boolean>>({});

  const activeMount = mounts.find((m) => m.id === currentMount) || mounts[0];
  const activeUpload = uploads.find((u) => u.status === 'uploading');

  const toggleMount = async (m: Mount, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextOpen = !openMounts[m.id];
    setOpenMounts((prev) => ({ ...prev, [m.id]: nextOpen }));
    if (nextOpen && !expandedMounts[m.id]) {
      try {
        const res = await api.listTree(m.id, '/', showHidden);
        setExpandedMounts((prev) => ({ ...prev, [m.id]: res.nodes || [] }));
      } catch {
        setExpandedMounts((prev) => ({ ...prev, [m.id]: [] }));
      }
    }
  };

  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';

  const content = (
    <div className="flex flex-col h-full justify-between bg-[var(--bg-sidebar)] border-r border-[var(--border-subtle)] select-none">
      {/* Top scroll section */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-5">
        {/* Mobile drawer brand header */}
        <div className="flex md:hidden items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-indigo-500 flex items-center justify-center">
              <Folder className="w-4 h-4 text-white fill-white" />
            </div>
            <div>
              <div className="text-sm font-bold text-[var(--text-primary)]">Filger Mobile</div>
              <div className="text-[10px] font-mono-code text-emerald-400">
                ● {typeof window !== 'undefined' ? window.location.host : 'localhost'}
              </div>
            </div>
          </div>
          <button
            onClick={() => setMobileDrawerOpen(false)}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sandboxed Mounts */}
        <div>
          <div className="px-2 mb-1.5 text-[10px] font-bold tracking-widest text-[var(--text-muted)] uppercase">
            Sandboxed Mounts
          </div>
          {mounts.length === 0 ? (
            <div className="px-2 py-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
              No mounts configured yet.
              {user.role === 'admin' && (
                <button
                  onClick={() => {
                    setMobileDrawerOpen(false);
                    routerNav('/admin');
                  }}
                  className="block mt-1.5 text-blue-400 hover:underline font-semibold"
                >
                  + Add mount in Admin Console
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {mounts.map((m) => {
                const isRootActive = activeSection === 'files' && currentMount === m.id && currentPath === '/';
                const isOpen = !!openMounts[m.id];
                return (
                  <div key={m.id}>
                    <div
                      onClick={() => navigate(m.id, '/')}
                      className={`flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg cursor-pointer text-xs transition-colors ${
                        isRootActive
                          ? 'bg-[var(--bg-selected)] text-blue-500 dark:text-blue-300 font-semibold border border-blue-500/40'
                          : currentMount === m.id && activeSection === 'files'
                            ? 'bg-[var(--bg-hover)] text-[var(--text-primary)] font-semibold'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          onClick={(e) => toggleMount(m, e)}
                          className="w-4 h-4 flex items-center justify-center rounded hover:bg-black/10 dark:hover:bg-white/10"
                        >
                          {isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                        </button>
                        <HardDrive className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                        <span className="truncate">{m.name}</span>
                      </div>
                      {m.readOnly && (
                        <span className="px-1.5 py-0.5 text-[9px] font-mono-code font-bold rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
                          RO
                        </span>
                      )}
                    </div>
                    {isOpen &&
                      (expandedMounts[m.id] || []).map((node) => (
                        <FolderTreeBranch key={node.path} mountId={m.id} node={node} depth={1} onMoveDrop={onMoveDrop} />
                      ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Places & Tools */}
        <div>
          <div className="px-2 mb-1.5 text-[10px] font-bold tracking-widest text-[var(--text-muted)] uppercase">
            Places & Tools
          </div>
          <div className="space-y-0.5">
            <button
              onClick={() => setActiveSection('downloads')}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                activeSection === 'downloads'
                  ? 'bg-[var(--bg-selected)] text-blue-500 dark:text-blue-300 font-semibold border border-blue-500/40'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2">
                <DownloadCloud className="w-3.5 h-3.5" />
                Downloads
              </span>
              {activeDownloadCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono-code font-bold bg-blue-500/20 text-blue-400 border border-blue-500/35 animate-pulse">
                  {activeDownloadCount}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveSection('shares')}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                activeSection === 'shares'
                  ? 'bg-[var(--bg-selected)] text-blue-500 dark:text-blue-300 font-semibold border border-blue-500/40'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2">
                <Link2 className="w-3.5 h-3.5" />
                Shared Links
              </span>
              {shareCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono-code bg-[var(--bg-hover)] text-[var(--text-muted)]">
                  {shareCount}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveSection('trash')}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                activeSection === 'trash'
                  ? 'bg-[var(--bg-selected)] text-blue-500 dark:text-blue-300 font-semibold border border-blue-500/40'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2">
                <Trash2 className="w-3.5 h-3.5" />
                Recycle Bin
              </span>
              {trashCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono-code bg-[var(--bg-hover)] text-[var(--text-muted)]">
                  {trashCount}
                </span>
              )}
            </button>

            {user.role === 'admin' && (
              <button
                onClick={() => {
                  setMobileDrawerOpen(false);
                  routerNav('/admin');
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-blue-500 dark:text-blue-400 hover:bg-[var(--bg-hover)] transition-colors"
              >
                <Shield className="w-3.5 h-3.5" />
                Admin Console
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Bottom cards: Mobile active upload + Storage & HTTPS Status */}
      <div className="p-3.5 space-y-2.5 border-t border-[var(--border-subtle)]">
        {activeUpload && (
          <div className="rounded-xl bg-[var(--bg-shell)] border border-blue-500/40 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold truncate text-[var(--text-primary)]">↑ {activeUpload.fileName}</span>
              <span className="font-mono-code font-bold text-blue-400">
                {activeUpload.totalBytes > 0
                  ? Math.round((activeUpload.uploadedBytes / activeUpload.totalBytes) * 100)
                  : 0}
                %
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden">
              <div
                className="h-full bg-blue-500 rounded-full transition-all"
                style={{
                  width: `${
                    activeUpload.totalBytes > 0
                      ? Math.min(100, (activeUpload.uploadedBytes / activeUpload.totalBytes) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
            <div className="text-[10px] text-[var(--text-muted)]">
              Chunk {activeUpload.chunkIndex}/{activeUpload.totalChunks} • {formatBytes(activeUpload.speedBps)}/s
            </div>
          </div>
        )}

        {activeMount && activeMount.disk?.totalBytes > 0 && (
          <div className="rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-[var(--text-primary)] truncate">{activeMount.name}</span>
              <span className="font-mono-code text-[10px] text-[var(--text-muted)]">
                {formatBytes(activeMount.disk.usedBytes)} / {formatBytes(activeMount.disk.totalBytes)}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-blue-500 to-purple-500"
                style={{ width: `${Math.min(100, Math.round(activeMount.disk.usedPct || 0))}%` }}
              />
            </div>
            <div
              className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-[10px] font-semibold border ${
                isHttps
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                  : 'bg-blue-500/10 text-blue-400 border-blue-500/25'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${isHttps ? 'bg-emerald-400' : 'bg-blue-400'}`} />
              {isHttps ? 'HTTPS Tunnel Active' : 'Local Sandboxed Mode'}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <aside className="hidden md:block w-60 lg:w-64 shrink-0 h-full">{content}</aside>

      {/* Mobile slide-over drawer */}
      {mobileDrawerOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="w-[300px] max-w-[85vw] h-full shadow-2xl">{content}</div>
          <div className="flex-1 bg-black/60 backdrop-blur-[2px]" onClick={() => setMobileDrawerOpen(false)} />
        </div>
      )}
    </>
  );
}
