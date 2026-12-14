import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { AffiliateConversion, AffiliateCoupon, AffiliateLink } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, FormField, StatusBadge, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

interface AffiliateSummary {
  enabled: boolean;
  link?: string | { url: string; code?: string } | null;
  currency?: string;
  clicks?: number;
  purchases?: number;
  renewals?: number;
  recurring_months?: number;
  pending_commission?: number;
  approved_commission?: number;
  links?: (AffiliateLink & { is_default?: boolean })[];
  codes?: AffiliateCoupon[];
  orders?: AffiliateConversion[];
}

export function PartnerAffiliatePage() {
  const { api } = useAuth();
  const { t, formatCurrency, formatDate } = useI18n();
  const { showToast } = useToast();

  const [summary, setSummary] = useState<AffiliateSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [linkName, setLinkName] = useState("");
  const [landingPath, setLandingPath] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get<AffiliateSummary>("/api/affiliate/me");
      setSummary(data);
    } catch {
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreateMainLink() {
    setBusy(true);
    try {
      const data = await api.post<AffiliateSummary>("/api/affiliate/me/link", {});
      setSummary(data);
    } catch (err) {
      showToast("error", t("aff_action_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateNamedLink(e: FormEvent) {
    e.preventDefault();
    if (!linkName.trim() || busy) return;
    setBusy(true);
    try {
      await api.post("/api/affiliate/me/links", {
        name: linkName.trim(),
        landing_path: landingPath.trim(),
      });
      setLinkName("");
      setLandingPath("");
      showToast("success", t("aff_link_created"), "");
      await load();
    } catch (err) {
      showToast("error", t("aff_action_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeLink(item: AffiliateLink & { is_default?: boolean }) {
    const label = item.is_default ? t("aff_default_link_name") : item.name || item.code;
    if (!window.confirm(t("aff_link_revoke_q", { name: label }))) return;
    try {
      await api.post(`/api/affiliate/me/links/${item.id}/revoke`, {});
      showToast("success", t("aff_link_revoked"), "");
      await load();
    } catch (err) {
      showToast("error", t("aff_action_failed"), err instanceof Error ? err.message : "");
    }
  }

  async function copyText(text: string, toastKey: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast("success", t(toastKey), "");
    } catch {
      showToast("info", t(toastKey), text);
    }
  }

  const currency = summary?.currency || "PLN";
  const orderCols: Column<AffiliateConversion>[] = [
    { key: "order", header: t("aff_col_order"), render: (r) => r.order_id },
    { key: "date", header: t("aff_col_date"), render: (r) => formatDate(r.occurred_at) },
    { key: "amount", header: t("aff_col_amount"), render: (r) => formatCurrency(r.amount, r.currency || currency) },
    {
      key: "comm",
      header: t("aff_col_commission"),
      render: (r) => (r.commission == null ? "—" : formatCurrency(r.commission, r.currency || currency)),
    },
    { key: "status", header: t("aff_col_status"), render: (r) => <StatusBadge tone="brand">{t(`aff_status_${r.status}`)}</StatusBadge> },
  ];

  const mainLinkUrl =
    typeof summary?.link === "string"
      ? summary.link
      : summary?.link && typeof summary.link === "object"
        ? summary.link.url || null
        : null;

  return (
    <AppShell area="partner" heading={t("nav_affiliate")}>
      {loading ? (
        <span className="spinner" aria-label="Loading" />
      ) : !summary || !summary.enabled ? (
        <Card>
          <p className="text-sm text-secondary">{t(summary ? "aff_partner_off" : "aff_partner_failed")}</p>
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <Card id="affiliate-card" title={t("aff_my_link")}>
            {!mainLinkUrl ? (
              <div>
                <p className="text-sm text-secondary" style={{ marginBottom: 12 }}>
                  {t("aff_no_link_yet")}
                </p>
                <Button id="affiliate-create-link" size="sm" disabled={busy} onClick={() => void handleCreateMainLink()}>
                  {t("aff_create_link")}
                </Button>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <TextInput id="affiliate-link" readOnly value={mainLinkUrl} aria-label={t("aff_my_link")} />
                <Button variant="secondary" size="sm" onClick={() => void copyText(mainLinkUrl, "aff_link_copied")}>
                  {t("int_copy")}
                </Button>
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12, marginTop: 16 }}>
              <div>
                <div className="text-xs text-tertiary">{t("aff_clicks")}</div>
                <strong id="affiliate-clicks">{summary.clicks ?? 0}</strong>
              </div>
              <div>
                <div className="text-xs text-tertiary">{t("aff_purchases")}</div>
                <strong id="affiliate-purchases">{summary.purchases ?? 0}</strong>
              </div>
              <div>
                <div className="text-xs text-tertiary">{t("aff_pending_commission")}</div>
                <strong id="affiliate-pending">{formatCurrency(summary.pending_commission ?? 0, currency)}</strong>
              </div>
              <div>
                <div className="text-xs text-tertiary">{t("aff_approved_commission")}</div>
                <strong id="affiliate-approved">{formatCurrency(summary.approved_commission ?? 0, currency)}</strong>
              </div>
            </div>
          </Card>

          <Card id="affiliate-links-card" title={t("aff_links_title")}>
            <p className="text-sm text-secondary" style={{ marginBottom: 12 }}>
              {t("aff_links_hint")}
            </p>
            <form onSubmit={(e) => void handleCreateNamedLink(e)} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
              <FormField label={t("aff_link_name_label")} htmlFor="partner-link-name">
                <TextInput id="partner-link-name" value={linkName} onChange={(e) => setLinkName(e.target.value)} />
              </FormField>
              <FormField label={t("aff_link_page_label")} htmlFor="partner-link-page">
                <TextInput
                  id="partner-link-page"
                  value={landingPath}
                  onChange={(e) => setLandingPath(e.target.value)}
                  placeholder="/pricing"
                />
              </FormField>
              <div style={{ alignSelf: "flex-end", marginBottom: 16 }}>
                <Button type="submit" size="sm" disabled={busy || !linkName.trim()}>
                  {t("aff_create_link")}
                </Button>
              </div>
            </form>

            {(summary.links ?? []).map((item) => (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "8px 0",
                  borderBottom: "1px solid var(--border-subtle)",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <strong>{item.is_default ? t("aff_default_link_name") : item.name || item.code}</strong>
                  <div className="text-xs text-tertiary">{item.url}</div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  {!item.revoked_at ? (
                    <>
                      <a
                        className="btn btn-secondary btn-sm"
                        href={`/api/affiliate/links/${item.id}/qr?format=svg`}
                        download={`partnertype-link-${item.code}.svg`}
                      >
                        {t("aff_link_qr_svg")}
                      </a>
                      <a
                        className="btn btn-secondary btn-sm"
                        href={`/api/affiliate/links/${item.id}/qr?format=png`}
                        download={`partnertype-link-${item.code}.png`}
                      >
                        {t("aff_link_qr_png")}
                      </a>
                      {!item.is_default ? (
                        <Button variant="danger" size="sm" onClick={() => void handleRevokeLink(item)}>
                          {t("aff_link_revoke")}
                        </Button>
                      ) : null}
                    </>
                  ) : (
                    <StatusBadge tone="neutral">{t("aff_link_revoked")}</StatusBadge>
                  )}
                </div>
              </div>
            ))}
          </Card>

          {(summary.codes ?? []).length > 0 ? (
            <Card title={t("aff_my_codes")}>
              {(summary.codes ?? []).map((c) => (
                <div key={c.id} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
                  <TextInput readOnly value={c.code} aria-label={t("aff_my_codes")} />
                  <Button variant="secondary" size="sm" onClick={() => void copyText(c.code, "aff_code_copied")}>
                    {t("int_copy")}
                  </Button>
                </div>
              ))}
            </Card>
          ) : null}

          {(summary.orders ?? []).length > 0 ? (
            <Card title={t("aff_recent_orders")}>
              <DataTable rows={summary.orders ?? []} columns={orderCols} rowKey={(r) => r.id} />
            </Card>
          ) : null}
        </div>
      )}
    </AppShell>
  );
}
