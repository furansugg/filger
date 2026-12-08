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
      <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-main)] flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)] flex items-center gap-2">
            <Link2 className="w-4 h-4 text-[var(--accent)]" />
            Public Share Links
          </h2>
          <p className="text-[11px] text-[var(--text-muted)]">
            Read-only sandboxed share links, password locks, quotas, and revocations.
          </p>
        </div>
        <span className="font-mono-code text-[10px] text-[var(--text-muted)] shrink-0">
          {shares.filter((s) => !s.revokedAt).length} active / {shares.length} total
        </span>
      </div>

      <div className="flex-1 overflow-y-auto pb-20 md:pb-6">
        {loading ? (
          <div className="p-8 text-center font-mono-code text-[11px] text-[var(--text-muted)]">Loading share links...</div>
        ) : shares.length === 0 ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center text-[var(--text-muted)] gap-2 px-4">
            <div className="w-10 h-10 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
              <Link2 className="w-4 h-4 opacity-50" />
            </div>
            <p className="text-[13px] font-semibold text-[var(--text-primary)]">No share links yet</p>
            <p className="text-[11.5px]">Right-click any file or folder in Explorer and pick "Create Public Share".</p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]/65">
            {shares.map((sh) => {
              const revoked = !!sh.revokedAt;
              const url = `${window.location.origin}/s/${sh.token}`;
              return (
                <div
                  key={sh.id}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-2.5 transition-colors ${
                    revoked ? 'opacity-55 bg-[var(--bg-shell)]/40' : 'hover:bg-[var(--bg-hover)]/60'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">{sh.label}</span>
                      {sh.hasPassword && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded bg-violet-500/12 border border-violet-500/30 text-violet-300 font-mono-code text-[9px] font-semibold">
                          <Lock className="w-2.5 h-2.5" /> LOCKED
                        </span>
                      )}
                      {revoked ? (
                        <span className="px-1.5 py-[1px] rounded bg-rose-500/12 border border-rose-500/30 text-rose-400 font-mono-code text-[9px] font-semibold">
                          REVOKED
                        </span>
                      ) : (
                        <span className="px-1.5 py-[1px] rounded bg-amber-500/12 border border-amber-500/30 text-amber-400 font-mono-code text-[9px] font-semibold">
                          {formatExpiryRemaining(sh.expiresAt)}
                        </span>
                      )}
                    </div>
                    <div className="font-mono-code text-[10.5px] text-sky-400 truncate">
                      {sh.mountName || sh.mountId}:{sh.relPath}
                    </div>
                    <div className="font-mono-code text-[10px] text-[var(--text-muted)]">
                      Downloads: {sh.downloadCount}
                      {sh.maxDownloads > 0 ? ` / ${sh.maxDownloads}` : ' (unlimited)'} · Created by {sh.createdByName || 'User'}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!revoked && (
                      <>
                        <button
                          onClick={() => copyShareUrl(sh.token)}
                          className="h-7 px-2.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[11px] font-semibold flex items-center gap-1.5 transition-colors"
                        >
                          <Copy className="w-3 h-3" /> Copy URL
                        </button>
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="w-7 h-7 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-center"
                          title="Open public share"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </>
                    )}
                    <button
                      onClick={() => onRevoke(sh.id, revoked)}
                      className="h-7 px-2.5 rounded-md bg-rose-500/10 border border-rose-500/30 hover:bg-rose-500/20 text-rose-400 text-[11px] font-medium flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" />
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
