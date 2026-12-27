import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, Card } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { DATE_TIME } from "../../../i18n/dateTime";
import type { LeadDraft } from "../../../leads/draft";

/** The e-mail a draft was read from, next to the form it filled in. */
export function DraftMail({ draft, onDiscard }: { draft: LeadDraft; onDiscard: () => Promise<void> }) {
  const { t, formatDate } = useI18n();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  async function press() {
    if (!asking) return setAsking(true);
    setBusy(true);
    await onDiscard();
    setBusy(false);
    setAsking(false);
  }

  return (
    <Card id="lead-draft-mail" title={t("ld_mail_title")}>
      <p className="form-hint">{t(draft.source === "ai" ? "ld_read_ai" : "ld_read_rules")}</p>
      <div className="lead-draft-name">{draft.subject}</div>
      <div className="text-xs text-secondary">{formatDate(draft.received_at, DATE_TIME)}</div>
      <div className="lead-draft-body">{draft.body}</div>
      {draft.attachments ? <p className="form-hint">{t("ld_attachments", { count: draft.attachments })}</p> : null}
      <Button id="lead-draft-discard" variant={asking ? "danger" : "secondary"} size="sm" disabled={busy}
        onClick={() => void press()}>
        <Trash2 size={14} aria-hidden="true" />
        {t(asking ? "ld_discard_confirm" : "ld_discard")}
      </Button>
    </Card>
  );
}
