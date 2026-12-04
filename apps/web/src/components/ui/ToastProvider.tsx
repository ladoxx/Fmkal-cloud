import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info';

export interface ToastItem {
  readonly id: string;
  readonly type: ToastType;
  readonly message: string;
}

export interface ToastContextValue {
  readonly showToast: (type: ToastType, message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { readonly children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string): void => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (type: ToastType, message: string): void => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev.slice(-4), { id, type, message }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 3600);
    },
    [],
  );

  const value = useMemo<ToastContextValue>(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toasts.length > 0 && (
        <div
          className="fixed top-4 left-4 right-4 sm:left-auto sm:right-4 sm:w-full max-w-sm z-[1100] flex flex-col gap-2 pointer-events-none"
          role="status"
          aria-live="polite"
        >
          {toasts.map((toast) => {
            const accentVar =
              toast.type === 'success'
                ? 'var(--fmkal-glow-emerald)'
                : toast.type === 'error'
                  ? 'var(--fmkal-glow-crimson)'
                  : 'var(--fmkal-glow-cyan)';
            return (
              <div
                key={toast.id}
                className="pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-border-strong)] bg-[var(--fmkal-surface-glass-strong)] backdrop-blur-xl shadow-lg"
                style={{ borderLeftWidth: '3px', borderLeftColor: accentVar }}
              >
                <span style={{ color: accentVar }} className="shrink-0">
                  {toast.type === 'success' ? (
                    <CheckCircle2 size={16} />
                  ) : toast.type === 'error' ? (
                    <XCircle size={16} />
                  ) : (
                    <Info size={16} />
                  )}
                </span>
                <span className="text-sm text-[var(--fmkal-text-primary)] flex-1">
                  {toast.message}
                </span>
                <button
                  type="button"
                  onClick={() => dismiss(toast.id)}
                  className="text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                >
                  <X size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return { showToast: () => undefined };
  }
  return ctx;
}
