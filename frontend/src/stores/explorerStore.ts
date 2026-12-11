import { create } from 'zustand';
import type { BackgroundJob, DownloadStatusInfo, DownloadTask } from '../api/types';

export interface UploadTask {
  id: string;
  fileName: string;
  relativePath: string;
  totalBytes: number;
  uploadedBytes: number;
  chunkIndex: number;
  totalChunks: number;
  speedBps: number;
  status: 'queued' | 'uploading' | 'done' | 'error' | 'canceled';
  error?: string;
  startedAt?: number;
}

export interface ClipboardState {
  mode: 'copy' | 'cut';
  mountId: string;
  paths: string[];
}

export interface LocationPoint {
  mountId: string;
  path: string;
}

interface ExplorerState {
  theme: 'dark' | 'light';
  viewMode: 'list' | 'grid';
  sortBy: 'name' | 'modified' | 'type' | 'size';
  sortDir: 'asc' | 'desc';
  showHidden: boolean;
  inspectorOpen: boolean;
  mobileDrawerOpen: boolean;
  activeSection: 'files' | 'downloads' | 'trash' | 'shares';

  currentMount: string;
  currentPath: string;
  history: LocationPoint[];
  historyIndex: number;

  selectedPaths: string[];
  lastSelectedIndex: number;
  clipboard: ClipboardState | null;

  uploads: UploadTask[];
  uploadDrawerOpen: boolean;
  jobs: BackgroundJob[];
  downloads: DownloadTask[];
  downloadStatus: DownloadStatusInfo | null;

  setTheme: (theme: 'dark' | 'light') => void;
  toggleTheme: () => void;
  setViewMode: (mode: 'list' | 'grid') => void;
  setSort: (sortBy: ExplorerState['sortBy'], sortDir?: ExplorerState['sortDir']) => void;
  toggleHidden: () => void;
  setInspectorOpen: (open: boolean) => void;
  setMobileDrawerOpen: (open: boolean) => void;
  setActiveSection: (sec: ExplorerState['activeSection']) => void;

  navigate: (mountId: string, path: string, pushHistory?: boolean) => void;
  goBack: () => void;
  goForward: () => void;
  goUp: () => void;

  setSelection: (paths: string[], lastIdx?: number) => void;
  toggleSelect: (path: string, idx: number) => void;
  clearSelection: () => void;
  setClipboard: (clip: ClipboardState | null) => void;

  addUpload: (u: UploadTask) => void;
  updateUpload: (id: string, patch: Partial<UploadTask>) => void;
  clearCompletedUploads: () => void;
  setUploadDrawerOpen: (open: boolean) => void;
  upsertJob: (job: BackgroundJob) => void;
  setJobs: (jobs: BackgroundJob[]) => void;
  setDownloads: (downloads: DownloadTask[], status?: DownloadStatusInfo | null) => void;
  upsertDownload: (task: DownloadTask) => void;
  removeDownload: (id: string) => void;
}

function loadInitialTheme(): 'dark' | 'light' {
  const saved = typeof window !== 'undefined' ? localStorage.getItem('filger_theme') : null;
  if (saved === 'light' || saved === 'dark') return saved;
  return 'dark';
}

export function applyThemeClass(theme: 'dark' | 'light') {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#09090B' : '#FAFAFA');
}

