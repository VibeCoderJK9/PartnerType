import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n";

export interface ModalProps {
  id?: string;
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** "side" stands at the right edge of the screen, with the list it changes still in view. */
  size?: "sm" | "md" | "lg" | "side";
}

/** Everything the Tab key can reach now, in order. */
const reachable = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll<HTMLElement>("a[href], button, summary, input, select, textarea")].filter((one) => {
    const folded = one.closest("details:not([open])");
    return !one.matches(":disabled, [type=hidden]") && !one.closest("[hidden]") && (!folded || one.matches("summary"));
  });

/** The keyboard starts in the first field, stays inside, and returns to where it was. */
function useKeyboard(open: boolean, onClose: () => void) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const dialog = box.current;
    if (!open || !dialog) return;
    const before = document.activeElement;
    if (!dialog.contains(before)) {
      const field = reachable(dialog).find((one) => one.matches("input, select, textarea") && !one.hasAttribute("readonly"));
      (field ?? dialog).focus({ preventScroll: true });
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
      if (event.key !== "Tab") return;
      const stops = reachable(dialog);
      const edge = event.shiftKey ? stops[0] : stops.at(-1);
      const inside = dialog.contains(document.activeElement);
      if (inside && document.activeElement !== edge && document.activeElement !== dialog) return;
      event.preventDefault();
      (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [open]);
  return box;
}

export function Modal({ id, open, title, onClose, children, footer, size = "md" }: ModalProps) {
  const { t } = useI18n();
  const box = useKeyboard(open, onClose);
  // A press that began inside (selecting text) and ended on the backdrop is not a wish to leave.
  const pressed = useRef<EventTarget | null>(null);

  if (!open) return null;

  return (
    <div
      ref={box}
      id={id}
      className={`modal-overlay show${size === "side" ? " modal-overlay-side" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={id ? undefined : title}
      aria-labelledby={id ? `${id}-title` : undefined}
      tabIndex={-1}
      onMouseDown={(event) => {
        pressed.current = event.target;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pressed.current === event.currentTarget) onClose();
      }}
    >
      <div className={size === "md" ? "modal" : `modal modal-${size}`}>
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
