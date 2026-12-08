import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

interface NameDialogProps {
  open: boolean;
  title: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: (value: string) => Promise<void> | void;
}

export function NameDialog({
  open,
  title,
  label,
  initialValue = '',
  placeholder = '',
  confirmLabel = 'Confirm',
  onClose,
  onConfirm,
}: NameDialogProps) {
  const [val, setVal] = useState(initialValue);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setVal(initialValue);
  }, [open, initialValue]);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!val.trim() || busy) return;
    setBusy(true);
    try {
      await onConfirm(val.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-lg border border-[var(--border-strong)] bg-[var(--bg-sidebar)] shadow-2xl overflow-hidden"
      >
        <div className="h-px w-full bg-[var(--accent)]/50" />
        <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-[var(--border-subtle)]">
          <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">{title}</h3>
          <button
            onClick={onClose}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <form onSubmit={submit} className="p-3.5 space-y-3">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[var(--text-secondary)]">{label}</label>
            <input
              autoFocus
              value={val}
              onChange={(e) => setVal(e.target.value)}
              placeholder={placeholder}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-shell)] border border-[var(--border-strong)] focus:border-[var(--accent)] text-[12px] font-mono-code text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none transition-colors"
            />
          </div>
          <div className="flex justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-7 px-3 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11.5px] font-medium text-[var(--text-secondary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!val.trim() || busy}
              className="h-7 px-3 rounded-md bg-[var(--cta-bg)] hover:bg-[var(--cta-bg-hover)] text-[var(--cta-fg)] text-[11.5px] font-semibold disabled:opacity-40 transition-colors"
            >
              {busy ? 'Working...' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
