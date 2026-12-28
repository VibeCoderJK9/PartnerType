import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { AffiliateLink, PartnerAffiliateSummary } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { useAsk } from "../../components/Ask";
import { AppShell } from "../../components/AppShell";
import { CopyField } from "../../components/CopyField";
import { Button, Card, FormField, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { errorText } from "../admin/settings/shared";
import { LinkActions, LinkStatus, OrderBadges, OrderStatus, useLinkLabel, useMoney } from "../affiliate/parts";

type Summary = PartnerAffiliateSummary;
const ME = "/api/affiliate/me";

export function PartnerAffiliatePage() {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const ask = useAsk();
  const labelOf = useLinkLabel();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSummary(await api.get<Summary>(ME));
    } catch {
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Sends a change and re-reads the page. Resolves to true when the change was accepted. */
  async function run(send: () => Promise<unknown>, doneKey?: string) {
    setBusy(true);
    try {
      await send();
      if (doneKey) showToast("success", t(doneKey), "");
      await load();
      return true;
    } catch (err) {
      showToast("error", t("aff_action_failed"), errorText(err, ""));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function revoke(link: AffiliateLink) {
    if (!(await ask({ text: t("aff_link_revoke_q", { name: labelOf(link) }), action: t("aff_link_revoke"), danger: true }))) return;
    void run(() => api.post(`${ME}/links/${link.id}/revoke`, {}), "aff_link_revoked");
  }

  return (
    <AppShell area="partner" heading={t("nav_affiliate")}>
      <p className="page-subheading">{t("aff_partner_sub")}</p>
      {loading || !summary?.enabled ? (
        <Card>
          <p className="text-sm text-secondary">
            {t(loading ? "loading" : summary ? "aff_partner_off" : "aff_partner_failed")}
          </p>
        </Card>
      ) : (
        <>
          <MainLink summary={summary} busy={busy} onCreate={() => void run(() => api.post(`${ME}/link`, {}))} />
          <NamedLinks
            summary={summary}
            busy={busy}
            onRevoke={revoke}
            onCreate={(link) => run(() => api.post(`${ME}/links`, link), "aff_link_created")}
          />
          {summary.coupons.length > 0 ? (
            <Card id="affiliate-codes-card" title={t("aff_my_codes")}>
              <p className="text-sm text-secondary">{t("aff_codes_hint")}</p>
              {summary.coupons.map((coupon) => (
                <CopyField
                  key={coupon.id}
                  id={`affiliate-code-${coupon.id}`}
                  copyId={`affiliate-code-copy-${coupon.id}`}
                  value={coupon.code}
                  doneKey="aff_code_copied"
                  aria-label={t("aff_my_codes")}
                />
              ))}
            </Card>
          ) : null}
        </>
      )}
    </AppShell>
  );
}

/** The link to the shop's main address and what everything brought together. */
function MainLink({ summary, busy, onCreate }: { summary: Summary; busy: boolean; onCreate: () => void }) {
  const { t } = useI18n();
  const named = summary.links.length > 0;
  const active = named || summary.clicks > 0 || summary.purchases > 0 || summary.orders.length > 0;
  return (
    <Card id="affiliate-card" title={t("aff_card_title")}>
      {summary.link ? (
        <>
          <p className="text-sm text-secondary">{t("aff_link_hint")}</p>
          <CopyField
            id="affiliate-link"
            copyId="affiliate-copy"
            value={summary.link.url}
            doneKey="aff_link_copied"
            aria-label={t("aff_my_link")}
          />
        </>
      ) : (
        <>
          <p className="text-sm text-secondary">{t(named ? "aff_main_link_hint" : "aff_no_link_yet")}</p>
          <Button id="affiliate-create-link" size="sm" disabled={busy} onClick={onCreate}>
            {t("aff_create_link")}
          </Button>
        </>
      )}
      {summary.link || active ? <Results summary={summary} /> : null}
    </Card>
  );
}

function Results({ summary }: { summary: Summary }) {
  const { t, formatDate } = useI18n();
  const money = useMoney(summary.currency);
  // Without any link there is nothing to click.
  const clicks = Boolean(summary.link) || summary.links.length > 0 || summary.clicks > 0;
  const renewals = summary.renewals > 0 || summary.recurring_months > 0;
  const tiles: [id: string, label: string, value: string | number][] = [
    ...(clicks ? ([["affiliate-clicks", "aff_clicks", summary.clicks]] as [string, string, number][]) : []),
    ["affiliate-purchases", "aff_purchases", summary.purchases],
    ["affiliate-pending", "aff_pending_commission", money(summary.pending_commission)],
    ["affiliate-approved", "aff_approved_commission", money(summary.approved_commission)],
    ...(renewals ? ([["affiliate-renewals", "aff_renewals", summary.renewals]] as [string, string, number][]) : []),
  ];
  return (
    <>
      <div className="figure-row">
        {tiles.map(([id, label, value]) => (
          <div key={id}>
            <div className="text-xs text-tertiary">{t(label)}</div>
            <div id={id} className="font-bold text-primary">
              {value}
            </div>
          </div>
        ))}
      </div>
      {summary.orders.length > 0 ? (
        <>
          <h4 className="section-title">{t("aff_recent_orders")}</h4>
          <div className="table-scroll table-cards">
            <table className="data-table card-table" id="affiliate-orders">
              <thead>
                <tr>
                  <th className="cell-client">{t("aff_col_order")}</th>
                  <th>{t("aff_col_date")}</th>
                  <th>{t("aff_col_amount")}</th>
                  <th>{t("aff_col_commission")}</th>
                  <th>{t("aff_col_status")}</th>
                </tr>
              </thead>
              <tbody>
                {summary.orders.map((order) => (
                  <tr key={order.id}>
                    <td className="cell-client">
                      <div className="action-row">
                        <span>{order.order_id}</span>
                        <OrderBadges order={order} />
                      </div>
                    </td>
                    <td data-label={t("aff_col_date")} className="nowrap">{formatDate(order.occurred_at)}</td>
                    <td data-label={t("aff_col_amount")}>{money(order.amount, order.currency)}</td>
                    <td data-label={t("aff_col_commission")}>{money(order.commission, order.currency)}</td>
                    <td data-label={t("aff_col_status")}>
                      <OrderStatus status={order.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </>
  );
}

function NamedLinks({
  summary,
  busy,
  onCreate,
  onRevoke,
}: {
  summary: Summary;
  busy: boolean;
  onCreate: (link: { name: string; landing_path: string }) => Promise<boolean>;
  onRevoke: (link: AffiliateLink) => void;
}) {
  const { t } = useI18n();
  const money = useMoney(summary.currency);
  const labelOf = useLinkLabel();
  const [name, setName] = useState("");
  const [page, setPage] = useState("");
  const full = summary.link_slots_left <= 0;
  const renewals = summary.recurring_months > 0 || summary.links.some((link) => link.renewals > 0);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!(await onCreate({ name: name.trim(), landing_path: page.trim() }))) return;
    setName("");
    setPage("");
  }

  return (
    <Card id="affiliate-links-card" title={t("aff_links_title")}>
      <p className="text-sm text-secondary">{t("aff_links_hint")}</p>
      {summary.links.length > 0 ? (
        <div className="table-scroll table-cards">
          <table className="data-table card-table aff-links-table" id="affiliate-links-table">
            <thead>
              <tr>
                <th className="cell-client">{t("aff_link_col_name")}</th>
                <th>{t("aff_link_col_url")}</th>
                <th>{t("aff_link_col_page")}</th>
                <th>{t("aff_clicks")}</th>
                <th>{t("aff_purchases")}</th>
                {renewals ? <th>{t("aff_renewals")}</th> : null}
                <th>{t("aff_pending_commission")}</th>
                <th>{t("aff_approved_commission")}</th>
                <th>{t("aff_link_col_status")}</th>
                <th className="cell-actions" />
              </tr>
            </thead>
            <tbody>
              {summary.links.map((link) => (
                <tr key={link.id}>
                  <td className="cell-client">{labelOf(link)}</td>
                  <td data-label={t("aff_link_col_url")}>
                    {link.status === "live" ? (
                      <CopyField
                        id={`affiliate-link-url-${link.id}`}
                        className="aff-link-url-input"
                        value={link.url}
                        title={link.url}
                        doneKey="aff_link_copied"
                        aria-label={t("aff_my_link")}
                      />
                    ) : (
                      <span className="aff-link-cell-wrap text-tertiary">{link.url}</span>
                    )}
                  </td>
                  <td data-label={t("aff_link_col_page")} className="aff-link-cell-wrap">{link.landing_path || "—"}</td>
                  <td data-label={t("aff_clicks")}>{link.clicks}</td>
                  <td data-label={t("aff_purchases")}>{link.purchases}</td>
                  {renewals ? <td data-label={t("aff_renewals")}>{link.renewals}</td> : null}
                  <td data-label={t("aff_pending_commission")}>{money(link.pending_commission)}</td>
                  <td data-label={t("aff_approved_commission")}>{money(link.approved_commission)}</td>
                  <td data-label={t("aff_link_col_status")}>
                    <LinkStatus link={link} />
                  </td>
                  <td className="cell-actions">
                    <LinkActions link={link} onRevoke={busy ? undefined : () => onRevoke(link)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <form className="panel-form" onSubmit={(e) => void create(e)}>
        <p className="text-sm text-secondary">
          {full
            ? t("aff_link_limit_full", { max: summary.max_links })
            : t("aff_link_slots", { count: summary.link_slots_left })}
        </p>
        <FormField label={t("aff_link_name_label")} htmlFor="affiliate-link-name" hint={t("aff_link_name_hint")}>
          <TextInput
            id="affiliate-link-name"
            maxLength={60}
            autoComplete="off"
            disabled={full}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </FormField>
        <FormField label={t("aff_link_page_label")} htmlFor="affiliate-link-page" hint={t("aff_link_page_hint")}>
          <TextInput
            id="affiliate-link-page"
            maxLength={300}
            autoComplete="off"
            disabled={full}
            value={page}
            onChange={(e) => setPage(e.target.value)}
          />
        </FormField>
        <Button id="affiliate-link-create" type="submit" size="sm" disabled={busy || full || !name.trim()}>
          {t("aff_link_create")}
        </Button>
      </form>
    </Card>
  );
}
