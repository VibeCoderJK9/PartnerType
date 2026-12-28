import { useState } from "react";
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { useI18n } from "../i18n";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "success";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}

export function Button({
  variant = "primary",
  size = "md",
  fullWidth = false,
  className = "",
  type = "button",
  ...rest
}: ButtonProps) {
  const classes = [
    "btn",
    `btn-${variant}`,
    size !== "md" ? `btn-${size}` : "",
    fullWidth ? "btn-full" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return <button type={type} className={classes} {...rest} />;
}

export interface FormFieldProps {
  label: string;
  htmlFor?: string;
  required?: boolean;
  hint?: string;
  /** A longer explanation, shown on request. */
  help?: string;
  error?: string;
  children: ReactNode;
}

export function FormField({ label, htmlFor, required, hint, help, error, children }: FormFieldProps) {
  return (
    <div className="form-group">
      <div className="form-label-row">
        <label className="form-label" htmlFor={htmlFor}>
          {label}
          {required ? " *" : ""}
        </label>
        {help ? <Help about={label}>{help}</Help> : null}
      </div>
      {children}
      {hint && !error ? <div className="form-hint text-xs text-tertiary">{hint}</div> : null}
      {error ? (
        <div className="form-error text-xs text-danger" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

/** A question mark that opens the explanation of the thing it stands by. */
export function Help({ about, children }: { about: string; children: ReactNode }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="help-btn"
        aria-expanded={open}
        aria-label={t("help_about", { name: about })}
        onClick={() => setOpen(!open)}
      >
        ?
      </button>
      {open ? <span role="note" className="help-text">{children}</span> : null}
    </>
  );
}

/** A number with its unit written inside the field. */
export function UnitInput({ unit, className = "", ...props }: InputHTMLAttributes<HTMLInputElement> & { unit: string }) {
  return (
    <span className="unit-field" data-unit={unit}>
      <TextInput type="number" aria-description={unit} className={`unit-input ${className}`.trim()} {...props} />
    </span>
  );
}

export function TextInput({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`form-input ${className}`.trim()} {...props} />;
}

export function SelectInput({ className = "", ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`form-select form-input ${className}`.trim()} {...props} />;
}

export function TextareaInput({ className = "", ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`form-textarea form-input ${className}`.trim()} {...props} />;
}

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger" | "brand";

export function StatusBadge({
  tone = "neutral",
  children,
  className = "",
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  // The stylesheet names the red badge after errors.
  return <span className={`badge badge-${tone === "danger" ? "error" : tone} ${className}`.trim()}>{children}</span>;
}

export function Card({
  title,
  actions,
  children,
  className = "",
  id,
}: {
  title?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={`card ${className}`.trim()}>
      {title || actions ? (
        <div className="card-header">
          {title ? <h3 className="card-title">{title}</h3> : <span />}
          {actions ? <div className="card-actions">{actions}</div> : null}
        </div>
      ) : null}
      <div className="card-body">{children}</div>
    </section>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-state-title">{title}</div>
      {description ? <p className="empty-state-desc text-sm text-tertiary">{description}</p> : null}
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}

export function Pagination({
  page,
  totalPages,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  onPageChange: (nextPage: number) => void;
}) {
  const { t } = useI18n();
  if (totalPages <= 1) return null;
  return (
    <nav className="pagination" aria-label={t("pages")}>
      <Button
        variant="secondary"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
      >
        ←
      </Button>
      <span className="pagination-info text-sm">
        {page} / {totalPages}
      </span>
      <Button
        variant="secondary"
        size="sm"
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
      >
        →
      </Button>
    </nav>
  );
}

/** Choosing a file, in the reader's language: the browser's own button speaks the browser's. */
export function FileInput({ id, accept, name, onPick }: { id: string; accept: string; name?: string; onPick: (file: File) => void }) {
  const { t } = useI18n();
  return (
    <div className="file-pick">
      <label className="btn btn-secondary file-btn">
        {t("st_logo_choose")}
        <input
          id={id}
          type="file"
          accept={accept}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onPick(file);
          }}
        />
      </label>
      {name ? <span className="set-about">{name}</span> : null}
    </div>
  );
}
