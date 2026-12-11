import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useToastStore } from '../../stores/toastStore';

export function ToastStack() {
  const { toasts, dismiss } = useToastStore();
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-[62px] inset-x-3 md:inset-x-auto md:bottom-auto md:top-3 md:right-3 z-[100] flex flex-col gap-1.5 md:max-w-xs md:w-full pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 shadow-2xl"
        >
          {t.tone === 'success' && <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />}
          {t.tone === 'error' && <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />}
          {t.tone === 'info' && <Info className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />}
          <div className="flex-1 min-w-0">
            <p className="text-[12px] font-medium text-[var(--text-primary)] leading-snug">{t.title}</p>
            {t.description && (
              <p className="text-[11px] font-mono-code text-[var(--text-secondary)] mt-0.5 break-words">{t.description}</p>
            )}
          </div>
          <button
            onClick={() => dismiss(t.id)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
