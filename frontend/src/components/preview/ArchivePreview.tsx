import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FolderArchive,
  FolderUp,
  Lock,
  Search,
  X,
} from 'lucide-react';
import { ApiError, api } from '../../api/client';
import type { ArchiveEntry, ArchiveInfo } from '../../api/types';
import { formatBytes, formatDate } from '../../utils/format';
import { FileIcon } from '../common/FileIcon';

const SUPPORTED_ARCHIVE_SUFFIXES = [
  '.tar.gz',
  '.tar.bz2',
  '.tar.xz',
  '.tgz',
  '.tbz2',
  '.txz',
  '.zip',
  '.rar',
  '.7z',
  '.tar',
];

export function isSupportedArchiveName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return SUPPORTED_ARCHIVE_SUFFIXES.some((suf) => lower.endsWith(suf));
}

function isPreviewableEntry(entry: ArchiveEntry): boolean {
  if (entry.isDir) return false;
  return ['image', 'code', 'text', 'subtitle', 'pdf', 'audio', 'video'].includes(entry.category);
}

interface ArchivePreviewProps {
  mountId?: string;
  publicShareToken?: string;
  filePath: string;
  fileName: string;
  canExtract?: boolean;
  onExtract?: (password?: string) => void;
}

interface InlineEntryPreview {
  entry: ArchiveEntry;
  kind: 'text' | 'image' | 'pdf' | 'audio' | 'video';
  text?: string;
  blobUrl?: string;
}

