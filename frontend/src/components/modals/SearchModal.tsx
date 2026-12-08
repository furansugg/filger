import { useEffect, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { api } from '../../api/client';
import type { SearchResult } from '../../api/types';
import { formatBytes } from '../../utils/format';
import { FileIcon } from '../common/FileIcon';

interface SearchModalProps {
  open: boolean;
  onClose: () => void;
  onSelectResult: (res: SearchResult) => void;
}

const CATEGORIES = ['all', 'video', 'image', 'code', 'pdf', 'archive', 'audio'] as const;

export function SearchModal({ open, onClose, onSelectResult }: SearchModalProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('all');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown' && results.length > 0) {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % results.length);
      } else if (e.key === 'ArrowUp' && results.length > 0) {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + results.length) % results.length);
      } else if (e.key === 'Enter' && results[activeIdx]) {
        e.preventDefault();
        onSelectResult(results[activeIdx]);
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, results, activeIdx, onSelectResult]);

  useEffect(() => {
    if (!open) return;
    if (!query.trim() && category === 'all') {
      setResults([]);
      setActiveIdx(0);
      return;
    }
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.search({ q: query.trim(), category });
        setResults(res.results || []);
        setActiveIdx(0);
      } catch {
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [open, query, category]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-start justify-center pt-16 sm:pt-24 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[600px] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-sidebar)] shadow-2xl overflow-hidden flex flex-col max-h-[72vh] relative"
      >
        {/* Subtle 1px Neon Top Accent Line */}
        <div className="h-px w-full bg-[var(--accent)]/55 shrink-0" />

        {/* Search Input Bar */}
        <div className="flex items-center gap-2.5 px-3.5 h-11 border-b border-[var(--border-subtle)] shrink-0">
          <Search className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files across all sandboxed mounts..."
            className="flex-1 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <button
            onClick={onClose}
            className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-strong)] font-mono-code text-[9.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            Esc
          </button>
        </div>

        {/* Compact Filter Bar */}
        <div className="flex items-center gap-1 px-3 h-[34px] border-b border-[var(--border-subtle)] bg-[var(--bg-shell)] overflow-x-auto shrink-0">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`px-2 py-0.5 rounded-[4px] text-[10.5px] font-medium capitalize transition-colors shrink-0 ${
                category === cat
                  ? 'bg-[var(--cta-bg)] text-[var(--cta-fg)] font-semibold'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {cat === 'pdf' ? 'PDF' : cat}
            </button>
          ))}
        </div>

        {/* Results List */}
        <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
          {loading ? (
            <div className="p-8 text-center font-mono-code text-[11px] text-[var(--text-muted)]">
              Searching sandboxed mounts...
            </div>
          ) : results.length === 0 ? (
            <div className="p-8 text-center text-[11.5px] text-[var(--text-muted)]">
              {query.trim() || category !== 'all'
                ? 'No matching files found.'
                : 'Type a filename or select a file category filter above.'}
            </div>
          ) : (
            <>
              <div className="px-2 py-1 font-mono-code text-[9.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                Matching Files ({results.length})
              </div>
              {results.map((r, idx) => {
                const isAct = idx === activeIdx;
                return (
                  <button
                    key={`${r.mountId}:${r.entry.path}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      onSelectResult(r);
                      onClose();
                    }}
                    className={`relative w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-md text-left transition-colors ${
                      isAct
                        ? 'bg-[var(--bg-selected)] border border-[var(--accent-border)]'
                        : 'hover:bg-[var(--bg-hover)] border border-transparent'
                    }`}
                  >
                    {isAct && (
                      <span className="pointer-events-none absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r bg-[var(--accent)]" />
                    )}
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileIcon category={r.entry.category} ext={r.entry.ext} size="xs" />
                      <div className="min-w-0">
                        <div className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                          {r.entry.name}
                        </div>
                        <div
                          className={`text-[10px] font-mono-code truncate ${
                            isAct ? 'text-[var(--accent)]/85' : 'text-[var(--text-muted)]'
                          }`}
                        >
                          {r.mountName} · {r.entry.path}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`font-mono-code text-[10.5px] shrink-0 flex items-center gap-1.5 ${
                        isAct ? 'text-[var(--accent)] font-semibold' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {r.entry.isDir ? 'Folder' : formatBytes(r.entry.size)}
                      {isAct && <CornerDownLeft className="w-3 h-3" />}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>

        {/* Footer Keyboard Hints */}
        <div className="px-3.5 h-7 border-t border-[var(--border-subtle)] bg-[var(--bg-shell)] flex items-center justify-between font-mono-code text-[9.5px] text-[var(--text-muted)] shrink-0">
          <span>↑↓ Navigate · ↵ Open / Play · Esc Close</span>
          <span>Filger ⌘K</span>
        </div>
      </div>
    </div>
  );
}
