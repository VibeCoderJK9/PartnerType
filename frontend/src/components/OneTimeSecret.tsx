import { useI18n } from "../i18n";
import { useCopy } from "./CopyField";
import { Button } from "./FormControls";

/** A value the server shows this once. */
export function OneTimeSecret({
  id,
  ids = {},
  title,
  note,
  value,
  closeLabel,
  onClose,
}: {
  id: string;
  /** For places where the parts already have names of their own. */
  ids?: { value?: string; copy?: string; close?: string };
  title?: string;
  note: string;
  value: string;
  closeLabel: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const copy = useCopy();
  return (
    <div id={id} className="notice-box is-warning text-sm">
      {title ? <p className="font-medium">{title}</p> : null}
      <p className={title ? "text-xs text-secondary" : "font-medium"}>{note}</p>
      <code id={ids.value ?? `${id}-value`} className="secret-value">{value}</code>
      <div className="action-row">
        <Button id={ids.copy ?? `${id}-copy`} size="sm" onClick={() => void copy(value)}>
          {t("int_copy")}
        </Button>
        <Button id={ids.close ?? `${id}-close`} variant="secondary" size="sm" onClick={onClose}>
          {closeLabel}
        </Button>
      </div>
    </div>
  );
}
