import { useState } from "react";
import type { Product } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { FormField, SelectInput, TextInput, UnitInput } from "../../../components/FormControls";
import { Fold } from "../../../components/RowList";
import { Switch } from "../../../components/SwitchRow";
import { useI18n } from "../../../i18n";
import { EditPanel } from "./EditPanel";
import { AddButton, EnglishVersion, NameField, SettingRow, SettingsCard } from "./parts";
import { Check, ErrorBox, useAtOnce, useList, useNumberCheck, useOwnName } from "./shared";

const CATEGORIES: Record<string, string> = {
  "Wdrożenie": "products_category_rollout",
  "Licencja": "products_category_licence",
  "Usługa": "products_category_service",
  "Wsparcie": "products_category_support",
};

export function ProductsSettings() {
  const { api } = useAuth();
  const { t, currency, formatCurrency } = useI18n();
  const nameOf = useOwnName();
  const atOnce = useAtOnce();
  const check = useNumberCheck();
  const { items, loaded, error, change } = useList<Product>("/api/products", "products");
  const [open, setOpen] = useState<Product | "new" | null>(null);
  const product = open === "new" ? null : open;
  const current = items.filter((one) => Number(one.active) !== 0);
  const withdrawn = items.filter((one) => Number(one.active) === 0);

  const categoryOf = (value: string) => (CATEGORIES[value] ? t(CATEGORIES[value]) : value);
  // A category from an import stays on the list, so saving does not replace it.
  const categories = [...new Set([...Object.keys(CATEGORIES), ...(product?.category ? [product.category] : [])])];
  const patch = (one: Product, body: object) => atOnce(nameOf(one), () => change(() => api.patch(`/api/products/${one.id}`, body)));

  return (
    <SettingsCard id="products" title={t("st_products")} about={t("st_products_about")} action={loaded ? <AddButton label={t("products_new")} onClick={() => setOpen("new")} /> : null}>
      <ErrorBox>{error}</ErrorBox>
      {loaded && !current.length ? <p className="set-empty">{t("st_no_products")}</p> : null}
      <ul className="set-rows" id="products-list">
        {current.map((one) => (
          <SettingRow
            key={one.id}
            name={nameOf(one)}
            about={[one.category ? categoryOf(one.category) : "", one.code].filter(Boolean).join(", ")}
            value={one.base_price != null ? formatCurrency(one.base_price) : ""}
            onOpen={() => setOpen(one)}
          >
            <Switch
              label={`${t("oferowany_partnerom")}: ${nameOf(one)}`}
              checked={Number(one.offered) === 1}
              onChange={(on) => void patch(one, { offered: on ? 1 : 0 })}
            />
          </SettingRow>
        ))}
      </ul>
      {withdrawn.length ? (
        <Fold name={t("st_withdrawn")} value={withdrawn.length}>
          <ul className="set-rows">
            {withdrawn.map((one) => (
              <SettingRow key={one.id} name={nameOf(one)} action={t("products_restore")} onOpen={() => void patch(one, { active: 1 })} />
            ))}
          </ul>
        </Fold>
      ) : null}
      {open ? (
        <EditPanel
          title={product ? nameOf(product) : t("products_new")}
          name={nameOf}
          start={{
            name: product?.name ?? "",
            name_en: product?.name_en ?? "",
            code: product?.code ?? "",
            category: product?.category || "Wdrożenie",
            price: product?.base_price != null ? String(product.base_price) : "",
            offered: product ? Number(product.offered) === 1 : true,
          }}
          problem={(draft) => (draft.name.trim() ? (draft.price.trim() ? check(draft.price, 0) : "") : t("products_name_required"))}
          onSave={(draft) => {
            const body = {
              name: draft.name.trim(),
              name_en: draft.name_en.trim(),
              code: draft.code.trim(),
              category: draft.category,
              base_price: draft.price.trim() ? Number(draft.price) : null,
              offered: draft.offered ? 1 : 0,
            };
            return change(() => (product ? api.patch(`/api/products/${product.id}`, body) : api.post("/api/products", body)));
          }}
          onClose={() => setOpen(null)}
          remove={product ? {
            label: t("products_withdraw"),
            question: t("st_withdraw_q", { name: nameOf(product) }),
            done: t("products_withdrawn"),
            run: () => change(() => api.delete(`/api/products/${product.id}`)),
          } : undefined}
        >
          {(draft, set) => (
            <>
              <NameField id="p-name" label={t("st_name")} maxLength={200} value={draft.name} onChange={(name) => set({ name })} />
              <FormField label={t("st_base_price")} htmlFor="p-price" hint={t("st_price_hint")}>
                <UnitInput id="p-price" min="0" step="any" unit={currency} value={draft.price} onChange={(e) => set({ price: e.target.value })} />
              </FormField>
              <FormField label={t("st_category")} htmlFor="p-category">
                <SelectInput id="p-category" value={draft.category} onChange={(e) => set({ category: e.target.value })}>
                  {categories.map((one) => <option key={one} value={one}>{categoryOf(one)}</option>)}
                </SelectInput>
              </FormField>
              <FormField label={t("st_code")} htmlFor="p-code">
                <TextInput id="p-code" maxLength={100} value={draft.code} onChange={(e) => set({ code: e.target.value })} />
              </FormField>
              <Check id="p-offered" label={t("oferowany_partnerom")} checked={draft.offered} onChange={(offered) => set({ offered })} />
              <EnglishVersion filled={Boolean(product?.name_en)}>
                <NameField id="p-name-en" label={t("st_name_en")} maxLength={200} value={draft.name_en} onChange={(name_en) => set({ name_en })} />
              </EnglishVersion>
            </>
          )}
        </EditPanel>
      ) : null}
    </SettingsCard>
  );
}
