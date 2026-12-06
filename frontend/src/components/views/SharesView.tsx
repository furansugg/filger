import { Copy, ExternalLink, Link2, Lock, Trash2 } from 'lucide-react';
import type { ShareLink } from '../../api/types';
import { useToastStore } from '../../stores/toastStore';
import { formatExpiryRemaining } from '../../utils/format';

interface SharesViewProps {
  shares: ShareLink[];
  loading: boolean;
  onRevoke: (id: string, permanent?: boolean) => void;
}

export function SharesView({ shares, loading, onRevoke }: SharesViewProps) {
  const pushToast = useToastStore((s) => s.push);

  const copyShareUrl = async (token: string) => {
    const url = `${window.location.origin}/s/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      pushToast('Share link copied', 'success', url);
    } catch {
      pushToast('Failed to copy', 'error');
    }
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-[var(--bg-main)] overflow-hidden">
      <div className="px-4 md:px-6 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50">
        <h2 className="text-base font-bold text-[var(--text-primary)]">Public Share Links</h2>
        <p className="text-xs text-[var(--text-muted)]">
          Manage external read-only share links, password protection, download quotas, and revocations.
        </p>
      </div>

      <div className="flex-1 overflow-y-auto p-4 pb-24 md:pb-6">
        {loading ? (
          <div className="p-8 text-center text-xs text-[var(--text-muted)]">Loading share links...</div>
        ) : shares.length === 0 ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center text-[var(--text-muted)] gap-2">
            <Link2 className="w-10 h-10 opacity-30" />
            <p className="text-sm font-semibold text-[var(--text-primary)]">No share links yet</p>
            <p className="text-xs">Right-click any file or folder in Explorer and pick "Create Public Share Link".</p>
          </div>
        ) : (
          <div className="space-y-2.5 max-w-5xl mx-auto">
            {shares.map((sh) => {
              const revoked = !!sh.revokedAt;
              const url = `${window.location.origin}/s/${sh.token}`;
              return (
                <div
                  key={sh.id}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border ${
                    revoked
                      ? 'bg-[var(--bg-shell)] border-[var(--border-subtle)] opacity-60'
                      : 'bg-[var(--bg-sidebar)] border-[var(--border-subtle)]'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-[var(--text-primary)] truncate">{sh.label}</span>
                      {sh.hasPassword && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-purple-500/15 border border-purple-500/35 text-purple-300 text-[10px] font-semibold">
                          <Lock className="w-2.5 h-2.5" /> Password
                        </span>
                      )}
                      {revoked ? (
                        <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-400 text-[10px] font-semibold">
                          Revoked
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[10px] font-semibold">
                          {formatExpiryRemaining(sh.expiresAt)}
                        </span>
                      )}
                    </div>
                    <div className="font-mono-code text-[11px] text-sky-400 truncate">
                      {sh.mountName || sh.mountId} • {sh.relPath}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Downloads: {sh.downloadCount}
                      {sh.maxDownloads > 0 ? ` / ${sh.maxDownloads}` : ' (unlimited)'} • Created by {sh.createdByName || 'User'}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!revoked && (
                      <>
                        <button
                          onClick={() => copyShareUrl(sh.token)}
                          className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5"
                        >
                          <Copy className="w-3.5 h-3.5" /> Copy URL
                        </button>
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="p-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          title="Open public share"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </>
                    )}
                    <button
                      onClick={() => onRevoke(sh.id, revoked)}
                      className="px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 hover:bg-rose-500/25 text-rose-400 text-xs font-semibold flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {revoked ? 'Remove' : 'Revoke'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
