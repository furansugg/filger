import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronDown,
  ChevronRight,
  DownloadCloud,
  Eye,
  EyeOff,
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
    <div className="relative">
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
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
        className={`relative group flex items-center gap-1.5 pr-2 h-7 rounded-[5px] cursor-pointer text-[11.5px] transition-colors ${
          dragOver
            ? 'bg-[var(--accent-soft)] border border-[var(--accent)] text-[var(--accent)]'
            : isActive
              ? 'bg-[var(--bg-selected)] text-[var(--accent)] font-semibold border border-[var(--accent-border)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] border border-transparent'
        }`}
      >
        {isActive && (
          <span className="absolute left-0 top-1 bottom-1 w-[2px] rounded-r bg-[var(--accent)]" />
        )}
        <button
          onClick={toggleExpand}
          className={`w-3.5 h-3.5 flex items-center justify-center rounded hover:bg-black/10 dark:hover:bg-white/10 ${
            node.hasChildren ? 'opacity-70' : 'opacity-0 pointer-events-none'
          }`}
        >
          {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        </button>
        <Folder
          className={`w-3.5 h-3.5 shrink-0 ${
            isActive ? 'text-[var(--accent)]' : 'text-amber-400/80'
          }`}
        />
        <span className="truncate">{node.name}</span>
      </div>

      {expanded && (
        <div className="relative">
          {/* Notion-style 1px vertical indent guide */}
          <span
            style={{ left: `${depth * 12 + 14}px` }}
            className="pointer-events-none absolute top-0 bottom-1 w-px bg-[var(--border-subtle)]"
          />
          {loading && (
            <div
              style={{ paddingLeft: `${(depth + 1) * 12 + 22}px` }}
              className="text-[10.5px] font-mono-code text-[var(--text-muted)] py-1"
            >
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
    toggleHidden,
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
      {/* Top Scroll Section */}
      <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
        {/* Mobile Drawer Header */}
        <div className="flex md:hidden items-center justify-between pb-2.5 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--accent-border)] flex items-center justify-center">
              <span className="font-mono-code text-[11px] font-bold text-[var(--accent)]">F/</span>
            </div>
            <div>
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)] leading-tight">Filger</div>
              <div className="text-[9.5px] font-mono-code text-[var(--accent)] leading-tight">
                ● {typeof window !== 'undefined' ? window.location.host : 'localhost'}
              </div>
            </div>
          </div>
          <button
            onClick={() => setMobileDrawerOpen(false)}
            className="w-6.5 h-6.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Sandboxed Mounts */}
        <div>
          <div className="px-1.5 mb-1 font-mono-code text-[9.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
            Sandboxed Mounts
          </div>
          {mounts.length === 0 ? (
            <div className="px-2.5 py-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-subtle)] text-[11.5px] text-[var(--text-muted)]">
              No mounts configured yet.
              {user.role === 'admin' && (
                <button
                  onClick={() => {
                    setMobileDrawerOpen(false);
                    routerNav('/admin');
                  }}
                  className="block mt-1 text-[var(--accent)] hover:underline font-medium"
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
                      className={`relative flex items-center justify-between gap-1.5 px-1.5 h-7 rounded-[5px] cursor-pointer text-[12px] transition-colors ${
                        isRootActive
                          ? 'bg-[var(--bg-selected)] text-[var(--accent)] font-semibold border border-[var(--accent-border)]'
                          : currentMount === m.id && activeSection === 'files'
                            ? 'bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium border border-transparent'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] border border-transparent'
                      }`}
                    >
                      {isRootActive && (
                        <span className="absolute left-0 top-1 bottom-1 w-[2px] rounded-r bg-[var(--accent)]" />
                      )}
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          onClick={(e) => toggleMount(m, e)}
                          className="w-3.5 h-3.5 flex items-center justify-center rounded hover:bg-black/10 dark:hover:bg-white/10 shrink-0"
                        >
                          {isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                        </button>
                        <HardDrive
                          className={`w-3.5 h-3.5 shrink-0 ${
                            isRootActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                          }`}
                        />
                        <span className="truncate">{m.name}</span>
                      </div>
                      {m.readOnly && (
                        <span className="px-1 py-0.5 text-[8.5px] font-mono-code font-bold rounded bg-amber-500/12 text-amber-400 border border-amber-500/30 leading-none">
                          RO
                        </span>
                      )}
                    </div>
                    {isOpen && (
                      <div className="relative mt-0.5">
                        <span className="pointer-events-none absolute left-[13px] top-0 bottom-1 w-px bg-[var(--border-subtle)]" />
                        {(expandedMounts[m.id] || []).map((node) => (
                          <FolderTreeBranch key={node.path} mountId={m.id} node={node} depth={1} onMoveDrop={onMoveDrop} />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="border-t border-[var(--border-subtle)]" />

        {/* Workspace Section */}
        <div>
          <div className="px-1.5 mb-1 font-mono-code text-[9.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
            Workspace
          </div>
          <div className="space-y-0.5">
            <button
              onClick={() => setActiveSection('downloads')}
              className={`relative w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[12px] transition-colors ${
                activeSection === 'downloads'
                  ? 'bg-[var(--bg-selected)] text-[var(--accent)] font-semibold border border-[var(--accent-border)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] border border-transparent'
              }`}
            >
              {activeSection === 'downloads' && (
                <span className="absolute left-0 top-1 bottom-1 w-[2px] rounded-r bg-[var(--accent)]" />
              )}
              <span className="flex items-center gap-2">
                <DownloadCloud className="w-3.5 h-3.5" />
                Downloads
              </span>
              {activeDownloadCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-mono-code font-bold bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] leading-none animate-pulse">
                  {activeDownloadCount}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveSection('shares')}
              className={`relative w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[12px] transition-colors ${
                activeSection === 'shares'
                  ? 'bg-[var(--bg-selected)] text-[var(--accent)] font-semibold border border-[var(--accent-border)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] border border-transparent'
              }`}
            >
              {activeSection === 'shares' && (
                <span className="absolute left-0 top-1 bottom-1 w-[2px] rounded-r bg-[var(--accent)]" />
              )}
              <span className="flex items-center gap-2">
                <Link2 className="w-3.5 h-3.5" />
                Shared Links
              </span>
              {shareCount > 0 && (
                <span className="font-mono-code text-[10px] text-[var(--text-muted)]">{shareCount}</span>
              )}
            </button>

            <button
              onClick={() => setActiveSection('trash')}
              className={`relative w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[12px] transition-colors ${
                activeSection === 'trash'
                  ? 'bg-[var(--bg-selected)] text-[var(--accent)] font-semibold border border-[var(--accent-border)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] border border-transparent'
              }`}
            >
              {activeSection === 'trash' && (
                <span className="absolute left-0 top-1 bottom-1 w-[2px] rounded-r bg-[var(--accent)]" />
              )}
              <span className="flex items-center gap-2">
                <Trash2 className="w-3.5 h-3.5" />
                Recycle Bin
              </span>
              {trashCount > 0 && (
                <span className="font-mono-code text-[10px] text-[var(--text-muted)]">{trashCount}</span>
              )}
            </button>

            <button
              onClick={() => {
                toggleHidden();
                setMobileDrawerOpen(false);
              }}
              className="md:hidden w-full h-7 flex items-center justify-between px-2 rounded-[5px] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <span className="flex items-center gap-2">
                {showHidden ? (
                  <Eye className="w-3.5 h-3.5 text-[var(--accent)]" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5" />
                )}
                Hidden Files
              </span>
              <span className="font-mono-code text-[9.5px] text-[var(--text-muted)]">
                {showHidden ? 'ON' : 'OFF'}
              </span>
            </button>

            {user.role === 'admin' && (
              <button
                onClick={() => {
                  setMobileDrawerOpen(false);
                  routerNav('/admin');
                }}
                className="w-full h-7 flex items-center gap-2 px-2 rounded-[5px] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <Shield className="w-3.5 h-3.5 text-[var(--accent)]" />
                Admin Console
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Slim Compact Footer: Active Upload + Inline Disk Usage + HTTPS Indicator */}
      <div className="px-3 py-2.5 space-y-2 border-t border-[var(--border-subtle)]">
        {activeUpload && (
          <div className="rounded-md bg-[var(--bg-elevated)] border border-[var(--accent-border)] px-2.5 py-1.5 space-y-1">
            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span className="font-medium truncate text-[var(--text-primary)]">↑ {activeUpload.fileName}</span>
              <span className="font-mono-code font-bold text-[var(--accent)] shrink-0">
                {activeUpload.totalBytes > 0
                  ? Math.round((activeUpload.uploadedBytes / activeUpload.totalBytes) * 100)
                  : 0}
                %
              </span>
            </div>
            <div className="h-[3px] rounded-full bg-[var(--border-subtle)] overflow-hidden">
              <div
                className="h-full bg-[var(--accent)] rounded-full transition-all"
                style={{
                  width: `${
                    activeUpload.totalBytes > 0
                      ? Math.min(100, (activeUpload.uploadedBytes / activeUpload.totalBytes) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
            <div className="text-[9.5px] font-mono-code text-[var(--text-muted)] truncate">
              Chunk {activeUpload.chunkIndex}/{activeUpload.totalChunks} · {formatBytes(activeUpload.speedBps)}/s
            </div>
          </div>
        )}

        {activeMount && activeMount.disk?.totalBytes > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-1 text-[10.5px]">
              <span className="font-medium text-[var(--text-secondary)] truncate">{activeMount.name}</span>
              <span className="font-mono-code text-[9.5px] text-[var(--text-muted)] shrink-0">
                {formatBytes(activeMount.disk.usedBytes)} / {formatBytes(activeMount.disk.totalBytes)}
              </span>
            </div>
            <div className="h-[3px] rounded-full bg-[var(--border-subtle)] overflow-hidden">
              <div
                className="h-full rounded-full bg-[var(--accent-bright)] transition-all"
                style={{ width: `${Math.min(100, Math.round(activeMount.disk.usedPct || 0))}%` }}
              />
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5 text-[10px] font-mono-code text-[var(--text-muted)] pt-0.5">
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              isHttps ? 'bg-[var(--accent)]' : 'bg-emerald-500/80'
            }`}
          />
          <span className={isHttps ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]'}>
            {isHttps ? 'HTTPS Tunnel Active' : 'Local Sandboxed'}
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent compact 220px sidebar */}
      <aside className="hidden md:block w-[220px] shrink-0 h-full">{content}</aside>

      {/* Mobile slide-over drawer */}
      {mobileDrawerOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="w-[268px] max-w-[82vw] h-full shadow-2xl">{content}</div>
          <div className="flex-1 bg-black/70 backdrop-blur-[2px]" onClick={() => setMobileDrawerOpen(false)} />
        </div>
      )}
    </>
  );
}
