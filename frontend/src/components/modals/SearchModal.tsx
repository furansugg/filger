import { useEffect, useState } from 'react';
import { Search, X } from 'lucide-react';
import { api } from '../../api/client';
import type { SearchResult } from '../../api/types';
import { formatBytes } from '../../utils/format';
import { FileIcon } from '../common/FileIcon';

interface SearchModalProps {
  open: boolean;
  onClose: () => void;
  onSelectResult: (res: SearchResult) => void;
}

export function SearchModal({ open, onClose, onSelectResult }: SearchModalProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    if (!query.trim() && category === 'all') {
      setResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.search({ q: query.trim(), category });
        setResults(res.results || []);
      } catch {
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [open, query, category]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-start justify-center pt-16 p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden flex flex-col max-h-[75vh]">
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-blue-400 shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files across all accessible mounts..."
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <button onClick={onClose} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] overflow-x-auto">
          {(['all', 'video', 'image', 'code', 'pdf', 'archive', 'audio'] as const).map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold capitalize border ${
                category === cat
                  ? 'bg-[var(--bg-selected)] text-blue-400 border-blue-500/50'
                  : 'bg-[var(--bg-shell)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {loading ? (
            <div className="p-8 text-center text-xs text-[var(--text-muted)]">Searching sandboxed mounts...</div>
          ) : results.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--text-muted)]">
              {query.trim() || category !== 'all'
                ? 'No matching files found.'
                : 'Type a filename or pick a file type filter above.'}
            </div>
          ) : (
            results.map((r) => (
              <button
                key={`${r.mountId}:${r.entry.path}`}
                onClick={() => {
                  onSelectResult(r);
                  onClose();
                }}
                className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl hover:bg-[var(--bg-hover)] text-left"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <FileIcon category={r.entry.category} ext={r.entry.ext} size="sm" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--text-primary)] truncate">{r.entry.name}</div>
                    <div className="text-[11px] font-mono-code text-[var(--text-muted)] truncate">
                      {r.mountName} • {r.entry.path}
                    </div>
                  </div>
                </div>
                <span className="font-mono-code text-[11px] text-[var(--text-muted)] shrink-0">
                  {r.entry.isDir ? 'Folder' : formatBytes(r.entry.size)}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
