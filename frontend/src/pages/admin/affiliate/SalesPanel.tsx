import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { AffiliateConversion } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { useAsk } from "../../../components/Ask";
import { Button, Card, SelectInput, StatusBadge } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { closing } from "../../../company";
import { useI18n } from "../../../i18n";
import { OrderBadges, OrderStatus, useMoney } from "../../affiliate/parts";
import { errorText } from "../settings/shared";
import { Pager } from "./Pager";
import { PartnerSelect, type PartnerOption } from "./PartnerSelect";
import { usePagedList, type Paged } from "./usePagedList";

type Order = AffiliateConversion;
type SalesPage = Paged<Order> & { recurring_months: number };
interface DecisionAnswer {
  results?: { id: number; result: string }[];
}

const LIST = "/api/affiliate/conversions";
const REVIEW = "review";
const STATUSES = ["pending", "unattributed", "approved", "rejected", "refunded", "refund_after_approval", "reversed"];
const FLAG_LABELS: Record<string, string> = {
  self_referral: "aff_flag_self_referral",
  click_orders: "aff_flag_click_orders",
  refund_share: "aff_flag_refund_share",
  fast_purchase: "aff_flag_fast_purchase",
};
/** Results of an order the server left as it was. It answers 200 for the whole request. */
const NOT_DONE: Record<string, string> = {
  partner_inactive: "aff_result_partner_inactive",
  initial_order_cancelled: "aff_result_initial_cancelled",
  recurring_disabled: "aff_result_recurring_disabled",
  skipped: "aff_result_skipped",
  flagged: "aff_result_flagged",
  held_by_first_payment: "aff_result_held_by_first_payment",
};

/** Why a waiting order cannot be approved; null when it can. */
function blockedBy(order: Order, recurringMonths: number) {
  if (order.partner_active === false) {
    if (order.partner_id == null) return "aff_partner_removed_info";
    // An erased account is never brought back to be paid.
    return order.partner_state === "erased" ? "aff_partner_erased_info" : "aff_partner_inactive_info";
  }
  if (order.is_renewal && order.initial_order_cancelled) return "aff_initial_cancelled_info";
  if (order.is_renewal && recurringMonths === 0) return "aff_recurring_disabled_info";
  return null;
}

