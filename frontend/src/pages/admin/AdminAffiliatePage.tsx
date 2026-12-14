import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { AffiliateConversion, AffiliateCoupon, AffiliateLink, User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, FormField, SelectInput, StatusBadge, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

interface AffiliateSettingsResponse {
  enabled: boolean;
  shop_url: string;
  cookie_days: number;
  auto_approve_days: number;
  currency: string;
  recurring_months: number;
  max_links: number;
  secret?: { fingerprint: string } | null;
  stripe_secret?: { fingerprint: string } | null;
}

const FLAG_LABELS: Record<string, string> = {
  self_referral: "aff_flag_self_referral",
  click_orders: "aff_flag_click_orders",
  refund_share: "aff_flag_refund_share",
  fast_purchase: "aff_flag_fast_purchase",
};

export function AdminAffiliatePage() {
  const { user, api } = useAuth();
  const { t, formatCurrency, formatDate } = useI18n();
  const { showToast } = useToast();

  const [settings, setSettings] = useState<AffiliateSettingsResponse | null>(null);
  const [shopUrl, setShopUrl] = useState("");
  const [freshSecret, setFreshSecret] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);

  const [statusFilter, setStatusFilter] = useState("all");
  const [conversions, setConversions] = useState<AffiliateConversion[]>([]);
  const [links, setLinks] = useState<AffiliateLink[]>([]);
  const [coupons, setCoupons] = useState<AffiliateCoupon[]>([]);
  const [partners, setPartners] = useState<User[]>([]);
  const [couponPartnerId, setCouponPartnerId] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [busy, setBusy] = useState(false);

  const isAdmin = user?.role === "admin";

  const loadSettings = useCallback(async () => {
    try {
      const s = await api.get<AffiliateSettingsResponse>("/api/affiliate/settings");
      setSettings(s);
      setShopUrl(s.shop_url || "");
    } catch {
      setSettings(null);
    }
  }, [api]);

  const loadConversions = useCallback(async () => {
    const query =
      statusFilter === "review"
        ? "?review=1"
        : statusFilter && statusFilter !== "all"
          ? `?status=${encodeURIComponent(statusFilter)}`
          : "";
    const res = await api
      .get<{ items?: AffiliateConversion[]; conversions?: AffiliateConversion[] }>(
        `/api/affiliate/conversions${query}`,
      )
      .catch((): { items?: AffiliateConversion[]; conversions?: AffiliateConversion[] } => ({ items: [] }));
    const list = res.items ?? res.conversions ?? [];
    setConversions(Array.isArray(list) ? list : []);
  }, [api, statusFilter]);

  const loadExtras = useCallback(async () => {
    const [linksRes, couponsRes, partnersRes] = await Promise.all([
      api.get<{ items?: AffiliateLink[] }>("/api/affiliate/links").catch(() => ({ items: [] })),
      api.get<{ items?: AffiliateCoupon[] }>("/api/affiliate/coupons").catch(() => ({ items: [] })),
      api.get<{ partners?: User[] }>("/api/partners").catch(() => ({ partners: [] })),
    ]);
    setLinks(Array.isArray(linksRes.items) ? linksRes.items : []);
    setCoupons(Array.isArray(couponsRes.items) ? couponsRes.items : []);
    setPartners(Array.isArray(partnersRes.partners) ? partnersRes.partners : []);
  }, [api]);

  useEffect(() => {
    void loadSettings();
    void loadExtras();
  }, [loadSettings, loadExtras]);

  useEffect(() => {
    void loadConversions();
  }, [loadConversions]);

  async function saveSettings(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const updated = await api.patch<AffiliateSettingsResponse>("/api/affiliate/settings", {
        shop_url: shopUrl.trim(),
      });
      setSettings(updated);
      showToast("success", t("int_saved"), "");
    } catch (err) {
      showToast("error", t("int_save_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(nextEnabled: boolean) {
    setBusy(true);
    try {
      const updated = await api.patch<AffiliateSettingsResponse>("/api/affiliate/settings", {
        enabled: nextEnabled,
      });
      setSettings(updated);
      showToast("success", t("int_saved"), "");
    } catch (err) {
      showToast("error", t("int_save_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function createOrRotateSecret() {
    setBusy(true);
    try {
      const res = await api.post<{ secret?: string }>("/api/affiliate/secret", {});
      setFreshSecret(res.secret ?? null);
      setConfirmRotate(false);
      await loadSettings();
    } catch (err) {
      showToast("error", t("int_save_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function approveOrder(item: AffiliateConversion) {
    const flags = Array.isArray(item.flags) ? item.flags : [];
    if (flags.length > 0) {
      const reasons = flags.map((code) => t(FLAG_LABELS[code] || "aff_flag_other")).join(", ");
      if (!window.confirm(t("aff_flag_confirm", { order: item.order_id, reasons }))) return;
    }
    setBusy(true);
    try {
      await api.post("/api/affiliate/conversions/approve", {
        ids: [item.id],
        confirm_flagged: flags.length > 0,
      });
      showToast("success", t("aff_approved_toast"), item.order_id);
      await loadConversions();
    } catch (err) {
      showToast("error", t("aff_action_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function rejectOrder(item: AffiliateConversion) {
    setBusy(true);
    try {
      await api.post("/api/affiliate/conversions/reject", { ids: [item.id] });
      showToast("success", t("aff_rejected_toast"), item.order_id);
      await loadConversions();
    } catch (err) {
      showToast("error", t("aff_action_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function createCoupon(e: FormEvent) {
    e.preventDefault();
    if (!couponPartnerId || !couponCode.trim()) return;
    try {
      await api.post("/api/affiliate/coupons", {
        partner_id: Number(couponPartnerId),
        code: couponCode.trim(),
      });
      setCouponCode("");
      showToast("success", t("int_saved"), "");
      await loadExtras();
    } catch (err) {
      showToast("error", t("aff_action_failed"), err instanceof Error ? err.message : "");
    }
  }

  return (
    <AppShell area="admin" heading={t("aff_title")}>
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        {settings ? (
          <Card title={t("nav_settings")}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
              <label className="toggle-switch" style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                <input
                  id="aff-enabled"
                  type="checkbox"
                  checked={Boolean(settings.enabled)}
                  disabled={busy}
                  onChange={(e) => void toggleEnabled(e.target.checked)}
                />
                <span>{t(settings.enabled ? "wh_on" : "wh_off")}</span>
              </label>
            </div>

            <form onSubmit={(e) => void saveSettings(e)} style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 16 }}>
              <FormField label={t("aff_shop_url")} htmlFor="aff-shop-url">
                <TextInput
                  id="aff-shop-url"
                  value={shopUrl}
                  onChange={(e) => setShopUrl(e.target.value)}
                  placeholder="https://shop.example.com"
                  style={{ minWidth: 280 }}
                />
              </FormField>
              <div style={{ marginBottom: 16 }}>
                <Button id="aff-save" type="submit" size="sm" disabled={busy}>
                  {t("action_save")}
                </Button>
              </div>
            </form>

            <div>
              {freshSecret ? (
                <div id="aff-secret" style={{ padding: 12, border: "1px solid var(--border-subtle)", borderRadius: 8 }}>
                  <code>{freshSecret}</code>{" "}
                  <Button id="aff-secret-close" variant="secondary" size="sm" onClick={() => setFreshSecret(null)}>
                    {t("agent_close")}
                  </Button>
                </div>
              ) : confirmRotate ? (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <Button id="aff-rotate-confirm" variant="danger" size="sm" disabled={busy} onClick={() => void createOrRotateSecret()}>
                    {t("aff_rotate_confirm")}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setConfirmRotate(false)}>
                    {t("agent_cancel")}
                  </Button>
                </div>
              ) : (
                <Button
                  id="aff-secret-create"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    if (settings.secret) setConfirmRotate(true);
                    else void createOrRotateSecret();
                  }}
                >
                  {t(settings.secret ? "aff_rotate" : "aff_create_secret")}
                </Button>
              )}
            </div>
          </Card>
        ) : null}

        <Card
          title={t("aff_sales_title")}
          actions={
            <SelectInput
              id="aff-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{ maxWidth: 220 }}
            >
              <option value="all">{t("all_statuses")}</option>
              <option value="review">{t("aff_status_review")}</option>
              <option value="pending">{t("aff_status_pending")}</option>
              <option value="approved">{t("aff_status_approved")}</option>
              <option value="rejected">{t("aff_status_rejected")}</option>
              <option value="unattributed">{t("aff_status_unattributed")}</option>
              <option value="refunded">{t("aff_status_refunded")}</option>
            </SelectInput>
          }
        >
          <table className="data-table" id="affiliate-sales">
            <thead>
              <tr>
                <th>{t("aff_col_order")}</th>
                <th>{t("tab_partner")}</th>
                <th>{t("aff_col_amount")}</th>
                <th>{t("aff_col_commission")}</th>
                <th>{t("aff_col_status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {conversions.map((item) => {
                const flags = Array.isArray(item.flags) ? item.flags : [];
                return (
                  <tr key={item.id}>
                    <td>
                      <div>{item.order_id}</div>
                      {flags.map((code) => (
                        <div key={code} className="text-xs text-danger">
                          {t(FLAG_LABELS[code] || "aff_flag_other")}
                        </div>
                      ))}
                      <div className="text-xs text-tertiary">{formatDate(item.occurred_at)}</div>
                    </td>
                    <td>{item.partner_name || "—"}</td>
                    <td>{formatCurrency(item.amount, item.currency)}</td>
                    <td>{formatCurrency(item.commission, item.currency)}</td>
                    <td>
                      <StatusBadge tone={item.status === "approved" ? "success" : "warning"}>
                        {t(`aff_status_${item.status}`)}
                      </StatusBadge>
                    </td>
                    <td>
                      {isAdmin && item.status === "pending" ? (
                        <div style={{ display: "flex", gap: 6 }}>
                          <Button size="sm" variant="success" disabled={busy} onClick={() => void approveOrder(item)}>
                            {t("aff_approve")}
                          </Button>
                          <Button size="sm" variant="danger" disabled={busy} onClick={() => void rejectOrder(item)}>
                            {t("aff_reject")}
                          </Button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>

        {isAdmin ? (
          <Card title={t("aff_my_codes")}>
            <form onSubmit={(e) => void createCoupon(e)} style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
              <SelectInput value={couponPartnerId} onChange={(e) => setCouponPartnerId(e.target.value)} style={{ maxWidth: 220 }}>
                <option value="">{t("tab_partner")}</option>
                {partners.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                  </option>
                ))}
              </SelectInput>
              <TextInput placeholder="CODE2026" value={couponCode} onChange={(e) => setCouponCode(e.target.value)} style={{ maxWidth: 180 }} />
              <Button type="submit" size="sm">
                + {t("aff_my_codes")}
              </Button>
            </form>
            {coupons.map((c) => (
              <div key={c.id} style={{ padding: "4px 0" }}>
                <code>{c.code}</code> · {c.partner_name || `#${c.partner_id}`}
              </div>
            ))}
          </Card>
        ) : null}

        {links.length > 0 ? (
          <Card title={t("aff_links_title")}>
            {links.map((l) => (
              <div key={l.id} style={{ padding: "4px 0" }}>
                <strong>{l.name || l.code}</strong> · {l.partner_name || ""} · {l.url}
              </div>
            ))}
          </Card>
        ) : null}
      </div>
    </AppShell>
  );
}
