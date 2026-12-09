export interface User {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'user';
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface APIToken {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  lastUsedAt: string;
  createdAt: string;
}

export interface PermissionSet {
  read: boolean;
  write: boolean;
  delete: boolean;
  share: boolean;
  extract: boolean;
}

export interface DiskStats {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPct: number;
}

export interface Mount {
  id: string;
  name: string;
  rootPath: string;
  readOnly: boolean;
  followSymlinks: boolean;
  createdAt: string;
  disk: DiskStats;
  permissions?: PermissionSet;
}

export type FileCategory =
  | 'folder'
  | 'video'
  | 'image'
  | 'audio'
  | 'pdf'
  | 'code'
  | 'archive'
  | 'subtitle'
  | 'text'
  | 'other';

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modTime: string;
  mimeType: string;
  category: FileCategory;
  ext: string;
  isHidden: boolean;
  isSymlink: boolean;
  hasSubtitle?: boolean;
  itemCount?: number;
}

export interface TreeNode {
  name: string;
  path: string;
  hasChildren: boolean;
}

export interface ArchiveEntry {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  compressedSize: number;
  modTime?: string;
  encrypted?: boolean;
  ext: string;
  category: FileCategory;
}

export interface ArchiveInfo {
  format: string;
  archiveSize: number;
  fileCount: number;
  dirCount: number;
  totalUncompressed: number;
  totalCompressed: number;
  truncated: boolean;
  passwordProtected: boolean;
  entries: ArchiveEntry[];
}

export interface TextFileContent {
  path: string;
  name: string;
  content: string;
  size: number;
  modTime: string;
  etag: string;
  language: string;
}

export interface SearchResult {
  mountId: string;
  mountName: string;
  entry: FileEntry;
}

export interface QualityOption {
  id: string;
  label: string;
  mode: 'direct' | 'remux' | 'transcode';
  height: number;
  bitrateKbps: number;
  playlistUrl: string;
}

export interface SubtitleTrack {
  id: string;
  label: string;
  lang: string;
  fileName: string;
  relPath: string;
  format: string;
}

export interface SubtitleFont {
  id: string;
  fileName: string;
  relPath: string;
  format: string;
  collectionIndex?: number;
  families: string[];
  fullNames?: string[];
  postScriptNames?: string[];
  weight: number;
  italic: boolean;
}

export interface VideoInfo {
  key: string;
  width: number;
  height: number;
  duration: number;
  videoCodec: string;
  audioCodec: string;
  container: string;
  bitrateKbps: number;
  directPlayable: boolean;
  remuxable: boolean;
  transcodeAvailable: boolean;
  activeEncoder: string;
  segmentDurationSec: number;
  qualities: QualityOption[];
  subtitles: SubtitleTrack[];
  subtitleFonts?: SubtitleFont[];
  trickplayAvailable: boolean;
}

export interface TrickplayMeta {
  ready: boolean;
  generating: boolean;
  available: boolean;
  key: string;
  intervalSec: number;
  frameCount: number;
  tileWidth: number;
  tileHeight: number;
  cols: number;
  rows: number;
  spriteUrl?: string;
}

export interface TrashItem {
  id: string;
  mountId: string;
  mountName?: string;
  originalRelPath: string;
  originalName: string;
  isDir: boolean;
  size: number;
  deletedBy: string;
  deletedByName?: string;
  deletedAt: string;
}

export interface ShareLink {
  id: string;
  token: string;
  mountId: string;
  mountName?: string;
  relPath: string;
  isDir: boolean;
  label: string;
  createdBy: string;
  createdByName?: string;
  hasPassword: boolean;
  expiresAt: string;
  maxDownloads: number;
  downloadCount: number;
  revokedAt: string;
  lastAccessedAt: string;
  createdAt: string;
}

