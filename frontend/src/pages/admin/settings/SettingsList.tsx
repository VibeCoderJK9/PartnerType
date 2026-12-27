import type { ReactNode } from "react";
import type { AffiliateSettings, BonusDef, BrandingInfo, CommissionTier, LeadStage, Product } from "../../../api/types";
import { isAdminRole, useAuth } from "../../../auth/AuthContext";
import { RowLink } from "../../../components/RowList";
import { useI18n } from "../../../i18n";
import type { LeadInbox } from "../AdminLeadInboxPanel";
import type { WebhookList } from "../AdminWebhooksPanel";
import { useAnswer, type StoredSettings } from "./shared";

const on = (value: unknown) => Number(value) !== 0;

/** Every topic of the settings in four groups, each with what it is set to now. */
export function SettingsList({ settings, assistants }: { settings: StoredSettings | null; assistants: boolean }) {
  const { user } = useAuth();
  const { t, pluralize, formatNumber } = useI18n();
  // The team, the affiliate settings and the connections belong to administrators.
  const admin = isAdminRole(user?.role);
  const branding = useAnswer<BrandingInfo>("/api/branding");
  const team = useAnswer<{ users?: unknown[] }>(admin ? "/api/users?scope=team" : null)?.users;
  const blocks = useAnswer<{ blocks?: { enabled: boolean }[] }>("/api/blocks")?.blocks;
  const tiers = useAnswer<{ tiers?: CommissionTier[] }>("/api/tiers")?.tiers?.filter((tier) => on(tier.active));
  const bonuses = useAnswer<{ bonuses?: BonusDef[] }>("/api/bonus-defs")?.bonuses;
  const products = useAnswer<{ products?: Product[] }>("/api/products")?.products;
  const affiliate = useAnswer<AffiliateSettings>(admin ? "/api/affiliate/settings" : null);
  const questions = useAnswer<{ fields?: { active: unknown }[] }>("/api/registration-fields")?.fields;
  const stages = useAnswer<{ stages?: LeadStage[] }>("/api/lead-stages")?.stages;
  const fields = useAnswer<{ fields?: { active: unknown; required: unknown }[] }>("/api/lead-fields")?.fields;
  const inbox = useAnswer<LeadInbox>(admin ? "/api/lead-inbox" : null);
  const webhooks = useAnswer<WebhookList>(admin ? "/api/webhooks" : null)?.endpoints?.filter((one) => one.enabled).length ?? 0;

  function rates() {
    if (!tiers?.length) return "";
    const values = tiers.map((tier) => Number(tier.base_rate));
    const [low, high] = [Math.min(...values), Math.max(...values)].map((rate) => formatNumber(rate));
    return `, ${low === high ? low : `${low}–${high}`}%`;
  }

  function duplicates() {
    if (settings?.lead_duplicate_policy === "reject") return t("st_row_reject");
    if (settings?.lead_duplicate_policy === "allow") return t("st_row_allow");
    return t("st_row_queue", { n: settings?.lead_queue_max || 1 });
  }

  const extra = questions?.filter((one) => on(one.active)).length ?? 0;
  // Company, NIP, contact, e-mail, product and value are asked for in every form.
  const atStart = 6
    + Object.entries(settings ?? {}).filter(([key, place]) => key.startsWith("lead_form_") && (place === "start" || place === "required")).length
    + (fields?.filter((one) => on(one.active) && on(one.required)).length ?? 0);
  const connected = [
    assistants ? t("st_row_assistants") : "",
    inbox?.enabled ? t("st_row_mail") : "",
    webhooks ? pluralize(webhooks, "unit_webhook") : "",
  ].filter(Boolean);

  const topic = (hash: string, id: string, name: string, value: string | null | undefined | false, rowId?: string) => (
    <RowLink id={rowId} to={{ hash }} data-tab={id} name={t(name)} value={value || ""} />
  );

  return (
    <div className="settings-list">
      <Group title={t("st_group_company")}>
        {topic("#company", "tab-company", "st_topic_company",
          settings && branding && `${settings.currency}, ${t(branding.logo_version ? "st_row_logo" : "st_row_no_logo")}`)}
        {topic("#links", "tab-links", "st_topic_links", settings && t(settings.partner_terms_url ? "st_row_terms" : "st_row_no_terms"))}
        {topic("#security", "tab-security", "st_security_title", settings && t(settings.mfa_required_for_staff === "1" ? "st_row_code_on" : "st_row_code_off"))}
        {admin ? <RowLink to="/admin/users" name={t("nav_users")} value={team ? pluralize(team.length, "unit_person") : ""} /> : null}
        {topic("#plugins", "tab-blocks", "st_blocks", blocks && pluralize(blocks.filter((one) => one.enabled).length, "unit_active"))}
      </Group>
      <Group title={t("st_group_programme")}>
        {topic("#tiers", "tab-tiers", "st_topic_tiers", tiers && pluralize(tiers.length, "unit_tier") + rates())}
        {topic("#bonuses", "tab-bonuses", "st_topic_bonuses", bonuses && pluralize(bonuses.filter((one) => on(one.active)).length, "unit_active"))}
        {topic("#products", "tab-products", "st_products",
          products && t("st_row_offered", { n: products.filter((one) => on(one.active) && Number(one.offered) === 1).length }))}
        {topic("#registration", "tab-registration", "st_topic_registration",
          questions && (extra ? pluralize(extra, "unit_extra_question") : t("st_row_no_questions")))}
        <RowLink to="/admin/affiliate" name={t("nav_affiliate")} value={affiliate ? t(affiliate.enabled ? "st_row_on" : "st_row_off") : ""} />
      </Group>
      <Group title={t("nav_leads")}>
        {topic("#stages", "tab-stages", "st_topic_stages", stages && pluralize(stages.filter((one) => !one.is_terminal).length, "unit_stage"))}
        {topic("#fields", "tab-fields", "st_topic_fields", settings && fields && t("st_row_fields", { fields: pluralize(atStart, "unit_field") }))}
        {topic("#decision", "tab-decision", "st_topic_decision",
          settings && `${pluralize(Number(settings.lead_action_days) || 0, "unit_day")}, ${t(settings.lead_auto_commission === "1" ? "st_row_auto" : "st_row_manual")}`)}
        {topic("#duplicates", "tab-duplicates", "st_topic_duplicates", settings && duplicates())}
      </Group>
      {admin ? <Group title={t("st_group_connections")}>
        {topic("#integrations", "tab-integrations", "st_integrations", inbox && (connected.join(", ") || t("st_row_all_off")), "integrations-tile")}
      </Group> : null}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card settings-group">
      <h3 className="settings-group-title">{title}</h3>
      {children}
    </section>
  );
}
