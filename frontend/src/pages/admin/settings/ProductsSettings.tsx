import { useState, type FormEvent } from "react";
import type { Product } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, Card, FormField, SelectInput, TextInput, UnitInput } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { Check, ErrorBox, errorText, useList } from "./shared";

const CATEGORIES = [
  { value: "Wdrożenie", key: "products_category_rollout" },
  { value: "Licencja", key: "products_category_licence" },
  { value: "Usługa", key: "products_category_service" },
  { value: "Wsparcie", key: "products_category_support" },
];

export function ProductsSettings() {
  const { api } = useAuth();
  const { lang, t, formatCurrency } = useI18n();
  const { showToast } = useToast();
  const { items: products, error, change } = useList<Product>("/api/products", "products");
  // The product being edited; "new" for one that does not exist yet.
  const [form, setForm] = useState<Product | "new" | null>(null);

  async function archive(product: Product) {
    if (await change(() => api.delete(`/api/products/${product.id}`))) {
      showToast("success", t("products_withdrawn"), product.name);
    }
  }

  async function restore(product: Product) {
    if (await change(() => api.patch(`/api/products/${product.id}`, { active: 1 }))) {
      showToast("success", t("products_restored"), product.name);
    }
  }

  return (
    <Card
      title={t("st_products")}
      actions={
        <Button type="button" size="sm" id="add-product-btn" onClick={() => setForm("new")}>
          {t("products_new")}
        </Button>
      }
    >
      <ErrorBox>{error}</ErrorBox>
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("form_lead_product")}</th>
              <th>SKU</th>
              <th>{t("st_base_price")}</th>
              <th>{t("oferowany_partnerom")}</th>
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
            ) : null}
            {products.map((product) => {
              const name = lang === "en" && product.name_en ? product.name_en : product.name;
              const offered = Number(product.offered) === 1;
              const withdrawn = Number(product.active) === 0;
              return (
                <tr key={product.id}>
                  <td>
                    <strong>{name}</strong>
                    {withdrawn ? (
                      <div className="text-xs text-muted">{t("products_archived")}</div>
                    ) : null}
                  </td>
                  <td>{product.code || "—"}</td>
                  <td>{product.base_price != null ? formatCurrency(product.base_price) : "—"}</td>
                  <td>
                    {withdrawn ? "—" : <Button
                      type="button"
                      variant={offered ? "primary" : "secondary"}
                      size="sm"
                      aria-label={t(offered ? "products_hide_aria" : "products_offer_aria", { name })}
                      onClick={() => void change(() => api.patch(`/api/products/${product.id}`, { offered: offered ? 0 : 1 }))}
                    >
                      {t(offered ? "products_yes" : "products_no")}
                    </Button>}
                  </td>
                  <td>
                    <div className="action-row">
                      <Button type="button" variant="secondary" size="sm" onClick={() => setForm(product)}>
                        {t("products_edit")}
                      </Button>
                      {withdrawn ? (
                        <Button type="button" variant="secondary" size="sm" onClick={() => void restore(product)}>
                          {t("products_restore")}
                        </Button>
                      ) : (
                        <Button type="button" variant="danger" size="sm" onClick={() => void archive(product)}>
                          {t("products_withdraw")}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {form ? (
        <ProductForm
          product={form === "new" ? null : form}
          onClose={() => setForm(null)}
          onSaved={async () => {
            setForm(null);
            await change(async () => undefined);
          }}
        />
      ) : null}
    </Card>
  );
}

function ProductForm({ product, onClose, onSaved }: {
  product: Product | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [draft, setDraft] = useState({
    name: product?.name ?? "",
    name_en: product?.name_en ?? "",
    code: product?.code ?? "",
    category: product?.category || "Wdrożenie",
    base_price: product?.base_price != null ? String(product.base_price) : "",
    offered: product ? Number(product.offered) === 1 : true,
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof draft) => (e: { target: { value: string } }) => setDraft({ ...draft, [key]: e.target.value });

  async function save(e: FormEvent) {
    e.preventDefault();
    const name = draft.name.trim();
    if (!name) return setError(t("products_name_required"));
    const price = draft.base_price.trim() === "" ? null : Number(draft.base_price.trim());
    if (price !== null && !Number.isFinite(price)) return setError(t("products_price_numeric"));
    setBusy(true);
    setError("");
    const body = {
      name,
      name_en: draft.name_en.trim(),
      code: draft.code.trim(),
      category: draft.category,
      base_price: price,
      offered: draft.offered ? 1 : 0,
    };
    try {
      if (product) await api.patch(`/api/products/${product.id}`, body);
      else await api.post("/api/products", body);
      showToast("success", t(product ? "products_updated" : "products_added"), name);
      await onSaved();
    } catch (err) {
      setError(errorText(err, t("products_save_failed")));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={t(product ? "products_edit_title" : "products_new")} id="product-modal">
      <form onSubmit={save} className="stack-sm">
        <FormField label={t("form_lead_product")} htmlFor="p-name" required>
          <TextInput id="p-name" value={draft.name} onChange={set("name")} />
        </FormField>
        <FormField label={t("st_product_name_en")} htmlFor="p-name-en">
          <TextInput id="p-name-en" value={draft.name_en} onChange={set("name_en")} />
        </FormField>
        <FormField label="SKU" htmlFor="p-code">
          <TextInput id="p-code" value={draft.code} onChange={set("code")} />
        </FormField>
        <FormField label={t("st_category")} htmlFor="p-category">
          <SelectInput id="p-category" value={draft.category} onChange={set("category")}>
            {CATEGORIES.map((category) => (
              <option key={category.value} value={category.value}>
                {t(category.key)}
              </option>
            ))}
          </SelectInput>
        </FormField>
        <FormField label={t("st_base_price")} htmlFor="p-price">
          <UnitInput id="p-price" min="0" step="any" unit="PLN" value={draft.base_price} onChange={set("base_price")} />
        </FormField>
        <Check id="p-offered" label={t("products_yes")} checked={draft.offered} onChange={(offered) => setDraft({ ...draft, offered })} />
        <ErrorBox>{error}</ErrorBox>
        <div className="action-row">
          <Button type="submit" id="product-save-btn" disabled={busy}>
            {t("action_save")}
          </Button>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("action_cancel")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
