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
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-6">
      <div className="w-full max-w-6xl h-[86vh] rounded-2xl border border-[#2E3952] bg-[#0B0E14] shadow-2xl overflow-hidden flex flex-col text-white">
        {/* Header */}
        <div className="h-14 px-4 bg-[#131722] border-b border-[#232B3E] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
              <FileCode2 className="w-4 h-4" />
            </div>
            <span className="text-sm font-bold truncate">{entry.name}</span>
            {dirty && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[11px] font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                Unsaved changes
              </span>
            )}
            {!canWrite && fileData && (
              <span className="px-2 py-0.5 rounded-full bg-slate-700/60 text-slate-300 text-[10px] font-semibold">
                Read-Only
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setWordWrap((w) => !w)}
              className={`hidden sm:flex px-2.5 py-1.5 rounded-lg border text-xs items-center gap-1.5 ${
                wordWrap
                  ? 'bg-[#1A2D4D] border-blue-500/50 text-blue-300'
                  : 'bg-[#181E2C] border-[#2E3952] text-slate-300'
              }`}
            >
              <WrapText className="w-3.5 h-3.5" />
              Wrap: {wordWrap ? 'ON' : 'OFF'}
            </button>

            {canWrite && (
              <button
                onClick={handleSave}
                disabled={!dirty || saving}
                className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save (Ctrl+S)'}
              </button>
            )}

            <button
              onClick={() => {
                if (!dirty || window.confirm('Discard unsaved changes?')) onClose();
              }}
              className="p-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538] text-slate-300"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body Split */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Sibling Text Files Sidebar */}
          {editableSiblings.length > 1 && (
            <aside className="hidden md:flex w-52 shrink-0 flex-col bg-[#111520] border-r border-[#232B3E] p-3 overflow-y-auto gap-1">
              <div className="px-2 pb-1 text-[10px] font-bold tracking-widest text-slate-500 uppercase">
                Folder Text Files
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
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg font-mono-code text-xs truncate transition-colors ${
                      active
                        ? 'bg-[#1A2D4D] border border-blue-500/60 text-white font-bold'
                        : 'text-slate-400 hover:bg-[#181E2C] hover:text-slate-200'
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
          <div className="flex-1 min-w-0 overflow-auto bg-[#0B0E14]">
            {loading ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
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
                className="h-full text-[13px] font-mono-code"
              />
            )}
          </div>
        </div>

        {/* Status Bar */}
        <div className="h-9 px-4 bg-[#131722] border-t border-[#232B3E] flex items-center justify-between text-[11px] font-mono-code shrink-0">
          <span className="text-emerald-400 truncate">
            ● Optimistic Lock (ETag OK) • UTF-8 • {(fileData?.language || 'text').toUpperCase()}
          </span>
          <span className="text-slate-400">
            {formatBytes(content.length)} • {content.split('\n').length} lines
          </span>
        </div>
      </div>
    </div>
  );
}
