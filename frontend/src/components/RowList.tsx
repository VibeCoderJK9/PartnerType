import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Link, type LinkProps } from "react-router-dom";

/** One thing that can be opened: its name and what it is set to now. */
export function RowLink({ name, value, ...props }: { name: string; value?: string } & LinkProps) {
  return (
    <Link className="row-line row-link" {...props}>
      <span className="row-name">{name}</span>
      <span className="row-value">{value}</span>
      <ChevronRight size={16} aria-hidden="true" />
    </Link>
  );
}

/** One thing with a button of its own; what the button opens shows below it. */
export function RowPanel({ id, name, about, state, action, children }: {
  id?: string;
  name: string;
  about?: ReactNode;
  state?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section id={id} className="row-panel">
      <div className="row-line">
        <div className="row-name">
          <h3 className="row-title">{name}</h3>
          {about ? <div className="row-about">{about}</div> : null}
        </div>
        {state}
        {action}
      </div>
      {children ? <div className="row-content stack-md">{children}</div> : null}
    </section>
  );
}

/** A part of a panel that opens on request, with its summary in the heading. */
export function Fold({ id, name, value, open, lazy, children }: {
  id?: string;
  name: string;
  value?: ReactNode;
  open?: boolean;
  /** Builds the content only once it is opened. */
  lazy?: boolean;
  children: ReactNode;
}) {
  const [seen, setSeen] = useState(!lazy || Boolean(open));
  return (
    <details id={id} className="fold" open={open} onToggle={(event) => event.currentTarget.open && setSeen(true)}>
      <summary className="row-line">
        <ChevronRight className="fold-mark" size={16} aria-hidden="true" />
        <span className="row-name">{name}</span>
        {value ? <span className="row-value">{value}</span> : null}
      </summary>
      <div className="row-content stack-sm">{seen ? children : null}</div>
    </details>
  );
}
