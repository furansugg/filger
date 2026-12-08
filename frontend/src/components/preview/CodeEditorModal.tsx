import { useCallback, useEffect, useMemo, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { yaml } from '@codemirror/lang-yaml';
import { oneDark } from '@codemirror/theme-one-dark';
import { FileCode2, Save, WrapText, X } from 'lucide-react';
import { api } from '../../api/client';
import type { FileEntry, TextFileContent } from '../../api/types';
import { useToastStore } from '../../stores/toastStore';
import { formatBytes } from '../../utils/format';

interface CodeEditorModalProps {
  mountId: string;
  entry: FileEntry | null;
  siblings: FileEntry[];
  onClose: () => void;
  onSelectEntry: (entry: FileEntry) => void;
  onSaved: () => void;
}

export function CodeEditorModal({
  mountId,
  entry,
  siblings,
  onClose,
  onSelectEntry,
  onSaved,
}: CodeEditorModalProps) {
  const pushToast = useToastStore((s) => s.push);
  const [fileData, setFileData] = useState<TextFileContent | null>(null);
  const [content, setContent] = useState('');
  const [canWrite, setCanWrite] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [wordWrap, setWordWrap] = useState(true);

  const editableSiblings = useMemo(
    () => siblings.filter((s) => !s.isDir && ['code', 'text', 'subtitle'].includes(s.category)),
    [siblings],
  );

  useEffect(() => {
    if (!entry) return;
    let alive = true;
    setLoading(true);
    setError('');
    api
      .readText(mountId, entry.path)
      .then((res) => {
        if (!alive) return;
        setFileData(res.file);
        setContent(res.file.content);
        setCanWrite(res.permissions.write);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : 'Unable to open file in editor');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [mountId, entry]);

  const dirty = fileData !== null && content !== fileData.content;

  const handleSave = useCallback(async () => {
    if (!entry || !fileData || !canWrite || saving) return;
    setSaving(true);
    try {
      const res = await api.writeText({
        mount: mountId,
        path: entry.path,
        content,
        etag: fileData.etag,
      });
      setFileData(res.file);
      setContent(res.file.content);
      pushToast('File saved', 'success', entry.name);
      onSaved();
    } catch (err) {
      pushToast('Save failed', 'error', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setSaving(false);
    }
  }, [entry, fileData, canWrite, saving, mountId, content, pushToast, onSaved]);

  useEffect(() => {
    if (!entry) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (!dirty || window.confirm('Discard unsaved changes?')) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [entry, dirty, handleSave, onClose]);

  const extensions = useMemo(() => {
    const lang = fileData?.language || 'plaintext';
    switch (lang) {
      case 'javascript':
        return [javascript({ jsx: true })];
      case 'typescript':
        return [javascript({ jsx: true, typescript: true })];
      case 'json':
        return [json()];
      case 'markdown':
        return [markdown()];
      case 'python':
        return [python()];
      case 'html':
        return [html()];
      case 'css':
        return [css()];
      case 'yaml':
        return [yaml()];
      default:
        return [];
    }
  }, [fileData?.language]);

  if (!entry) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-5">
      <div className="w-full max-w-6xl h-[86vh] rounded-xl border border-[#2A2A32] bg-[#09090B] shadow-2xl overflow-hidden flex flex-col text-zinc-100">
        <div className="h-px w-full bg-[#00E599]/50 shrink-0" />
        {/* Compact 42px Header */}
        <div className="h-[42px] px-3.5 bg-[#0C0C0E] border-b border-[#1D1D22] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-6 h-6 rounded-[5px] bg-sky-500/12 border border-sky-500/25 flex items-center justify-center text-sky-400 shrink-0">
              <FileCode2 className="w-3.5 h-3.5" />
            </div>
            <span className="text-[12.5px] font-semibold truncate">{entry.name}</span>
            {dirty && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/12 border border-amber-500/30 text-amber-300 font-mono-code text-[9.5px] font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                MODIFIED
              </span>
            )}
            {!canWrite && fileData && (
              <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 font-mono-code text-[9.5px] font-semibold">
                RO
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setWordWrap((w) => !w)}
              className={`hidden sm:flex h-6.5 px-2 rounded-[5px] border text-[11px] font-medium items-center gap-1 ${
                wordWrap
                  ? 'bg-[#0B1A15] border-[#00E599]/40 text-[#00E599]'
                  : 'bg-[#111114] border-[#26262E] text-zinc-400'
              }`}
            >
              <WrapText className="w-3 h-3" />
              Wrap: {wordWrap ? 'ON' : 'OFF'}
            </button>

            {canWrite && (
              <button
                onClick={handleSave}
                disabled={!dirty || saving}
                className="h-6.5 px-2.5 rounded-[5px] bg-[#FAFAFA] hover:bg-[#E4E4E7] disabled:opacity-35 text-[#09090B] text-[11px] font-semibold flex items-center gap-1"
              >
                <Save className="w-3 h-3" />
                {saving ? 'Saving...' : 'Save (Ctrl+S)'}
              </button>
            )}

            <button
              onClick={() => {
                if (!dirty || window.confirm('Discard unsaved changes?')) onClose();
              }}
              className="w-6.5 h-6.5 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-zinc-400 hover:text-zinc-100 flex items-center justify-center"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Body Split */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Sibling Text Files Sidebar */}
          {editableSiblings.length > 1 && (
            <aside className="hidden md:flex w-48 shrink-0 flex-col bg-[#0C0C0E] border-r border-[#1D1D22] p-2 overflow-y-auto gap-0.5">
              <div className="px-2 pb-1 font-mono-code text-[9.5px] font-semibold tracking-wider text-zinc-500 uppercase">
                Folder Files
              </div>
              {editableSiblings.map((sib) => {
                const active = sib.path === entry.path;
                return (
                  <button
                    key={sib.path}
                    onClick={() => {
                      if (active) return;
                      if (!dirty || window.confirm('Discard unsaved changes?')) onSelectEntry(sib);
                    }}
                    className={`w-full text-left px-2 h-7 rounded-[5px] font-mono-code text-[11px] truncate transition-colors ${
                      active
                        ? 'bg-[#0B1A15] border border-[#00E599]/35 text-[#00E599] font-semibold'
                        : 'text-zinc-400 hover:bg-[#16161B] hover:text-zinc-200 border border-transparent'
                    }`}
                  >
                    {active ? '● ' : '  '}
                    {sib.name}
                  </button>
                );
              })}
            </aside>
          )}

          {/* CodeMirror 6 Canvas */}
          <div className="flex-1 min-w-0 overflow-auto bg-[#09090B]">
            {loading ? (
              <div className="h-full flex items-center justify-center font-mono-code text-[11px] text-zinc-500">
                Loading file contents...
              </div>
            ) : error ? (
              <div className="h-full flex items-center justify-center p-6 text-xs text-rose-400">{error}</div>
            ) : (
              <CodeMirror
                value={content}
                height="100%"
                theme={oneDark}
                readOnly={!canWrite}
                extensions={extensions}
                onChange={(val) => setContent(val)}
                basicSetup={{
                  lineNumbers: true,
                  highlightActiveLine: true,
                  foldGutter: true,
                  autocompletion: true,
                  searchKeymap: true,
                }}
                className="h-full text-[12.5px] font-mono-code"
              />
            )}
          </div>
        </div>

        {/* Compact 26px Status Bar */}
        <div className="h-[26px] px-3.5 bg-[#0C0C0E] border-t border-[#1D1D22] flex items-center justify-between text-[10px] font-mono-code shrink-0">
          <span className="text-[#00E599] truncate">
            ● Optimistic Lock (ETag OK) · UTF-8 · {(fileData?.language || 'text').toUpperCase()}
          </span>
          <span className="text-zinc-500">
            {formatBytes(content.length)} · {content.split('\n').length} lines
          </span>
        </div>
      </div>
    </div>
  );
}
