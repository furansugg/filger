import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useToastStore } from '../../stores/toastStore';

export function ToastStack() {
  const { toasts, dismiss } = useToastStore();
  if (toasts.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 z-[100] flex flex-col gap-2 max-w-sm w-full pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto flex items-start gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-3 shadow-2xl"
        >
          {t.tone === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />}
          {t.tone === 'error' && <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />}
          {t.tone === 'info' && <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />}
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-[var(--text-primary)]">{t.title}</p>
            {t.description && (
              <p className="text-[11px] text-[var(--text-secondary)] mt-0.5 break-words">{t.description}</p>
            )}
          </div>
          <button
            onClick={() => dismiss(t.id)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
