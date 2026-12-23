import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { Product } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, FormField, SelectInput, TextInput } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { AdminWebhooksPanel } from "./AdminWebhooksPanel";
import { BlocksSettings } from "./settings/BlocksSettings";
import { BonusSettings } from "./settings/BonusSettings";
import { FieldsSettings } from "./settings/FieldsSettings";
import { GeneralSettings, type StoredSettings } from "./settings/GeneralSettings";
import { QueueSettings } from "./settings/QueueSettings";
import { ErrorBox, errorText } from "./settings/shared";
import { StagesSettings } from "./settings/StagesSettings";
import { TiersSettings } from "./settings/TiersSettings";

const CATEGORIES = [
  { value: "Wdrożenie", key: "products_category_rollout" },
  { value: "Licencja", key: "products_category_licence" },
  { value: "Usługa", key: "products_category_service" },
  { value: "Wsparcie", key: "products_category_support" },
];

const TABS = [
  { id: "tab-general", label: "st_system_settings" },
  { id: "tab-duplicates", label: "kolejkowanie_duplikatow" },
  { id: "tab-stages", label: "etapy_leada" },
  { id: "tab-tiers", label: "poziomy_partnerow" },
  { id: "tab-bonuses", label: "baza_bonusow" },
  { id: "tab-products", label: "st_products" },
  { id: "tab-fields", label: "st_registration_form" },
  { id: "tab-blocks", label: "st_blocks" },
  { id: "tab-integrations", label: "st_integrations" },
] as const;
type SettingsTab = (typeof TABS)[number]["id"];

/** The Plugins entry of the menu opens this tab. */
const PLUGINS = "#plugins";

export function AdminSettingsPage() {
  const { api } = useAuth();
  const { lang, t, formatCurrency } = useI18n();
  const { showToast } = useToast();

  const { hash } = useLocation();
  const navigate = useNavigate();
  const [chosenTab, setChosenTab] = useState<SettingsTab>("tab-general");
  const activeTab = hash === PLUGINS ? "tab-blocks" : chosenTab;

  function openTab(tab: SettingsTab) {
    setChosenTab(tab === "tab-blocks" ? "tab-general" : tab);
    navigate({ hash: tab === "tab-blocks" ? PLUGINS : "" }, { replace: true });
  }

  const [settings, setSettings] = useState<StoredSettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const [englishShown, setEnglishShown] = useState(false);
  const english = { shown: englishShown, setShown: setEnglishShown };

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

  const [integrationsEnabled, setIntegrationsEnabled] = useState(false);

  const [busy, setBusy] = useState(false);

  const loadProducts = useCallback(async () => {
    const data = await api.get<{ products?: Product[] }>("/api/products");
    setProducts(Array.isArray(data.products) ? data.products : []);
  }, [api]);

  useEffect(() => {
    const failed = (err: unknown) => setLoadError(errorText(err, t("st_save_failed")));
    api
      .get<{ settings: StoredSettings }>("/api/settings")
      .then((data) => setSettings(data.settings))
      .catch(failed);
    loadProducts().catch(failed);
    api
      .get<{ enabled?: boolean }>("/api/integrations/settings")
      .then((data) => setIntegrationsEnabled(Boolean(data.enabled)))
      .catch(() => undefined);
    // Read once: switching the language must not discard what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, loadProducts]);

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
      await loadProducts();
    } catch (err) {
      setProductError(err instanceof Error ? err.message : t("products_save_failed"));
    } finally {
      setBusy(false);
    }
  }

  async function toggleOffered(p: Product) {
    try {
      await api.patch(`/api/products/${p.id}`, { offered: Number(p.offered) === 1 ? 0 : 1 });
      await loadProducts();
    } catch (err) {
      showToast("error", t("products_save_failed"), err instanceof Error ? err.message : "");
    }
  }

  async function archiveProduct(p: Product) {
    try {
      await api.delete(`/api/products/${p.id}`);
      showToast("success", t("products_withdrawn"), p.name);
      await loadProducts();
    } catch (err) {
      showToast("error", t("products_save_failed"), err instanceof Error ? err.message : "");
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
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            id={tab.id === "tab-integrations" ? "integrations-tile" : undefined}
            className={`tab-btn${activeTab === tab.id ? " active" : ""}`}
            data-tab={tab.id}
            onClick={() => openTab(tab.id)}
          >
            {t(tab.label)}
          </button>
        ))}
      </div>

      <ErrorBox>{loadError}</ErrorBox>

      <section id="tab-general" className={`tab-panel${activeTab === "tab-general" ? " active" : ""}`} hidden={activeTab !== "tab-general"}>
        <GeneralSettings settings={settings} onSaved={setSettings} />
      </section>

      <section id="tab-duplicates" className={`tab-panel${activeTab === "tab-duplicates" ? " active" : ""}`} hidden={activeTab !== "tab-duplicates"}>
        <QueueSettings settings={settings} onSaved={setSettings} />
      </section>

      <section id="tab-stages" className={`tab-panel${activeTab === "tab-stages" ? " active" : ""}`} hidden={activeTab !== "tab-stages"}>
        <StagesSettings english={english} />
      </section>

      <section id="tab-tiers" className={`tab-panel${activeTab === "tab-tiers" ? " active" : ""}`} hidden={activeTab !== "tab-tiers"}>
        <TiersSettings english={english} />
      </section>

      <section id="tab-bonuses" className={`tab-panel${activeTab === "tab-bonuses" ? " active" : ""}`} hidden={activeTab !== "tab-bonuses"}>
        <BonusSettings english={english} />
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
                <th>{t("st_base_price")}</th>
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
                        <div className="action-row">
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

      <section id="tab-fields" className={`tab-panel${activeTab === "tab-fields" ? " active" : ""}`} hidden={activeTab !== "tab-fields"}>
        <FieldsSettings english={english} />
      </section>

      <section id="tab-blocks" className={`tab-panel${activeTab === "tab-blocks" ? " active" : ""}`} hidden={activeTab !== "tab-blocks"}>
        <BlocksSettings />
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
          <FormField label={t("st_product_name_en")} htmlFor="p-name-en">
            <TextInput id="p-name-en" value={pNameEn} onChange={(e) => setPNameEn(e.target.value)} />
          </FormField>
          <FormField label="SKU" htmlFor="p-code">
            <TextInput id="p-code" value={pCode} onChange={(e) => setPCode(e.target.value)} />
          </FormField>
          <FormField label={t("st_category")} htmlFor="p-category">
            <SelectInput id="p-category" value={pCategory} onChange={(e) => setPCategory(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {t(c.key)}
                </option>
              ))}
            </SelectInput>
          </FormField>
          <FormField label={t("st_base_price")} htmlFor="p-price">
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
          <div className="action-row">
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
