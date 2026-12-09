import type {
  APIToken,
  ArchiveInfo,
  AuditEntry,
  BackgroundJob,
  DownloadProbeResult,
  DownloadStatusInfo,
  DownloadTask,
  FileEntry,
  Mount,
  NetworkInfo,
  PermissionRule,
  PermissionSet,
  SearchResult,
  ShareLink,
  SubtitleFont,
  TextFileContent,
  TrashItem,
  TreeNode,
  TrickplayMeta,
  User,
  VideoInfo,
  VPSBrowserMediaItem,
  VPSBrowserSessionInfo,
  VPSBrowserStatus,
} from './types';

let cachedCsrfToken = '';

export function setCsrfToken(token: string) {
  cachedCsrfToken = token;
}

export function getCsrfToken(): string {
  if (cachedCsrfToken) return cachedCsrfToken;
  const match = document.cookie.match(/(?:^|;\s*)filger_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const csrf = getCsrfToken();
    if (csrf) headers.set('X-Filger-CSRF', csrf);
  }
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    method,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) msg = data.error;
    } catch {
      // ignore non-JSON error
    }
    throw new ApiError(res.status, msg);
  }

  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return (await res.json()) as T;
  }
  return undefined as unknown as T;
}

export const api = {
  // Auth
  setupStatus: () => apiFetch<{ needsSetup: boolean }>('/api/v1/auth/setup-status'),
  initialSetup: (body: { username: string; displayName: string; password: string }) =>
    apiFetch<{ user: User; csrfToken: string }>('/api/v1/auth/setup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { username: string; password: string }) =>
    apiFetch<{ user: User; csrfToken: string }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => apiFetch<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),
  me: () => apiFetch<{ user: User; csrfToken: string }>('/api/v1/auth/me'),
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    apiFetch<{ ok: boolean }>('/api/v1/auth/password', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  listApiTokens: () => apiFetch<{ tokens: APIToken[] }>('/api/v1/auth/tokens'),
  createApiToken: (name: string) =>
    apiFetch<{ token: APIToken; secret: string }>('/api/v1/auth/tokens', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  revokeApiToken: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/auth/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  extensionZipUrl: (browser: 'chromium' | 'firefox') =>
    `/api/v1/downloads/extension.zip?browser=${encodeURIComponent(browser)}`,

  // Interactive VPS Browser (CDP Viewport + Sniffer)
  vpsBrowserStatus: () => apiFetch<{ status: VPSBrowserStatus }>('/api/v1/vps-browser/status'),
  vpsBrowserStart: (body: { url?: string; blockPopups?: boolean }) =>
    apiFetch<{ session: VPSBrowserSessionInfo; status: VPSBrowserStatus }>('/api/v1/vps-browser/start', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vpsBrowserStop: () => apiFetch<{ ok: boolean }>('/api/v1/vps-browser/session', { method: 'DELETE' }),
  vpsBrowserNavigate: (body: { url?: string; action?: 'back' | 'forward' | 'reload' }) =>
    apiFetch<{ session: VPSBrowserSessionInfo }>('/api/v1/vps-browser/navigate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vpsBrowserInput: (body: {
    type: 'click' | 'dblclick' | 'rightclick' | 'move' | 'wheel' | 'key' | 'text';
    x?: number;
    y?: number;
    deltaX?: number;
    deltaY?: number;
    key?: string;
    text?: string;
  }) =>
    apiFetch<{ ok: boolean }>('/api/v1/vps-browser/input', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vpsBrowserSettings: (body: { blockPopups: boolean }) =>
    apiFetch<{ session: VPSBrowserSessionInfo }>('/api/v1/vps-browser/settings', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vpsBrowserClearMedia: () => apiFetch<{ ok: boolean }>('/api/v1/vps-browser/clear-media', { method: 'POST' }),
  vpsBrowserMedia: () =>
    apiFetch<{ session: VPSBrowserSessionInfo; items: VPSBrowserMediaItem[] }>('/api/v1/vps-browser/media'),
  vpsBrowserDownload: (body: {
    itemId: string;
    mount: string;
    targetDir: string;
    filename?: string;
    engine?: string;
    quality?: string;
    includeCookies?: boolean;
    subtitleIds?: string[];
  }) =>
    apiFetch<{ download?: DownloadTask; downloads: DownloadTask[] }>('/api/v1/vps-browser/download', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Mounts & FS
  listMounts: () => apiFetch<{ mounts: Mount[] }>('/api/v1/mounts'),
  listDir: (params: { mount: string; path: string; showHidden?: boolean; sortBy?: string; sortDir?: string }) => {
    const q = new URLSearchParams({ mount: params.mount, path: params.path || '/' });
    if (params.showHidden) q.set('showHidden', '1');
    if (params.sortBy) q.set('sortBy', params.sortBy);
    if (params.sortDir) q.set('sortDir', params.sortDir);
    return apiFetch<{ mountId: string; path: string; entries: FileEntry[]; permissions: PermissionSet }>(
      `/api/v1/fs/list?${q.toString()}`,
    );
  },
  listTree: (mount: string, path: string, showHidden = false) => {
    const q = new URLSearchParams({ mount, path: path || '/' });
    if (showHidden) q.set('showHidden', '1');
    return apiFetch<{ nodes: TreeNode[] }>(`/api/v1/fs/tree?${q.toString()}`);
  },
  stat: (mount: string, path: string) =>
    apiFetch<{ entry: FileEntry; permissions: PermissionSet }>(
      `/api/v1/fs/stat?${new URLSearchParams({ mount, path }).toString()}`,
    ),
  search: (params: { q: string; mount?: string; category?: string; showHidden?: boolean }) => {
    const q = new URLSearchParams({ q: params.q });
    if (params.mount) q.set('mount', params.mount);
    if (params.category && params.category !== 'all') q.set('category', params.category);
    if (params.showHidden) q.set('showHidden', '1');
    return apiFetch<{ results: SearchResult[] }>(`/api/v1/fs/search?${q.toString()}`);
  },
  rawUrl: (mount: string, path: string, download = false) => {
    const q = new URLSearchParams({ mount, path });
    if (download) q.set('download', '1');
    return `/api/v1/fs/raw?${q.toString()}`;
  },
  thumbUrl: (mount: string, path: string) =>
    `/api/v1/fs/thumb?${new URLSearchParams({ mount, path }).toString()}`,
  readText: (mount: string, path: string) =>
    apiFetch<{ file: TextFileContent; permissions: PermissionSet }>(
      `/api/v1/fs/text?${new URLSearchParams({ mount, path }).toString()}`,
    ),
  writeText: (body: { mount: string; path: string; content: string; etag?: string }) =>
    apiFetch<{ file: TextFileContent }>('/api/v1/fs/text', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  mkdir: (mount: string, path: string, name: string) =>
    apiFetch<{ entry: FileEntry }>('/api/v1/fs/mkdir', {
      method: 'POST',
      body: JSON.stringify({ mount, path, name }),
    }),
  touch: (mount: string, path: string, name: string) =>
    apiFetch<{ entry: FileEntry }>('/api/v1/fs/touch', {
      method: 'POST',
      body: JSON.stringify({ mount, path, name }),
    }),
  rename: (mount: string, path: string, newName: string) =>
    apiFetch<{ entry: FileEntry }>('/api/v1/fs/rename', {
      method: 'POST',
      body: JSON.stringify({ mount, path, newName }),
    }),
  copy: (srcMount: string, paths: string[], dstMount: string, dstDir: string, conflict = 'rename') =>
    apiFetch<{ paths: string[] }>('/api/v1/fs/copy', {
      method: 'POST',
      body: JSON.stringify({ srcMount, paths, dstMount, dstDir, conflict }),
    }),
  move: (srcMount: string, paths: string[], dstMount: string, dstDir: string, conflict = 'rename') =>
    apiFetch<{ paths: string[] }>('/api/v1/fs/move', {
      method: 'POST',
      body: JSON.stringify({ srcMount, paths, dstMount, dstDir, conflict }),
    }),
  downloadZip: async (mount: string, paths: string[], name?: string) => {
    const res = await fetch('/api/v1/fs/download-zip', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Filger-CSRF': getCsrfToken(),
      },
      body: JSON.stringify({ mount, paths, name }),
    });
    if (!res.ok) throw new ApiError(res.status, 'Failed to stream ZIP');
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name || 'filger-download.zip';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  },

  // Media / Video / Trickplay / Subtitles
  videoInfo: (mount: string, path: string) =>
    apiFetch<{ video: VideoInfo; trickplay: TrickplayMeta; rawUrl: string }>(
      `/api/v1/media/video/info?${new URLSearchParams({ mount, path }).toString()}`,
    ),
  videoTrickplay: (mount: string, path: string) =>
    apiFetch<{ trickplay: TrickplayMeta }>(
      `/api/v1/media/video/trickplay?${new URLSearchParams({ mount, path }).toString()}`,
    ),
  videoSubtitleUrl: (mount: string, relPath: string, raw = false) => {
    const q = new URLSearchParams({ mount, path: relPath });
    if (raw) q.set('raw', '1');
    return `/api/v1/media/video/subtitles?${q.toString()}`;
  },
  videoFontUrl: (mount: string, relPath: string, collectionIndex = 0) => {
    const q = new URLSearchParams({ mount, path: relPath });
    if (collectionIndex > 0) q.set('index', String(collectionIndex));
    return `/api/v1/media/video/font?${q.toString()}`;
  },
  videoDiscoverFonts: (mount: string, path: string) =>
    apiFetch<{ fonts: SubtitleFont[] }>(
      `/api/v1/media/video/fonts?${new URLSearchParams({ mount, path }).toString()}`,
    ),
  videoStop: (key: string, quality = '') =>
    fetch('/api/v1/media/video/stop', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        'X-Filger-CSRF': getCsrfToken(),
      },
      body: JSON.stringify({ key, quality }),
    }).catch(() => {}),

  // Archive & Jobs
  archiveList: (mount: string, path: string, password = '') =>
    apiFetch<{ archive: ArchiveInfo }>('/api/v1/archive/list', {
      method: 'POST',
      body: JSON.stringify({ mount, path, password }),
    }),
  archiveEntryBlob: async (
    mount: string,
    path: string,
    entry: string,
    mode: 'download' | 'preview' | 'text' = 'download',
    password = '',
  ): Promise<{ blob: Blob; contentType: string }> => {
    const res = await fetch('/api/v1/archive/entry', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Filger-CSRF': getCsrfToken(),
      },
      body: JSON.stringify({ mount, path, entry, mode, password }),
    });
    if (!res.ok) {
      let msg = `Request failed (${res.status})`;
      try {
        const data = await res.json();
        if (data?.error) msg = data.error;
      } catch {
        // ignore
      }
      throw new ApiError(res.status, msg);
    }
    return {
      blob: await res.blob(),
      contentType: res.headers.get('Content-Type') || 'application/octet-stream',
    };
  },
  compress: (mount: string, paths: string[], targetDir: string, archiveName: string) =>
    apiFetch<{ job: BackgroundJob }>('/api/v1/archive/compress', {
      method: 'POST',
      body: JSON.stringify({ mount, paths, targetDir, archiveName }),
    }),
  extract: (mount: string, path: string, targetDir: string, subfolder = false, password = '') =>
    apiFetch<{ job: BackgroundJob }>('/api/v1/archive/extract', {
      method: 'POST',
      body: JSON.stringify({ mount, path, targetDir, subfolder, password }),
    }),
  listJobs: () => apiFetch<{ jobs: BackgroundJob[] }>('/api/v1/jobs'),

  // Trash
  listTrash: (mount?: string) =>
    apiFetch<{ items: TrashItem[] }>(mount ? `/api/v1/trash?mount=${encodeURIComponent(mount)}` : '/api/v1/trash'),
  moveToTrash: (mount: string, paths: string[], permanent = false) =>
    apiFetch<{ items: TrashItem[]; permanent: boolean }>('/api/v1/trash/move', {
      method: 'POST',
      body: JSON.stringify({ mount, paths, permanent }),
    }),
  restoreTrash: (ids: string[]) =>
    apiFetch<{ restored: string[] }>('/api/v1/trash/restore', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  deleteTrashItem: (id: string) => apiFetch<{ ok: boolean }>(`/api/v1/trash/${id}`, { method: 'DELETE' }),
  emptyTrash: () => apiFetch<{ purged: number }>('/api/v1/trash', { method: 'DELETE' }),

  // Shares
  listShares: () => apiFetch<{ shares: ShareLink[] }>('/api/v1/shares'),
  createShare: (body: {
    mount: string;
    path: string;
    label?: string;
    password?: string;
    expiresHours?: number;
    maxDownloads?: number;
  }) =>
    apiFetch<{ share: ShareLink }>('/api/v1/shares', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeShare: (id: string, permanent = false) =>
    apiFetch<{ ok: boolean }>(`/api/v1/shares/${id}${permanent ? '?permanent=1' : ''}`, { method: 'DELETE' }),

  // Remote Downloader
  downloadsStatus: () => apiFetch<{ status: DownloadStatusInfo }>('/api/v1/downloads/status'),
  downloadsInstallYtdlp: () =>
    apiFetch<{ status: DownloadStatusInfo }>('/api/v1/downloads/install-ytdlp', { method: 'POST' }),
  downloadsProbe: (url: string, headers?: Record<string, string>) =>
    apiFetch<{ probe: DownloadProbeResult }>('/api/v1/downloads/probe', {
      method: 'POST',
      body: JSON.stringify({ url, headers }),
    }),
  downloadsList: (all = false) =>
    apiFetch<{ downloads: DownloadTask[]; status: DownloadStatusInfo }>(
      all ? '/api/v1/downloads?all=1' : '/api/v1/downloads',
    ),
  downloadsCreate: (body: {
    mount: string;
    targetDir: string;
    url?: string;
    urls?: string[];
    engine?: string;
    filename?: string;
    quality?: string;
    audioOnly?: boolean;
    subtitleLangs?: string;
    subtitleAuto?: boolean;
    subtitleUrl?: string;
    subtitleTargets?: { lang: string; url: string; ext?: string }[];
    headers?: Record<string, string>;
  }) =>
    apiFetch<{ download?: DownloadTask; downloads: DownloadTask[] }>('/api/v1/downloads', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  downloadsPause: (id: string) =>
    apiFetch<{ download: DownloadTask }>(`/api/v1/downloads/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  downloadsResume: (id: string) =>
    apiFetch<{ download: DownloadTask }>(`/api/v1/downloads/${encodeURIComponent(id)}/resume`, { method: 'POST' }),
  downloadsCancel: (id: string) =>
    apiFetch<{ download: DownloadTask }>(`/api/v1/downloads/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  downloadsRetry: (id: string) =>
    apiFetch<{ download: DownloadTask }>(`/api/v1/downloads/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  downloadsDelete: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/downloads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  downloadsClear: (all = false) =>
    apiFetch<{ cleared: number }>(all ? '/api/v1/downloads?all=1' : '/api/v1/downloads', { method: 'DELETE' }),

  // Public Share (unauthenticated)
  publicShareInfo: (token: string) =>
    apiFetch<{
      share: {
        token: string;
        label: string;
        isDir: boolean;
        createdByName: string;
        hasPassword: boolean;
        expiresAt: string;
        maxDownloads: number;
        downloadCount: number;
        createdAt: string;
      };
      unlocked: boolean;
      entry?: FileEntry;
    }>(`/api/v1/public/shares/${encodeURIComponent(token)}`),
  publicShareUnlock: (token: string, password: string) =>
    apiFetch<{ unlocked: boolean }>(`/api/v1/public/shares/${encodeURIComponent(token)}/unlock`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  publicShareList: (token: string, path = '/') =>
    apiFetch<{ path: string; entries: FileEntry[] }>(
      `/api/v1/public/shares/${encodeURIComponent(token)}/list?${new URLSearchParams({ path }).toString()}`,
    ),
  publicShareRawUrl: (token: string, path: string, download = false) => {
    const q = new URLSearchParams({ path });
    if (download) q.set('download', '1');
    return `/api/v1/public/shares/${encodeURIComponent(token)}/raw?${q.toString()}`;
  },
  publicShareZipUrl: (token: string) => `/api/v1/public/shares/${encodeURIComponent(token)}/zip`,
  publicShareVideoInfo: (token: string, path: string) =>
    apiFetch<{ video: VideoInfo; trickplay: TrickplayMeta; rawUrl: string }>(
      `/api/v1/public/shares/${encodeURIComponent(token)}/video/info?${new URLSearchParams({ path }).toString()}`,
    ),
  publicShareTrickplay: (token: string, path: string) =>
    apiFetch<{ trickplay: TrickplayMeta }>(
      `/api/v1/public/shares/${encodeURIComponent(token)}/video/trickplay?${new URLSearchParams({ path }).toString()}`,
    ),
  publicShareSubtitleUrl: (token: string, relPath: string, raw = false) => {
    const q = new URLSearchParams({ path: relPath });
    if (raw) q.set('raw', '1');
    return `/api/v1/public/shares/${encodeURIComponent(token)}/video/subtitles?${q.toString()}`;
  },
  publicShareFontUrl: (token: string, relPath: string, collectionIndex = 0) => {
    const q = new URLSearchParams({ path: relPath });
    if (collectionIndex > 0) q.set('index', String(collectionIndex));
    return `/api/v1/public/shares/${encodeURIComponent(token)}/video/font?${q.toString()}`;
  },
  publicShareVideoStop: (token: string, key: string, quality = '') =>
    fetch(`/api/v1/public/shares/${encodeURIComponent(token)}/video/stop`, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, quality }),
    }).catch(() => {}),
  publicShareArchiveList: (token: string, path: string, password = '') =>
    apiFetch<{ archive: ArchiveInfo }>(
      `/api/v1/public/shares/${encodeURIComponent(token)}/archive/list`,
      {
        method: 'POST',
        body: JSON.stringify({ path, password }),
      },
    ),
  publicShareArchiveEntryBlob: async (
    token: string,
    path: string,
    entry: string,
    mode: 'download' | 'preview' | 'text' = 'download',
    password = '',
  ): Promise<{ blob: Blob; contentType: string }> => {
    const res = await fetch(`/api/v1/public/shares/${encodeURIComponent(token)}/archive/entry`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, entry, mode, password }),
    });
    if (!res.ok) {
      let msg = `Request failed (${res.status})`;
      try {
        const data = await res.json();
        if (data?.error) msg = data.error;
      } catch {
        // ignore
      }
      throw new ApiError(res.status, msg);
    }
    return {
      blob: await res.blob(),
      contentType: res.headers.get('Content-Type') || 'application/octet-stream',
    };
  },

  // Admin
  adminListMounts: () => apiFetch<{ mounts: Mount[] }>('/api/v1/admin/mounts'),
  adminCreateMount: (body: { id: string; name: string; rootPath: string; readOnly: boolean; followSymlinks: boolean }) =>
    apiFetch<{ mount: Mount }>('/api/v1/admin/mounts', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateMount: (id: string, body: { name?: string; readOnly?: boolean; followSymlinks?: boolean }) =>
    apiFetch<{ mount: Mount }>(`/api/v1/admin/mounts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  adminDeleteMount: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/mounts/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  adminListUsers: () => apiFetch<{ users: User[] }>('/api/v1/admin/users'),
  adminCreateUser: (body: { username: string; displayName: string; password: string; role: 'admin' | 'user' }) =>
    apiFetch<{ user: User }>('/api/v1/admin/users', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateUser: (
    id: string,
    body: { displayName?: string; role?: 'admin' | 'user'; password?: string; isActive?: boolean },
  ) =>
    apiFetch<{ user: User }>(`/api/v1/admin/users/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  adminDeleteUser: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  adminListPermissions: () => apiFetch<{ permissions: PermissionRule[] }>('/api/v1/admin/permissions'),
  adminUpsertPermission: (rule: Omit<PermissionRule, 'id' | 'createdAt'>) =>
    apiFetch<{ permission: PermissionRule }>('/api/v1/admin/permissions', {
      method: 'POST',
      body: JSON.stringify(rule),
    }),
  adminDeletePermission: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/permissions/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  adminAuditLogs: (params?: { action?: string; username?: string; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.action) q.set('action', params.action);
    if (params?.username) q.set('username', params.username);
    if (params?.limit) q.set('limit', String(params.limit));
    return apiFetch<{ logs: AuditEntry[]; total: number }>(`/api/v1/admin/audit-logs?${q.toString()}`);
  },
  adminNetworkInfo: () => apiFetch<NetworkInfo>('/api/v1/admin/network-info'),
};
