import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../../auth/AuthContext";
import { Card, StatusBadge } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { DATE_TIME } from "../../../i18n/dateTime";
import { labelKeys, type LeadDraftRow } from "../../../leads/draft";

interface Drafts {
  /** Null while the producer takes no leads by e-mail. */
  inbox: { address: string } | null;
  drafts: LeadDraftRow[];
}

/** The drafts waiting for the partner, and the address that makes new ones. */
export function LeadDrafts() {
  const { api } = useAuth();
  const { t, formatDate } = useI18n();
  const [data, setData] = useState<Drafts | null>(null);

  useEffect(() => {
    let active = true;
    // An extra to the list of leads: when it cannot be read the leads still can.
    api.get<Partial<Drafts>>("/api/lead-drafts")
      .then((found) => { if (active) setData({ inbox: found.inbox ?? null, drafts: found.drafts ?? [] }); })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  if (!data || (!data.inbox && !data.drafts.length)) return null;
  return (
    <Card id="lead-drafts" title={t("ld_title")}>
      {data.inbox ? <p className="form-hint">{t("ld_hint", { address: data.inbox.address })}</p> : null}
      {data.drafts.length ? (
        <ul className="lead-drafts">
          {data.drafts.map((draft) => (
            <li key={draft.id} className="lead-draft">
              <div>
                <div className="lead-draft-name">{draft.company || draft.client_name || draft.subject || t("ld_unnamed")}</div>
                <div className="text-xs text-secondary">{formatDate(draft.received_at, DATE_TIME)}</div>
              </div>
              <StatusBadge tone={draft.missing.length ? "warning" : "success"}>
                {draft.missing.length
                  ? t("ld_missing", { fields: labelKeys(draft.missing).map((key) => t(key)).join(", ") })
                  : t("ld_ready")}
              </StatusBadge>
              <Link className="btn btn-secondary btn-sm" to={`/partner/new-lead?draft=${draft.id}`}>{t("ld_open")}</Link>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
