import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  DownloadCloud,
  Film,
  Globe,
  Keyboard,
  Loader2,
  MonitorPlay,
  Play,
  Power,
  RefreshCw,
  Send,
  ShieldCheck,
  ShieldOff,
  Subtitles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type { Mount, VPSBrowserMediaItem, VPSBrowserSessionInfo, VPSBrowserStatus } from '../../api/types';
import { useExplorerStore } from '../../stores/explorerStore';
import { useToastStore } from '../../stores/toastStore';
import { formatBytes } from '../../utils/format';

interface VPSBrowserModalProps {
  open: boolean;
  mounts: Mount[];
  defaultMount: string;
  defaultPath: string;
  initialUrl?: string;
  onClose: () => void;
  onDownloadQueued?: () => void;
}

interface ClickRipple {
  id: number;
  pctX: number;
  pctY: number;
}

const SPECIAL_KEYS = new Set([
  'Enter',
  'Backspace',
  'Tab',
  'Escape',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  ' ',
]);

function formatIdle(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

export function VPSBrowserModal({
  open,
  mounts,
  defaultMount,
  defaultPath,
  initialUrl = '',
  onClose,
  onDownloadQueued,
}: VPSBrowserModalProps) {
  const pushToast = useToastStore((s) => s.push);
  const upsertDownload = useExplorerStore((s) => s.upsertDownload);

  const writableMounts = useMemo(
    () => mounts.filter((m) => !m.readOnly && (m.permissions ? m.permissions.write : true)),
    [mounts],
  );

  const [status, setStatus] = useState<VPSBrowserStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [session, setSession] = useState<VPSBrowserSessionInfo | null>(null);
  const [items, setItems] = useState<VPSBrowserMediaItem[]>([]);
  const [selectedSubIds, setSelectedSubIds] = useState<Set<string>>(new Set());
  const [sentIds, setSentIds] = useState<Set<string>>(new Set());
  const [sendingId, setSendingId] = useState<string | null>(null);

  const [urlInput, setUrlInput] = useState(initialUrl);
  const [launching, setLaunching] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [navBusy, setNavBusy] = useState(false);
  const [blockPopups, setBlockPopups] = useState(true);
  const [copiedCmd, setCopiedCmd] = useState(false);

  // Destination controls
  const [destMount, setDestMount] = useState(defaultMount || writableMounts[0]?.id || '');
  const [destDir, setDestDir] = useState(defaultPath || '/');
  const [engine, setEngine] = useState<'auto' | 'ytdlp' | 'ffmpeg'>('auto');
  const [includeCookies, setIncludeCookies] = useState(true);
  const [customFilename, setCustomFilename] = useState('');

  // Interactive viewport state
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [ripples, setRipples] = useState<ClickRipple[]>([]);
  const [typeBoxText, setTypeBoxText] = useState('');
  const [viewportFocused, setViewportFocused] = useState(false);

  const frameUrlRef = useRef<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const wheelAccumRef = useRef<{ dx: number; dy: number; x: number; y: number; timer: number | null }>({
    dx: 0,
    dy: 0,
    x: 640,
    y: 360,
    timer: null,
  });
  const urlInputFocusedRef = useRef(false);

  useEffect(() => {
    if (!destMount && writableMounts.length > 0) {
      setDestMount(defaultMount || writableMounts[0].id);
    }
  }, [defaultMount, destMount, writableMounts]);

  useEffect(() => {
    if (open && initialUrl) {
      setUrlInput(initialUrl);
    }
  }, [open, initialUrl]);

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await api.vpsBrowserStatus();
      setStatus(res.status);
      if (res.status.session) {
        setSession(res.status.session);
        setBlockPopups(res.status.session.blockPopups);
        if (res.status.session.url && !urlInputFocusedRef.current) {
          setUrlInput(res.status.session.url);
        }
      } else {
        setSession(null);
      }
    } catch (err) {
      pushToast('VPS Browser status check failed', 'error', err instanceof Error ? err.message : '');
    } finally {
      setLoadingStatus(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (!open) return;
    refreshStatus();
  }, [open, refreshStatus]);

  // Clean up object URL on unmount or close
  const replaceFrameBlob = useCallback((blob: Blob) => {
    const nextUrl = URL.createObjectURL(blob);
    const prev = frameUrlRef.current;
    frameUrlRef.current = nextUrl;
    setFrameUrl(nextUrl);
    if (prev) URL.revokeObjectURL(prev);
  }, []);

  useEffect(() => {
    return () => {
      if (frameUrlRef.current) {
        URL.revokeObjectURL(frameUrlRef.current);
        frameUrlRef.current = null;
      }
    };
  }, []);

  // Reactive JPEG frame streaming loop while session is active
  useEffect(() => {
    if (!open || !session?.id) return;
    let cancelled = false;
    let seq = 0;
    const ctrl = new AbortController();

    const loop = async () => {
      while (!cancelled) {
        try {
          const res = await fetch(`/api/v1/vps-browser/frame?since=${seq}`, {
            credentials: 'include',
            signal: ctrl.signal,
            cache: 'no-store',
          });
          if (cancelled) break;
          if (res.status === 200) {
            const nextSeq = Number(res.headers.get('X-Frame-Seq') || '0');
            if (nextSeq > seq) seq = nextSeq;
            const blob = await res.blob();
            if (!cancelled && blob.size > 0) {
              replaceFrameBlob(blob);
            }
          } else if (res.status === 204) {
            // Unchanged screen; immediately long-poll next change.
            continue;
          } else if (res.status === 404) {
            // Session expired or stopped on server.
            setSession(null);
            break;
          } else {
            await new Promise((r) => setTimeout(r, 700));
          }
        } catch {
          if (cancelled) break;
          await new Promise((r) => setTimeout(r, 700));
        }
      }
    };

    loop();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [open, session?.id, replaceFrameBlob]);

  // Live media + session metadata polling (1.2s)
  const fetchMediaNow = useCallback(async () => {
    try {
      const res = await api.vpsBrowserMedia();
      setSession(res.session);
      setBlockPopups(res.session.blockPopups);
      if (res.session.url && !urlInputFocusedRef.current) {
        setUrlInput(res.session.url);
      }
      const list = res.items || [];
      setItems(list);

      // Auto-select detected subtitles (.ass/.ssa preferred) when first discovered
      const subs = list.filter((i) => i.category === 'subtitle');
      setSelectedSubIds((prev) => {
        const valid = new Set(subs.map((s) => s.id));
        const next = new Set(Array.from(prev).filter((id) => valid.has(id)));
        if (next.size === 0 && subs.length > 0) {
          const assSubs = subs.filter((s) => s.ext === 'ass' || s.ext === 'ssa');
          const pick = assSubs.length > 0 ? assSubs.slice(0, 4) : subs.slice(0, 4);
          for (const s of pick) next.add(s.id);
        }
        return next;
      });
    } catch {
      // ignore transient errors
    }
  }, []);

  useEffect(() => {
    if (!open || !session?.id) return;
    fetchMediaNow();
    const timer = window.setInterval(fetchMediaNow, 1200);
    return () => window.clearInterval(timer);
  }, [open, session?.id, fetchMediaNow]);

  const handleStart = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setLaunching(true);
    try {
      const res = await api.vpsBrowserStart({
        url: urlInput.trim(),
        blockPopups,
      });
      setStatus(res.status);
      setSession(res.session);
      setItems([]);
      setSentIds(new Set());
      setSelectedSubIds(new Set());
      pushToast('VPS Browser launched', 'success', 'Click Play on the video — streams will appear on the right.');
    } catch (err) {
      pushToast('Failed to start VPS Browser', 'error', err instanceof Error ? err.message : '');
    } finally {
      setLaunching(false);
    }
  };

  const handleStop = async (closeAfter = false) => {
    setStopping(true);
    try {
      await api.vpsBrowserStop();
      setSession(null);
      setItems([]);
      if (frameUrlRef.current) {
        URL.revokeObjectURL(frameUrlRef.current);
        frameUrlRef.current = null;
      }
      setFrameUrl(null);
      if (closeAfter) {
        onClose();
      } else {
        pushToast('VPS Browser stopped', 'info', 'Chromium process closed and RAM freed.');
        refreshStatus();
      }
    } catch (err) {
      if (closeAfter) onClose();
      else pushToast('Failed to stop VPS Browser', 'error', err instanceof Error ? err.message : '');
    } finally {
      setStopping(false);
    }
  };

  const handleCloseModal = () => {
    if (session) {
      handleStop(true);
    } else {
      onClose();
    }
  };

  const handleNavigate = async (e?: React.FormEvent, action?: 'back' | 'forward' | 'reload') => {
    if (e) e.preventDefault();
    if (!session) {
      handleStart();
      return;
    }
    setNavBusy(true);
    try {
      const res = await api.vpsBrowserNavigate(action ? { action } : { url: urlInput.trim() });
      setSession(res.session);
      if (!action) {
        setItems([]);
        setSentIds(new Set());
        setSelectedSubIds(new Set());
      }
      setTimeout(fetchMediaNow, 800);
    } catch (err) {
      pushToast('Navigation failed', 'error', err instanceof Error ? err.message : '');
    } finally {
      setNavBusy(false);
    }
  };

  const handleToggleBlockPopups = async () => {
    const next = !blockPopups;
    setBlockPopups(next);
    if (!session) return;
    try {
      const res = await api.vpsBrowserSettings({ blockPopups: next });
      setSession(res.session);
    } catch (err) {
      pushToast('Failed to update popup blocker', 'error', err instanceof Error ? err.message : '');
    }
  };

  const mapPointerCoords = (clientX: number, clientY: number) => {
    const el = imgRef.current;
    if (!el || !session) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const pctX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const pctY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return {
      x: Math.round(pctX * session.width),
      y: Math.round(pctY * session.height),
      pctX: pctX * 100,
      pctY: pctY * 100,
    };
  };

  const triggerRipple = (pctX: number, pctY: number) => {
    const id = Date.now() + Math.random();
    setRipples((prev) => [...prev.slice(-4), { id, pctX, pctY }]);
    setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 450);
  };

  const handleViewportClick = async (e: React.MouseEvent) => {
    viewportRef.current?.focus();
    const pt = mapPointerCoords(e.clientX, e.clientY);
    if (!pt) return;
    triggerRipple(pt.pctX, pt.pctY);
    try {
      await api.vpsBrowserInput({ type: 'click', x: pt.x, y: pt.y });
      setTimeout(fetchMediaNow, 750);
    } catch {
      // ignore if session closed
    }
  };

  const handleViewportDblClick = async (e: React.MouseEvent) => {
    const pt = mapPointerCoords(e.clientX, e.clientY);
    if (!pt) return;
    try {
      await api.vpsBrowserInput({ type: 'dblclick', x: pt.x, y: pt.y });
    } catch {
      // ignore
    }
  };

  const handleViewportContextMenu = async (e: React.MouseEvent) => {
    e.preventDefault();
    const pt = mapPointerCoords(e.clientX, e.clientY);
    if (!pt) return;
    triggerRipple(pt.pctX, pt.pctY);
    try {
      await api.vpsBrowserInput({ type: 'rightclick', x: pt.x, y: pt.y });
    } catch {
      // ignore
    }
  };

  const handleViewportWheel = (e: React.WheelEvent) => {
    const pt = mapPointerCoords(e.clientX, e.clientY);
    if (!pt) return;
    const acc = wheelAccumRef.current;
    acc.dx += e.deltaX;
    acc.dy += e.deltaY;
    acc.x = pt.x;
    acc.y = pt.y;
    if (acc.timer !== null) return;
    acc.timer = window.setTimeout(async () => {
      const dx = acc.dx;
      const dy = acc.dy;
      const x = acc.x;
      const y = acc.y;
      acc.dx = 0;
      acc.dy = 0;
      acc.timer = null;
      try {
        await api.vpsBrowserInput({ type: 'wheel', x, y, deltaX: dx, deltaY: dy });
      } catch {
        // ignore
      }
    }, 120);
  };

  const handleViewportKeyDown = async (e: React.KeyboardEvent) => {
    if (!session) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (SPECIAL_KEYS.has(e.key)) {
      e.preventDefault();
      try {
        await api.vpsBrowserInput({ type: 'key', key: e.key === ' ' ? 'Space' : e.key });
      } catch {
        // ignore
      }
      return;
    }
    if (e.key.length === 1) {
      e.preventDefault();
      try {
        await api.vpsBrowserInput({ type: 'text', text: e.key });
      } catch {
        // ignore
      }
    }
  };

  const handleSendTextBox = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !typeBoxText) return;
    const text = typeBoxText;
    setTypeBoxText('');
    try {
      await api.vpsBrowserInput({ type: 'text', text });
    } catch (err) {
      pushToast('Failed to send text', 'error', err instanceof Error ? err.message : '');
    }
  };

  const handleClearMedia = async () => {
    try {
      await api.vpsBrowserClearMedia();
      setItems([]);
      setSelectedSubIds(new Set());
      setSentIds(new Set());
    } catch {
      // ignore
    }
  };

  const handleQueueDownload = async (item: VPSBrowserMediaItem, pairSubs: boolean) => {
    if (!destMount) {
      pushToast('Select a destination mount first', 'error');
      return;
    }
    setSendingId(item.id);
    try {
      const subIds = pairSubs ? Array.from(selectedSubIds) : [];
      const res = await api.vpsBrowserDownload({
        itemId: item.id,
        mount: destMount,
        targetDir: destDir.trim() || '/',
        filename: customFilename.trim() || (pairSubs ? item.suggestedName : item.filename),
        engine: pairSubs ? engine : 'http',
        includeCookies,
        subtitleIds: subIds,
      });
      for (const t of res.downloads || []) {
        upsertDownload(t);
      }
      setSentIds((prev) => new Set(prev).add(item.id));
      const subNote = subIds.length > 0 ? ` (+${subIds.length} subtitle)` : '';
      pushToast('Queued on VPS', 'success', `${res.download?.filename || item.suggestedName}${subNote}`);
      onDownloadQueued?.();
    } catch (err) {
      pushToast('Download failed', 'error', err instanceof Error ? err.message : '');
    } finally {
      setSendingId(null);
    }
  };

  if (!open) return null;

  const videos = items.filter((i) => i.category !== 'subtitle');
  const subs = items.filter((i) => i.category === 'subtitle');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCloseModal();
      }}
    >
      <div className="w-full max-w-[1440px] h-[94vh] flex flex-col rounded-lg bg-[var(--bg-sidebar)] border border-[var(--border-strong)] shadow-2xl overflow-hidden">
        {/* Top Browser Chrome */}
        <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 mr-1">
            <div className="w-6.5 h-6.5 rounded-[5px] bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent)] shrink-0">
              <MonitorPlay className="w-3.5 h-3.5" />
            </div>
            <div className="hidden sm:block leading-tight">
              <div className="text-xs font-bold text-[var(--text-primary)]">VPS Browser</div>
              <div className="text-[10px] text-[var(--text-muted)]">
                {session
                  ? `Live • ${status?.browserName || 'Chromium'} • Idle ${formatIdle(session.idleRemainSec)}`
                  : status?.available
                    ? `Ready (${status.browserName})`
                    : 'Browser Not Installed'}
              </div>
            </div>
          </div>

          {/* Nav Controls */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!session || navBusy}
              onClick={() => handleNavigate(undefined, 'back')}
              title="Back"
              className="p-1.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] disabled:opacity-40"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!session || navBusy}
              onClick={() => handleNavigate(undefined, 'forward')}
              title="Forward"
              className="p-1.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] disabled:opacity-40"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!session || navBusy}
              onClick={() => handleNavigate(undefined, 'reload')}
              title="Reload"
              className="p-1.5 rounded-lg bg-[var(--bg-shell)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${navBusy ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Address Bar */}
          <form onSubmit={handleNavigate} className="flex-1 min-w-[200px] flex items-center gap-1.5">
            <div className="flex-1 flex items-center gap-2 h-7.5 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] focus-within:border-[var(--accent)]">
              <Globe className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <input
                type="text"
                value={urlInput}
                onFocus={() => {
                  urlInputFocusedRef.current = true;
                }}
                onBlur={() => {
                  urlInputFocusedRef.current = false;
                }}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Enter webpage URL (e.g. https://streaming-site.com/watch/...)"
                className="flex-1 min-w-0 bg-transparent text-xs font-mono-code text-[var(--text-primary)] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={launching || navBusy || !status?.available}
              className="h-7.5 px-2.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
            >
              {launching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3 h-3" />}
              {session ? 'Go' : 'Launch'}
            </button>
          </form>

          {/* Popup Blocker & Stop Controls */}
          <button
            type="button"
            onClick={handleToggleBlockPopups}
            title="Automatically close popup/ad tabs opened when clicking video players"
            className={`h-8 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1.5 shrink-0 ${
              blockPopups
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                : 'bg-[var(--bg-shell)] border-[var(--border-strong)] text-[var(--text-muted)]'
            }`}
          >
            {blockPopups ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldOff className="w-3.5 h-3.5" />}
            <span className="hidden md:inline">Block Popups</span>
            {session && session.blockedPopups > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/25 text-[10px] font-bold">
                {session.blockedPopups}
              </span>
            )}
          </button>

          {session && (
            <button
              type="button"
              disabled={stopping}
              onClick={() => handleStop(false)}
              title="Stop headless browser and free VPS RAM (queued downloads keep running)"
              className="h-8 px-2.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 text-[11px] font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Power className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Stop</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleCloseModal}
            title="Stop VPS Browser & Close"
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main Split Body: Left Viewport + Right Captured Media Panel */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Left: Interactive Remote Viewport */}
          <div className="flex-1 min-w-0 min-h-[260px] flex flex-col bg-[#050507] border-b lg:border-b-0 lg:border-r border-[var(--border-subtle)] overflow-hidden">
            {loadingStatus && !status ? (
              <div className="flex-1 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                Checking server browser availability...
              </div>
            ) : !status?.available ? (
              <div className="flex-1 flex items-center justify-center p-6">
                <div className="max-w-md w-full rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-5 space-y-3 text-center">
                  <div className="w-11 h-11 mx-auto rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                    <Terminal className="w-5 h-5" />
                  </div>
                  <h4 className="text-sm font-bold text-[var(--text-primary)]">Chromium Not Installed on Server</h4>
                  <p className="text-xs text-[var(--text-muted)]">
                    Install Chromium (or Google Chrome) on your VPS to enable the built-in interactive VPS Browser. Filger auto-detects it without needing Docker or VNC.
                  </p>
                  <div className="flex items-center gap-2 rounded-xl bg-[var(--bg-shell)] border border-[var(--border-subtle)] px-3 py-2 text-left">
                    <code className="flex-1 text-[11px] font-mono-code text-emerald-400 truncate">
                      {status?.installHint || 'sudo apt update && sudo apt install -y chromium'}
                    </code>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(status?.installHint || 'sudo apt update && sudo apt install -y chromium');
                          setCopiedCmd(true);
                          setTimeout(() => setCopiedCmd(false), 1800);
                        } catch {
                          // ignore
                        }
                      }}
                      className="px-2 py-1 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--accent)] inline-flex items-center gap-1 shrink-0"
                    >
                      {copiedCmd ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedCmd ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Or point <code className="font-mono-code text-sky-400">FILGER_BROWSER_PATH</code> to any Chromium/Chrome/Edge binary, then click Refresh.
                  </p>
                  <button
                    type="button"
                    onClick={refreshStatus}
                    className="h-7.5 px-3 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Re-check Browser
                  </button>
                </div>
              </div>
            ) : !session ? (
              <div className="flex-1 flex items-center justify-center p-6">
                <div className="max-w-lg w-full rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-5 space-y-3.5 text-center">
                  <div className="w-10 h-10 mx-auto rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent)]">
                    <MonitorPlay className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h4 className="text-sm font-bold text-[var(--text-primary)]">
                      Interactive VPS Browser + Media Sniffer
                    </h4>
                    <p className="text-xs text-[var(--text-muted)]">
                      Opens pages directly from your <strong>VPS IP</strong> using {status.browserName}. Click Play inside embedded players so IP-locked <code className="font-mono-code text-sky-400">.m3u8</code> / <code className="font-mono-code text-sky-400">.mpd</code> streams &amp; <code className="font-mono-code text-purple-300">.ass</code> subtitles download <strong>100% via VPS bandwidth</strong>.
                    </p>
                  </div>
                  <form onSubmit={handleStart} className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://example.com/watch/episode-1"
                      className="flex-1 h-8.5 px-3 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] focus:border-[var(--accent)] text-xs font-mono-code text-[var(--text-primary)] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={launching}
                      className="h-8.5 px-3.5 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 shrink-0"
                    >
                      {launching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                      Launch VPS Browser
                    </button>
                  </form>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Uses 0 MB RAM when closed • Auto-closes after {Math.round((status.idleTimeoutSec || 300) / 60)} min idle.
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* Live Clickable 16:9 Screen */}
                <div
                  ref={viewportRef}
                  tabIndex={0}
                  onFocus={() => setViewportFocused(true)}
                  onBlur={() => setViewportFocused(false)}
                  onKeyDown={handleViewportKeyDown}
                  className={`flex-1 min-h-0 flex items-center justify-center p-2 outline-none overflow-hidden relative ${
                    viewportFocused ? 'ring-1 ring-inset ring-blue-500/40' : ''
                  }`}
                >
                  <div className="relative w-full max-h-full aspect-video bg-black rounded-lg overflow-hidden border border-white/10 shadow-xl flex items-center justify-center">
                    {frameUrl ? (
                      <img
                        ref={imgRef}
                        src={frameUrl}
                        alt="VPS Browser Viewport"
                        draggable={false}
                        onClick={handleViewportClick}
                        onDoubleClick={handleViewportDblClick}
                        onContextMenu={handleViewportContextMenu}
                        onWheel={handleViewportWheel}
                        className="w-full h-full object-fill select-none cursor-pointer"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-2 text-xs text-slate-400">
                        <Loader2 className="w-5 h-5 animate-spin text-[var(--accent)]" />
                        <span>Rendering page on VPS...</span>
                      </div>
                    )}

                    {/* Click Ripple Feedback */}
                    {ripples.map((r) => (
                      <span
                        key={r.id}
                        style={{ left: `${r.pctX}%`, top: `${r.pctY}%` }}
                        className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 border-blue-400 bg-blue-400/20 animate-ping"
                      />
                    ))}
                  </div>
                </div>

                {/* Bottom Keyboard & Quick Type Bar */}
                <div className="px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/70 flex flex-wrap items-center gap-2">
                  <form onSubmit={handleSendTextBox} className="flex-1 min-w-[180px] flex items-center gap-1.5">
                    <Keyboard className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    <input
                      type="text"
                      value={typeBoxText}
                      onChange={(e) => setTypeBoxText(e.target.value)}
                      placeholder="Type & send text to focused field on VPS screen..."
                      className="flex-1 min-w-0 h-7 px-2 rounded-md bg-[var(--bg-shell)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="submit"
                      disabled={!typeBoxText}
                      className="h-7 px-2.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11px] font-semibold text-[var(--text-secondary)] disabled:opacity-40 inline-flex items-center gap-1"
                    >
                      <Send className="w-3 h-3" />
                      Type
                    </button>
                    <button
                      type="button"
                      onClick={() => api.vpsBrowserInput({ type: 'key', key: 'Enter' }).catch(() => {})}
                      className="h-7 px-2 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11px] font-semibold text-[var(--text-secondary)]"
                    >
                      Enter
                    </button>
                  </form>
                  <span className="text-[10.5px] text-[var(--text-muted)] hidden xl:inline">
                    Click Play on the video — streams captured automatically on the right.
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Right: Live Detected Streams & Subtitles Grabber Sidebar */}
          <div className="w-full lg:w-[370px] xl:w-[400px] shrink-0 flex flex-col bg-[var(--bg-sidebar)]/50 min-h-0 max-h-[44vh] lg:max-h-none">
            {/* Destination Config */}
            <div className="p-3 border-b border-[var(--border-subtle)] space-y-2 bg-[var(--bg-elevated)]/50">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
                  <DownloadCloud className="w-3.5 h-3.5 text-[var(--accent)]" />
                  Captured Media ({items.length})
                </span>
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearMedia}
                    className="text-[11px] text-[var(--text-muted)] hover:text-rose-300 inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    Clear
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={destMount}
                  onChange={(e) => setDestMount(e.target.value)}
                  className="h-7.5 px-2 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                >
                  {writableMounts.length === 0 ? (
                    <option value="">No writable mount</option>
                  ) : (
                    writableMounts.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))
                  )}
                </select>
                <input
                  type="text"
                  value={destDir}
                  onChange={(e) => setDestDir(e.target.value)}
                  placeholder="/Movies"
                  className="h-7.5 px-2 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-xs font-mono-code text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div className="flex items-center gap-2 text-[11px]">
                <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeCookies}
                    onChange={(e) => setIncludeCookies(e.target.checked)}
                    className="accent-blue-500"
                  />
                  Cookies/Auth
                </label>
                <select
                  value={engine}
                  onChange={(e) => setEngine(e.target.value as 'auto' | 'ytdlp' | 'ffmpeg')}
                  className="ml-auto h-7 px-2 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] text-[11px] text-[var(--text-secondary)]"
                >
                  <option value="auto">Engine: Auto</option>
                  <option value="ytdlp">Engine: yt-dlp</option>
                  <option value="ffmpeg">Engine: FFmpeg</option>
                </select>
              </div>

              <input
                type="text"
                value={customFilename}
                onChange={(e) => setCustomFilename(e.target.value)}
                placeholder="Optional custom filename (leave blank for auto title)"
                className="w-full h-7 px-2 rounded-md bg-[var(--bg-shell)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            {/* Scrollable Media + Subtitles List */}
            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {items.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] p-5 text-center space-y-1.5 text-xs text-[var(--text-muted)]">
                  <Film className="w-5 h-5 mx-auto text-[var(--text-muted)]/60" />
                  <div className="font-semibold text-[var(--text-secondary)]">No streams captured yet</div>
                  <p className="text-[11px]">
                    {session
                      ? 'Click Play on the video in the VPS screen. HLS (.m3u8), DASH (.mpd), MP4, and .ass/.vtt subtitles will appear here.'
                      : 'Launch the VPS Browser on the left to sniff streams directly from your VPS IP.'}
                  </p>
                </div>
              ) : (
                <>
                  {/* Videos & Streams */}
                  {videos.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center justify-between">
                        <span>Videos &amp; Streams</span>
                        <span>{videos.length}</span>
                      </div>
                      {videos.map((item) => {
                        const isSent = sentIds.has(item.id);
                        const isBusy = sendingId === item.id;
                        const subCount = selectedSubIds.size;
                        return (
                          <div
                            key={item.id}
                            className="rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] p-2 space-y-1.5"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[var(--text-primary)] truncate" title={item.url}>
                                {item.suggestedName || item.filename}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10px]">
                                <span
                                  className={`px-1.5 py-0.5 rounded font-bold ${
                                    item.format === 'HLS' || item.format === 'DASH'
                                      ? 'bg-blue-500/20 text-blue-300'
                                      : item.category === 'audio'
                                        ? 'bg-emerald-500/20 text-emerald-300'
                                        : 'bg-indigo-500/20 text-indigo-300'
                                  }`}
                                >
                                  {item.format}
                                </span>
                                {item.quality && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">
                                    {item.quality}
                                  </span>
                                )}
                                {(item.hasReferer || item.hasOrigin) && (
                                  <span
                                    title={item.refererPreview || 'Referer captured'}
                                    className="px-1.5 py-0.5 rounded bg-slate-500/20 text-slate-300 font-semibold"
                                  >
                                    {item.hasCookie ? 'REF+CK' : 'REF'}
                                  </span>
                                )}
                                {item.size > 0 && <span className="text-[var(--text-muted)]">{formatBytes(item.size)}</span>}
                                <span className="text-[var(--text-muted)] truncate max-w-[140px]">{item.host}</span>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={isBusy || !destMount}
                              onClick={() => handleQueueDownload(item, true)}
                              className={`w-full h-7 rounded-lg text-[11px] font-bold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 ${
                                isSent
                                  ? 'bg-emerald-600/25 border border-emerald-500/40 text-emerald-300'
                                  : 'bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)]'
                              }`}
                            >
                              {isBusy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : isSent ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <DownloadCloud className="w-3 h-3" />
                              )}
                              {isSent
                                ? 'Queued on VPS!'
                                : subCount > 0
                                  ? `Download to Filger (+${subCount} sub)`
                                  : 'Download to Filger'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Subtitles */}
                  {subs.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center justify-between">
                        <span className="inline-flex items-center gap-1">
                          <Subtitles className="w-3 h-3 text-purple-400" />
                          Subtitles (Auto-Pair)
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const allSel = subs.every((s) => selectedSubIds.has(s.id));
                            setSelectedSubIds(allSel ? new Set() : new Set(subs.map((s) => s.id)));
                          }}
                          className="text-[var(--accent)] hover:underline normal-case font-semibold"
                        >
                          Toggle all
                        </button>
                      </div>
                      {subs.map((sub) => {
                        const checked = selectedSubIds.has(sub.id);
                        return (
                          <div
                            key={sub.id}
                            className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-2 flex items-center gap-2"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setSelectedSubIds((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(sub.id);
                                  else next.delete(sub.id);
                                  return next;
                                });
                              }}
                              className="accent-purple-500 shrink-0"
                            />
                            <div className="flex-1 min-w-0">
                              <div className="text-[11px] font-semibold text-[var(--text-primary)] truncate" title={sub.url}>
                                {sub.filename}
                              </div>
                              <div className="flex items-center gap-1.5 mt-0.5 text-[10px]">
                                <span
                                  className={`px-1.5 py-0.5 rounded font-bold ${
                                    sub.ext === 'ass' || sub.ext === 'ssa'
                                      ? 'bg-purple-500/25 text-purple-200'
                                      : 'bg-sky-500/20 text-sky-300'
                                  }`}
                                >
                                  {sub.format}
                                </span>
                                {sub.lang && sub.lang !== 'und' && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">
                                    {sub.lang.toUpperCase()}
                                  </span>
                                )}
                                <span className="text-[var(--text-muted)] truncate">{sub.host}</span>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={sendingId === sub.id || !destMount}
                              onClick={() => handleQueueDownload(sub, false)}
                              className="px-2 py-1 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[10px] font-semibold text-[var(--text-secondary)] shrink-0"
                            >
                              Save
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
