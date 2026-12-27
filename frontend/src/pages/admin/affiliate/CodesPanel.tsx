import { useState, type FormEvent } from "react";
import type { AffiliateCoupon } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { useAsk } from "../../../components/Ask";
import { Button, Card, FormField, StatusBadge, TextInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { errorText } from "../settings/shared";
import { Pager } from "./Pager";
import { PartnerSelect, type PartnerOption } from "./PartnerSelect";
import { usePagedList, type Paged } from "./usePagedList";

const CODES = "/api/affiliate/coupons";
const EMPTY = { partner: "", code: "", promo: "" };

export function CodesPanel({ partners, isAdmin }: { partners: PartnerOption[]; isAdmin: boolean }) {
  const { api } = useAuth();
  const { t, formatDate } = useI18n();
  const { showToast } = useToast();
  const ask = useAsk();
  const { data, state, page, pages, setPage, reload } = usePagedList<Paged<AffiliateCoupon>>(CODES, {});
  const [draft, setDraft] = useState(EMPTY);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (part: Partial<typeof EMPTY>) => setDraft((now) => ({ ...now, ...part }));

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

  function add(e: FormEvent) {
    e.preventDefault();
    if (!draft.partner || !draft.code.trim()) return;
    void run(
      () =>
        api.post(CODES, {
          partner_id: Number(draft.partner),
          code: draft.code.trim(),
          stripe_promotion_code_id: draft.promo.trim() || null,
        }),
      "aff_code_added",
      () => {
        setDraft(EMPTY);
        setAdding(false);
        setPage(1);
      },
    );
  }

  async function revoke(coupon: AffiliateCoupon) {
    if (!(await ask({ text: t("aff_code_revoke_q", { code: coupon.code }), action: t("aff_code_revoke"), danger: true }))) return;
    void run(() => api.post(`${CODES}/${coupon.id}/revoke`, {}), "aff_code_revoked");
  }

  return (
    <Card
      id="affiliate-codes"
      title={t("aff_codes_title")}
      actions={
        isAdmin ? (
          <Button id="aff-code-open" size="sm" variant="secondary" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            {t("aff_code_add")}
          </Button>
        ) : undefined
      }
    >
      {adding ? (
        <form className="panel-form" onSubmit={add}>
          <FormField label={t("aff_col_partner")} htmlFor="aff-code-partner">
            <PartnerSelect
              id="aff-code-partner"
              partners={partners}
              empty={t("aff_choose_partner")}
              value={draft.partner}
              onChange={(e) => set({ partner: e.target.value })}
            />
          </FormField>
          <FormField label={t("aff_code_label")} htmlFor="aff-code-text" hint={t("aff_code_hint")}>
            <TextInput
              id="aff-code-text"
              maxLength={40}
              autoComplete="off"
              value={draft.code}
              onChange={(e) => set({ code: e.target.value })}
            />
          </FormField>
          <FormField label={t("aff_code_promo_label")} htmlFor="aff-code-promo" hint={t("aff_code_promo_hint")}>
            <TextInput
              id="aff-code-promo"
              maxLength={80}
              autoComplete="off"
              value={draft.promo}
              onChange={(e) => set({ promo: e.target.value })}
            />
          </FormField>
          <Button id="aff-code-add" type="submit" size="sm" disabled={busy}>
            {t("aff_code_add")}
          </Button>
        </form>
      ) : null}
      {!data || data.items.length === 0 ? (
        <p className="text-sm text-tertiary">
          {t(state === "loading" ? "loading" : state === "failed" ? "aff_codes_load_failed" : "aff_codes_empty")}
        </p>
      ) : (
        <div className="table-scroll table-cards">
          <table className="data-table card-table" id="aff-codes-table">
            <thead>
              <tr>
                <th className="cell-client">{t("aff_col_code")}</th>
                <th>{t("aff_col_partner")}</th>
                <th>{t("aff_col_stripe_id")}</th>
                <th>{t("aff_col_created")}</th>
                <th>{t("aff_col_status")}</th>
                {isAdmin ? <th className="cell-actions" /> : null}
              </tr>
            </thead>
            <tbody>
              {data.items.map((coupon) => {
                const live = coupon.status === "live";
                return (
                  <tr key={coupon.id}>
                    <td className="cell-client">{coupon.code}</td>
                    <td data-label={t("aff_col_partner")}>
                      {coupon.partner_name || t("aff_no_partner")}
                      {live && coupon.partner_active === false ? (
                        <div className="text-xs text-tertiary">{t("aff_code_partner_inactive")}</div>
                      ) : null}
                    </td>
                    <td data-label={t("aff_col_stripe_id")}>{coupon.stripe_promotion_code_id || "—"}</td>
                    <td data-label={t("aff_col_created")} className="nowrap">{formatDate(coupon.created_at)}</td>
                    <td data-label={t("aff_col_status")}>
                      <StatusBadge tone={live ? "success" : "neutral"}>
                        {t(live ? "aff_code_status_live" : "aff_code_status_revoked")}
                      </StatusBadge>
                    </td>
                    {isAdmin ? (
                      <td className="cell-actions">
                        {live ? (
                          <Button variant="danger" size="sm" disabled={busy} onClick={() => void revoke(coupon)}>
                            {t("aff_code_revoke")}
                          </Button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={page} pages={pages} onPage={setPage} />
    </Card>
  );
}
