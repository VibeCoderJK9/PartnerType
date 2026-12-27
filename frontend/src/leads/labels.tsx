import { useMemo } from "react";
import type { Lead, LeadStage } from "../api/types";
import { useI18n } from "../i18n";
import { REGISTRATION_STATUSES, serverDate } from "./model";

const REGISTRATION_TONES: Record<string, string> = {
  pending: "badge-warning",
  needs_info: "badge-info",
  accepted: "badge-success",
  rejected: "badge-error",
};

/** Wording shared by both panels' lead screens. */
export function useLeadLabels() {
  const { lang, t, pluralize, formatDate } = useI18n();
  return useMemo(() => {
    /** Producer-written text: the English column when it is filled in. */
    const own = (base: string | null | undefined, english: string | undefined) =>
      (lang === "en" && english?.trim()) || base || "";
    return {
      own,
      stage: (stage: Pick<LeadStage, "key" | "name" | "name_en" | "kind" | "is_terminal">) => {
        if (stage.is_terminal && stage.kind === "win") return t("stage_terminal_win");
        if (stage.is_terminal && stage.kind === "lose") return t("stage_terminal_lose");
        return own(stage.name, stage.name_en) || stage.key;
      },
      registration: (status: string | undefined) =>
        REGISTRATION_STATUSES.some((known) => known === status) ? t(`reg_status_${status}`) : status || "—",
      date: (value: string | null | undefined) => formatDate(serverDate(value)),
      age: (value: string) => {
        const hours = Math.max(0, Math.floor((Date.now() - (serverDate(value)?.getTime() ?? NaN)) / 3_600_000)) || 0;
        return hours < 24 ? pluralize(hours, "unit_hour_age") : pluralize(Math.floor(hours / 24), "unit_day_age");
      },
      ago: (value: string) => {
        const hours = Math.floor((Date.now() - (serverDate(value)?.getTime() ?? NaN)) / 3_600_000) || 0;
        if (hours < 1) return t("comments_just_now");
        if (hours < 24) return pluralize(hours, "unit_hour_short");
        const days = Math.floor(hours / 24);
        return days < 30 ? pluralize(days, "unit_day_short") : formatDate(serverDate(value));
      },
    };
  }, [lang, t, pluralize, formatDate]);
}

export function RegistrationBadge({ lead }: { lead: Lead }) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  if (lead.information_answered) {
    return <span className="badge badge-solid badge-warning">{t("reg_status_answered")}</span>;
  }
  const tone = REGISTRATION_TONES[lead.registration_status ?? ""] ?? "badge-warning";
  return <span className={`badge badge-solid ${tone}`}>{labels.registration(lead.registration_status)}</span>;
}

export const stageColor = (stage: LeadStage) =>
  /^#[0-9a-f]{6}$/i.test(stage.color ?? "") ? (stage.color as string) : "var(--brand-500)";
