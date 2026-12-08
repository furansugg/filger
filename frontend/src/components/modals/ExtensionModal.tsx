import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Globe,
  KeyRound,
  Loader2,
  Plus,
  Puzzle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type { APIToken } from '../../api/types';
import { useToastStore } from '../../stores/toastStore';
import { formatDate } from '../../utils/format';

interface ExtensionModalProps {
  open: boolean;
  defaultMount: string;
  defaultPath: string;
  onClose: () => void;
}

function encodeQuickConnect(payload: { url: string; token: string; mount?: string; dir?: string }): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `filger-connect:${b64}`;
}

export function ExtensionModal({ open, defaultMount, defaultPath, onClose }: ExtensionModalProps) {
  const pushToast = useToastStore((s) => s.push);
  const [browserTab, setBrowserTab] = useState<'chromium' | 'firefox'>('chromium');
  const [tokens, setTokens] = useState<APIToken[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(false);
  const [tokenName, setTokenName] = useState('Browser Grabber');
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [createdTokenId, setCreatedTokenId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const serverOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const loadTokens = async () => {
    setLoadingTokens(true);
    try {
      const res = await api.listApiTokens();
      setTokens(res.tokens || []);
    } catch (err) {
      pushToast('Failed to load API tokens', 'error', err instanceof Error ? err.message : '');
    } finally {
      setLoadingTokens(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setCreatedSecret(null);
    setCreatedTokenId(null);
    loadTokens();
  }, [open]);

  if (!open) return null;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      pushToast('Clipboard copy failed', 'error');
    }
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await api.createApiToken(tokenName.trim() || 'Browser Grabber');
      setCreatedSecret(res.secret);
      setCreatedTokenId(res.token.id);
      setTokens((prev) => [res.token, ...prev]);
      pushToast('API token created', 'success', 'Copy the Quick-Connect code into your browser extension.');
    } catch (err) {
      pushToast('Token creation failed', 'error', err instanceof Error ? err.message : '');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    setRevokingId(id);
    try {
      await api.revokeApiToken(id);
      setTokens((prev) => prev.filter((t) => t.id !== id));
      if (id === createdTokenId) {
        setCreatedSecret(null);
        setCreatedTokenId(null);
      }
      pushToast('API token revoked', 'success');
    } catch (err) {
      pushToast('Failed to revoke token', 'error', err instanceof Error ? err.message : '');
    } finally {
      setRevokingId(null);
    }
  };

  const quickConnectCode = createdSecret
    ? encodeQuickConnect({
        url: serverOrigin,
        token: createdSecret,
        mount: defaultMount || '',
        dir: defaultPath || '/',
      })
    : '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-3 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-lg bg-[var(--bg-sidebar)] border border-[var(--border-strong)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 bg-[var(--bg-sidebar)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-md bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent)] shrink-0">
              <Puzzle className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-[var(--text-primary)] truncate">
                Filger Browser Extension (Media Grabber)
              </h3>
              <p className="text-[11px] text-[var(--text-muted)] truncate">
                Auto-detect HLS, DASH, MP4 videos &amp; .ass/.vtt/.srt subtitles on any webpage and send to this server.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Step 1: Download Extension Package */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                1. Download Extension Package
              </h4>
              <div className="inline-flex rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setBrowserTab('chromium')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    browserTab === 'chromium'
                      ? 'bg-[var(--cta-bg)] text-[var(--cta-fg)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Chrome / Edge / Brave
                </button>
                <button
                  type="button"
                  onClick={() => setBrowserTab('firefox')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    browserTab === 'firefox'
                      ? 'bg-[var(--cta-bg)] text-[var(--cta-fg)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Firefox
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <a
                href={api.extensionZipUrl('chromium')}
                download="filger-extension-chromium.zip"
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-[var(--accent-soft)] hover:brightness-110 border border-[var(--accent-border)] text-[var(--accent)] transition-all"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">Chrome / Edge / Brave</div>
                  <div className="text-[11px] text-[var(--text-muted)]">Manifest V3 (.zip)</div>
                </div>
                <Download className="w-4 h-4 shrink-0 text-[var(--accent)]" />
              </a>

              <a
                href={api.extensionZipUrl('firefox')}
                download="filger-extension-firefox.zip"
                className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-indigo-300 transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[var(--text-primary)]">Firefox (109+)</div>
                  <div className="text-[11px] text-[var(--text-muted)]">Gecko MV3 (.zip)</div>
                </div>
                <Download className="w-4 h-4 shrink-0 text-indigo-400" />
              </a>
            </div>

            <div className="rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] p-3 text-[11.5px] text-[var(--text-secondary)] space-y-1">
              {browserTab === 'chromium' ? (
                <ol className="list-decimal list-inside space-y-1">
                  <li>Extract <code className="font-mono-code text-sky-400">filger-extension-chromium.zip</code> into a folder.</li>
                  <li>Open <code className="font-mono-code text-sky-400">chrome://extensions</code> (or <code className="font-mono-code text-sky-400">edge://extensions</code> / <code className="font-mono-code text-sky-400">brave://extensions</code>) and enable <strong>Developer mode</strong>.</li>
                  <li>Click <strong>Load unpacked</strong>, select the extracted folder, then pin <strong>Filger Media Grabber</strong>.</li>
                </ol>
              ) : (
                <ol className="list-decimal list-inside space-y-1">
                  <li>Extract <code className="font-mono-code text-sky-400">filger-extension-firefox.zip</code> into a folder.</li>
                  <li>Open <code className="font-mono-code text-sky-400">about:debugging#/runtime/this-firefox</code> and click <strong>Load Temporary Add-on...</strong></li>
                  <li>Select <code className="font-mono-code text-sky-400">manifest.json</code> inside the folder, then click <strong>Enable Sniffing</strong> inside the popup if prompted.</li>
                </ol>
              )}
            </div>
          </section>

          {/* Step 2: Generate API Token & Quick-Connect */}
          <section className="space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-amber-400" />
              2. Connect Extension via Personal API Token
            </h4>

            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Globe className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                <span className="text-[var(--text-muted)] shrink-0">Server URL:</span>
                <code className="font-mono-code text-[var(--text-primary)] truncate">{serverOrigin}</code>
              </div>
              <button
                type="button"
                onClick={() => copyText('url', serverOrigin)}
                className="px-2 py-1 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--accent)] flex items-center gap-1 shrink-0"
              >
                {copiedKey === 'url' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedKey === 'url' ? 'Copied' : 'Copy'}
              </button>
            </div>

            <form onSubmit={handleCreateToken} className="flex gap-2">
              <input
                type="text"
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder="Token label (e.g. Chrome Laptop, Firefox Desktop)"
                className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] focus:border-[var(--accent)] text-xs text-[var(--text-primary)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={creating}
                className="px-3 h-8 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
              >
                {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                Generate Token
              </button>
            </form>

            {createdSecret && (
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/35 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    Token Ready — Save It Now (Shown Once)
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText('quick', quickConnectCode)}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs"
                  >
                    {copiedKey === 'quick' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'quick' ? 'Copied Quick-Connect!' : 'Copy Quick-Connect Code'}
                  </button>
                </div>

                <p className="text-[11px] text-emerald-200/80">
                  Paste the Quick-Connect Code into <strong>Extension &rarr; Settings &rarr; Quick-Connect Code</strong> to auto-fill Server URL, Token, and default mount in one click.
                </p>

                <div className="flex items-center gap-2 rounded-lg bg-black/30 border border-emerald-500/25 px-2.5 py-2">
                  <code className="flex-1 text-[11px] font-mono-code text-emerald-200 truncate">
                    {createdSecret}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyText('secret', createdSecret)}
                    className="px-2 py-1 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 text-[11px] font-semibold text-emerald-200 inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedKey === 'secret' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedKey === 'secret' ? 'Copied' : 'Copy Token'}
                  </button>
                </div>
              </div>
            )}

            {/* Existing Tokens Table */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--text-muted)]">
                Active Personal API Tokens ({tokens.length})
              </div>
              {loadingTokens ? (
                <div className="py-4 text-center text-xs text-[var(--text-muted)]">Loading tokens...</div>
              ) : tokens.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] py-4 text-center text-xs text-[var(--text-muted)]">
                  No API tokens yet. Click <strong>Generate Token</strong> above to connect your browser.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {tokens.map((tok) => (
                    <div
                      key={tok.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)]"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2">
                          <span className="truncate">{tok.name}</span>
                          <code className="text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                            {tok.prefix}...
                          </code>
                        </div>
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                          Created {formatDate(tok.createdAt)}
                          {tok.lastUsedAt ? ` • Last used ${formatDate(tok.lastUsedAt)}` : ' • Never used yet'}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={revokingId === tok.id}
                        onClick={() => handleRevoke(tok.id)}
                        className="px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-50 shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>Tokens inherit your Filger folder permissions and can be revoked anytime.</span>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-primary)]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