export function ArchivePreview({
  mountId,
  publicShareToken,
  filePath,
  fileName,
  canExtract = false,
  onExtract,
}: ArchivePreviewProps) {
  const [info, setInfo] = useState<ArchiveInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [passwordNeeded, setPasswordNeeded] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [pendingAction, setPendingAction] = useState<{ entry: ArchiveEntry; action: 'preview' | 'download' } | null>(null);

  const [currentDir, setCurrentDir] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [busyPath, setBusyPath] = useState('');
  const [inlinePreview, setInlinePreview] = useState<InlineEntryPreview | null>(null);
  const [copied, setCopied] = useState(false);

  const clearInlinePreview = useCallback(() => {
    setInlinePreview((prev) => {
      if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      clearInlinePreview();
    };
  }, [clearInlinePreview]);

  const loadArchive = useCallback(
    async (pwd: string) => {
      setLoading(true);
      setErrorMsg('');
      try {
        const res = publicShareToken
          ? await api.publicShareArchiveList(publicShareToken, filePath, pwd)
          : await api.archiveList(mountId || '', filePath, pwd);
        setInfo(res.archive);
        setPassword(pwd);
        setPasswordNeeded(false);
      } catch (err) {
        if (err instanceof ApiError && err.status === 423) {
          setPasswordNeeded(true);
          setErrorMsg(pwd ? 'Incorrect archive password. Please try again.' : '');
        } else {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to inspect archive');
        }
      } finally {
        setLoading(false);
      }
    },
    [mountId, publicShareToken, filePath],
  );

  useEffect(() => {
    setCurrentDir('');
    setSearchQuery('');
    setPassword('');
    setPasswordInput('');
    setPasswordNeeded(false);
    setPendingAction(null);
    clearInlinePreview();
    loadArchive('');
  }, [filePath, loadArchive, clearInlinePreview]);

  const fetchEntry = useCallback(
    async (entry: ArchiveEntry, mode: 'download' | 'preview' | 'text', pwd: string) => {
      return publicShareToken
        ? api.publicShareArchiveEntryBlob(publicShareToken, filePath, entry.path, mode, pwd)
        : api.archiveEntryBlob(mountId || '', filePath, entry.path, mode, pwd);
    },
    [mountId, publicShareToken, filePath],
  );

  const handleDownloadEntry = useCallback(
    async (entry: ArchiveEntry, pwdOverride?: string) => {
      const usePwd = pwdOverride !== undefined ? pwdOverride : password;
      setBusyPath(entry.path);
      setErrorMsg('');
      try {
        const { blob } = await fetchEntry(entry, 'download', usePwd);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = entry.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        if (pwdOverride !== undefined) {
          setPassword(pwdOverride);
          setPasswordNeeded(false);
          setPendingAction(null);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 423) {
          setPendingAction({ entry, action: 'download' });
          setPasswordNeeded(true);
          setErrorMsg(usePwd ? 'Incorrect archive password. Please try again.' : 'This file is encrypted; enter the archive password.');
        } else {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to download entry');
        }
      } finally {
        setBusyPath('');
      }
    },
    [fetchEntry, password],
  );

  const handlePreviewEntry = useCallback(
    async (entry: ArchiveEntry, pwdOverride?: string) => {
      if (!isPreviewableEntry(entry)) return;
      const usePwd = pwdOverride !== undefined ? pwdOverride : password;
      setBusyPath(entry.path);
      setErrorMsg('');
      try {
        const isText = ['code', 'text', 'subtitle'].includes(entry.category);
        const mode = isText ? 'text' : 'preview';
        const { blob } = await fetchEntry(entry, mode, usePwd);
        clearInlinePreview();

        if (isText) {
          const text = await blob.text();
          setInlinePreview({ entry, kind: 'text', text });
        } else {
          const blobUrl = URL.createObjectURL(blob);
          const kind =
            entry.category === 'image'
              ? 'image'
              : entry.category === 'pdf'
                ? 'pdf'
                : entry.category === 'audio'
                  ? 'audio'
                  : 'video';
          setInlinePreview({ entry, kind, blobUrl });
        }

        if (pwdOverride !== undefined) {
          setPassword(pwdOverride);
          setPasswordNeeded(false);
          setPendingAction(null);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 423) {
          setPendingAction({ entry, action: 'preview' });
          setPasswordNeeded(true);
          setErrorMsg(usePwd ? 'Incorrect archive password. Please try again.' : 'This file is encrypted; enter the archive password.');
        } else {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to preview entry');
        }
      } finally {
        setBusyPath('');
      }
    },
    [fetchEntry, password, clearInlinePreview],
  );

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput) return;
    if (pendingAction && info) {
      const { entry, action } = pendingAction;
      if (action === 'preview') handlePreviewEntry(entry, passwordInput);
      else handleDownloadEntry(entry, passwordInput);
    } else {
      loadArchive(passwordInput);
    }
  };

  // Filter entries by current folder OR global search
  const visibleEntries = useMemo(() => {
    if (!info) return [];
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return info.entries.filter((e) => e.path.toLowerCase().includes(q));
    }
    const prefix = currentDir ? `${currentDir}/` : '';
    return info.entries.filter((e) => {
      if (prefix) {
        if (!e.path.startsWith(prefix)) return false;
        const rest = e.path.slice(prefix.length);
        return !rest.includes('/');
      }
      return !e.path.includes('/');
    });
  }, [info, currentDir, searchQuery]);

  const breadcrumbs = useMemo(() => {
    if (!currentDir) return [];
    const parts = currentDir.split('/');
    return parts.map((label, idx) => ({
      label,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentDir]);

  const savedPct = useMemo(() => {
    if (!info || info.totalUncompressed <= 0 || info.totalCompressed <= 0) return null;
    if (info.totalCompressed >= info.totalUncompressed) return 0;
    return Math.round(((info.totalUncompressed - info.totalCompressed) / info.totalUncompressed) * 100);
  }, [info]);

  const goUp = () => {
    if (!currentDir) return;
    const idx = currentDir.lastIndexOf('/');
    setCurrentDir(idx === -1 ? '' : currentDir.slice(0, idx));
  };

  if (loading && !info) {
    return (
      <div className="w-full h-[65vh] flex flex-col items-center justify-center gap-3 text-slate-300">
        <div className="w-7 h-7 border-2 border-[#00E599] border-t-transparent rounded-full animate-spin" />
        <span className="text-xs font-semibold">Reading archive contents...</span>
      </div>
    );
  }

  if (passwordNeeded) {
    return (
      <div className="w-full h-[60vh] flex items-center justify-center p-6">
        <form
          onSubmit={handlePasswordSubmit}
          className="w-full max-w-sm rounded-lg border border-[#2A2A32] bg-[#0C0C0E] p-5 space-y-3.5 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-400">
              <Lock className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-white">Password-Protected Archive</div>
              <div className="text-[11px] text-slate-400 truncate">{fileName}</div>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-lg bg-rose-950/70 border border-rose-500/40 px-3 py-2 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          <input
            type="password"
            autoFocus
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder="Enter archive password..."
            className="w-full h-9 px-3 rounded-md bg-[#09090B] border border-[#2A2A32] focus:border-[#00E599] focus:outline-none text-xs text-white placeholder-zinc-500"
          />

          <div className="flex items-center justify-end gap-2">
            {info && (
              <button
                type="button"
                onClick={() => {
                  setPasswordNeeded(false);
                  setPendingAction(null);
                  setErrorMsg('');
                }}
                className="h-8 px-3 rounded-md bg-[#111114] border border-[#2A2A32] text-xs font-medium text-zinc-300 hover:bg-[#18181D]"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={!passwordInput || loading}
              className="h-8 px-3.5 rounded-md bg-[#FAFAFA] hover:bg-[#E4E4E7] disabled:opacity-45 text-xs font-semibold text-[#09090B]"
            >
              {loading ? 'Unlocking...' : 'Unlock Archive'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  if (!info) {
    return (
      <div className="w-full h-[55vh] flex flex-col items-center justify-center gap-3 p-6 text-center">
        <Archive className="w-10 h-10 text-amber-400/80" />
        <div className="text-sm font-bold text-white">Unable to preview archive</div>
        <p className="text-xs text-rose-300 max-w-md">{errorMsg || 'Archive appears corrupted or unsupported.'}</p>
      </div>
    );
  }

  return (
    <div className="relative flex flex-col w-full h-[74vh] bg-[#09090B] text-zinc-100 select-none">
      {/* Top Archive Metadata & Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-[#0C0C0E] border-b border-[#1D1D22] text-xs shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-orange-500/15 border border-orange-500/40 text-orange-300 font-mono-code text-[11px] font-bold uppercase">
            <Archive className="w-3 h-3" />
            {info.format}
          </span>
          <span className="text-slate-300 font-semibold">
            {info.fileCount.toLocaleString()} file{info.fileCount === 1 ? '' : 's'}
            {info.dirCount > 0 ? ` • ${info.dirCount.toLocaleString()} folder${info.dirCount === 1 ? '' : 's'}` : ''}
          </span>
          <span className="hidden sm:inline font-mono-code text-[11px] text-slate-400">
            {formatBytes(info.totalUncompressed)} unpacked
            {savedPct !== null && savedPct > 0 ? ` (saved ${savedPct}%)` : ''}
          </span>
          {info.passwordProtected && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] font-semibold">
              <Lock className="w-2.5 h-2.5" /> Encrypted
            </span>
          )}
          {info.truncated && (
            <span className="inline-flex px-2 py-0.5 rounded-full bg-slate-700/60 text-slate-300 text-[10px]">
              First 5,000 entries shown
            </span>
          )}
        </div>

        {canExtract && onExtract && (
          <button
            onClick={() => onExtract(password || undefined)}
            className="px-3 py-1.5 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 border border-orange-500/45 text-orange-200 text-xs font-semibold flex items-center gap-1.5 transition-colors"
          >
            <FolderArchive className="w-3.5 h-3.5" />
            Extract to Folder
          </button>
        )}
      </div>

      {/* Breadcrumb + Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5 bg-[#09090B] border-b border-[#1D1D22] shrink-0">
        <div className="flex items-center gap-1 text-xs min-w-0 overflow-x-auto">
          <button
            onClick={() => {
              setCurrentDir('');
              setSearchQuery('');
            }}
            className={`px-2 py-1 rounded-md font-semibold shrink-0 ${
              !currentDir && !searchQuery
                ? 'bg-[#0B1A15] text-[#00E599]'
                : 'text-zinc-400 hover:bg-[#17171C]'
            }`}
          >
            Root
          </button>
          {breadcrumbs.map((crumb) => (
            <div key={crumb.path} className="flex items-center gap-1 shrink-0">
              <ChevronRight className="w-3.5 h-3.5 text-slate-600" />
              <button
                onClick={() => {
                  setCurrentDir(crumb.path);
                  setSearchQuery('');
                }}
                className={`px-2 py-1 rounded-md font-medium max-w-[160px] truncate ${
                  crumb.path === currentDir && !searchQuery
                    ? 'bg-[#0B1A15] text-[#00E599] font-semibold'
                    : 'text-zinc-400 hover:bg-[#17171C]'
                }`}
              >
                {crumb.label}
              </button>
            </div>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter inside archive..."
            className="w-full h-7 pl-7 pr-7 rounded-md bg-[#0C0C0E] border border-[#1D1D22] focus:border-[#00E599] focus:outline-none text-[11.5px] text-zinc-100 placeholder-zinc-500"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="mx-4 mt-2 rounded-lg bg-rose-950/80 border border-rose-500/40 px-3 py-2 text-xs text-rose-200 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg('')} className="text-rose-300 hover:text-white ml-2">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Archive Contents Table */}
      <div className="flex-1 overflow-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-[#0C0C0E] border-b border-[#1D1D22] font-mono-code text-[9.5px] uppercase tracking-wider text-zinc-500">
            <tr>
              <th className="py-2 pl-4 pr-2 font-semibold">Name</th>
              <th className="py-2 px-2 font-semibold text-right w-24">Size</th>
              <th className="hidden md:table-cell py-2 px-2 font-semibold text-right w-24">Packed</th>
              <th className="hidden lg:table-cell py-2 px-2 font-semibold text-right w-36">Modified</th>
              <th className="py-2 pl-2 pr-4 font-semibold text-right w-28">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#15151A]">
            {currentDir && !searchQuery && (
              <tr
                onClick={goUp}
                className="hover:bg-[#15151A] cursor-pointer text-zinc-300 transition-colors"
              >
                <td className="py-2 pl-4 pr-2 font-semibold flex items-center gap-2.5" colSpan={5}>
                  <FolderUp className="w-3.5 h-3.5 text-[#00E599] shrink-0" />
                  <span>..</span>
                </td>
              </tr>
            )}

            {visibleEntries.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-12 text-center text-slate-500">
                  {searchQuery ? `No entries matching "${searchQuery}"` : 'This folder inside the archive is empty.'}
                </td>
              </tr>
            ) : (
              visibleEntries.map((item) => {
                const canView = isPreviewableEntry(item);
                const isBusy = busyPath === item.path;
                return (
                  <tr
                    key={item.path}
                    onClick={() => {
                      if (item.isDir) {
                        setCurrentDir(item.path);
                        setSearchQuery('');
                      } else if (canView) {
                        handlePreviewEntry(item);
                      }
                    }}
                    className={`hover:bg-[#15151A] transition-colors ${
                      item.isDir || canView ? 'cursor-pointer' : ''
                    }`}
                  >
                    <td className="py-2 pl-4 pr-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileIcon category={item.category} ext={item.ext} size="sm" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-slate-100 truncate max-w-[220px] sm:max-w-[380px]">
                              {item.name}
                            </span>
                            {item.encrypted && (
                              <Lock className="w-3 h-3 text-amber-400 shrink-0" aria-label="Encrypted" />
                            )}
                          </div>
                          {searchQuery && (
                            <div className="font-mono-code text-[10px] text-slate-500 truncate max-w-[240px] sm:max-w-[420px]">
                              {item.path}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right font-mono-code text-slate-300 whitespace-nowrap">
                      {item.isDir ? '—' : formatBytes(item.size)}
                    </td>
                    <td className="hidden md:table-cell py-2 px-2 text-right font-mono-code text-slate-400 whitespace-nowrap">
                      {item.isDir || item.compressedSize < 0 ? '—' : formatBytes(item.compressedSize)}
                    </td>
                    <td className="hidden lg:table-cell py-2 px-2 text-right font-mono-code text-slate-400 whitespace-nowrap">
                      {item.modTime ? formatDate(item.modTime) : '—'}
                    </td>
                    <td className="py-2 pl-2 pr-4 text-right whitespace-nowrap">
                      {!item.isDir && (
                        <div
                          className="inline-flex items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {canView && (
                            <button
                              disabled={isBusy}
                              onClick={() => handlePreviewEntry(item)}
                              title="Preview file"
                              className="p-1 rounded-[5px] bg-[#111114] border border-[#26262E] hover:border-[#00E599]/50 hover:text-[#00E599] text-zinc-300 disabled:opacity-50"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            disabled={isBusy}
                            onClick={() => handleDownloadEntry(item)}
                            title="Download single file"
                            className="p-1 rounded-[5px] bg-[#111114] border border-[#26262E] hover:border-[#00E599]/50 hover:text-[#00E599] text-zinc-300 disabled:opacity-50"
                          >
                            {isBusy ? (
                              <span className="block w-3.5 h-3.5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Inline Single-File Preview Overlay inside Archive Viewer */}
      {inlinePreview && (
        <div className="absolute inset-0 z-30 bg-[#09090B] flex flex-col">
          <div className="flex items-center justify-between gap-2 px-3.5 py-2 bg-[#0C0C0E] border-b border-[#1D1D22] shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                onClick={clearInlinePreview}
                className="h-6.5 px-2 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-[11px] font-medium text-zinc-200 flex items-center gap-1 shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back
              </button>
              <FileIcon category={inlinePreview.entry.category} ext={inlinePreview.entry.ext} size="sm" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-white truncate">{inlinePreview.entry.name}</div>
                <div className="font-mono-code text-[10px] text-slate-400 truncate">
                  {inlinePreview.entry.path} • {formatBytes(inlinePreview.entry.size)}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {inlinePreview.kind === 'text' && inlinePreview.text !== undefined && (
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(inlinePreview.text || '').catch(() => {});
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                  className="h-6.5 px-2.5 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-[11px] font-medium text-zinc-200 flex items-center gap-1"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copied ? 'Copied' : 'Copy'}
                </button>
              )}
              <button
                onClick={() => handleDownloadEntry(inlinePreview.entry)}
                className="h-6.5 px-2.5 rounded-[5px] bg-[#FAFAFA] hover:bg-[#E4E4E7] text-[11px] font-semibold text-[#09090B] flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" /> Download
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto bg-black flex items-center justify-center p-4">
            {inlinePreview.kind === 'text' && (
              <pre className="w-full h-full overflow-auto rounded-lg bg-[#0C0C0E] border border-[#1D1D22] p-3.5 font-mono-code text-xs text-zinc-200 leading-relaxed whitespace-pre-wrap break-words select-text">
                {inlinePreview.text}
              </pre>
            )}
            {inlinePreview.kind === 'image' && inlinePreview.blobUrl && (
              <img
                src={inlinePreview.blobUrl}
                alt={inlinePreview.entry.name}
                className="max-w-full max-h-full object-contain rounded-lg"
              />
            )}
            {inlinePreview.kind === 'pdf' && inlinePreview.blobUrl && (
              <iframe
                src={inlinePreview.blobUrl}
                title={inlinePreview.entry.name}
                className="w-full h-full border-0 rounded-lg bg-white"
              />
            )}
            {inlinePreview.kind === 'audio' && inlinePreview.blobUrl && (
              <div className="w-full max-w-md flex flex-col items-center gap-4">
                <FileIcon category="audio" ext={inlinePreview.entry.ext} size="lg" />
                <div className="text-sm font-bold text-white">{inlinePreview.entry.name}</div>
                <audio src={inlinePreview.blobUrl} controls autoPlay className="w-full" />
              </div>
            )}
            {inlinePreview.kind === 'video' && inlinePreview.blobUrl && (
              <video
                src={inlinePreview.blobUrl}
                controls
                autoPlay
                className="max-w-full max-h-full rounded-lg bg-black"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
