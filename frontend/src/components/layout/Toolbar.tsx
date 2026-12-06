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
  Grid2X2,
  Info,
  Link2,
  List,
  LogOut,
  Menu,
  Moon,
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

      {/* Top Header Bar (Desktop + Mobile responsive) */}
      <header className="h-14 shrink-0 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] px-3 md:px-4 flex items-center justify-between gap-2.5 z-30">
        {/* Left: Mobile Menu + Desktop Brand & Nav Arrows */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            onClick={() => setMobileDrawerOpen(true)}
            className="md:hidden p-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)]"
            aria-label="Open menu"
          >
            <Menu className="w-4 h-4" />
          </button>

          {/* Desktop brand */}
          <div
            onClick={() => {
              if (currentMount) navigate(currentMount, '/');
            }}
            className="hidden md:flex items-center gap-2.5 pr-2 cursor-pointer shrink-0"
          >
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-500 to-indigo-500 flex items-center justify-center shadow-sm">
              <Folder className="w-3.5 h-3.5 text-white fill-white" />
            </div>
            <span className="font-bold text-sm tracking-tight text-[var(--text-primary)]">Filger</span>
          </div>

          {/* Mobile Title */}
          <div className="md:hidden min-w-0">
            <div className="text-sm font-bold text-[var(--text-primary)] truncate">{currentTitle}</div>
            {activeSection === 'files' && currentMountObj && (
              <div className="text-[10px] text-[var(--text-muted)] truncate">
                {currentMountObj.name}
                {segments.length > 1 ? ` / ${segments.slice(0, -1).join(' / ')}` : ''}
              </div>
            )}
          </div>

          {/* Desktop Back / Forward / Up */}
          <div className="hidden md:flex items-center gap-1">
            <button
              onClick={goBack}
              disabled={historyIndex <= 0}
              title="Back"
              className="p-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={goForward}
              disabled={historyIndex >= history.length - 1}
              title="Forward"
              className="p-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={goUp}
              disabled={activeSection !== 'files' || currentPath === '/'}
              title="Up one folder (Backspace)"
              className="p-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Center-Left: Interactive Desktop Breadcrumb Bar */}
        <div className="hidden md:flex flex-1 min-w-0 max-w-xl">
          {editingPath ? (
            <form onSubmit={commitPath} className="w-full">
              <input
                autoFocus
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                onBlur={() => setEditingPath(false)}
                className="w-full h-8.5 px-3 rounded-lg bg-[var(--bg-shell)] border border-blue-500 text-xs font-mono-code text-[var(--text-primary)] focus:outline-none"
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
              className="w-full h-8.5 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] flex items-center gap-1.5 text-xs overflow-x-auto cursor-text"
            >
              {activeSection === 'downloads' ? (
                <span className="font-semibold text-[var(--text-primary)]">Remote Downloads</span>
              ) : activeSection === 'trash' ? (
                <span className="font-semibold text-[var(--text-primary)]">Recycle Bin</span>
              ) : activeSection === 'shares' ? (
                <span className="font-semibold text-[var(--text-primary)]">Shared Links</span>
              ) : (
                <>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (currentMount) navigate(currentMount, '/');
                    }}
                    className={`shrink-0 hover:text-blue-400 transition-colors ${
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
                      <div key={target} className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[var(--text-muted)]">/</span>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (currentMount) navigate(currentMount, target);
                          }}
                          className={`hover:text-blue-400 transition-colors ${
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

        {/* Center-Right: Search trigger (Desktop) */}
        <button
          onClick={onOpenSearch}
          className="hidden lg:flex items-center justify-between gap-4 w-56 h-8.5 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-xs text-[var(--text-muted)] transition-colors"
        >
          <span className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5" />
            Search files...
          </span>
          <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[10px] font-mono-code">
            Ctrl K
          </kbd>
        </button>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* View mode switcher */}
          <div className="flex items-center p-0.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)]">
            <button
              onClick={() => setViewMode('list')}
              title="Details List View"
              className={`px-2 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors ${
                viewMode === 'list'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">List</span>
            </button>
            <button
              onClick={() => setViewMode('grid')}
              title="Media Grid View"
              className={`px-2 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors ${
                viewMode === 'grid'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Grid2X2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Grid</span>
            </button>
          </div>

          {/* Desktop New + Upload buttons */}
          {activeSection === 'files' && permissions.write && (
            <>
              <div className="relative hidden md:block">
                <button
                  onClick={() => setNewMenuOpen((v) => !v)}
                  className="h-8 px-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  New
                </button>
                {newMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setNewMenuOpen(false)} />
                    <div className="absolute right-0 mt-1.5 w-44 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl p-1.5 z-50">
                      <button
                        onClick={() => {
                          setNewMenuOpen(false);
                          onNewFolder();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <FolderPlus className="w-3.5 h-3.5 text-amber-400" />
                        New Folder
                      </button>
                      <button
                        onClick={() => {
                          setNewMenuOpen(false);
                          onNewFile();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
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
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Upload className="w-3.5 h-3.5 text-blue-400" />
                        Upload Folder...
                      </button>
                      <button
                        onClick={() => {
                          setNewMenuOpen(false);
                          onOpenDownloadModal();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <DownloadCloud className="w-3.5 h-3.5 text-emerald-400" />
                        Download URL...
                      </button>
                    </div>
                  </>
                )}
              </div>

              {/* Mobile quick Download URL button */}
              <button
                onClick={onOpenDownloadModal}
                title="Download from URL into current folder"
                aria-label="Download from URL"
                className="md:hidden p-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 text-blue-400 hover:bg-blue-500/25"
              >
                <DownloadCloud className="w-3.5 h-3.5" />
              </button>

              <button
                onClick={onOpenDownloadModal}
                title="Download remote URL directly into this folder"
                className="hidden md:flex h-8 px-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-primary)] items-center gap-1.5 transition-colors"
              >
                <DownloadCloud className="w-3.5 h-3.5 text-emerald-400" />
                <span className="hidden xl:inline">Download URL</span>
              </button>

              <button
                onClick={() => fileInputRef.current?.click()}
                className="hidden md:flex h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold items-center gap-1.5 shadow-sm transition-colors"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload
              </button>
            </>
          )}

          {/* Hidden files toggle (desktop) */}
          <button
            onClick={toggleHidden}
            title={showHidden ? 'Hide hidden dotfiles' : 'Show hidden dotfiles'}
            className="hidden xl:flex p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {showHidden ? <Eye className="w-3.5 h-3.5 text-blue-400" /> : <EyeOff className="w-3.5 h-3.5" />}
          </button>

          {/* Theme toggle */}
          <button
            onClick={toggleTheme}
            title="Switch Dark / Light theme"
            className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5 text-indigo-500" />}
          </button>

          {/* Inspector toggle (desktop) */}
          <button
            onClick={() => setInspectorOpen(!inspectorOpen)}
            title="Toggle Properties Inspector"
            className={`hidden lg:flex p-1.5 rounded-lg border transition-colors ${
              inspectorOpen
                ? 'border-blue-500/50 bg-[var(--bg-selected)] text-blue-400'
                : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
            }`}
          >
            <Info className="w-3.5 h-3.5" />
          </button>

          {/* User Avatar Dropdown */}
          <div className="relative">
            <button
              onClick={() => setUserMenuOpen((v) => !v)}
              className="w-8 h-8 rounded-full bg-[var(--bg-selected)] border border-blue-500/60 text-blue-500 dark:text-blue-300 text-[11px] font-bold flex items-center justify-center"
              title={`${user.displayName} (${user.role})`}
            >
              {initials}
            </button>
            {userMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setUserMenuOpen(false)} />
                <div className="absolute right-0 mt-1.5 w-52 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl p-1.5 z-50">
                  <div className="px-2.5 py-2 border-b border-[var(--border-subtle)]">
                    <div className="text-xs font-bold text-[var(--text-primary)] truncate">{user.displayName}</div>
                    <div className="text-[11px] text-[var(--text-muted)] font-mono-code">
                      @{user.username} • {user.role}
                    </div>
                  </div>
                  {user.role === 'admin' && (
                    <button
                      onClick={() => {
                        setUserMenuOpen(false);
                        routerNav('/admin');
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 mt-1 rounded-lg text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Shield className="w-3.5 h-3.5 text-blue-400" />
                      Admin Console
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setUserMenuOpen(false);
                      onLogout();
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-rose-400 hover:bg-rose-500/10"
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

      {/* Mobile Bottom Tab Bar + Elevated Upload FAB */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 h-16 bg-[var(--bg-sidebar)]/95 backdrop-blur-md border-t border-[var(--border-subtle)] px-3 flex items-center justify-around z-30 pb-[env(safe-area-inset-bottom)]">
        <button
          onClick={() => setActiveSection('files')}
          className={`flex flex-col items-center gap-0.5 text-[10px] font-semibold ${
            activeSection === 'files' ? 'text-blue-400' : 'text-[var(--text-muted)]'
          }`}
        >
          <Folder className="w-4 h-4" />
          Files
        </button>
        <button
          onClick={onOpenSearch}
          className="flex flex-col items-center gap-0.5 text-[10px] font-semibold text-[var(--text-muted)]"
        >
          <Search className="w-4 h-4" />
          Search
        </button>
        <button
          onClick={() => {
            if (permissions.write) fileInputRef.current?.click();
          }}
          disabled={!permissions.write}
          aria-label="Upload from device"
          className="w-11 h-11 -mt-4 rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 text-white shadow-lg shadow-blue-500/30 flex items-center justify-center disabled:opacity-40"
        >
          <Plus className="w-5 h-5" />
        </button>
        <button
          onClick={() => setActiveSection('shares')}
          className={`flex flex-col items-center gap-0.5 text-[10px] font-semibold ${
            activeSection === 'shares' ? 'text-blue-400' : 'text-[var(--text-muted)]'
          }`}
        >
          <Link2 className="w-4 h-4" />
          Shares
        </button>
        <button
          onClick={() => setActiveSection('trash')}
          className={`flex flex-col items-center gap-0.5 text-[10px] font-semibold ${
            activeSection === 'trash' ? 'text-blue-400' : 'text-[var(--text-muted)]'
          }`}
        >
          <Trash2 className="w-4 h-4" />
          Trash
        </button>
      </nav>
    </>
  );
}
