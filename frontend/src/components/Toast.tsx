import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n";

export type ToastKind = "success" | "error" | "warning" | "info";

export interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  message?: string;
}

export interface ToastContextValue {
  toasts: ToastItem[];
  showToast: (kind: ToastKind, title: string, message?: string, durationMs?: number) => void;
  dismissToast: (id: number) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  // A timer that outlives the provider would set state on a screen that no longer exists.
  useEffect(() => {
    const running = timers.current;
    return () => {
      running.forEach((timer) => window.clearTimeout(timer));
      running.clear();
    };
  }, []);

  const dismissToast = useCallback((id: number) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (kind: ToastKind, title: string, message?: string, durationMs = 4500) => {
      const id = nextId.current++;
      // Two at a time: a longer pile would cover the screen it talks about.
      setToasts((prev) => [...prev.slice(-1), { id, kind, title, message }]);
      if (durationMs > 0) {
        timers.current.set(id, window.setTimeout(() => dismissToast(id), durationMs));
      }
    },
    [dismissToast],
  );

  const value = useMemo<ToastContextValue>(
    () => ({ toasts, showToast, dismissToast }),
    [toasts, showToast, dismissToast],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-container" id="toast-container" aria-live="polite" aria-atomic="false">
        {toasts.map((item) => (
          <div key={item.id} className={`toast toast-${item.kind}`} role="status">
            <div className="toast-body">
              <div className="toast-title">{item.title}</div>
              {item.message ? <div className="toast-msg">{item.message}</div> : null}
            </div>
            <button
              type="button"
              className="toast-close"
              aria-label={t("close")}
              onClick={() => dismissToast(item.id)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within ToastProvider");
  }
  return ctx;
}
