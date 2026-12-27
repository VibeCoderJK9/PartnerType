import { useState, type FormEvent } from "react";
import type { AffiliateLink } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { useAsk } from "../../../components/Ask";
import { Button, Card, FormField, SelectInput, TextInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { LinkActions, LinkStatus, useLinkLabel, useMoney } from "../../affiliate/parts";
import { errorText } from "../settings/shared";
import { Pager } from "./Pager";
import { PartnerSelect, type PartnerOption } from "./PartnerSelect";
import { usePagedList, type Paged } from "./usePagedList";

const LINKS = "/api/affiliate/links";
const EMPTY = { partner: "", name: "", page: "" };

export function LinksPanel({ partners, isAdmin }: { partners: PartnerOption[]; isAdmin: boolean }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const ask = useAsk();
  const labelOf = useLinkLabel();
  const [filters, setFilters] = useState({ partner_id: "", status: "" });
  const { data, state, page, pages, setPage, reload } = usePagedList<Paged<AffiliateLink> & { currency?: string }>(
    LINKS,
    filters,
  );
  const money = useMoney(data?.currency);
  const [draft, setDraft] = useState(EMPTY);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (part: Partial<typeof EMPTY>) => setDraft((now) => ({ ...now, ...part }));
  const filter = (part: Partial<typeof filters>) => {
    setFilters((now) => ({ ...now, ...part }));
    setPage(1);
  };

  async function run(send: () => Promise<unknown>, doneKey: string, after?: () => void) {
    setBusy(true);
    try {
      await send();
      showToast("success", t(doneKey), "");
      after?.();
      await reload();
    } catch (err) {
      showToast("error", t("aff_action_failed"), errorText(err, ""));
    } finally {
      setBusy(false);
    }
  }

  function create(e: FormEvent) {
    e.preventDefault();
    if (!draft.partner || !draft.name.trim()) return;
    void run(
      () =>
        api.post(LINKS, {
          partner_id: Number(draft.partner),
          name: draft.name.trim(),
          landing_path: draft.page.trim(),
        }),
      "aff_link_created",
      () => {
        setDraft(EMPTY);
        setAdding(false);
        setPage(1);
      },
    );
  }

  async function revoke(link: AffiliateLink) {
    if (!(await ask({ text: t("aff_link_revoke_q", { name: labelOf(link) }), action: t("aff_link_revoke"), danger: true }))) return;
    void run(() => api.post(`${LINKS}/${link.id}/revoke`, {}), "aff_link_revoked");
  }

  const filtered = Boolean(filters.partner_id || filters.status);
  return (
    <Card
      id="affiliate-links"
      title={t("aff_links_admin_title")}
      actions={
        isAdmin ? (
          <Button id="aff-link-open" size="sm" variant="secondary" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            {t("aff_link_create")}
          </Button>
        ) : undefined
      }
    >
      {adding ? (
        <form className="panel-form" onSubmit={create}>
          <FormField label={t("aff_link_col_partner")} htmlFor="aff-link-partner">
            <PartnerSelect
              id="aff-link-partner"
              partners={partners}
              empty={t("aff_choose_partner")}
              value={draft.partner}
              onChange={(e) => set({ partner: e.target.value })}
            />
          </FormField>
          <FormField label={t("aff_link_name_label")} htmlFor="aff-link-name" hint={t("aff_link_name_hint")}>
            <TextInput
              id="aff-link-name"
              maxLength={60}
              autoComplete="off"
              value={draft.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </FormField>
          <FormField label={t("aff_link_page_label")} htmlFor="aff-link-page" hint={t("aff_link_page_hint")}>
            <TextInput
              id="aff-link-page"
              maxLength={300}
              autoComplete="off"
              value={draft.page}
              onChange={(e) => set({ page: e.target.value })}
            />
          </FormField>
          <Button id="aff-link-create" type="submit" size="sm" disabled={busy}>
            {t("aff_link_create")}
          </Button>
        </form>
      ) : null}
      {data?.items.length || filtered ? (
        <div className="filter-bar">
          <PartnerSelect
            id="aff-links-filter-partner"
            aria-label={t("aff_link_col_partner")}
            partners={partners}
            empty={t("all_partners")}
            value={filters.partner_id}
            onChange={(e) => filter({ partner_id: e.target.value })}
          />
          <SelectInput
            id="aff-links-filter-status"
            aria-label={t("aff_filter_status")}
            value={filters.status}
            onChange={(e) => filter({ status: e.target.value })}
          >
            <option value="">{t("aff_links_filter_all")}</option>
            <option value="live">{t("aff_link_live")}</option>
            <option value="revoked">{t("aff_link_off")}</option>
          </SelectInput>
        </div>
      ) : null}
      {!data || data.items.length === 0 ? (
        <p className="text-sm text-tertiary">
          {t(
            state === "loading"
              ? "loading"
              : state === "failed"
                ? "aff_links_load_failed"
                : filtered
                  ? "aff_links_empty_filtered"
                  : "aff_links_empty",
          )}
        </p>
      ) : (
        <div className="table-scroll table-cards">
          <table className="data-table card-table aff-links-table" id="aff-links-table">
            <thead>
              <tr>
                <th className="cell-client">{t("aff_link_col_partner")}</th>
                <th>{t("aff_link_col_name")}</th>
                <th>{t("aff_link_col_url")}</th>
                <th>{t("aff_link_col_page")}</th>
                <th>{t("aff_clicks")}</th>
                <th>{t("aff_purchases")}</th>
                <th>{t("aff_renewals")}</th>
                <th>{t("aff_pending_commission")}</th>
                <th>{t("aff_approved_commission")}</th>
                <th>{t("aff_link_col_status")}</th>
                <th className="cell-actions" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((link) => (
                <tr key={link.id}>
                  <td className="cell-client">
                    {link.partner_name || t("aff_no_partner")}
                    {link.status === "live" && link.partner_active === false ? (
                      <div className="text-xs text-tertiary">{t("aff_link_partner_inactive")}</div>
                    ) : null}
                  </td>
                  <td data-label={t("aff_link_col_name")}>{labelOf(link)}</td>
                  <td data-label={t("aff_link_col_url")} className="aff-link-cell-wrap">{link.url || "—"}</td>
                  <td data-label={t("aff_link_col_page")} className="aff-link-cell-wrap">{link.landing_path || "—"}</td>
                  <td data-label={t("aff_clicks")}>{link.clicks}</td>
                  <td data-label={t("aff_purchases")}>{link.purchases}</td>
                  <td data-label={t("aff_renewals")}>{link.renewals}</td>
                  <td data-label={t("aff_pending_commission")}>{money(link.pending_commission, link.currency)}</td>
                  <td data-label={t("aff_approved_commission")}>{money(link.approved_commission, link.currency)}</td>
                  <td data-label={t("aff_link_col_status")}>
                    <LinkStatus link={link} />
                  </td>
                  <td className="cell-actions">
                    <LinkActions link={link} onRevoke={isAdmin ? () => void revoke(link) : undefined} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={page} pages={pages} onPage={setPage} />
    </Card>
  );
}
