import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Globe,
  HardDrive,
  Plus,
  ScrollText,
  Shield,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { api } from '../api/client';
import type { AuditEntry, Mount, NetworkInfo, PermissionRule, User } from '../api/types';
import { useToastStore } from '../stores/toastStore';
import { formatBytes, formatDate } from '../utils/format';

export function AdminPage() {
  const nav = useNavigate();
  const pushToast = useToastStore((s) => s.push);
  const [tab, setTab] = useState<'network' | 'mounts' | 'users' | 'audit'>('network');

  const [mounts, setMounts] = useState<Mount[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [perms, setPerms] = useState<PermissionRule[]>([]);
  const [logs, setLogs] = useState<AuditEntry[]>([]);
  const [netInfo, setNetInfo] = useState<NetworkInfo | null>(null);
  const [copiedCmd, setCopiedCmd] = useState('');
  const [installingYtdlp, setInstallingYtdlp] = useState(false);

  // Mount create form
  const [mId, setMId] = useState('');
  const [mName, setMName] = useState('');
  const [mRoot, setMRoot] = useState('');
  const [mReadOnly, setMReadOnly] = useState(false);

  // User create form
  const [uName, setUName] = useState('');
  const [uDisp, setUDisp] = useState('');
  const [uPass, setUPass] = useState('');
  const [uRole, setURole] = useState<'user' | 'admin'>('user');

  // Permission rule form
  const [pUserId, setPUserId] = useState('');
  const [pMountId, setPMountId] = useState('');
  const [pSubpath, setPSubpath] = useState('/');
  const [pRead, setPRead] = useState(true);
  const [pWrite, setPWrite] = useState(false);
  const [pDelete, setPDelete] = useState(false);
  const [pShare, setPShare] = useState(true);
  const [pExtract, setPExtract] = useState(false);

  const loadAll = async () => {
    try {
      const [mRes, uRes, pRes, aRes, nRes] = await Promise.all([
        api.adminListMounts(),
        api.adminListUsers(),
        api.adminListPermissions(),
        api.adminAuditLogs({ limit: 100 }),
        api.adminNetworkInfo(),
      ]);
      setMounts(mRes.mounts || []);
      setUsers(uRes.users || []);
      setPerms(pRes.permissions || []);
      setLogs(aRes.logs || []);
      setNetInfo(nRes);
      if (!pMountId && mRes.mounts?.[0]) setPMountId(mRes.mounts[0].id);
      const firstRegular = uRes.users?.find((u) => u.role === 'user') || uRes.users?.[0];
      if (!pUserId && firstRegular) setPUserId(firstRegular.id);
    } catch (err) {
      pushToast('Failed to load admin console', 'error', err instanceof Error ? err.message : '');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const copyCmd = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmd(key);
      setTimeout(() => setCopiedCmd(''), 1800);
    } catch {
      pushToast('Copy failed', 'error');
    }
  };

  const handleCreateMount = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.adminCreateMount({
        id: mId.trim().toLowerCase(),
        name: mName.trim() || mId.trim(),
        rootPath: mRoot.trim(),
        readOnly: mReadOnly,
        followSymlinks: false,
      });
      setMId('');
      setMName('');
      setMRoot('');
      setMReadOnly(false);
      pushToast('Mount registered', 'success');
      await loadAll();
    } catch (err) {
      pushToast('Mount creation failed', 'error', err instanceof Error ? err.message : '');
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.adminCreateUser({
        username: uName.trim(),
        displayName: uDisp.trim() || uName.trim(),
        password: uPass,
        role: uRole,
      });
      setUName('');
      setUDisp('');
      setUPass('');
      pushToast('User created', 'success');
      await loadAll();
    } catch (err) {
      pushToast('Create user failed', 'error', err instanceof Error ? err.message : '');
    }
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.adminUpsertPermission({
        userId: pUserId,
        mountId: pMountId,
        subpath: pSubpath.trim() || '/',
        canRead: pRead,
        canWrite: pWrite,
        canDelete: pDelete,
        canShare: pShare,
        canExtract: pExtract,
      });
      pushToast('Permission rule saved', 'success');
      await loadAll();
    } catch (err) {
      pushToast('Save rule failed', 'error', err instanceof Error ? err.message : '');
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg-main)] text-[var(--text-primary)] flex flex-col">
      {/* Compact 44px Top Bar */}
      <header className="h-11 px-4 md:px-6 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 sticky top-0 z-20">
        <div className="flex items-center gap-2.5">
          <div className="w-6 h-6 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--accent-border)] flex items-center justify-center">
            <span className="font-mono-code text-[11px] font-bold text-[var(--accent)]">F/</span>
          </div>
          <span className="font-semibold text-[13px] tracking-tight">Filger Admin Console</span>
        </div>

        <div className="hidden md:flex items-center gap-0.5 p-0.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-subtle)]">
          {(
            [
              ['network', 'Internet & Security', Globe],
              ['mounts', `Mounts (${mounts.length})`, HardDrive],
              ['users', `Users & RBAC (${users.length})`, Users],
              ['audit', 'Audit Logs', ScrollText],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`h-6.5 px-2.5 rounded-[4px] text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
                tab === id
                  ? 'bg-[var(--bg-selected)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        <button
          onClick={() => nav('/')}
          className="h-8.5 px-3 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-semibold flex items-center gap-1.5"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Explorer
        </button>
      </header>

      {/* Mobile Tab Bar */}
      <div className="flex md:hidden items-center gap-1.5 px-3 py-2 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] overflow-x-auto">
        {(
          [
            ['network', 'Internet'],
            ['mounts', `Mounts (${mounts.length})`],
            ['users', 'Users & RBAC'],
            ['audit', 'Audit'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium shrink-0 border ${
              tab === id
                ? 'bg-[var(--bg-selected)] text-[var(--accent)] border-[var(--accent-border)] font-semibold'
                : 'bg-[var(--bg-shell)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Body */}
      <main className="flex-1 max-w-6xl w-full mx-auto p-4 md:p-6 space-y-6">
        {tab === 'network' && netInfo && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Internet Access & Media Engine */}
            <div className="rounded-lg bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[13px] font-semibold flex items-center gap-2">
                  <Globe className="w-4 h-4 text-[var(--accent)]" />
                  Internet Access & Media Engine
                </h2>
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded font-mono-code text-[10px] font-semibold border ${
                    netInfo.httpsDetected || netInfo.tailscaleDns
                      ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]'
                      : 'bg-[var(--bg-elevated)] border-[var(--border-strong)] text-[var(--text-secondary)]'
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-current" />
                  {netInfo.tailscaleDns ? 'Tailscale Detected' : netInfo.httpsDetected ? 'HTTPS Active' : 'Localhost Bound'}
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">Listen Bind Address</span>
                  <span className="font-mono-code font-bold text-sky-400">
                    {netInfo.bindAddress} {netInfo.localhostSafe ? '(Localhost Safe)' : ''}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">Detected Access URL</span>
                  <span className="font-mono-code font-bold text-emerald-400 truncate max-w-[260px]">
                    {netInfo.detectedUrl}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">Video Engine & Hardware Accel</span>
                  <span className="font-mono-code font-bold text-purple-300">
                    {netInfo.media.ffmpegReady
                      ? `FFmpeg ${netInfo.media.ffmpegVersion} • ${netInfo.media.activeEncoder}`
                      : 'Direct Play Only (FFmpeg missing)'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">Timeline Sprite Preview & .srt CC</span>
                  <span className="font-mono-code text-emerald-400">
                    {netInfo.media.trickplayEnabled ? 'Trickplay Active' : 'Unavailable'} •{' '}
                    {netInfo.media.sidecarSubtitles ? 'Subtitles ON' : 'OFF'}
                  </span>
                </div>
                {netInfo.downloader && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">Remote Downloader Engines</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono-code text-sky-400">
                        HTTP • {netInfo.downloader.ffmpegReady ? 'DASH/HLS ✓' : 'DASH/HLS ✕'} •{' '}
                        {netInfo.downloader.ytdlpReady
                          ? `yt-dlp ${netInfo.downloader.ytdlpVersion || '✓'} (${netInfo.downloader.concurrentFragments}×)`
                          : 'yt-dlp missing'}
                      </span>
                      <button
                        type="button"
                        disabled={installingYtdlp}
                        onClick={async () => {
                          setInstallingYtdlp(true);
                          try {
                            const res = await api.downloadsInstallYtdlp();
                            setNetInfo((prev) => (prev ? { ...prev, downloader: res.status } : prev));
                            pushToast('yt-dlp ready', 'success', `yt-dlp ${res.status.ytdlpVersion || 'installed'}`);
                          } catch (err) {
                            pushToast('yt-dlp install failed', 'error', err instanceof Error ? err.message : '');
                          } finally {
                            setInstallingYtdlp(false);
                          }
                        }}
                        className="px-2 py-0.5 rounded bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[10px] font-semibold disabled:opacity-50"
                      >
                        {installingYtdlp
                          ? 'Installing...'
                          : netInfo.downloader.ytdlpReady
                            ? 'Update yt-dlp'
                            : 'Install yt-dlp'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-2 pt-2">
                {(
                  [
                    ['tsServe', netInfo.commands.tailscaleServe, 'Private HTTPS VPN (Tailscale Serve)'],
                    ['tsFunnel', netInfo.commands.tailscaleFunnel, 'Public Internet HTTPS (Tailscale Funnel)'],
                    ['cf', netInfo.commands.cloudflared, 'Cloudflare Quick Tunnel (Zero Port Forward)'],
                  ] as const
                ).map(([key, cmd, hint]) => (
                  <div key={key} className="rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] p-2.5">
                    <div className="text-[10px] text-[var(--text-muted)] mb-1">{hint}</div>
                    <div className="flex items-center justify-between gap-2">
                      <code className="font-mono-code text-xs text-[var(--text-primary)] truncate">$ {cmd}</code>
                      <button
                        onClick={() => copyCmd(key, cmd)}
                        className="px-2 py-1 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--accent)] flex items-center gap-1 shrink-0"
                      >
                        {copiedCmd === key ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        {copiedCmd === key ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Security Checklist */}
            <div className="rounded-lg bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold flex items-center gap-2">
                  <Shield className="w-4 h-4 text-emerald-400" />
                  Internet Exposure Security Checklist
                </h2>
                <span className="font-mono-code text-xs font-bold text-emerald-400">
                  {netInfo.checklist.filter((c) => c.passed).length} / {netInfo.checklist.length} PASSED
                </span>
              </div>
              <div className="space-y-2.5">
                {netInfo.checklist.map((c) => (
                  <div
                    key={c.id}
                    className={`rounded-xl px-3.5 py-2.5 border text-xs flex items-start gap-2.5 ${
                      c.passed
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                        : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                    }`}
                  >
                    {c.passed ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    )}
                    <span>{c.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'mounts' && (
          <div className="space-y-5">
            <form
              onSubmit={handleCreateMount}
              className="rounded-lg bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] p-4 space-y-3.5"
            >
              <h2 className="text-sm font-bold">Register Sandboxed OS Folder Mount</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  required
                  value={mId}
                  onChange={(e) => setMId(e.target.value)}
                  placeholder="Mount Slug (e.g. media-vault)"
                  className="h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code"
                />
                <input
                  required
                  value={mName}
                  onChange={(e) => setMName(e.target.value)}
                  placeholder="Display Name (e.g. Media Vault)"
                  className="h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs"
                />
                <input
                  required
                  value={mRoot}
                  onChange={(e) => setMRoot(e.target.value)}
                  placeholder="Host OS Directory (e.g. C:\Users\...\Videos)"
                  className="h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code"
                />
              </div>
              <div className="flex items-center justify-between flex-wrap gap-3">
                <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mReadOnly}
                    onChange={(e) => setMReadOnly(e.target.checked)}
                    className="accent-blue-600"
                  />
                  Read-Only Mount (blocks write, delete, extract for everyone)
                </label>
                <button
                  type="submit"
                  className="h-8 px-3.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-xs font-semibold flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Mount
                </button>
              </div>
            </form>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {mounts.map((m) => (
                <div
                  key={m.id}
                  className="rounded-lg bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] p-3.5 flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold">{m.name}</span>
                        <span className="font-mono-code text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-shell)] text-sky-400">
                          {m.id}
                        </span>
                        {m.readOnly && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 font-bold">
                            RO
                          </span>
                        )}
                      </div>
                      <div className="font-mono-code text-[11px] text-[var(--text-muted)] break-all mt-1">
                        {m.rootPath}
                      </div>
                    </div>
                    <button
                      onClick={async () => {
                        if (!window.confirm(`Remove mount "${m.name}" from Filger? (Host files on disk are NOT deleted)`)) return;
                        await api.adminDeleteMount(m.id);
                        pushToast('Mount removed', 'success');
                        loadAll();
                      }}
                      className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  {m.disk?.totalBytes > 0 && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] font-mono-code text-[var(--text-secondary)]">
                        <span>Disk Usage</span>
                        <span>
                          {formatBytes(m.disk.usedBytes)} / {formatBytes(m.disk.totalBytes)} ({Math.round(m.disk.usedPct)}%)
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--bg-shell)] overflow-hidden">
                        <div
                          className="h-full bg-[var(--accent-bright)]"
                          style={{ width: `${Math.min(100, m.disk.usedPct)}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'users' && (
          <div className="space-y-6">
            {/* Create User */}
            <form
              onSubmit={handleCreateUser}
              className="rounded-lg bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] p-4 space-y-2.5"
            >
              <h2 className="text-sm font-bold">Create User Account</h2>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <input
                  required
                  value={uName}
                  onChange={(e) => setUName(e.target.value)}
                  placeholder="Username"
                  className="h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs"
                />
                <input
                  value={uDisp}
                  onChange={(e) => setUDisp(e.target.value)}
                  placeholder="Display Name"
                  className="h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs"
                />
                <input
                  required
                  type="password"
                  value={uPass}
                  onChange={(e) => setUPass(e.target.value)}
                  placeholder="Password (min 6 chars)"
                  className="h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs"
                />
                <div className="flex gap-2">
                  <select
                    value={uRole}
                    onChange={(e) => setURole(e.target.value as 'user' | 'admin')}
                    className="h-9 px-2.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs flex-1"
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                  <button
                    type="submit"
                    className="h-8 px-3.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-xs font-semibold"
                  >
                    + Add
                  </button>
                </div>
              </div>
            </form>

            {/* Grant Per-Folder Permission Rule */}
            <form
              onSubmit={handleAddRule}
              className="rounded-lg bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] p-4 space-y-2.5"
            >
              <div>
                <h2 className="text-sm font-bold">Grant Granular Per-Folder RBAC Rule</h2>
                <p className="text-xs text-[var(--text-muted)]">
                  Deny-by-default for non-admin users with longest-prefix subpath matching.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select
                  value={pUserId}
                  onChange={(e) => setPUserId(e.target.value)}
                  className="h-9 px-2.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.username} ({u.role})
                    </option>
                  ))}
                </select>
                <select
                  value={pMountId}
                  onChange={(e) => setPMountId(e.target.value)}
                  className="h-9 px-2.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs"
                >
                  {mounts.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.id})
                    </option>
                  ))}
                </select>
                <input
                  value={pSubpath}
                  onChange={(e) => setPSubpath(e.target.value)}
                  placeholder="Subpath (e.g. / or /movies/2026)"
                  className="h-9 px-3 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code"
                />
              </div>
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center flex-wrap gap-4 text-xs">
                  {(
                    [
                      ['Read', pRead, setPRead],
                      ['Write', pWrite, setPWrite],
                      ['Delete', pDelete, setPDelete],
                      ['Share', pShare, setPShare],
                      ['Extract', pExtract, setPExtract],
                    ] as const
                  ).map(([lbl, checked, setter]) => (
                    <label key={lbl} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => setter(e.target.checked)}
                        className="accent-blue-600"
                      />
                      {lbl}
                    </label>
                  ))}
                </div>
                <button
                  type="submit"
                  className="h-8 px-3.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-xs font-semibold"
                >
                  Save Folder Rule
                </button>
              </div>
            </form>

            {/* RBAC Matrix Table */}
            <div className="rounded-lg bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[var(--bg-shell)] border-b border-[var(--border-subtle)] text-[10px] font-bold uppercase text-[var(--text-muted)]">
                  <tr>
                    <th className="px-4 py-3">User</th>
                    <th className="px-4 py-3">Mount / Subpath</th>
                    <th className="px-3 py-3 text-center">Read</th>
                    <th className="px-3 py-3 text-center">Write</th>
                    <th className="px-3 py-3 text-center">Delete</th>
                    <th className="px-3 py-3 text-center">Share</th>
                    <th className="px-3 py-3 text-center">Extract</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {perms.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-6 text-center text-[var(--text-muted)]">
                        No custom user rules yet (Admins automatically have full access to all mounts).
                      </td>
                    </tr>
                  ) : (
                    perms.map((r) => (
                      <tr key={r.id} className="hover:bg-[var(--bg-hover)]/40">
                        <td className="px-4 py-3 font-semibold">{r.username}</td>
                        <td className="px-4 py-3 font-mono-code text-sky-400">
                          {r.mountId} {r.subpath}
                        </td>
                        {[r.canRead, r.canWrite, r.canDelete, r.canShare, r.canExtract].map((flag, i) => (
                          <td key={i} className="px-3 py-3 text-center font-bold">
                            {flag ? <span className="text-emerald-400">✓</span> : <span className="text-[var(--text-muted)]">—</span>}
                          </td>
                        ))}
                        <td className="px-4 py-3 text-right">
                          <button
                            onClick={async () => {
                              await api.adminDeletePermission(r.id);
                              loadAll();
                            }}
                            className="text-rose-400 hover:underline font-semibold"
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'audit' && (
          <div className="rounded-2xl bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[var(--bg-shell)] border-b border-[var(--border-subtle)] text-[10px] font-bold uppercase text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">IP</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Target</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {logs.map((l) => (
                  <tr key={l.id} className="hover:bg-[var(--bg-hover)]/40">
                    <td className="px-4 py-2.5 text-[var(--text-muted)] whitespace-nowrap">{formatDate(l.createdAt)}</td>
                    <td className="px-4 py-2.5 font-semibold">{l.username || 'guest'}</td>
                    <td className="px-4 py-2.5 font-mono-code text-[11px]">{l.ipAddress}</td>
                    <td className="px-4 py-2.5 font-mono-code text-sky-400">{l.action}</td>
                    <td className="px-4 py-2.5 font-mono-code text-[11px] truncate max-w-xs">
                      {l.mountId ? `${l.mountId}:${l.targetPath}` : l.details || '—'}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          l.status === 'ok'
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-rose-500/15 text-rose-400'
                        }`}
                      >
                        {l.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