export interface BackgroundJob {
  id: string;
  userId: string;
  type: string;
  title: string;
  status: 'running' | 'done' | 'failed';
  progress: number;
  message?: string;
  resultPath?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export type DownloadStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'canceled';

export interface DownloadSubtitleTarget {
  lang: string;
  url: string;
  ext?: string;
}

export interface DownloadProbeSubtitle {
  lang: string;
  label: string;
  formats?: string[];
  auto?: boolean;
  url?: string;
}

export interface DownloadTask {
  id: string;
  userId: string;
  mountId: string;
  mountName?: string;
  targetDir: string;
  url: string;
  engine: 'auto' | 'http' | 'stream' | 'ytdlp' | string;
  resolvedEngine: string;
  filename: string;
  resultPath?: string;
  quality: string;
  audioOnly: boolean;
  subtitleLangs?: string;
  subtitleAuto?: boolean;
  subtitleUrl?: string;
  subtitleTargets?: DownloadSubtitleTarget[];
  status: DownloadStatus;
  downloadedBytes: number;
  totalBytes: number;
  speedBps: number;
  etaSec: number;
  progress: number;
  resumable: boolean;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface DownloadStatusInfo {
  enabled: boolean;
  httpReady: boolean;
  ffmpegReady: boolean;
  ffmpegVersion?: string;
  ytdlpReady: boolean;
  ytdlpVersion?: string;
  ytdlpManaged?: boolean;
  maxConcurrent: number;
  maxFileSizeMb: number;
  allowPrivateIps: boolean;
  concurrentFragments: number;
}

export interface VPSBrowserSessionInfo {
  id: string;
  userId: string;
  url: string;
  title: string;
  width: number;
  height: number;
  blockPopups: boolean;
  blockedPopups: number;
  frameSeq: number;
  mediaCount: number;
  startedAt: string;
  lastActiveAt: string;
  idleRemainSec: number;
}

export interface VPSBrowserStatus {
  available: boolean;
  browserName?: string;
  browserPath?: string;
  installHint: string;
  idleTimeoutSec: number;
  session?: VPSBrowserSessionInfo | null;
}

export interface VPSBrowserMediaItem {
  id: string;
  url: string;
  category: 'stream' | 'video' | 'audio' | 'subtitle' | string;
  format: string;
  ext: string;
  mimeType?: string;
  size: number;
  filename: string;
  suggestedName: string;
  lang?: string;
  quality?: string;
  engine: string;
  host: string;
  hasReferer: boolean;
  hasOrigin: boolean;
  hasCookie: boolean;
  refererPreview?: string;
  capturedAt: number;
}

export interface DownloadProbeResult {
  url: string;
  kind: 'direct' | 'dash' | 'hls' | 'media';
  engine: 'http' | 'ffmpeg' | 'ytdlp';
  engineReady: boolean;
  engineHint?: string;
  title?: string;
  filename: string;
  totalBytes: number;
  mimeType?: string;
  resumable: boolean;
  durationSec?: number;
  thumbnail?: string;
  extractor?: string;
  qualities?: { id: string; label: string }[];
  subtitles?: DownloadProbeSubtitle[];
}

export interface PermissionRule {
  id: string;
  userId: string;
  username?: string;
  userRole?: string;
  mountId: string;
  mountName?: string;
  subpath: string;
  canRead: boolean;
  canWrite: boolean;
  canDelete: boolean;
  canShare: boolean;
  canExtract: boolean;
  createdAt: string;
}

export interface AuditEntry {
  id: number;
  userId: string;
  username: string;
  ipAddress: string;
  action: string;
  mountId: string;
  targetPath: string;
  status: string;
  details: string;
  createdAt: string;
}

export interface NetworkInfo {
  os: string;
  arch: string;
  bindAddress: string;
  localhostSafe: boolean;
  httpsDetected: boolean;
  detectedUrl: string;
  trustedProxies: string[];
  maxUploadChunkMb: number;
  tailscaleInstalled: boolean;
  tailscaleDns: string;
  cloudflaredInstalled: boolean;
  media: {
    ffmpegReady: boolean;
    ffmpegVersion: string;
    activeEncoder: string;
    trickplayEnabled: boolean;
    sidecarSubtitles: boolean;
  };
  downloader?: DownloadStatusInfo;
  commands: {
    tailscaleServe: string;
    tailscaleFunnel: string;
    cloudflared: string;
  };
  checklist: { id: string; label: string; passed: boolean }[];
}
