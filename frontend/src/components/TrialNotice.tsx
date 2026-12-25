import { useEffect, useState } from "react";
import type { ApiClient } from "../api/client";
import type { TrialInfo } from "../api/types";
import { isAdminRole, useAuth } from "../auth/AuthContext";
import { useI18n } from "../i18n";

// Every screen has a frame of its own; the last answer keeps the notice still
// while the next screen asks again.
const lastAnswer = new WeakMap<ApiClient, TrialInfo | null>();

/** The last day of a hosted instance's trial, shown to its administrator. */
export function TrialNotice() {
  const { api, user } = useAuth();
  const { t, formatDate } = useI18n();
  const [trial, setTrial] = useState<TrialInfo | null>(() => lastAnswer.get(api) ?? null);
  const admin = isAdminRole(user?.role);

  useEffect(() => {
    if (!admin) return;
    let active = true;
    api
      .get<{ trial?: TrialInfo | null }>("/api/trial")
      .then((answer) => {
        lastAnswer.set(api, answer.trial ?? null);
        if (active) setTrial(answer.trial ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, admin]);

  if (!admin || !trial) return null;
  const date = formatDate(`${trial.ends_on}T00:00:00Z`, { dateStyle: "long", timeZone: "UTC" });
  return (
    <div className="trial-notice" role="status" aria-label={t("trial_label")}>
      <span>{t("trial_ends_on", { date })}</span>
      {trial.billing_url ? (
        <a className="btn btn-primary btn-sm" href={trial.billing_url} target="_blank" rel="noopener noreferrer">
          {t("trial_buy_plan")}
        </a>
      ) : null}
    </div>
  );
}
