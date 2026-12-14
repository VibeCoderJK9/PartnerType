import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { CommissionTier, LeadStage, Product } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, FormField, SelectInput, StatusBadge, TextInput } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { AdminWebhooksPanel } from "./AdminWebhooksPanel";

interface BonusDef {
  id: number;
  name: string;
  bonus_type?: string;
  rate?: number;
  amount?: number;
  conditions?: string;
}

interface CustomField {
  id: number;
  label: string;
  label_en?: string;
  field_type?: string;
  active?: number | boolean;
  required?: number | boolean;
}

interface BlockPlugin {
  id: string;
  name?: string;
  description?: string;
  enabled: boolean;
}

const CATEGORIES = [
  { value: "Wdrożenie", key: "products_category_rollout" },
  { value: "Licencja", key: "products_category_licence" },
  { value: "Usługa", key: "products_category_service" },
  { value: "Wsparcie", key: "products_category_support" },
];

type SettingsTab =
  | "tab-general"
  | "tab-products"
  | "tab-stages"
  | "tab-tiers"
  | "tab-fields"
  | "tab-blocks"
  | "tab-integrations";

export function AdminSettingsPage() {
  const { api } = useAuth();
  const { lang, t, formatCurrency } = useI18n();
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<SettingsTab>("tab-general");

  const [companyName, setCompanyName] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState("queue");
  const [queueShares, setQueueShares] = useState("100,50,0");
  const [queueMax, setQueueMax] = useState("3");
  const [mfaTeamRequired, setMfaTeamRequired] = useState(false);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);

  const [products, setProducts] = useState<Product[]>([]);
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [pName, setPName] = useState("");
  const [pNameEn, setPNameEn] = useState("");
  const [pCode, setPCode] = useState("");
  const [pCategory, setPCategory] = useState("Wdrożenie");
  const [pPrice, setPPrice] = useState("");
  const [pOffered, setPOffered] = useState(true);
  const [productError, setProductError] = useState("");

  const [stages, setStages] = useState<LeadStage[]>([]);
  const [newStageName, setNewStageName] = useState("");
  const [tiers, setTiers] = useState<CommissionTier[]>([]);
  const [bonusDefs, setBonusDefs] = useState<BonusDef[]>([]);
  const [leadFields, setLeadFields] = useState<CustomField[]>([]);
  const [regFields, setRegFields] = useState<CustomField[]>([]);
  const [blocks, setBlocks] = useState<BlockPlugin[]>([]);
  const [integrationsEnabled, setIntegrationsEnabled] = useState(false);

  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    const [settingsRes, brandingRes, productsRes, stagesRes, tiersRes, bonusRes, lfRes, rfRes, blocksRes, intRes] =
      await Promise.all([
        api.get<Record<string, unknown>>("/api/settings").catch((): Record<string, unknown> => ({})),
        api.get<{ logo_url?: string | null }>("/api/branding").catch((): { logo_url?: string | null } => ({})),
        api.get<{ products?: Product[] }>("/api/products").catch(() => ({ products: [] })),
        api.get<{ stages?: LeadStage[] }>("/api/lead-stages").catch(() => ({ stages: [] })),
        api.get<{ tiers?: CommissionTier[] }>("/api/tiers").catch(() => ({ tiers: [] })),
        api
          .get<{ bonus_defs?: BonusDef[]; bonuses?: BonusDef[] }>("/api/bonus-defs")
          .catch((): { bonus_defs?: BonusDef[]; bonuses?: BonusDef[] } => ({})),
        api.get<{ fields?: CustomField[] }>("/api/lead-fields").catch(() => ({ fields: [] })),
        api.get<{ fields?: CustomField[] }>("/api/registration-fields").catch(() => ({ fields: [] })),
        api.get<{ blocks?: BlockPlugin[] }>("/api/blocks").catch(() => ({ blocks: [] })),
        api.get<{ enabled?: boolean }>("/api/integrations/settings").catch(() => ({ enabled: false })),
      ]);

    const s: Record<string, unknown> =
      (settingsRes as { settings?: Record<string, unknown> }).settings ?? settingsRes;
    setCompanyName(String(s.company_name ?? ""));
    setDuplicatePolicy(String(s.duplicate_policy ?? "queue"));
    if (s.queue_shares != null) {
      setQueueShares(Array.isArray(s.queue_shares) ? s.queue_shares.join(",") : String(s.queue_shares));
    }
    if (s.queue_max != null) setQueueMax(String(s.queue_max));
    setMfaTeamRequired(Boolean(s.mfa_required_for_team ?? s.mfa_team_required));
    setLogoUrl(brandingRes.logo_url ?? null);

    setProducts(Array.isArray(productsRes.products) ? productsRes.products : []);
    setStages(Array.isArray(stagesRes.stages) ? stagesRes.stages : []);
    setTiers(Array.isArray(tiersRes.tiers) ? tiersRes.tiers : []);
    setBonusDefs(
      Array.isArray(bonusRes.bonus_defs)
        ? bonusRes.bonus_defs
        : Array.isArray(bonusRes.bonuses)
          ? bonusRes.bonuses
          : [],
    );
    setLeadFields(Array.isArray(lfRes.fields) ? lfRes.fields : []);
    setRegFields(Array.isArray(rfRes.fields) ? rfRes.fields : []);
    setBlocks(Array.isArray(blocksRes.blocks) ? blocksRes.blocks : []);
    setIntegrationsEnabled(Boolean(intRes.enabled));
  }, [api]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function saveGeneral(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.patch("/api/settings", {
        company_name: companyName.trim(),
        mfa_required_for_team: mfaTeamRequired,
      });
      showToast("success", t("st_saved"), t("st_settings_saved"));
    } catch (err) {
      showToast("error", t("st_save_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function saveQueueing() {
    setBusy(true);
    try {
      const shares = queueShares
        .split(",")
        .map((v) => Number(v.trim()))
        .filter((n) => Number.isFinite(n));
      await api.patch("/api/settings", {
        duplicate_policy: duplicatePolicy,
        queue_shares: shares,
        queue_max: Number(queueMax) || shares.length,
      });
      showToast("success", t("st_saved"), t("st_queue_saved"));
    } catch (err) {
      showToast("error", t("st_save_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function handleLogoUpload(file: File | null) {
    if (!file) return;
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      showToast("error", t("st_logo_wrong_type"), "");
      return;
    }
    if (file.size > 200 * 1024) {
      showToast("error", t("st_logo_too_big"), "");
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => reject(new Error("read_failed"));
      r.readAsDataURL(file);
    });
    try {
      await api.put("/api/branding/logo", { data: dataUrl });
      setLogoUrl(dataUrl);
      showToast("success", t("st_saved"), t("st_logo_saved"));
    } catch (err) {
      showToast("error", t("st_save_failed"), err instanceof Error ? err.message : "");
    }
  }

  async function handleLogoRemove() {
    try {
      await api.delete("/api/branding/logo");
      setLogoUrl(null);
      showToast("success", t("st_saved"), t("st_logo_removed"));
    } catch (err) {
      showToast("error", t("st_save_failed"), err instanceof Error ? err.message : "");
    }
  }

  function openNewProduct() {
    setEditingProduct(null);
    setPName("");
    setPNameEn("");
    setPCode("");
    setPCategory("Wdrożenie");
    setPPrice("");
    setPOffered(true);
    setProductError("");
    setProductModalOpen(true);
  }

  function openEditProduct(p: Product) {
    setEditingProduct(p);
    setPName(p.name || "");
    setPNameEn(p.name_en || "");
    setPCode(p.code || "");
    setPCategory(p.category || "Wdrożenie");
    setPPrice(p.base_price != null ? String(p.base_price) : "");
    setPOffered(Number(p.offered) === 1);
    setProductError("");
    setProductModalOpen(true);
  }

  async function saveProduct(e: FormEvent) {
    e.preventDefault();
    if (!pName.trim()) {
      setProductError(t("products_name_required"));
      return;
    }
    const parsedPrice = pPrice.trim() === "" ? null : Number(pPrice.trim());
    if (parsedPrice !== null && !Number.isFinite(parsedPrice)) {
      setProductError(t("products_price_numeric"));
      return;
    }
    setBusy(true);
    setProductError("");
    const payload = {
      name: pName.trim(),
      name_en: pNameEn.trim(),
      code: pCode.trim(),
      category: pCategory,
      base_price: parsedPrice,
      offered: pOffered ? 1 : 0,
    };
    try {
      if (editingProduct) {
        await api.patch(`/api/products/${editingProduct.id}`, payload);
        showToast("success", t("products_updated"), payload.name);
      } else {
        await api.post("/api/products", payload);
        showToast("success", t("products_added"), payload.name);
      }
      setProductModalOpen(false);
      await loadAll();
    } catch (err) {
      setProductError(err instanceof Error ? err.message : t("products_save_failed"));
    } finally {
      setBusy(false);
    }
  }

  async function toggleOffered(p: Product) {
    try {
      await api.patch(`/api/products/${p.id}`, { offered: Number(p.offered) === 1 ? 0 : 1 });
      await loadAll();
    } catch (err) {
      showToast("error", t("products_save_failed"), err instanceof Error ? err.message : "");
    }
  }

  async function archiveProduct(p: Product) {
    try {
      await api.delete(`/api/products/${p.id}`);
      showToast("success", t("products_withdrawn"), p.name);
      await loadAll();
    } catch (err) {
      showToast("error", t("products_save_failed"), err instanceof Error ? err.message : "");
    }
  }

  async function addStage() {
    if (!newStageName.trim()) return;
    try {
      await api.post("/api/lead-stages", { name: newStageName.trim(), color: "#2563eb" });
      setNewStageName("");
      await loadAll();
    } catch (err) {
      showToast("error", t("st_save_failed"), err instanceof Error ? err.message : "");
    }
  }

  async function saveBlock(block: BlockPlugin, enabled: boolean) {
    try {
      await api.patch(`/api/blocks/${encodeURIComponent(block.id)}`, { enabled });
      showToast("success", t("st_block_saved"), "");
      await loadAll();
    } catch (err) {
      showToast("error", t("st_block_save_failed"), err instanceof Error ? err.message : "");
    }
  }

  async function runBlock(block: BlockPlugin) {
    try {
      const res = await api.post<{ checked?: number; reminded?: number }>(
        `/api/blocks/${encodeURIComponent(block.id)}/run`,
        {},
      );
      showToast(
        "success",
        t("st_block_run_result", { checked: res.checked ?? 0, reminded: res.reminded ?? 0 }),
        "",
      );
    } catch (err) {
      showToast("error", t("st_block_run_failed"), err instanceof Error ? err.message : "");
    }
  }

  async function toggleIntegrations(next: boolean) {
    try {
      await api.patch("/api/integrations/settings", { enabled: next });
      setIntegrationsEnabled(next);
      showToast("success", t("int_saved"), "");
    } catch (err) {
      showToast("error", t("int_save_failed"), err instanceof Error ? err.message : "");
    }
  }

  return (
    <AppShell area="admin" heading={t("st_system_settings")}>
      <div className="tabs-bar" role="tablist">
        <button
          type="button"
          className={`tab-btn${activeTab === "tab-general" ? " active" : ""}`}
          data-tab="tab-general"
          onClick={() => setActiveTab("tab-general")}
        >
          {t("st_system_settings")}
        </button>
        <button
          type="button"
          className={`tab-btn${activeTab === "tab-products" ? " active" : ""}`}
          data-tab="tab-products"
          onClick={() => setActiveTab("tab-products")}
        >
          {t("st_products")}
        </button>
        <button
          type="button"
          className={`tab-btn${activeTab === "tab-stages" ? " active" : ""}`}
          data-tab="tab-stages"
          onClick={() => setActiveTab("tab-stages")}
        >
          {t("col_status")}
        </button>
        <button
          type="button"
          className={`tab-btn${activeTab === "tab-tiers" ? " active" : ""}`}
          data-tab="tab-tiers"
          onClick={() => setActiveTab("tab-tiers")}
        >
          {t("nav_commissions")}
        </button>
        <button
          type="button"
          className={`tab-btn${activeTab === "tab-fields" ? " active" : ""}`}
          data-tab="tab-fields"
          onClick={() => setActiveTab("tab-fields")}
        >
          {t("st_registration_form")}
        </button>
        <button
          type="button"
          className={`tab-btn${activeTab === "tab-blocks" ? " active" : ""}`}
          data-tab="tab-blocks"
          onClick={() => setActiveTab("tab-blocks")}
        >
          {t("st_blocks")}
        </button>
        <button
          type="button"
          id="integrations-tile"
          className={`tab-btn${activeTab === "tab-integrations" ? " active" : ""}`}
          data-tab="tab-integrations"
          onClick={() => setActiveTab("tab-integrations")}
        >
          {t("st_integrations")}
        </button>
      </div>

      <section id="tab-general" className={`tab-panel${activeTab === "tab-general" ? " active" : ""}`} hidden={activeTab !== "tab-general"}>
        <div className="stack-md">
          <Card title={t("st_system_settings")}>
            <form onSubmit={saveGeneral} className="stack-sm">
              <FormField label={t("form_lead_company")} htmlFor="st-company-name">
                <TextInput id="st-company-name" value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
              </FormField>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={mfaTeamRequired}
                  onChange={(e) => setMfaTeamRequired(e.target.checked)}
                />
                <span>{t("st_mfa_required_title")}</span>
              </label>
              <p className="text-xs text-muted">{t("st_mfa_required_hint")}</p>
              <Button type="submit" disabled={busy}>
                {t("st_save_settings")}
              </Button>
            </form>
          </Card>

          <Card title={t("st_logo_title")}>
            <p className="text-xs text-muted">{t("st_logo_hint")}</p>
            {logoUrl ? <img src={logoUrl} alt="" height={48} /> : <p className="text-muted">{t("st_logo_none")}</p>}
            <div className="btn-row">
              <input
                id="st-logo-file"
                type="file"
                accept="image/png,image/jpeg"
                onChange={(e) => void handleLogoUpload(e.target.files?.[0] ?? null)}
              />
              {logoUrl ? (
                <Button type="button" variant="secondary" size="sm" onClick={() => void handleLogoRemove()}>
                  {t("st_logo_remove")}
                </Button>
              ) : null}
            </div>
          </Card>

          <Card title={t("kolejkowanie_duplikatow")}>
            <div className="stack-sm">
              <FormField label={t("polityka_duplikatow")} htmlFor="st-dup-policy">
                <SelectInput id="st-dup-policy" value={duplicatePolicy} onChange={(e) => setDuplicatePolicy(e.target.value)}>
                  <option value="queue">{t("st_queue_option_queue")}</option>
                  <option value="reject">{t("st_queue_option_reject")}</option>
                  <option value="allow">{t("st_queue_option_allow")}</option>
                </SelectInput>
              </FormField>
              <FormField label="%" htmlFor="st-queue-shares" hint={t("st_queue_rate_hint")}>
                <TextInput id="st-queue-shares" value={queueShares} onChange={(e) => setQueueShares(e.target.value)} />
              </FormField>
              <FormField label="Max" htmlFor="st-queue-max">
                <TextInput id="st-queue-max" value={queueMax} onChange={(e) => setQueueMax(e.target.value)} />
              </FormField>
              <Button type="button" variant="secondary" onClick={() => void saveQueueing()} disabled={busy}>
                {t("st_save")}
              </Button>
            </div>
          </Card>
        </div>
      </section>

      <section id="tab-products" className={`tab-panel${activeTab === "tab-products" ? " active" : ""}`} hidden={activeTab !== "tab-products"}>
        <Card
          title={t("st_products")}
          actions={
            <Button type="button" id="add-product-btn" onClick={openNewProduct}>
              {t("products_new")}
            </Button>
          }
        >
          <table className="data-table">
            <thead>
              <tr>
                <th>{t("form_lead_product")}</th>
                <th>SKU</th>
                <th>{t("col_value")}</th>
                <th>{t("col_status")}</th>
                <th />
              </tr>
            </thead>
            <tbody id="products-tbody">
              {products.length === 0 ? (
                <tr>
                  <td colSpan={5} className="table-empty">
                    {t("products_none")}
                  </td>
                </tr>
              ) : (
                products.map((p) => {
                  const displayName = lang === "en" && p.name_en ? p.name_en : p.name;
                  const on = Number(p.offered) === 1;
                  return (
                    <tr key={p.id}>
                      <td>
                        <strong>{displayName}</strong>
                        {Number(p.active) === 0 ? (
                          <div className="text-xs text-muted">{t("products_archived")}</div>
                        ) : null}
                      </td>
                      <td>{p.code || "—"}</td>
                      <td>{p.base_price != null ? formatCurrency(p.base_price) : "—"}</td>
                      <td>
                        <Button
                          type="button"
                          variant={on ? "primary" : "secondary"}
                          size="sm"
                          onClick={() => void toggleOffered(p)}
                        >
                          {on ? t("products_yes") : t("products_no")}
                        </Button>
                      </td>
                      <td>
                        <div className="btn-row">
                          <Button type="button" variant="secondary" size="sm" onClick={() => openEditProduct(p)}>
                            {t("products_edit")}
                          </Button>
                          <Button type="button" variant="danger" size="sm" onClick={() => void archiveProduct(p)}>
                            {t("products_withdraw")}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </Card>
      </section>

      <section id="tab-stages" className={`tab-panel${activeTab === "tab-stages" ? " active" : ""}`} hidden={activeTab !== "tab-stages"}>
        <Card title={t("col_status")}>
          <ul className="stack-xs">
            {stages.map((s) => (
              <li key={s.id} className="btn-row">
                <StatusBadge tone="brand">{lang === "en" && s.name_en ? s.name_en : s.name}</StatusBadge>
                <span className="text-xs text-muted">{s.key}</span>
              </li>
            ))}
          </ul>
          <div className="btn-row">
            <TextInput value={newStageName} onChange={(e) => setNewStageName(e.target.value)} placeholder={t("col_status")} />
            <Button type="button" size="sm" onClick={() => void addStage()}>
              {t("kb_save")}
            </Button>
          </div>
        </Card>
      </section>

      <section id="tab-tiers" className={`tab-panel${activeTab === "tab-tiers" ? " active" : ""}`} hidden={activeTab !== "tab-tiers"}>
        <div className="stack-md">
          <Card title={t("profile_your_tier")}>
            <p className="text-xs text-muted">{t("st_tiers_hint")}</p>
            <ul className="stack-xs">
              {tiers.map((tier) => (
                <li key={tier.id}>
                  <strong>{lang === "en" && tier.name_en ? tier.name_en : tier.name}</strong> — {tier.base_rate ?? tier.rate ?? 0}%
                </li>
              ))}
            </ul>
          </Card>
          <Card title={t("earn_active_bonuses")}>
            <ul className="stack-xs">
              {bonusDefs.map((b) => (
                <li key={b.id}>
                  <strong>{b.name}</strong> {b.rate != null ? `(+${b.rate}%)` : b.amount != null ? `(${formatCurrency(b.amount)})` : ""}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </section>

      <section id="tab-fields" className={`tab-panel${activeTab === "tab-fields" ? " active" : ""}`} hidden={activeTab !== "tab-fields"}>
        <div className="stack-md">
          <Card title={t("nav_leads")}>
            <ul className="stack-xs">
              {leadFields.map((f) => (
                <li key={f.id}>{lang === "en" && f.label_en ? f.label_en : f.label}</li>
              ))}
            </ul>
          </Card>
          <Card title={t("st_registration_form")}>
            <ul className="stack-xs">
              {regFields.map((f) => (
                <li key={f.id}>{lang === "en" && f.label_en ? f.label_en : f.label}</li>
              ))}
            </ul>
          </Card>
        </div>
      </section>

      <section id="tab-blocks" className={`tab-panel${activeTab === "tab-blocks" ? " active" : ""}`} hidden={activeTab !== "tab-blocks"}>
        <Card title={t("st_blocks")}>
          <p className="text-sm text-muted">{t("st_blocks_intro")}</p>
          <div className="stack-sm">
            {blocks.map((block) => (
              <div key={block.id} className="btn-row">
                <strong>{block.name || block.id}</strong>
                <Button
                  type="button"
                  variant={block.enabled ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => void saveBlock(block, !block.enabled)}
                >
                  {block.enabled ? t("st_block_enabled") : t("wh_off")}
                </Button>
                {block.enabled ? (
                  <Button type="button" variant="secondary" size="sm" onClick={() => void runBlock(block)}>
                    {t("st_block_run_now")}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        </Card>
      </section>

      <section
        id="tab-integrations"
        className={`tab-panel${activeTab === "tab-integrations" ? " active" : ""}`}
        hidden={activeTab !== "tab-integrations"}
      >
        <div className="stack-md">
          <Card title={t("st_integrations")}>
            <p className="text-sm text-muted">{t("st_integrations_intro")}</p>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={integrationsEnabled}
                onChange={(e) => void toggleIntegrations(e.target.checked)}
              />
              <span>{t("st_integrations")}</span>
            </label>
          </Card>

          <AdminWebhooksPanel />
        </div>
      </section>

      <Modal
        open={productModalOpen}
        onClose={() => setProductModalOpen(false)}
        title={editingProduct ? t("products_edit_title") : t("products_new")}
        id="product-modal"
      >
        <form onSubmit={saveProduct} className="stack-sm">
          <FormField label={t("form_lead_product")} htmlFor="p-name" required>
            <TextInput id="p-name" value={pName} onChange={(e) => setPName(e.target.value)} />
          </FormField>
          <FormField label="EN" htmlFor="p-name-en">
            <TextInput id="p-name-en" value={pNameEn} onChange={(e) => setPNameEn(e.target.value)} />
          </FormField>
          <FormField label="SKU" htmlFor="p-code">
            <TextInput id="p-code" value={pCode} onChange={(e) => setPCode(e.target.value)} />
          </FormField>
          <FormField label={t("col_status")} htmlFor="p-category">
            <SelectInput id="p-category" value={pCategory} onChange={(e) => setPCategory(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {t(c.key)}
                </option>
              ))}
            </SelectInput>
          </FormField>
          <FormField label={t("col_value")} htmlFor="p-price">
            <TextInput id="p-price" type="number" min="0" step="any" value={pPrice} onChange={(e) => setPPrice(e.target.value)} />
          </FormField>
          <label className="checkbox-inline">
            <input id="p-offered" type="checkbox" checked={pOffered} onChange={(e) => setPOffered(e.target.checked)} />
            <span>{t("products_yes")}</span>
          </label>
          {productError ? (
            <div className="error-box" role="alert">
              {productError}
            </div>
          ) : null}
          <div className="btn-row">
            <Button type="submit" id="product-save-btn" disabled={busy}>
              {t("action_save")}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setProductModalOpen(false)}>
              {t("action_cancel")}
            </Button>
          </div>
        </form>
      </Modal>
    </AppShell>
  );
}
