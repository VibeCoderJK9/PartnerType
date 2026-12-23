import { useRef } from "react";
import { useI18n } from "../i18n";
import { Button, FormField } from "./FormControls";
import { useToast } from "./Toast";

/** The one-time link of a fresh invitation, and whether its mail went out. */
export function InvitationResult({ url, mailText, manualText, onClose }: {
  url: string;
  mailText: string;
  /** Shown when the browser refuses the clipboard. */
  manualText: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const link = useRef<HTMLInputElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      showToast("success", t("toast_copied"), t("toast_invite_link_clipboard"));
    } catch {
      // Browsers block the clipboard on plain http, so the link is selected for a manual copy.
      link.current?.select();
      showToast("info", t("toast_link_selected"), manualText);
    }
  }

  return (
    <div id="invite-result">
      <p className="text-sm">{mailText}</p>
      <FormField label={t("users_invite_link")} htmlFor="invite-link">
        <div className="copy-row">
          <input ref={link} id="invite-link" className="form-input" readOnly value={url} />
          <Button variant="secondary" onClick={() => void copy()}>{t("action_copy")}</Button>
        </div>
      </FormField>
      <Button onClick={onClose}>{t("st_close")}</Button>
    </div>
  );
}
