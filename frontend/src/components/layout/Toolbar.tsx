import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  DownloadCloud,
  Eye,
  EyeOff,
  FilePlus,
  Folder,
  FolderPlus,
  FolderUp,
  Grid2X2,
  Link2,
  List,
  LogOut,
  Menu,
  Moon,
  PanelRight,
  Pencil,
  Plus,
  Search,
  Shield,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import type { Mount, PermissionSet, User } from '../../api/types';
import { useExplorerStore } from '../../stores/explorerStore';

interface ToolbarProps {
  user: User;
  currentMountObj?: Mount;
  permissions: PermissionSet;
  activeDownloadCount?: number;
  shareCount?: number;
  trashCount?: number;
  onOpenSearch: () => void;
  onNewFolder: () => void;
  onNewFile: () => void;
  onOpenDownloadModal: () => void;
  onUploadFiles: (files: FileList) => void;
  onLogout: () => void;
}

export function Toolbar({
  user,
  currentMountObj,
  permissions,
  activeDownloadCount = 0,
  shareCount = 0,
  trashCount = 0,
  onOpenSearch,
  onNewFolder,
  onNewFile,
  onOpenDownloadModal,
  onUploadFiles,
  onLogout,
}: ToolbarProps) {
  const routerNav = useNavigate();
  const {
    theme,
    toggleTheme,
    viewMode,
    setViewMode,
    showHidden,
    toggleHidden,
    inspectorOpen,
    setInspectorOpen,
    setMobileDrawerOpen,
    activeSection,
    setActiveSection,
    currentMount,
    currentPath,
    history,
    historyIndex,
    navigate,
    goBack,
    goForward,
    goUp,
  } = useExplorerStore();

  const [editingPath, setEditingPath] = useState(false);
  const [pathInput, setPathInput] = useState(currentPath);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [mobileCreateOpen, setMobileCreateOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const segments = currentPath.split('/').filter(Boolean);
  const initials = (user.displayName || user.username).slice(0, 2).toUpperCase();
  const currentTitle =
    activeSection === 'downloads'
      ? 'Downloads'
      : activeSection === 'trash'
        ? 'Recycle Bin'
        : activeSection === 'shares'
          ? 'Shared Links'
          : segments[segments.length - 1] || currentMountObj?.name || 'Filger';

  const commitPath = (e: React.FormEvent) => {
    e.preventDefault();
    setEditingPath(false);
    if (currentMount) {
      navigate(currentMount, pathInput.trim() || '/');
    }
  };

  return (
    <>
      {/* Hidden native file & folder upload inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            onUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            onUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Compact 44px Unified Topbar */}
      <header className="h-11 shrink-0 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] flex items-center justify-between z-30 select-none">
        {/* Left: Brand Column (aligned to 220px sidebar on desktop) + Nav Controls */}
        <div className="flex items-center min-w-0 h-full">
          {/* Desktop Brand Slot — exact 220px width with vertical divider */}
          <div
            onClick={() => {
              if (currentMount) navigate(currentMount, '/');
            }}
            className="hidden md:flex items-center gap-2 w-[220px] shrink-0 h-full px-3.5 border-r border-[var(--border-subtle)] cursor-pointer hover:bg-[var(--bg-hover)]/40 transition-colors"
          >
            <div className="w-6 h-6 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--accent-border)] flex items-center justify-center shrink-0">
              <span className="font-mono-code text-[11px] font-bold text-[var(--accent)] leading-none">F/</span>
            </div>
            <span className="font-semibold text-[13px] tracking-tight text-[var(--text-primary)]">Filger</span>
            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-mono-code text-[9px] text-[var(--text-muted)] leading-none">
              v2
            </span>
          </div>

          {/* Mobile Menu + Title */}
          <div className="flex md:hidden items-center gap-2 pl-2.5 min-w-0">
            <button
              onClick={() => setMobileDrawerOpen(true)}
              className="w-7 h-7 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center shrink-0"
              aria-label="Open menu"
            >
              <Menu className="w-3.5 h-3.5" />
            </button>
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate leading-tight">
                {currentTitle}
              </div>
              {activeSection === 'files' && currentMountObj && (
                <div className="text-[10px] font-mono-code text-[var(--text-muted)] truncate leading-tight">
                  {currentMountObj.name}
                  {segments.length > 1 ? ` / ${segments.slice(0, -1).join(' / ')}` : ''}
                </div>
              )}
            </div>
          </div>

          {/* Desktop Back / Forward / Up */}
          <div className="hidden md:flex items-center gap-1 pl-3 pr-2 shrink-0">
            <button
              onClick={goBack}
              disabled={historyIndex <= 0}
              title="Back"
              className="w-6.5 h-6.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center disabled:opacity-30 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={goForward}
              disabled={historyIndex >= history.length - 1}
              title="Forward"
              className="w-6.5 h-6.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center disabled:opacity-30 transition-colors"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={goUp}
              disabled={activeSection !== 'files' || currentPath === '/'}
              title="Up one folder (Backspace)"
              className="w-6.5 h-6.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center disabled:opacity-30 transition-colors"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Center-Left: Interactive Desktop Breadcrumb Bar */}
        <div className="hidden md:flex flex-1 min-w-0 max-w-xl pr-2">
          {editingPath ? (
            <form onSubmit={commitPath} className="w-full">
              <input
                autoFocus
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                onBlur={() => setEditingPath(false)}
                className="w-full h-7 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--accent)] text-[11.5px] font-mono-code text-[var(--text-primary)] focus:outline-none"
              />
            </form>
          ) : (
            <div
              onClick={() => {
                if (activeSection === 'files') {
                  setPathInput(currentPath);
                  setEditingPath(true);
                }
              }}
              className="w-full h-7 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] flex items-center gap-1 text-[11.5px] overflow-x-auto cursor-text transition-colors"
            >
              {activeSection === 'downloads' ? (
                <span className="font-medium text-[var(--text-primary)]">
                  <span className="text-[var(--text-muted)] font-normal">Workspace / </span>Remote Downloads
                </span>
              ) : activeSection === 'trash' ? (
                <span className="font-medium text-[var(--text-primary)]">
                  <span className="text-[var(--text-muted)] font-normal">Workspace / </span>Recycle Bin
                </span>
              ) : activeSection === 'shares' ? (
                <span className="font-medium text-[var(--text-primary)]">
                  <span className="text-[var(--text-muted)] font-normal">Workspace / </span>Shared Links
                </span>
              ) : (
                <>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (currentMount) navigate(currentMount, '/');
                    }}
                    className={`shrink-0 hover:text-[var(--accent)] transition-colors ${
                      segments.length === 0
                        ? 'font-semibold text-[var(--text-primary)]'
                        : 'font-medium text-[var(--text-secondary)]'
                    }`}
                  >
                    {currentMountObj?.name || 'Mount'}
                  </button>
                  {segments.map((seg, idx) => {
                    const target = '/' + segments.slice(0, idx + 1).join('/');
                    const isLast = idx === segments.length - 1;
                    return (
                      <div key={target} className="flex items-center gap-1 shrink-0">
                        <span className="text-[var(--text-muted)] font-mono-code text-[11px]">/</span>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (currentMount) navigate(currentMount, target);
                          }}
                          className={`hover:text-[var(--accent)] transition-colors ${
                            isLast
                              ? 'font-semibold text-[var(--text-primary)]'
                              : 'font-medium text-[var(--text-secondary)]'
                          }`}
                        >
                          {seg}
                        </button>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}
        </div>

        {/* Right Controls Cluster */}
        <div className="flex items-center gap-1.5 pr-2.5 md:pr-3 shrink-0">
          {/* Mobile & Medium-screen compact Search Icon trigger */}
          <button
            onClick={onOpenSearch}
            title="Search files (Ctrl+K)"
            aria-label="Search files"
            className="flex lg:hidden w-7 h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-shell)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] items-center justify-center transition-colors"
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          {/* Desktop Search Trigger */}
          <button
            onClick={onOpenSearch}
            className="hidden lg:flex items-center justify-between gap-3 w-48 xl:w-52 h-7 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[11.5px] text-[var(--text-muted)] transition-colors"
          >
            <span className="flex items-center gap-1.5 truncate">
              <Search className="w-3 h-3 shrink-0" />
              <span className="truncate">Search files...</span>
            </span>
            <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[9.5px] font-mono-code text-[var(--text-secondary)] leading-none shrink-0">
              ⌘K
            </kbd>
          </button>

          {/* Segmented List / Grid Switcher */}
          <div
            className={`${
              activeSection === 'files' ? 'flex' : 'hidden md:flex'
            } items-center p-0.5 h-7 rounded-md bg-[var(--bg-shell)] border border-[var(--border-subtle)]`}
          >
            <button
              onClick={() => setViewMode('list')}
              title="Details List View"
              className={`h-full px-2 rounded-[4px] text-[11px] font-medium flex items-center gap-1 transition-colors ${
                viewMode === 'list'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)] border border-[var(--border-strong)]/60'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent'
              }`}
            >
              <List className="w-3 h-3" />
              <span className="hidden sm:inline">List</span>
            </button>
            <button
              onClick={() => setViewMode('grid')}
              title="Media Grid View"
              className={`h-full px-2 rounded-[4px] text-[11px] font-medium flex items-center gap-1 transition-colors ${
                viewMode === 'grid'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)] border border-[var(--border-strong)]/60'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent'
              }`}
            >
              <Grid2X2 className="w-3 h-3" />
              <span className="hidden sm:inline">Grid</span>
            </button>
          </div>

          {/* Write Actions: New, Download URL, Upload */}
          {activeSection === 'files' && permissions.write && (
            <>
              <div className="relative hidden md:block">
                <button
                  onClick={() => setNewMenuOpen((v) => !v)}
                  className="h-7 px-2.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center gap-1 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  New
                </button>
                {newMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setNewMenuOpen(false)} />
                    <div className="absolute right-0 mt-1.5 w-44 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl p-1 z-50">
                      <button
                        onClick={() => {
                          setNewMenuOpen(false);
                          onNewFolder();
                        }}
                        className="w-full h-7 flex items-center gap-2 px-2 rounded-[5px] text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <FolderPlus className="w-3.5 h-3.5 text-amber-400" />
                        New Folder
                      </button>
                      <button
                        onClick={() => {
                          setNewMenuOpen(false);
                          onNewFile();
                        }}
                        className="w-full h-7 flex items-center gap-2 px-2 rounded-[5px] text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <FilePlus className="w-3.5 h-3.5 text-sky-400" />
                        New Text File
                      </button>
                      <div className="my-1 border-t border-[var(--border-subtle)]" />
                      <button
                        onClick={() => {
                          setNewMenuOpen(false);
                          folderInputRef.current?.click();
                        }}
                        className="w-full h-7 flex items-center gap-2 px-2 rounded-[5px] text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Upload className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                        Upload Folder...
                      </button>
                      <button
                        onClick={() => {
                          setNewMenuOpen(false);
                          onOpenDownloadModal();
                        }}
                        className="w-full h-7 flex items-center gap-2 px-2 rounded-[5px] text-[11.5px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                      >
                        <DownloadCloud className="w-3.5 h-3.5" />
                        Download URL...
                      </button>
                    </div>
                  </>
                )}
              </div>

              {/* Desktop Download URL (Neon Mint Signal) */}
              <button
                onClick={onOpenDownloadModal}
                title="Download remote URL directly into this folder"
                className="hidden md:flex h-7 px-2.5 rounded-md bg-[var(--accent-soft)] border border-[var(--accent-border)] hover:brightness-110 text-[11.5px] font-medium text-[var(--accent)] items-center gap-1.5 transition-all"
              >
                <DownloadCloud className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">URL</span>
              </button>

              {/* Desktop Primary Upload CTA (Vercel Inverted Stark Contrast) */}
              <button
                onClick={() => fileInputRef.current?.click()}
                className="hidden md:flex h-7 px-2.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[11.5px] font-semibold items-center gap-1.5 transition-colors"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload
              </button>
            </>
          )}

          {/* Subtle Divider */}
          <div className="hidden xl:block w-px h-4 bg-[var(--border-subtle)] mx-0.5" />

          {/* Hidden Files Toggle */}
          <button
            onClick={toggleHidden}
            title={showHidden ? 'Hide dotfiles' : 'Show dotfiles'}
            className={`hidden xl:flex w-7 h-7 rounded-md border items-center justify-center transition-colors ${
              showHidden
                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            {showHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          </button>

          {/* Theme Toggle */}
          <button
            onClick={toggleTheme}
            title="Switch Dark / Light theme"
            className="w-7 h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] flex items-center justify-center transition-colors"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5 text-zinc-700" />}
          </button>

          {/* Inspector Toggle */}
          <button
            onClick={() => setInspectorOpen(!inspectorOpen)}
            title="Toggle Properties Inspector"
            className={`hidden lg:flex w-7 h-7 rounded-md border items-center justify-center transition-colors ${
              inspectorOpen
                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>

          {/* User Avatar Dropdown */}
          <div className="relative pl-0.5">
            <button
              onClick={() => setUserMenuOpen((v) => !v)}
              className="w-7 h-7 rounded-full bg-[var(--bg-active)] border border-[var(--border-strong)] hover:border-[var(--accent-border)] text-[var(--text-primary)] font-mono-code text-[10px] font-bold flex items-center justify-center transition-colors"
              title={`${user.displayName} (${user.role})`}
            >
              {initials}
            </button>
            {userMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setUserMenuOpen(false)} />
                <div className="absolute right-0 mt-1.5 w-48 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl p-1 z-50">
                  <div className="px-2 py-1.5 border-b border-[var(--border-subtle)]">
                    <div className="text-[12px] font-semibold text-[var(--text-primary)] truncate">{user.displayName}</div>
                    <div className="text-[10.5px] text-[var(--text-muted)] font-mono-code">
                      @{user.username} · {user.role}
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      toggleHidden();
                      setUserMenuOpen(false);
                    }}
                    className="xl:hidden w-full h-7 flex items-center justify-between gap-2 px-2 mt-1 rounded-[5px] text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <span className="flex items-center gap-2">
                      {showHidden ? (
                        <Eye className="w-3.5 h-3.5 text-[var(--accent)]" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                      )}
                      Dotfiles
                    </span>
                    <span className="font-mono-code text-[9.5px] text-[var(--text-muted)]">
                      {showHidden ? 'ON' : 'OFF'}
                    </span>
                  </button>
                  {user.role === 'admin' && (
                    <button
                      onClick={() => {
                        setUserMenuOpen(false);
                        routerNav('/admin');
                      }}
                      className="w-full h-7 flex items-center gap-2 px-2 mt-1 rounded-[5px] text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Shield className="w-3.5 h-3.5 text-[var(--accent)]" />
                      Admin Console
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setUserMenuOpen(false);
                      onLogout();
                    }}
                    className="w-full h-7 flex items-center gap-2 px-2 rounded-[5px] text-[11.5px] text-rose-400 hover:bg-rose-500/10"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Compact 36px Back/Forward/Up + Interactive Breadcrumb Strip */}
      {activeSection === 'files' && (
        <div className="flex md:hidden items-center gap-1.5 px-2.5 h-9 shrink-0 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] select-none z-20">
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={goBack}
              disabled={historyIndex <= 0}
              title="Back"
              aria-label="Back"
              className="w-6.5 h-6.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] active:bg-[var(--bg-hover)] flex items-center justify-center disabled:opacity-30 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={goForward}
              disabled={historyIndex >= history.length - 1}
              title="Forward"
              aria-label="Forward"
              className="w-6.5 h-6.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] active:bg-[var(--bg-hover)] flex items-center justify-center disabled:opacity-30 transition-colors"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={goUp}
              disabled={currentPath === '/'}
              title="Up one folder"
              aria-label="Up one folder"
              className="w-6.5 h-6.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] active:bg-[var(--bg-hover)] flex items-center justify-center disabled:opacity-30 transition-colors"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
          </div>

          {editingPath ? (
            <form onSubmit={commitPath} className="flex-1 min-w-0">
              <input
                autoFocus
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                onBlur={() => setEditingPath(false)}
                className="w-full h-6.5 px-2 rounded-[5px] bg-[var(--bg-shell)] border border-[var(--accent)] text-[11px] font-mono-code text-[var(--text-primary)] focus:outline-none"
              />
            </form>
          ) : (
            <div className="flex-1 min-w-0 h-6.5 px-2 rounded-[5px] bg-[var(--bg-shell)] border border-[var(--border-subtle)] flex items-center gap-1 text-[11px] overflow-x-auto no-scrollbar">
              <button
                onClick={() => {
                  if (currentMount) navigate(currentMount, '/');
                }}
                className={`shrink-0 transition-colors ${
                  segments.length === 0
                    ? 'font-semibold text-[var(--text-primary)]'
                    : 'font-medium text-[var(--text-secondary)]'
                }`}
              >
                {currentMountObj?.name || 'Mount'}
              </button>
              {segments.map((seg, idx) => {
                const target = '/' + segments.slice(0, idx + 1).join('/');
                const isLast = idx === segments.length - 1;
                return (
                  <div key={target} className="flex items-center gap-1 shrink-0">
                    <span className="text-[var(--text-muted)] font-mono-code text-[10px]">/</span>
                    <button
                      onClick={() => {
                        if (currentMount) navigate(currentMount, target);
                      }}
                      className={`transition-colors ${
                        isLast
                          ? 'font-semibold text-[var(--accent)]'
                          : 'font-medium text-[var(--text-secondary)]'
                      }`}
                    >
                      {seg}
                    </button>
                  </div>
                );
              })}
              <button
                onClick={() => {
                  setPathInput(currentPath);
                  setEditingPath(true);
                }}
                aria-label="Edit path"
                title="Type path"
                className="ml-auto pl-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
              >
                <Pencil className="w-2.5 h-2.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Mobile Create / Upload Action Sheet (triggered by Bottom Dock + button) */}
      {mobileCreateOpen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end md:hidden">
          <div className="flex-1 bg-black/70 backdrop-blur-[2px]" onClick={() => setMobileCreateOpen(false)} />
          <div className="rounded-t-xl border-t border-[var(--border-strong)] bg-[var(--bg-sidebar)] px-4 pt-2 pb-6 shadow-2xl space-y-2.5">
            <div className="flex justify-center">
              <div className="w-9 h-[3px] rounded-full bg-[var(--border-strong)]" />
            </div>
            <div className="pb-1.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">Add to Folder</div>
                <div className="text-[10px] font-mono-code text-[var(--text-muted)] truncate">
                  {currentMountObj?.name || 'Mount'}:{currentPath}
                </div>
              </div>
              {!permissions.write && (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/12 border border-amber-500/30 text-amber-400 font-mono-code text-[9px] font-semibold shrink-0">
                  READ ONLY
                </span>
              )}
            </div>

            {permissions.write && (
              <button
                onClick={() => {
                  setMobileCreateOpen(false);
                  if (activeSection !== 'files') setActiveSection('files');
                  fileInputRef.current?.click();
                }}
                className="w-full h-9 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[12px] font-semibold flex items-center justify-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload Files from Device
              </button>
            )}

            <div className="grid grid-cols-2 gap-2">
              {permissions.write && (
                <>
                  <button
                    onClick={() => {
                      setMobileCreateOpen(false);
                      if (activeSection !== 'files') setActiveSection('files');
                      onNewFolder();
                    }}
                    className="h-9 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-amber-400" />
                    New Folder
                  </button>
                  <button
                    onClick={() => {
                      setMobileCreateOpen(false);
                      if (activeSection !== 'files') setActiveSection('files');
                      onNewFile();
                    }}
                    className="h-9 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
                  >
                    <FilePlus className="w-3.5 h-3.5 text-sky-400" />
                    New Text File
                  </button>
                  <button
                    onClick={() => {
                      setMobileCreateOpen(false);
                      if (activeSection !== 'files') setActiveSection('files');
                      folderInputRef.current?.click();
                    }}
                    className="h-9 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11.5px] font-medium flex items-center justify-center gap-1.5"
                  >
                    <FolderUp className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                    Upload Folder
                  </button>
                </>
              )}
              <button
                onClick={() => {
                  setMobileCreateOpen(false);
                  onOpenDownloadModal();
                }}
                className={`${
                  permissions.write ? '' : 'col-span-2'
                } h-9 rounded-md bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] text-[11.5px] font-semibold flex items-center justify-center gap-1.5`}
              >
                <DownloadCloud className="w-3.5 h-3.5" />
                Download URL
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Compact 52px Bottom Dock (All 4 Workspace Sections + Create/Upload Sheet) */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 h-[52px] bg-[var(--bg-sidebar)]/95 backdrop-blur-md border-t border-[var(--border-subtle)] px-1.5 flex items-center justify-around z-30 pb-[env(safe-area-inset-bottom)]">
        <button
          onClick={() => setActiveSection('files')}
          className={`flex flex-col items-center gap-0.5 text-[10px] font-medium px-2 py-1 ${
            activeSection === 'files' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
          }`}
        >
          <Folder className="w-3.5 h-3.5" />
          Files
        </button>
        <button
          onClick={() => setActiveSection('downloads')}
          className={`relative flex flex-col items-center gap-0.5 text-[10px] font-medium px-2 py-1 ${
            activeSection === 'downloads' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
          }`}
        >
          <span className="relative">
            <DownloadCloud className="w-3.5 h-3.5" />
            {activeDownloadCount > 0 && (
              <span className="absolute -top-1 -right-2 min-w-[14px] h-[14px] px-1 rounded-full bg-[var(--accent)] text-[#09090B] font-mono-code text-[8.5px] font-bold flex items-center justify-center leading-none">
                {activeDownloadCount}
              </span>
            )}
          </span>
          Downloads
        </button>
        <button
          onClick={() => setMobileCreateOpen(true)}
          aria-label="Create or upload"
          title="New folder, upload, or download URL"
          className="w-10 h-7 rounded-md bg-[var(--cta-bg)] text-[var(--cta-fg)] flex items-center justify-center transition-colors"
        >
          <Plus className="w-4 h-4 stroke-[2.5]" />
        </button>
        <button
          onClick={() => setActiveSection('shares')}
          className={`relative flex flex-col items-center gap-0.5 text-[10px] font-medium px-2 py-1 ${
            activeSection === 'shares' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
          }`}
        >
          <span className="relative">
            <Link2 className="w-3.5 h-3.5" />
            {shareCount > 0 && (
              <span className="absolute -top-0.5 -right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
            )}
          </span>
          Shares
        </button>
        <button
          onClick={() => setActiveSection('trash')}
          className={`relative flex flex-col items-center gap-0.5 text-[10px] font-medium px-2 py-1 ${
            activeSection === 'trash' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
          }`}
        >
          <span className="relative">
            <Trash2 className="w-3.5 h-3.5" />
            {trashCount > 0 && (
              <span className="absolute -top-0.5 -right-1.5 w-1.5 h-1.5 rounded-full bg-amber-400" />
            )}
          </span>
          Trash
        </button>
      </nav>
    </>
  );
}
