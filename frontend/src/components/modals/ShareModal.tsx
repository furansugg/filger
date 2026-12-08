import { useState } from 'react';
import { Check, Copy, Link2, Lock, X } from 'lucide-react';
import { api } from '../../api/client';
import type { FileEntry, ShareLink } from '../../api/types';
import { useToastStore } from '../../stores/toastStore';

interface ShareModalProps {
  mountId: string;
  entry: FileEntry | null;
  onClose: () => void;
  onCreated: () => void;
}

export function ShareModal({ mountId, entry, onClose, onCreated }: ShareModalProps) {
  const pushToast = useToastStore((s) => s.push);
  const [label, setLabel] = useState(entry?.name || '');
  const [password, setPassword] = useState('');
  const [expiresHours, setExpiresHours] = useState(168);
  const [maxDownloads, setMaxDownloads] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<ShareLink | null>(null);
  const [copied, setCopied] = useState(false);

  if (!entry) return null;

  const shareUrl = created ? `${window.location.origin}/s/${created.token}` : '';

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await api.createShare({
        mount: mountId,
        path: entry.path,
        label: label.trim() || entry.name,
        password: password.trim() || undefined,
        expiresHours,
        maxDownloads,
      });
      setCreated(res.share);
      onCreated();
      pushToast('Public share link created', 'success');
    } catch (err) {
      pushToast('Failed to create share link', 'error', err instanceof Error ? err.message : '');
    } finally {
      setSubmitting(false);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      pushToast('Copy failed', 'error');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-lg border border-[var(--border-strong)] bg-[var(--bg-sidebar)] shadow-2xl overflow-hidden"
      >
        <div className="h-px w-full bg-[var(--accent)]/55" />
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-md bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent)] shrink-0">
              <Link2 className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-[13px] font-semibold text-[var(--text-primary)] leading-tight">
                Create Public Share Link
              </h3>
              <p className="text-[10.5px] font-mono-code text-[var(--text-muted)] truncate">{entry.name}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {created ? (
          <div className="p-4 space-y-3.5">
            <div className="rounded-md bg-[var(--bg-selected)] border border-[var(--accent-border)] p-3 space-y-2">
              <div className="font-mono-code text-[10.5px] font-semibold text-[var(--accent)] uppercase tracking-wider">
                ● Share Link Active
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  readOnly
                  value={shareUrl}
                  className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] font-mono-code text-[11px] text-[var(--text-primary)] focus:outline-none"
                />
                <button
                  onClick={copyLink}
                  className="h-8 px-2.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[11px] font-semibold flex items-center gap-1"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="font-mono-code text-[10px] text-[var(--text-secondary)]">
                Read-only sandbox · {created.hasPassword ? 'Password protected' : 'Open link'} · Direct Play enabled
              </p>
            </div>
            <div className="flex justify-end gap-1.5">
              <a
                href={shareUrl}
                target="_blank"
                rel="noreferrer"
                className="h-7.5 px-3 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center"
              >
                Open Preview
              </a>
              <button
                onClick={onClose}
                className="h-7.5 px-3.5 rounded-md bg-[var(--cta-bg)] text-[var(--cta-fg)] text-[11.5px] font-semibold"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreate} className="p-4 space-y-3">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">Display Title</label>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={entry.name}
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] focus:border-[var(--accent)] text-[12px] text-[var(--text-primary)] focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)] flex items-center gap-1">
                <Lock className="w-3 h-3 text-violet-400" /> Password Protection (Optional, min 6 chars)
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Leave blank for open link"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] focus:border-[var(--accent)] text-[12px] text-[var(--text-primary)] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">Expiration</label>
                <select
                  value={expiresHours}
                  onChange={(e) => setExpiresHours(Number(e.target.value))}
                  className="w-full h-8 px-2 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-[11.5px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                >
                  <option value={24}>24 Hours</option>
                  <option value={168}>7 Days (Recommended)</option>
                  <option value={720}>30 Days</option>
                  <option value={0}>Never expires</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">Max Downloads (0 = ∞)</label>
                <input
                  type="number"
                  min={0}
                  value={maxDownloads}
                  onChange={(e) => setMaxDownloads(Math.max(0, Number(e.target.value)))}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] font-mono-code text-[11.5px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-1.5 pt-1.5">
              <button
                type="button"
                onClick={onClose}
                className="h-7.5 px-3 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="h-7.5 px-3.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[11.5px] font-semibold disabled:opacity-45"
              >
                {submitting ? 'Generating...' : 'Generate Share Link'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