export function SalesPanel({ partners, isAdmin, reads }: { partners: PartnerOption[]; isAdmin: boolean; reads: number }) {
  const { api } = useAuth();
  const { t, pluralize, formatDate } = useI18n();
  const { showToast } = useToast();
  const ask = useAsk();
  const money = useMoney();
  const [params] = useSearchParams();
  const [status, setStatus] = useState(() => {
    const asked = params.get("status") ?? "";
    return asked === REVIEW || STATUSES.includes(asked) ? asked : "pending";
  });
  const { data, state, page, pages, setPage, reload } = usePagedList<SalesPage>(
    LIST,
    status === REVIEW ? { review: "1" } : { status },
  );
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);

  // Opens on what waits for approval. When that is empty, the other orders are
  // shown at once: one may need a partner, or a decision after a refund.
  const settled = useRef(params.has("status"));
  useEffect(() => {
    if (settled.current || !data) return;
    settled.current = true;
    if (!data.total) setStatus("");
  }, [data]);

  // Settings decide what may be approved, so a change there re-reads the orders.
  useEffect(() => {
    if (reads > 0) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reads]);

  // A selection only ever covers the orders on screen.
  const goTo = (next: number) => {
    setSelected([]);
    setPage(next);
  };

  const reasons = (codes: string[]) => [...new Set(codes.map((code) => t(FLAG_LABELS[code] ?? "aff_flag_other")))];

  async function act<A>(send: () => Promise<A>, report: (answer: A) => void) {
    if (busy) return;
    setBusy(true);
    try {
      report(await send());
      setSelected([]);
      await reload();
    } catch (err) {
      showToast("error", t("aff_action_failed"), errorText(err, ""));
    } finally {
      setBusy(false);
    }
  }

  /** Says what the server did, order by order. Anything unknown counts as not done. */
  function reportDecision(answer: DecisionAnswer, done: string, doneKey: string) {
    const results = answer.results ?? [];
    const counts = new Map<string, number>();
    for (const { result } of results) {
      const key = result === done || Object.hasOwn(NOT_DONE, result) ? result : "skipped";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const changed = counts.get(done);
    if (changed) showToast("success", t(doneKey), results.length > 1 ? pluralize(changed, "unit_order") : "");
    for (const [result, key] of Object.entries(NOT_DONE)) {
      const count = counts.get(result);
      if (count) showToast("warning", t(key, { orders: pluralize(count, "unit_order") }), "");
    }
  }

  const approve = (ids: number[], confirmed = false) =>
    act(
      () => api.post<DecisionAnswer>(`${LIST}/approve`, confirmed ? { ids, confirm_flagged: true } : { ids }),
      (answer) => reportDecision(answer, "approved", "aff_approved_toast"),
    );
  const reject = (id: number) =>
    act(
      () => api.post<DecisionAnswer>(`${LIST}/reject`, { ids: [id] }),
      (answer) => reportDecision(answer, "rejected", "aff_rejected_toast"),
    );

  async function approveOne(order: Order) {
    // A renewal behind its first payment goes as it is: the server answers
    // that the first payment has to be decided first.
    const held = order.is_renewal && order.flags_inherited.length > 0;
    if (held || order.flags.length === 0) return void approve([order.id]);
    const question = t("aff_flag_confirm", { order: order.order_id, reasons: reasons(order.flags).join("; ") });
    if (await ask({ text: question, action: t("aff_approve") })) void approve([order.id], true);
  }

  const assign = (order: Order, partnerId: number) =>
    act(
      () => api.post<{ flags?: string[] }>(`${LIST}/${order.id}/assign`, { partner_id: partnerId }),
      ({ flags = [] }) =>
        flags.length > 0
          ? showToast("warning", t("aff_assigned_review", { reasons: reasons(flags).join("; ") }), "")
          : showToast("success", t("aff_assigned_toast"), ""),
    );

  async function reverse(order: Order) {
    if (!(await ask({ text: t("aff_reverse_q", { order: order.order_id }), action: t("aff_reverse"), danger: true }))) return;
    void act(
      () => api.post(`${LIST}/${order.id}/reverse`, {}),
      () => showToast("success", t("aff_reversed_toast"), ""),
    );
  }

  const recurring = data?.recurring_months ?? 0;
  const canSelect = (order: Order) =>
    isAdmin &&
    order.status === "pending" &&
    !blockedBy(order, recurring) &&
    order.flags.length === 0 &&
    order.flags_inherited.length === 0;
  // An order ticked while the next list was loading may be gone by now.
  const chosen = (data?.items ?? []).filter((order) => selected.includes(order.id) && canSelect(order)).map((order) => order.id);

  function actions(order: Order) {
    if (order.status === "refund_after_approval") {
      if (order.commission_paid) return <Note>{t("aff_paid_info")}</Note>;
      if (Number(order.refunded_amount) < Number(order.amount)) return <Note>{t("aff_partial_info")}</Note>;
      return isAdmin ? (
        <Button variant="danger" size="sm" disabled={busy} onClick={() => void reverse(order)}>
          {t("aff_reverse")}
        </Button>
      ) : null;
    }
    if (!isAdmin || (order.status !== "pending" && order.status !== "unattributed")) return null;
    const blocked = order.status === "pending" ? blockedBy(order, recurring) : null;
    return (
      <>
        {blocked ? <Note>{t(blocked)}</Note> : null}
        {order.status === "unattributed" ? (
          <AssignControl partners={partners} busy={busy} onAssign={(id) => void assign(order, id)} />
        ) : null}
        {order.status === "pending" && !blocked ? (
          <Button size="sm" disabled={busy} onClick={() => void approveOne(order)}>
            {t("aff_approve")}
          </Button>
        ) : null}
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void reject(order.id)}>
          {t("aff_reject")}
        </Button>
      </>
    );
  }

  return (
    <Card title={t("aff_sales_title")} id="affiliate-sales">
      <div className="filter-bar">
        <SelectInput
          id="aff-status-filter"
          aria-label={t("aff_filter_status")}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            goTo(1);
          }}
        >
          {["", REVIEW, ...STATUSES].map((value) => (
            <option key={value} value={value}>
              {t(`aff_status_${value || "all"}`)}
            </option>
          ))}
        </SelectInput>
        {chosen.length > 0 ? (
          <Button id="aff-approve-selected" size="sm" disabled={busy} onClick={() => void approve(chosen)}>
            {t("aff_approve_selected", { count: chosen.length })}
          </Button>
        ) : null}
      </div>
      {!data || data.items.length === 0 ? (
        <p className="text-sm text-tertiary">
          {t(state === "loading" ? "loading" : state === "failed" ? "aff_load_failed" : "aff_empty")}
        </p>
      ) : (
        <div className="table-scroll table-cards">
          <table className="data-table card-table" id="aff-table">
            <thead>
              <tr>
                <th className="cell-check" />
                <th className="cell-client">{t("aff_col_order")}</th>
                <th>{t("aff_col_date")}</th>
                <th>{t("aff_col_partner")}</th>
                <th>{t("aff_col_amount")}</th>
                <th>{t("aff_col_commission")}</th>
                <th>{t("aff_col_status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((order) => {
                const held = order.status === "pending" && order.is_renewal ? reasons(order.flags_inherited) : [];
                return (
                  <tr key={order.id}>
                    <td className="cell-check">
                      {canSelect(order) ? (
                        <input
                          type="checkbox"
                          aria-label={t("aff_select_order", { order: order.order_id })}
                          checked={selected.includes(order.id)}
                          onChange={(e) =>
                            setSelected((now) =>
                              e.target.checked ? [...now, order.id] : now.filter((id) => id !== order.id),
                            )
                          }
                        />
                      ) : null}
                    </td>
                    <td className="cell-client">
                      <div className="action-row">
                        <span className="cell-primary">{order.order_id}</span>
                        <OrderBadges order={order} />
                      </div>
                      <SourceLines order={order} />
                    </td>
                    <td className="nowrap" data-label={t("aff_col_date")}>{formatDate(order.occurred_at)}</td>
                    <td data-label={t("aff_col_partner")}>{order.partner_name || t("aff_no_partner")}</td>
                    <td data-label={t("aff_col_amount")}>
                      <span className="nowrap">{money(order.amount, order.currency)}</span>
                      {order.refunded_amount ? (
                        <Note>{t("aff_refunded_amount", { amount: money(order.refunded_amount, order.currency) })}</Note>
                      ) : null}
                    </td>
                    <td className="nowrap" data-label={t("aff_col_commission")}>{money(order.commission, order.currency)}</td>
                    <td data-label={t("aff_col_status")}>
                      <div className="chip-list">
                        <OrderStatus status={order.status} />
                        {[...reasons(order.flags), ...held].map((label) => (
                          <StatusBadge key={label} tone="warning">
                            {label}
                          </StatusBadge>
                        ))}
                      </div>
                      {held.length > 0 ? <Note>{t("aff_flag_inherited")}</Note> : null}
                    </td>
                    <td className="cell-actions">
                      <div className="action-row">{actions(order)}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={page} pages={pages} onPage={goTo} />
    </Card>
  );
}

function Note({ children }: { children: string }) {
  return <div className="text-xs text-tertiary">{children}</div>;
}

/** Where the order came from, and which code or link did not count. */
function SourceLines({ order }: { order: Order }) {
  const { t } = useI18n();
  const lines: string[] = [];
  if (order.partner_id != null) {
    // Attribution goes first: a renewal of a hand-assigned subscription still carries its link.
    if (order.attribution == null) lines.push(t("aff_order_by_hand"));
    else if (order.link_id != null) {
      if (order.link_name == null) lines.push(t(order.link_revoked ? "aff_order_main_link_off" : "aff_default_link_name"));
      else lines.push(t(order.link_revoked ? "aff_order_link_off" : "aff_order_link", { name: order.link_name }));
    }
  }
  if (order.attribution === "code" && order.coupon_code) lines.push(t("aff_code_used", { code: order.coupon_code }));
  else if (order.coupon_ref) lines.push(t("aff_code_given", { code: order.coupon_ref }));
  if (order.link_partner_name) lines.push(t("aff_link_overridden", { partner: closing(order.link_partner_name) }));
  return (
    <>
      {lines.map((line) => (
        <Note key={line}>{line}</Note>
      ))}
    </>
  );
}

function AssignControl({
  partners,
  busy,
  onAssign,
}: {
  partners: PartnerOption[];
  busy: boolean;
  onAssign: (partnerId: number) => void;
}) {
  const { t } = useI18n();
  const [partnerId, setPartnerId] = useState("");
  return (
    <>
      <PartnerSelect
        partners={partners}
        empty={t("aff_choose_partner")}
        aria-label={t("aff_choose_partner")}
        value={partnerId}
        onChange={(e) => setPartnerId(e.target.value)}
      />
      <Button variant="secondary" size="sm" disabled={busy || !partnerId} onClick={() => onAssign(Number(partnerId))}>
        {t("aff_assign")}
      </Button>
    </>
  );
}
