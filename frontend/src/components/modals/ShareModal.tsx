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
  const [expiresHours, setExpiresHours] = useState(168); // 7 days default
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
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Link2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[var(--text-primary)]">Create Public Share Link</h3>
              <p className="text-[11px] text-[var(--text-muted)] truncate max-w-[260px]">{entry.name}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        {created ? (
          <div className="p-5 space-y-4">
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3.5 space-y-2">
              <div className="text-xs font-bold text-emerald-400">Link Ready to Share</div>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={shareUrl}
                  className="flex-1 h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] font-mono-code text-xs text-[var(--text-primary)]"
                />
                <button
                  onClick={copyLink}
                  className="h-9 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Read-only sandboxed link • {created.hasPassword ? 'Password protected' : 'No password'} • Adaptive video streaming enabled
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <a
                href={shareUrl}
                target="_blank"
                rel="noreferrer"
                className="px-3.5 py-2 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)]"
              >
                Open Preview
              </a>
              <button
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreate} className="p-5 space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--text-secondary)]">Display Title</label>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={entry.name}
                className="w-full h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                <Lock className="w-3 h-3 text-purple-400" /> Password Protection (Optional, min 6 chars)
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Leave blank for open link"
                className="w-full h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[var(--text-secondary)]">Expiration</label>
                <select
                  value={expiresHours}
                  onChange={(e) => setExpiresHours(Number(e.target.value))}
                  className="w-full h-9 px-2.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                >
                  <option value={24}>24 Hours</option>
                  <option value={168}>7 Days (Recommended)</option>
                  <option value={720}>30 Days</option>
                  <option value={0}>Never expires</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[var(--text-secondary)]">Max Downloads (0 = ∞)</label>
                <input
                  type="number"
                  min={0}
                  value={maxDownloads}
                  onChange={(e) => setMaxDownloads(Math.max(0, Number(e.target.value)))}
                  className="w-full h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold disabled:opacity-50"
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
