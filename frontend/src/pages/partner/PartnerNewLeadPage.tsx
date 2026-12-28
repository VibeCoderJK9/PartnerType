import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { Lead, LeadField, Product } from "../../api/types";
import { ApiError } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, EmptyState } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { formKeys, formValues, type LeadDraft } from "../../leads/draft";
import { focusFirstInvalid, LeadFormFields, useLeadForm, type Places } from "../../leads/LeadForm";
import { messageOf, wholeNip } from "../../leads/model";
import { DraftMail } from "./leads/DraftMail";

interface Precheck {
  duplicate: boolean;
  own_lead_id?: string;
  queue_position: number | null;
  share: number | null;
  policy: string;
}

/** The lead form, empty or filled in from an e-mail (?draft=12). */
export function PartnerNewLeadPage() {
  const draftId = useSearchParams()[0].get("draft");
  return <NewLead key={draftId} draftId={draftId} />;
}

type DraftState = LeadDraft | "none" | "loading" | "gone" | "failed";

function NewLead({ draftId }: { draftId: string | null }) {
  const { user, api } = useAuth();
  const { t, formatCurrency, formatNumber } = useI18n();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const state = useLeadForm();

  const [products, setProducts] = useState<Product[]>([]);
  const [fields, setFields] = useState<LeadField[]>([]);
  const [places, setPlaces] = useState<Places>({});
  const [version, setVersion] = useState<string | null>(null);
  const [rate, setRate] = useState<number | null>(null);
  const [duplicate, setDuplicate] = useState<Precheck | null>(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const checked = useRef("");
  const userId = user?.id;
  const [draft, setDraft] = useState<DraftState>(draftId === null ? "none" : "loading");
  const opened = typeof draft === "object" ? draft : null;
  const { fill } = state;

  useEffect(() => {
    if (draft !== "loading") return;
    if (!/^\d{1,19}$/.test(draftId ?? "")) {
      setDraft("gone");
      return;
    }
    let active = true;
    api.get<{ draft: LeadDraft }>(`/api/lead-drafts/${draftId}`).then(({ draft: found }) => {
      if (!active) return;
      fill(formValues(found), formKeys(found.missing));
      setDraft(found);
    }).catch((err: unknown) => {
      if (active) setDraft(err instanceof ApiError && err.status === 404 ? "gone" : "failed");
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fill only sets state
  }, [api, draft, draftId]);

  // The client from the e-mail is checked for a duplicate like a typed one.
  useEffect(() => {
    if (opened) void checkDuplicate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened draft
  }, [opened]);

  useEffect(() => {
    let active = true;
    const read = <T,>(path: string, use: (data: T) => void) =>
      api.get<T>(path).then((data) => { if (active) use(data); }).catch(() => undefined);
    void read<{ products?: Product[] }>("/api/products", (data) =>
      setProducts((data.products ?? []).filter((product) => product.active && product.offered)));
    void read<{ fields?: LeadField[]; version?: string; standard?: Places }>("/api/lead-fields", (data) => {
      setFields((data.fields ?? []).filter((field) => field.active));
      setPlaces(data.standard ?? {});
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
    const nip = wholeNip(state.form.nip);
    const website = state.form.website.trim();
    const key = `${nip}|${website}`;
    if (key === checked.current) return;
    checked.current = key;
    if (!nip && !website) {
      setDuplicate(null);
      return;
    }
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
  const commission = rate === null ? null : Math.max(0, Number(state.form.value) || 0) * (rate / 100) * (share / 100);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting || blocked) return;
    const body = state.read(fields, places);
    if (!body) {
      showToast("error", t("pt_fill_required"), t("pt_fill_starred"));
      focusFirstInvalid("new-lead-form");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      const { lead } = await api.post<{ lead?: Lead }>(opened ? `/api/lead-drafts/${opened.id}/submit` : "/api/leads", {
        ...body, ...(version === null ? {} : { lead_fields_version: version }),
      });
      showToast("success", t("pt_lead_submitted"), lead ? t("pt_submitted_detail", { id: lead.id }) : "");
      navigate("/partner/leads#registration");
    } catch (err) {
      setError(`${messageOf(err) || t("pt_save_failed")} ${t("pt_data_kept")}`);
    } finally {
      setSubmitting(false);
    }
  }

  async function discard() {
    try {
      await api.delete(`/api/lead-drafts/${draftId}`);
      showToast("success", t("ld_discarded"), "");
      navigate("/partner/leads");
    } catch (err) {
      showToast("error", t("pt_save_failed"), messageOf(err));
    }
  }

  if (draft === "loading" || draft === "failed") {
    return (
      <AppShell area="partner" heading={t("nav_new_lead")}>
        {draft === "loading" ? (
          <div className="comments-loading"><span className="spinner" aria-label={t("ld_mail_title")} /></div>
        ) : (
          <EmptyState title={t("nie_udalo_sie_zaladowac_danych_sprobuj_ponownie")}
            action={<Button variant="secondary" size="sm" onClick={() => setDraft("loading")}>{t("sprobuj_ponownie")}</Button>} />
        )}
      </AppShell>
    );
  }

  return (
    <AppShell area="partner" heading={t("nav_new_lead")}>
      {draft === "gone" ? <div className="lead-notice" role="status"><p>{t("ld_gone")}</p></div> : null}
      <div className={opened ? "lead-draft-check" : undefined}>
        {opened ? <DraftMail draft={opened} onDiscard={discard} /> : null}
        <Card title={t("dane_klienta")}>
          <form id="new-lead-form" onSubmit={(e) => void submit(e)} noValidate>
            <LeadFormFields state={state} prefix="lead" products={products} fields={fields} places={places}
              onIdentityBlur={() => void checkDuplicate()} />

            {duplicate ? (
              <div className="lead-notice" role="status">
                <p>{blocked || `${t("pt_duplicate_client")}${t("pt_duplicate_queue")}`}</p>
                {!blocked && duplicate.queue_position ? (
                  <span className="badge badge-warning">
                    {t("pt_queue_position", { position: duplicate.queue_position, share: formatNumber(share) })}
                  </span>
                ) : null}
              </div>
            ) : null}

            {blocked ? null : (
              <p className="commission-line text-secondary">
                {t("pt_estimated_commission")}:{" "}
                <strong id="commission-preview">{commission === null ? "—" : formatCurrency(commission)}</strong>
                {rate === null ? null : (
                  <> ({formatNumber(rate)}%{share < 100 ? t("pt_share_multiplier", { share: formatNumber(share) }) : ""})</>
                )}
              </p>
            )}

            {error ? <div className="error-box" role="alert">{error}</div> : null}
            <Button id="submit-lead-btn" type="submit" size="lg" disabled={submitting || Boolean(blocked) || !products.length}>
              {t(submitting ? "pt_saving" : "action_submit_lead")}
            </Button>
          </form>
        </Card>
      </div>
    </AppShell>
  );
}
