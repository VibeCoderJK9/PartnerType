import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import { Button } from "./FormControls";

const GAP = 4;
const EDGE = 8;

/**
 * A button that opens a small panel next to it. The panel is drawn over the
 * page, so a scrolling table cannot cut it off. Escape, a click elsewhere,
 * scrolling or leaving it with Tab closes it.
 */
export function PopMenu({ id, label, disabled, children }: {
  id?: string;
  label: string;
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = () => button.current?.querySelector("button");

  const close = useCallback(() => {
    setOpen(false);
    trigger()?.focus();
  }, []);

  useLayoutEffect(() => {
    const at = button.current?.getBoundingClientRect();
    const box = panel.current;
    if (!open || !at || !box) return;
    const { width, height } = box.getBoundingClientRect();
    const below = at.bottom + GAP;
    const above = at.top - GAP - height;
    box.style.top = `${below + height > window.innerHeight - EDGE && above > EDGE ? above : below}px`;
    box.style.left = `${Math.max(EDGE, at.right - width)}px`;
    box.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const shut = () => setOpen(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", shut);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", shut);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  return (
    <span ref={button} className="pop-menu">
      <Button id={id} variant="secondary" size="sm" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {label}
        <ChevronDown size={14} aria-hidden="true" />
      </Button>
      {open
        ? createPortal(
            // A click in here is not a click on the row the button stands in.
            <div ref={panel} className="pop-panel" role="group" aria-label={label} onClick={(event) => event.stopPropagation()}>
              {children(close)}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
