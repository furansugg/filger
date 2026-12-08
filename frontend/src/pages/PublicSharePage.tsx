import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowLeft, Download, Eye, Lock, Play } from 'lucide-react';
import { api } from '../api/client';
import type { FileEntry } from '../api/types';
import { FileIcon } from '../components/common/FileIcon';
import { PreviewModal } from '../components/preview/PreviewModal';
import { formatBytes, formatExpiryRemaining } from '../utils/format';

export function PublicSharePage() {
  const { token = '' } = useParams();
  const [meta, setMeta] = useState<{
    token: string;
    label: string;
    isDir: boolean;
    createdByName: string;
    hasPassword: boolean;
    expiresAt: string;
    maxDownloads: number;
    downloadCount: number;
  } | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [password, setPassword] = useState('');
  const [unlockErr, setUnlockErr] = useState('');
  const [pageErr, setPageErr] = useState('');
  const [loading, setLoading] = useState(true);

  const [subPath, setSubPath] = useState('/');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);

  const loadInfo = async () => {
    setLoading(true);
    setPageErr('');
    try {
      const res = await api.publicShareInfo(token);
      setMeta(res.share);
      setUnlocked(res.unlocked);
      if (res.unlocked) {
        const listRes = await api.publicShareList(token, '/');
        setEntries(listRes.entries || []);
        setSubPath(listRes.path || '/');
      }
    } catch (err) {
      setPageErr(err instanceof Error ? err.message : 'Share link is unavailable or expired');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInfo();
  }, [token]);

  const navigateSub = async (target: string) => {
    try {
      const res = await api.publicShareList(token, target);
      setEntries(res.entries || []);
      setSubPath(res.path || '/');
    } catch {
      // ignore
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlockErr('');
    try {
      await api.publicShareUnlock(token, password);
      await loadInfo();
    } catch (err) {
      setUnlockErr(err instanceof Error ? err.message : 'Incorrect password');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#09090B] text-zinc-500 flex items-center justify-center font-mono-code text-xs">
        Loading shared link...
      </div>
    );
  }

  if (pageErr || !meta) {
    return (
      <div className="min-h-screen bg-[#050507] text-zinc-100 flex items-center justify-center p-4">
        <div className="max-w-sm w-full rounded-xl border border-[#26262E] bg-[#0C0C0E] p-6 text-center space-y-2.5">
          <div className="text-[15px] font-semibold text-rose-400">Share Link Unavailable</div>
          <p className="text-xs text-zinc-500">{pageErr || 'This link may have expired or been revoked.'}</p>
        </div>
      </div>
    );
  }

  if (!unlocked) {
    return (
      <div className="min-h-screen bg-[#050507] flex items-center justify-center p-4 relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_20%,rgba(0,229,153,0.08),transparent_55%)] pointer-events-none" />
        <div className="relative w-full max-w-[360px] rounded-xl border border-[#26262E] bg-[#0C0C0E] shadow-2xl overflow-hidden">
          <div className="h-px w-full bg-[#00E599]/55" />
          <div className="p-6 space-y-4">
            <div className="space-y-2.5">
              <div className="w-8 h-8 rounded-[7px] bg-violet-500/12 border border-violet-500/35 flex items-center justify-center text-violet-300">
                <Lock className="w-4 h-4" />
              </div>
              <div>
                <h1 className="text-[15px] font-semibold text-zinc-100">
                  Protected Shared {meta.isDir ? 'Folder' : 'File'}
                </h1>
                <p className="font-mono-code text-[11px] text-zinc-500 mt-0.5 truncate">{meta.label}</p>
              </div>
            </div>

            <div className="rounded-md bg-[#09090B] border border-[#1D1D22] px-3 py-2 flex items-center justify-between text-[11px]">
              <span className="text-zinc-400">By {meta.createdByName}</span>
              <span className="font-mono-code text-amber-400 font-semibold">{formatExpiryRemaining(meta.expiresAt)}</span>
            </div>

            <form onSubmit={handleUnlock} className="space-y-3">
              {unlockErr && (
                <div className="rounded-md bg-rose-500/10 border border-rose-500/35 px-3 py-2 text-[11.5px] text-rose-300">
                  {unlockErr}
                </div>
              )}
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-zinc-400">Share Password</label>
                <input
                  type="password"
                  required
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password to unlock..."
                  className="w-full h-8.5 px-2.5 rounded-md bg-[#09090B] border border-[#26262E] focus:border-[#00E599] text-[12px] text-white focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="w-full h-9 rounded-md bg-[#FAFAFA] hover:bg-[#E4E4E7] text-[#09090B] text-[12.5px] font-semibold transition-colors"
              >
                Unlock &amp; Open
              </button>
            </form>

            <p className="text-center font-mono-code text-[9.5px] text-zinc-600 pt-1">
              Isolated read-only sandbox · No Filger account required
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col">
      {/* Compact 44px Public Topbar */}
      <header className="h-11 px-4 md:px-6 bg-[#0C0C0E] border-b border-[#1D1D22] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-[5px] bg-[#111114] border border-[#00E599]/40 flex items-center justify-center shrink-0">
            <span className="font-mono-code text-[11px] font-bold text-[#00E599]">F/</span>
          </div>
          <span className="font-semibold text-[13px] tracking-tight">Filger</span>
          <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded bg-[#0B1E17] border border-[#00E599]/35 text-[#00E599] font-mono-code text-[9.5px] font-semibold">
            PUBLIC SHARE · RO
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden md:inline-flex px-2 py-0.5 rounded bg-amber-500/12 border border-amber-500/30 text-amber-400 font-mono-code text-[10px] font-semibold">
            {formatExpiryRemaining(meta.expiresAt)}
            {meta.maxDownloads > 0 ? ` · ${meta.downloadCount}/${meta.maxDownloads}` : ''}
          </span>
          <a
            href={meta.isDir ? api.publicShareZipUrl(token) : api.publicShareRawUrl(token, '/', true)}
            className="h-7 px-3 rounded-md bg-[#FAFAFA] hover:bg-[#E4E4E7] text-[#09090B] text-[11.5px] font-semibold flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            {meta.isDir ? 'Download ZIP' : 'Download'}
          </a>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 md:px-6 py-5 space-y-3.5">
        <div className="rounded-lg bg-[#0C0C0E] border border-[#1D1D22] p-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <FileIcon category={meta.isDir ? 'folder' : 'other'} size="md" />
            <div className="min-w-0">
              <h1 className="text-[14px] font-semibold truncate">{meta.label}</h1>
              <p className="font-mono-code text-[10.5px] text-zinc-500 mt-0.5">
                Shared by {meta.createdByName} · {entries.length} item(s) · Direct Play + HLS Fallback
              </p>
            </div>
          </div>
          {subPath !== '/' && (
            <button
              onClick={() => {
                const parts = subPath.split('/').filter(Boolean);
                parts.pop();
                navigateSub(parts.length ? '/' + parts.join('/') : '/');
              }}
              className="h-7 px-2.5 rounded-md bg-[#111114] border border-[#26262E] text-[11px] font-medium flex items-center gap-1 shrink-0"
            >
              <ArrowLeft className="w-3 h-3" /> Up
            </button>
          )}
        </div>

        <div className="rounded-lg bg-[#0C0C0E] border border-[#1D1D22] overflow-hidden">
          <div className="px-4 h-7 bg-[#09090B] border-b border-[#1D1D22] flex items-center justify-between font-mono-code text-[9.5px] font-semibold tracking-wider text-zinc-500 uppercase">
            <span>Shared Item</span>
            <span>Actions</span>
          </div>
          <div className="divide-y divide-[#15151A]">
            {entries.map((e) => (
              <div key={e.path} className="px-4 py-2 flex items-center justify-between gap-3 hover:bg-[#141419] transition-colors">
                <div
                  onClick={() => (e.isDir ? navigateSub(e.path) : setPreviewEntry(e))}
                  className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                >
                  <FileIcon category={e.category} ext={e.ext} size="xs" />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-zinc-100 truncate">{e.name}</div>
                    <div className="font-mono-code text-[10px] text-zinc-500">
                      {e.isDir ? 'Folder' : formatBytes(e.size)}
                      {e.category === 'video' ? ' · Direct Play' : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {e.isDir ? (
                    <button
                      onClick={() => navigateSub(e.path)}
                      className="h-7 px-2.5 rounded-md bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-[11px] font-medium"
                    >
                      Open →
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={() => setPreviewEntry(e)}
                        className={`h-7 px-2.5 rounded-md text-[11px] font-semibold flex items-center gap-1 ${
                          e.category === 'video'
                            ? 'bg-[#FAFAFA] hover:bg-[#E4E4E7] text-[#09090B]'
                            : 'bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-zinc-200'
                        }`}
                      >
                        {e.category === 'video' ? <Play className="w-3 h-3 fill-current" /> : <Eye className="w-3 h-3" />}
                        {e.category === 'video' ? 'Play' : 'Preview'}
                      </button>
                      <a
                        href={api.publicShareRawUrl(token, e.path, true)}
                        className="h-7 px-2.5 rounded-md bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-[11px] font-medium text-zinc-200 flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" />
                        <span className="hidden sm:inline">Download</span>
                      </a>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </main>

      <footer className="py-3 px-6 border-t border-[#1D1D22] bg-[#0C0C0E] text-center font-mono-code text-[10px] text-zinc-600">
        Powered by Filger · Strict Share Sandbox · Read-Only
      </footer>

      <PreviewModal
        publicShareToken={token}
        entry={previewEntry}
        siblings={entries}
        onClose={() => setPreviewEntry(null)}
        onSelectEntry={(next) => setPreviewEntry(next)}
      />
    </div>
  );
}