export const useExplorerStore = create<ExplorerState>((set, get) => ({
  theme: loadInitialTheme(),
  viewMode: 'list',
  sortBy: 'name',
  sortDir: 'asc',
  showHidden: false,
  inspectorOpen: true,
  mobileDrawerOpen: false,
  activeSection: 'files',

  currentMount: '',
  currentPath: '/',
  history: [],
  historyIndex: -1,

  selectedPaths: [],
  lastSelectedIndex: -1,
  clipboard: null,

  uploads: [],
  uploadDrawerOpen: false,
  jobs: [],
  downloads: [],
  downloadStatus: null,

  setTheme: (theme) => {
    localStorage.setItem('filger_theme', theme);
    applyThemeClass(theme);
    set({ theme });
  },
  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(next);
  },
  setViewMode: (viewMode) => set({ viewMode }),
  setSort: (sortBy, sortDir) => {
    const cur = get();
    const dir = sortDir ?? (cur.sortBy === sortBy && cur.sortDir === 'asc' ? 'desc' : 'asc');
    set({ sortBy, sortDir: dir });
  },
  toggleHidden: () => set((s) => ({ showHidden: !s.showHidden })),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setMobileDrawerOpen: (mobileDrawerOpen) => set({ mobileDrawerOpen }),
  setActiveSection: (activeSection) => set({ activeSection, mobileDrawerOpen: false }),

  navigate: (mountId, path, pushHistory = true) => {
    const normPath = !path || path === '' ? '/' : path.startsWith('/') ? path : `/${path}`;
    const state = get();
    if (state.currentMount === mountId && state.currentPath === normPath && state.activeSection === 'files') {
      if (state.mobileDrawerOpen) set({ mobileDrawerOpen: false });
      return;
    }
    let history = state.history;
    let historyIndex = state.historyIndex;
    if (pushHistory) {
      history = [...history.slice(0, historyIndex + 1), { mountId, path: normPath }].slice(-50);
      historyIndex = history.length - 1;
    }
    set({
      activeSection: 'files',
      currentMount: mountId,
      currentPath: normPath,
      history,
      historyIndex,
      selectedPaths: [],
      lastSelectedIndex: -1,
      mobileDrawerOpen: false,
    });
  },
  goBack: () => {
    const { history, historyIndex } = get();
    if (historyIndex > 0) {
      const target = history[historyIndex - 1];
      set({
        activeSection: 'files',
        currentMount: target.mountId,
        currentPath: target.path,
        historyIndex: historyIndex - 1,
        selectedPaths: [],
      });
    }
  },
  goForward: () => {
    const { history, historyIndex } = get();
    if (historyIndex < history.length - 1) {
      const target = history[historyIndex + 1];
      set({
        activeSection: 'files',
        currentMount: target.mountId,
        currentPath: target.path,
        historyIndex: historyIndex + 1,
        selectedPaths: [],
      });
    }
  },
  goUp: () => {
    const { currentMount, currentPath } = get();
    if (!currentMount || currentPath === '/') return;
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    const parent = parts.length ? '/' + parts.join('/') : '/';
    get().navigate(currentMount, parent);
  },

  setSelection: (selectedPaths, lastSelectedIndex = -1) => set({ selectedPaths, lastSelectedIndex }),
  toggleSelect: (path, idx) =>
    set((s) => {
      const exists = s.selectedPaths.includes(path);
      return {
        selectedPaths: exists ? s.selectedPaths.filter((p) => p !== path) : [...s.selectedPaths, path],
        lastSelectedIndex: idx,
      };
    }),
  clearSelection: () => set({ selectedPaths: [], lastSelectedIndex: -1 }),
  setClipboard: (clipboard) => set({ clipboard }),

  addUpload: (u) =>
    set((s) => ({
      uploads: [u, ...s.uploads].slice(0, 30),
      uploadDrawerOpen: true,
    })),
  updateUpload: (id, patch) =>
    set((s) => ({
      uploads: s.uploads.map((u) => (u.id === id ? { ...u, ...patch } : u)),
    })),
  clearCompletedUploads: () =>
    set((s) => ({
      uploads: s.uploads.filter((u) => u.status === 'uploading' || u.status === 'queued'),
    })),
  setUploadDrawerOpen: (uploadDrawerOpen) => set({ uploadDrawerOpen }),
  upsertJob: (job) =>
    set((s) => {
      const exists = s.jobs.some((j) => j.id === job.id);
      const next = exists ? s.jobs.map((j) => (j.id === job.id ? job : j)) : [job, ...s.jobs].slice(0, 20);
      return { jobs: next, uploadDrawerOpen: job.status === 'running' ? true : s.uploadDrawerOpen };
    }),
  setJobs: (jobs) => set({ jobs }),
  setDownloads: (downloads, status) =>
    set((s) => ({
      downloads,
      downloadStatus: status !== undefined ? status : s.downloadStatus,
    })),
  upsertDownload: (task) =>
    set((s) => {
      const exists = s.downloads.some((d) => d.id === task.id);
      const next = exists
        ? s.downloads.map((d) => (d.id === task.id ? task : d))
        : [task, ...s.downloads].slice(0, 200);
      return {
        downloads: next,
        uploadDrawerOpen: task.status === 'running' ? true : s.uploadDrawerOpen,
      };
    }),
  removeDownload: (id) =>
    set((s) => ({
      downloads: s.downloads.filter((d) => d.id !== id),
    })),
}));
