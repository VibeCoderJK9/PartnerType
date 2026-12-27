import type { BadgeTone } from "../../components/FormControls";
import { Button, StatusBadge } from "../../components/FormControls";
import type { AffiliateLink } from "../../api/types";
import { useI18n } from "../../i18n";

const STATUS_TONES: Record<string, BadgeTone> = {
  pending: "warning",
  approved: "success",
  refund_after_approval: "danger",
};

export function OrderStatus({ status }: { status: string }) {
  const { t } = useI18n();
  return <StatusBadge tone={STATUS_TONES[status] ?? "neutral"}>{t(`aff_status_${status}`)}</StatusBadge>;
}

/** Whether an order renews a subscription, and whether a link or a code brought it. */
export function OrderBadges({ order }: { order: { is_renewal: boolean; attribution: string | null } }) {
  const { t } = useI18n();
  return (
    <>
      {order.is_renewal ? <StatusBadge>{t("aff_renewal_badge")}</StatusBadge> : null}
      {order.attribution === "link" ? <StatusBadge>{t("aff_attr_link")}</StatusBadge> : null}
      {order.attribution === "code" ? <StatusBadge>{t("aff_attr_code")}</StatusBadge> : null}
    </>
  );
}

/** Money as the server sends it, with a dash for "nothing yet". */
export function useMoney(fallback?: string) {
  const { formatCurrency } = useI18n();
  return (amount: string | number | null | undefined, currency = fallback) =>
    amount === null || amount === undefined || amount === "" ? "—" : formatCurrency(Number(amount), currency);
}

export function useLinkLabel() {
  const { t } = useI18n();
  return (link: AffiliateLink) => (link.is_default ? t("aff_default_link_name") : link.name || "");
}

export function LinkStatus({ link }: { link: AffiliateLink }) {
  const { t } = useI18n();
  const live = link.status === "live";
  return <StatusBadge tone={live ? "success" : "neutral"}>{t(live ? "aff_link_live" : "aff_link_off")}</StatusBadge>;
}

/** QR codes of a live link, and the switch-off for a named one. */
export function LinkActions({ link, onRevoke }: { link: AffiliateLink; onRevoke?: () => void }) {
  const { t } = useI18n();
  if (link.status !== "live") return null;
  return (
    <div className="aff-link-actions">
      {(["svg", "png"] as const).map((format) => (
        <a
          key={format}
          className="btn btn-secondary btn-sm"
          href={`/api/affiliate/links/${link.id}/qr?format=${format}`}
          download={`partnertype-link-${link.code}.${format}`}
        >
          {t(`aff_link_qr_${format}`)}
        </a>
      ))}
      {onRevoke && !link.is_default ? (
        <Button variant="danger" size="sm" onClick={onRevoke}>
          {t("aff_link_revoke")}
        </Button>
      ) : null}
    </div>
  );
}
