import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { Lead, LeadField, Product } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { focusFirstInvalid, LeadFormFields, useLeadForm } from "../../leads/LeadForm";
import { messageOf } from "../../leads/model";

interface Precheck {
  duplicate: boolean;
  own_lead_id?: string;
  queue_position: number | null;
  share: number | null;
  policy: string;
}

export function PartnerNewLeadPage() {
  const { user, api } = useAuth();
  const { t, formatCurrency, formatNumber } = useI18n();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const state = useLeadForm();

  const [products, setProducts] = useState<Product[]>([]);
  const [fields, setFields] = useState<LeadField[]>([]);
  const [version, setVersion] = useState<string | null>(null);
  const [rate, setRate] = useState<number | null>(null);
  const [duplicate, setDuplicate] = useState<Precheck | null>(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const checked = useRef("");
  const userId = user?.id;

  useEffect(() => {
    let active = true;
    const read = <T,>(path: string, use: (data: T) => void) =>
      api.get<T>(path).then((data) => { if (active) use(data); }).catch(() => undefined);
    void read<{ products?: Product[] }>("/api/products", (data) =>
      setProducts((data.products ?? []).filter((product) => product.active && product.offered)));
    void read<{ fields?: LeadField[]; version?: string }>("/api/lead-fields", (data) => {
      setFields((data.fields ?? []).filter((field) => field.active));
      setVersion(data.version ?? null);
    });
    if (userId) {
      void read<{ partner?: { total_percent?: number } }>(`/api/partner-bonuses/${userId}`, (data) =>
        setRate(data.partner?.total_percent ?? null));
    }
    return () => {
      active = false;
    };
  }, [api, userId]);

  async function checkDuplicate() {
    const nip = state.form.nip.trim();
    const website = state.form.website.trim();
    const key = `${nip}|${website}`;
    if (!/^\d{10}$/.test(nip) || !website || key === checked.current) return;
    checked.current = key;
    let found: Precheck | null = null;
    try {
      const data = await api.post<Precheck>("/api/leads/precheck", { nip, website });
      found = data.duplicate ? data : null;
    } catch {
      // The submission itself is checked again by the server.
      if (key === checked.current) checked.current = "";
      return;
    }
    if (key === checked.current) setDuplicate(found);
  }

  const share = duplicate?.share ?? 100;
  const own = duplicate?.own_lead_id;
  const blocked = own
    ? t("pt_duplicate_own", { id: own })
    : duplicate?.policy === "reject" ? t("pt_duplicate_blocked") : "";
  const commission = rate === null ? null : (Number(state.form.value) || 0) * (rate / 100) * (share / 100);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting || blocked) return;
    const body = state.read(fields);
    if (!body) {
      showToast("error", t("pt_fill_required"), t("pt_fill_starred"));
      focusFirstInvalid("new-lead-form");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      const { lead } = await api.post<{ lead?: Lead }>("/api/leads", {
        ...body, ...(version === null ? {} : { lead_fields_version: version }),
      });
      showToast("success", t("pt_lead_submitted"), lead ? t("pt_submitted_detail", { id: lead.id }) : "");
      navigate("/partner/leads");
    } catch (err) {
      setError(`${messageOf(err) || t("pt_save_failed")} ${t("pt_data_kept")}`);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AppShell area="partner" heading={t("form_lead_title")}>
      <Card title={t("dane_klienta")}>
        <form id="new-lead-form" onSubmit={(e) => void submit(e)} noValidate>
          <LeadFormFields state={state} prefix="lead" products={products} fields={fields}
            onIdentityBlur={() => void checkDuplicate()} />

          {duplicate ? (
            <div className="lead-notice" role="status">
              <p>{blocked || `${t("pt_duplicate_client")}${t("pt_duplicate_queue")}`}</p>
              {!own && duplicate.queue_position ? (
                <span className="badge badge-warning">
                  {t("pt_queue_position", { position: duplicate.queue_position, share: formatNumber(share) })}
                </span>
              ) : null}
            </div>
          ) : null}

          <p className="text-sm text-secondary">
            {t("pt_estimated_commission")}:{" "}
            <strong id="commission-preview">{commission === null ? "—" : formatCurrency(commission)}</strong>
            {rate === null ? null : (
              <> ({formatNumber(rate)}%{share < 100 ? t("pt_share_multiplier", { share: formatNumber(share) }) : ""})</>
            )}
          </p>

          {error ? <div className="error-box" role="alert">{error}</div> : null}
          <Button id="submit-lead-btn" type="submit" size="lg" disabled={submitting || Boolean(blocked) || !products.length}>
            {t(submitting ? "pt_saving" : "action_submit_lead")}
          </Button>
        </form>
      </Card>
    </AppShell>
  );
}
