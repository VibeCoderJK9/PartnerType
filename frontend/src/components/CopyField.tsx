import { useCallback, type InputHTMLAttributes } from "react";
import { useI18n } from "../i18n";
import { Button, TextInput } from "./FormControls";
import { useToast } from "./Toast";

/** Copies text; when the browser refuses, selects the field so the person can copy by hand. */
export function useCopy() {
  const { t } = useI18n();
  const { showToast } = useToast();
  return useCallback(
    async (text: string, fieldId?: string, doneKey = "int_copied") => {
      try {
        await navigator.clipboard.writeText(text);
        showToast("success", t(doneKey), "");
      } catch {
        const field = fieldId ? document.getElementById(fieldId) : null;
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
          field.focus();
          field.select();
        }
        showToast("warning", t("int_copy_failed"), "");
      }
    },
    [showToast, t],
  );
}

/** A read-only value with a Copy button. */
export function CopyField({
  id,
  value,
  doneKey,
  copyId,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  id: string;
  value: string;
  doneKey?: string;
  copyId?: string;
}) {
  const { t } = useI18n();
  const copy = useCopy();
  return (
    <div className="copy-row">
      <TextInput id={id} readOnly value={value} {...props} />
      <Button id={copyId} variant="secondary" size="sm" onClick={() => void copy(value, id, doneKey)}>
        {t("int_copy")}
      </Button>
    </div>
  );
}
