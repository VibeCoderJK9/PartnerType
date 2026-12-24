import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n";

export interface ModalProps {
  id?: string;
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
}

export function Modal({ id, open, title, onClose, children, footer, size = "md" }: ModalProps) {
  const { t } = useI18n();
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const sizeClass = size === "lg" ? "modal-lg" : size === "sm" ? "modal-sm" : "";

  return (
    <div
      id={id}
      className="modal-overlay show"
      role="dialog"
      aria-modal="true"
      aria-labelledby={id ? `${id}-title` : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`modal ${sizeClass}`.trim()}>
        <div className="modal-header">
          <h3 id={id ? `${id}-title` : undefined} className="modal-title">
            {title}
          </h3>
          <button
            type="button"
            className="modal-close"
            data-close-modal={id}
            aria-label={t("close")}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-footer">{footer}</div> : null}
      </div>
    </div>
  );
}
