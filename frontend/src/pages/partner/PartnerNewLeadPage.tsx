import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { LeadField, Product } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, FormField, SelectInput, TextInput, TextareaInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

const SECTORS = [
  { value: "IT", key: "sector_it" },
  { value: "Produkcja", key: "sector_production" },
  { value: "Handel", key: "sector_commerce" },
  { value: "Finanse", key: "sector_finance" },
  { value: "Medycyna", key: "sector_medical" },
  { value: "Edukacja", key: "sector_education" },
  { value: "Logistyka", key: "sector_logistics" },
  { value: "Budownictwo", key: "sector_construction" },
  { value: "Inne", key: "sector_other" },
];

export function PartnerNewLeadPage() {
  const { api } = useAuth();
  const { lang, t } = useI18n();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [products, setProducts] = useState<Product[]>([]);
  const [leadFields, setLeadFields] = useState<LeadField[]>([]);
  const [leadFieldsVersion, setLeadFieldsVersion] = useState<number | null>(null);
  const [clientName, setClientName] = useState("");
  const [company, setCompany] = useState("");
  const [clientEmail, setClientEmail] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [sector, setSector] = useState("");
  const [nip, setNip] = useState("");
  const [website, setWebsite] = useState("");
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [value, setValue] = useState("");
  const [notes, setNotes] = useState("");
  const [customFields, setCustomFields] = useState<Record<string, string>>({});
  const [precheckWarning, setPrecheckWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get<{ products?: Product[] }>("/api/products").catch(() => ({ products: [] })),
      api
        .get<{ fields?: LeadField[]; version?: number }>("/api/lead-fields")
        .catch((): { fields?: LeadField[]; version?: number } => ({ fields: [] })),
    ]).then(([pRes, fRes]) => {
      if (!active) return;
      const offered = (pRes.products ?? []).filter((p) => Boolean(p.active) && Boolean(p.offered));
      setProducts(offered);
      setLeadFields((fRes.fields ?? []).filter((f) => Boolean(f.active)));
      setLeadFieldsVersion(typeof fRes.version === "number" ? fRes.version : null);
    });
    return () => {
      active = false;
    };
  }, [api]);

  async function runPrecheck() {
    if (!nip.trim() && !company.trim()) return;
    try {
      const res = await api.post<{ duplicate?: boolean; message?: string }>("/api/leads/precheck", {
        nip: nip.trim(),
        company: company.trim(),
        website: website.trim(),
      });
      setPrecheckWarning(res.duplicate ? res.message || t("pt_duplicate_client") : null);
    } catch {
      // Non-blocking advisory check
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const chosenProduct = products.find((p) => String(p.id) === productId);
      const numericValue = Number(value) || 0;
      const numericQty = Number(quantity) || 1;
      const payload: Record<string, unknown> = {
        client_name: clientName.trim(),
        company: company.trim(),
        client_email: clientEmail.trim(),
        client_phone: clientPhone.trim(),
        sector,
        nip: nip.trim(),
        website: website.trim(),
        quantity: numericQty,
        value: numericValue,
        notes: notes.trim(),
      };
      if (chosenProduct) {
        payload.product_id = chosenProduct.id;
      }
      if (leadFields.length > 0) {
        payload.lead_field_values = customFields;
        if (leadFieldsVersion !== null) {
          payload.lead_fields_version = leadFieldsVersion;
        }
      }
      await api.post("/api/leads", payload);
      showToast("success", t("pt_lead_submitted"), "");
      navigate("/partner/leads");
    } catch (err) {
      // Preserve every entered input on failed submission.
      setError(err instanceof Error ? err.message : t("err_generic_title"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AppShell area="partner" heading={t("form_lead_title")}>
      <Card title={t("dane_klienta")}>
        <form id="new-lead-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          {error ? (
            <div className="auth-error show" role="alert" style={{ marginBottom: 16 }}>
              <span>{error}</span>
            </div>
          ) : null}
          {precheckWarning ? (
            <div className="auth-error show" role="status" style={{ marginBottom: 16 }}>
              <span>{precheckWarning}</span>
            </div>
          ) : null}

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            <FormField label={t("form_lead_client_name")} htmlFor="lead-client-name" required>
              <TextInput
                id="lead-client-name"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                required
              />
            </FormField>
            <FormField label={t("form_lead_company")} htmlFor="lead-company" required>
              <TextInput
                id="lead-company"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                onBlur={() => void runPrecheck()}
                required
              />
            </FormField>
            <FormField label={t("form_lead_client_email")} htmlFor="lead-email" required>
              <TextInput
                id="lead-email"
                type="email"
                value={clientEmail}
                onChange={(e) => setClientEmail(e.target.value)}
                required
              />
            </FormField>
            <FormField label={t("form_lead_client_phone")} htmlFor="lead-phone">
              <TextInput
                id="lead-phone"
                type="tel"
                value={clientPhone}
                onChange={(e) => setClientPhone(e.target.value)}
              />
            </FormField>
            <FormField label={t("form_lead_sector")} htmlFor="lead-sector">
              <SelectInput id="lead-sector" value={sector} onChange={(e) => setSector(e.target.value)}>
                <option value="">{t("sector_choose")}</option>
                {SECTORS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {t(s.key)}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label={t("form_lead_nip")} htmlFor="lead-nip">
              <TextInput
                id="lead-nip"
                value={nip}
                onChange={(e) => setNip(e.target.value)}
                onBlur={() => void runPrecheck()}
              />
            </FormField>
            <FormField label={t("form_lead_website")} htmlFor="lead-website">
              <TextInput
                id="lead-website"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </FormField>
            <FormField label={t("nav_products")} htmlFor="lead-product" required>
              <SelectInput
                id="lead-product"
                value={productId}
                disabled={products.length === 0}
                onChange={(e) => {
                  setProductId(e.target.value);
                  const found = products.find((p) => String(p.id) === e.target.value);
                  if (found?.price && !value) setValue(String(found.price));
                }}
              >
                <option value="">—</option>
                {products.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {lang === "en" && p.name_en ? p.name_en : p.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label={t("form_lead_quantity")} htmlFor="lead-quantity">
              <TextInput
                id="lead-quantity"
                type="number"
                min={1}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </FormField>
            <FormField label={t("form_lead_value")} htmlFor="lead-value" required>
              <TextInput
                id="lead-value"
                type="number"
                min={0}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                required
              />
            </FormField>
          </div>

          {leadFields.map((field) => {
            const label = lang === "en" && field.label_en ? field.label_en : field.label;
            const fid = String(field.id);
            return (
              <FormField key={field.id} label={label} htmlFor={`lead-field-${field.id}`} required={Boolean(field.required)}>
                <TextInput
                  id={`lead-field-${field.id}`}
                  value={customFields[fid] ?? ""}
                  onChange={(e) => setCustomFields((prev) => ({ ...prev, [fid]: e.target.value }))}
                />
              </FormField>
            );
          })}

          <FormField label={t("lead_notes")} htmlFor="lead-notes">
            <TextareaInput id="lead-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </FormField>

          <Button id="submit-lead-btn" type="submit" size="lg" disabled={submitting}>
            {t("action_submit_lead")}
          </Button>
        </form>
      </Card>
    </AppShell>
  );
}
