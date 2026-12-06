import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowLeft, Download, Eye, Folder, Lock, Play } from 'lucide-react';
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
      <div className="min-h-screen bg-[#0D1017] text-slate-300 flex items-center justify-center text-sm">
        Loading shared link...
      </div>
    );
  }

  if (pageErr || !meta) {
    return (
      <div className="min-h-screen bg-[#0D1017] text-white flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-2xl border border-[#2E3952] bg-[#131722] p-8 text-center space-y-3">
          <div className="text-lg font-bold text-rose-400">Share Link Unavailable</div>
          <p className="text-xs text-slate-400">{pageErr || 'This link may have expired or been revoked.'}</p>
        </div>
      </div>
    );
  }

  if (!unlocked) {
    return (
      <div className="min-h-screen bg-[#090C12] flex items-center justify-center p-4 relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_30%,rgba(124,58,237,0.18),transparent_60%)] pointer-events-none" />
        <div className="relative w-full max-w-md rounded-2xl border border-[#2E3952] bg-[#131722] p-8 shadow-2xl space-y-5">
          <div className="flex flex-col items-center text-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-purple-500/15 border border-purple-500/40 flex items-center justify-center text-purple-300">
              <Lock className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-100">Protected Shared {meta.isDir ? 'Folder' : 'File'}</h1>
              <p className="text-xs text-slate-400 mt-1">{meta.label}</p>
            </div>
          </div>

          <div className="rounded-xl bg-[#0D1017] border border-[#232B3E] px-3.5 py-2.5 flex items-center justify-between text-xs">
            <span className="text-slate-400">Shared by {meta.createdByName}</span>
            <span className="font-mono-code text-amber-300 font-semibold">{formatExpiryRemaining(meta.expiresAt)}</span>
          </div>

          <form onSubmit={handleUnlock} className="space-y-4">
            {unlockErr && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-500/40 px-3 py-2 text-xs text-rose-300">
                {unlockErr}
              </div>
            )}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-300">Share Link Password</label>
              <input
                type="password"
                required
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password to unlock..."
                className="w-full h-10 px-3.5 rounded-xl bg-[#0D1017] border border-[#2E3952] focus:border-purple-500 text-sm text-white focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="w-full h-11 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:brightness-110 text-white text-sm font-bold"
            >
              Unlock & Open
            </button>
          </form>

          <p className="text-center text-[11px] text-slate-500">
            Isolated read-only sandbox • No Filger account required
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0F131C] text-slate-100 flex flex-col">
      {/* Branded Public Top Bar */}
      <header className="h-16 px-4 md:px-8 bg-[#131722] border-b border-[#232B3E] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-indigo-500 flex items-center justify-center shrink-0">
            <Folder className="w-4 h-4 text-white fill-white" />
          </div>
          <span className="font-bold text-base">Filger</span>
          <span className="hidden sm:inline-flex px-2.5 py-0.5 rounded-full bg-[#1A2D4D] border border-blue-500/50 text-blue-300 text-[11px] font-semibold">
            Public Share • Read-Only
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden md:inline-flex px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-xs font-semibold">
            {formatExpiryRemaining(meta.expiresAt)}
            {meta.maxDownloads > 0 ? ` • ${meta.downloadCount}/${meta.maxDownloads} downloads` : ''}
          </span>
          <a
            href={meta.isDir ? api.publicShareZipUrl(token) : api.publicShareRawUrl(token, '/', true)}
            className="h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            {meta.isDir ? 'Download All (ZIP)' : 'Download File'}
          </a>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 md:px-8 py-8 space-y-5">
        <div className="rounded-2xl bg-[#131722] border border-[#232B3E] p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <FileIcon category={meta.isDir ? 'folder' : 'other'} size="lg" />
            <div className="min-w-0">
              <h1 className="text-lg font-bold truncate">{meta.label}</h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Shared by {meta.createdByName} • {entries.length} item(s) • Adaptive Multi-Resolution Streaming Enabled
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
              className="px-3 py-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] text-xs font-semibold flex items-center gap-1.5 shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Up
            </button>
          )}
        </div>

        <div className="rounded-2xl bg-[#131722] border border-[#232B3E] overflow-hidden">
          <div className="px-5 py-3 bg-[#0D1017] border-b border-[#232B3E] flex items-center justify-between text-[10px] font-bold tracking-wider text-slate-500 uppercase">
            <span>Shared Item Name</span>
            <span>Actions</span>
          </div>
          <div className="divide-y divide-[#1E2538]">
            {entries.map((e) => (
              <div key={e.path} className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#181E2C]/60">
                <div
                  onClick={() => (e.isDir ? navigateSub(e.path) : setPreviewEntry(e))}
                  className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer"
                >
                  <FileIcon category={e.category} ext={e.ext} size="md" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white truncate">{e.name}</div>
                    <div className="text-[11px] font-mono-code text-slate-400">
                      {e.isDir ? 'Folder' : formatBytes(e.size)}
                      {e.category === 'video' ? ' • 1080p / 720p / 480p / 360p HLS' : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {e.isDir ? (
                    <button
                      onClick={() => navigateSub(e.path)}
                      className="px-3 py-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538] text-xs font-semibold"
                    >
                      Open Folder →
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={() => setPreviewEntry(e)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                          e.category === 'video'
                            ? 'bg-blue-600 hover:bg-blue-500 text-white'
                            : 'bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538] text-slate-200'
                        }`}
                      >
                        {e.category === 'video' ? <Play className="w-3.5 h-3.5 fill-white" /> : <Eye className="w-3.5 h-3.5" />}
                        {e.category === 'video' ? 'Stream Video' : 'Preview'}
                      </button>
                      <a
                        href={api.publicShareRawUrl(token, e.path, true)}
                        className="px-3 py-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538] text-xs font-semibold text-slate-200 flex items-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" />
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

      <footer className="py-4 px-6 border-t border-[#232B3E] bg-[#0D1017] text-center text-[11px] text-slate-500">
        Powered by Filger • Strict Share Sandbox (Isolated from Host OS) • Secured via HTTPS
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
