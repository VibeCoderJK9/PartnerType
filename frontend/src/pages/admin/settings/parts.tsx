import type { CSSProperties, ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button, FormField, TextInput } from "../../../components/FormControls";
import { Fold } from "../../../components/RowList";
import { useI18n } from "../../../i18n";

/** One group of settings: a heading, at most one button, then the rows. */
export function SettingsCard({ id, title, about, action, children }: {
  /** The part of the address that leads here. */
  id: string;
  title: string;
  about?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="card set-card">
      <div className="set-head">
        <h2 className="set-heading">{title}</h2>
        {action}
      </div>
      {about ? <p className="set-lead">{about}</p> : null}
      {children}
    </section>
  );
}

/** "Add …", or how many of the allowed ones are taken once there is no room. */
export function AddButton({ label, name, used = 0, max = Infinity, onClick }: {
  label: string;
  /** Tells apart two buttons with the same words. */
  name?: string;
  used?: number;
  max?: number;
  onClick: () => void;
}) {
  const { t } = useI18n();
  if (used >= max) return <span className="set-value">{t("st_count", { used, max })}</span>;
  return (
    <Button variant="secondary" size="sm" aria-label={name} onClick={onClick}>
      <Plus size={14} aria-hidden="true" />
      {label}
    </Button>
  );
}

/** One thing and what it is set to; the whole row opens it when it can be changed. */
export function SettingRow({ name, about, value, color, action, onOpen, children }: {
  name: string;
  about?: ReactNode;
  value?: ReactNode;
  color?: string | null;
  /** The word on the button when it is not "Change". */
  action?: string;
  onOpen?: () => void;
  /** Controls that work straight from the row: a switch, a choice, arrows. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const word = action ?? t("st_change");
  return (
    <li className="set-row">
      {color === undefined ? null : <span className="set-dot" style={{ "--dot": color || "var(--border-strong)" } as CSSProperties} aria-hidden="true" />}
      <div className="set-name">
        <span className="set-title">{name}</span>
        {about ? <span className="set-about">{about}</span> : null}
      </div>
      {value ? <span className="set-value">{value}</span> : null}
      {children ? <div className="set-tools">{children}</div> : null}
      {onOpen ? (
        <button type="button" className="set-open" aria-label={`${word}: ${name}`} onClick={onOpen}>
          {word}
        </button>
      ) : null}
    </li>
  );
}

const COLORS = [
  { value: "#c98232", key: "color_copper" },
  { value: "#8d949c", key: "color_silver" },
  { value: "#d1a92c", key: "color_gold" },
  { value: "#2f7d4f", key: "color_green" },
  { value: "#2f6fd0", key: "color_blue" },
  { value: "#6246ea", key: "color_violet" },
] as const;
export const FIRST_COLOR = COLORS[0].value;

export function ColorChoice({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const { t } = useI18n();
  const own = !COLORS.some((one) => one.value === value.toLowerCase());
  return (
    <fieldset className="set-choice">
      <legend className="form-label">{t("st_color")}</legend>
      <div className="set-colors">
        {COLORS.map((one) => (
          <label key={one.value} className="set-color" style={{ "--dot": one.value } as CSSProperties} title={t(one.key)}>
            <input type="radio" name="color" aria-label={t(one.key)} checked={value.toLowerCase() === one.value} onChange={() => onChange(one.value)} />
          </label>
        ))}
        <label className={`set-color set-color-own${own ? " is-chosen" : ""}`} style={{ "--dot": own ? value : "transparent" } as CSSProperties} title={t("st_own_color")}>
          <input type="color" aria-label={t("st_own_color")} value={value} onChange={(e) => onChange(e.target.value)} />
          {own ? null : <Plus size={16} aria-hidden="true" />}
        </label>
      </div>
    </fieldset>
  );
}

/** One of a few ways, each with a line that says what it does. */
export function Ways<T extends string>({ name, legend, value, options, onChange }: {
  name: string;
  legend: string;
  value: T;
  options: { value: T; label: string; about: string; disabled?: boolean }[];
  onChange: (next: T) => void;
}) {
  return (
    <fieldset className="set-choice">
      <legend className="form-label">{legend}</legend>
      {options.map((one) => (
        <label key={one.value} className="set-way">
          <input type="radio" name={name} checked={value === one.value} disabled={one.disabled} onChange={() => onChange(one.value)} />
          <span>
            <span className="set-title">{one.label}</span>
            <span className="set-about">{one.about}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** What people who use the panel in English see; open once there is something in it. */
export function EnglishVersion({ filled, children }: { filled: boolean; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <Fold name={t("st_english_version")} open={filled}>
      {children}
    </Fold>
  );
}

export function NameField({ id, label, example, maxLength = 100, value, onChange }: {
  id: string;
  label: string;
  example?: string;
  maxLength?: number;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <FormField label={label} htmlFor={id}>
      <TextInput id={id} maxLength={maxLength} placeholder={example} value={value} onChange={(e) => onChange(e.target.value)} />
    </FormField>
  );
}
