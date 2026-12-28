export type UserRole = "admin" | "manager" | "observer" | "partner";
export type LoginDoor = "producent" | "partner";

export interface User {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  company?: string;
  phone?: string;
  bio?: string;
  level?: string;
  tier_id?: number | null;
  tier_name?: string | null;
  tier_name_en?: string | null;
  tier_color?: string | null;
  active?: number | boolean;
  account_status?: string;
  mfa_enabled?: boolean;
  mfa_required?: boolean;
  created_at?: string;
}

export interface LoginResponse {
  user?: User;
  mfa_required?: boolean;
  challenge?: string;
  mfa_setup_required?: boolean;
}

export interface TrialInfo {
  ends_on: string;
  billing_url: string | null;
}

export interface BrandingInfo {
  company_name?: string | null;
  logo_version?: string | null;
  currency?: string | null;
  company_url?: string | null;
  partner_terms_url?: string | null;
}

export interface LeadStage {
  id: number;
  key: string;
  name: string;
  name_en?: string;
  color?: string;
  sort_order: number;
  active: number | boolean;
  is_terminal?: number | boolean;
  kind?: "open" | "win" | "loss" | string;
}

export interface LeadField {
  id: number;
  key?: string;
  label: string;
  label_en?: string;
  field_type: string;
  required: number | boolean;
  active: number | boolean;
  sort_order?: number;
  partner_editable?: number | boolean;
}

export interface Product {
  id: number;
  name: string;
  name_en?: string;
  code?: string;
  category?: string;
  price?: number | null;
  base_price?: number | null;
  billing_period?: string;
  active: number | boolean;
  offered?: number | boolean;
  commission_rate?: number | null;
}

export type RegistrationStatus = "pending" | "needs_info" | "accepted" | "rejected";

export interface Lead {
  id: string;
  client_name: string;
  client_email: string;
  client_phone?: string | null;
  company: string;
  sector?: string | null;
  nip?: string | null;
  website?: string | null;
  value: number;
  quantity?: number;
  product?: string | null;
  product_en?: string;
  product_id?: number | null;
  /** The sales stage; empty until the producer accepts the lead. */
  status: string | null;
  registration_status?: string;
  notes?: string | null;
  partner_id: number;
  partner_name?: string;
  partner_company?: string;
  /** The amount recorded on the lead; the forecast is commission_projected. */
  commission?: number | null;
  commission_projected?: number;
  commission_rate?: number;
  commission_override_pct?: number | null;
  commission_breakdown?: { tier: number; recurring: number; cash: number };
  commission_paid_at?: string | null;
  tier_name?: string;
  tier_name_en?: string;
  /** The partner has answered the request; the next step is the vendor's. */
  information_answered?: boolean;
  queue_position?: number;
  queue_share?: number;
  won_at?: string | null;
  win_confirmed_at?: string | null;
  settlement_status?: string | null;
  settlement_reviewed_by?: number | null;
  settlement_reviewed_at?: string | null;
  revision?: number;
  created_at: string;
  updated_at?: string;
}

export type LeadFieldValue = string | number | boolean | null;

/** One lead with the answers to the producer's own questions. */
export interface LeadDetail extends Lead {
  stage_name?: string | null;
  permissions?: { edit_details: boolean };
  field_values?: { field_id: number; label: string; value: LeadFieldValue }[];
  field_schema?: LeadField[];
  /** Where the producer put each optional field of the form; "hidden" ones are not collected. */
  field_places?: Record<string, string>;
  schema_revision?: string;
}

export interface LeadComment {
  id: number;
  lead_id: string;
  user_id: number;
  author_name?: string;
  author_role?: string;
  author_company?: string;
  body: string;
  is_internal?: number | boolean;
  created_at: string;
}

export interface CommissionTier {
  id: number;
  name: string;
  name_en?: string;
  rate: number;
  base_rate?: number;
  min_leads?: number;
  min_value?: number;
  color?: string;
  sort_order?: number;
  active?: number | boolean;
  is_default?: number | boolean;
}

export interface BonusDef {
  id: number;
  name: string;
  name_en?: string;
  type: "percent" | "cash" | string;
  default_value: number;
  description?: string;
  description_en?: string;
  active?: number | boolean;
  sort_order?: number;
}

/** A partner as the lists of partner accounts return it. */
export interface PartnerRow {
  id: number;
  name: string;
  email: string;
  company?: string;
  phone?: string;
  bio?: string;
  tier_id: number | null;
  tier_name?: string | null;
  tier_name_en?: string | null;
  base_rate?: number | null;
  bonus_percent: number;
  bonus_cash: number;
  total_percent: number;
  active_bonus_count: number;
  created_at?: string;
  rejected_at?: string | null;
  /** Only in the full roster. */
  state?: "invited_pending" | "self_registered" | "active" | "suspended" | "rejected";
}

export interface PartnerBonus {
  id: number;
  bonus_def_id?: number;
  custom_value?: number | null;
  name: string;
  name_en?: string;
  effective_value: number;
}

/** One partner's rate, taken apart. */
export interface PartnerCard {
  id: number;
  name: string;
  company?: string;
  tier_id: number | null;
  tier_name?: string | null;
  tier_name_en?: string | null;
  base_rate?: number | null;
  bonus_percent: PartnerBonus[];
  bonus_cash: PartnerBonus[];
  total_percent: number;
  total_cash: number;
}

export interface BonusAward {
  id: number;
  partner_id: number;
  partner_name?: string;
  name: string;
  amount: number;
  note?: string;
  granted_at: string;
  payout_id?: number | null;
}

export interface Payout {
  id: number;
  partner_id: number;
  partner_name?: string;
  period_type: string;
  period_key: string;
  amount: number;
  lead_count: number;
  /** The part of the amount that is one-off bonuses. */
  bonus_amount?: number;
  note?: string;
  paid_at: string;
  reversed_at?: string | null;
  reversal_reason?: string | null;
}

export interface SecretState {
  fingerprint: string;
  created_at?: string;
}

/** Money travels as text ("140.00") so no digit is lost. */
type Money = string | number;

export interface AffiliateSettings {
  enabled: boolean;
  shop_url: string;
  cookie_days: number;
  auto_approve: boolean;
  auto_approve_days: number;
  recurring_months: number;
  max_links: number;
  flag_self_referral: boolean;
  flag_click_orders: boolean;
  click_orders_limit: number;
  flag_refund_share: boolean;
  refund_share_percent: number;
  refund_share_window: number;
  refund_share_min_orders: number;
  flag_fast_purchase: boolean;
  fast_purchase_seconds: number;
  currency: string;
  webhook_url: string;
  stripe_webhook_url: string;
  secret: SecretState | null;
  stripe_secret: SecretState | null;
  snippet: string;
}

export interface AffiliateLink {
  id: number;
  code: string;
  url: string;
  name: string | null;
  is_default: boolean;
  landing_path: string | null;
  partner_id: number;
  created_at: string;
  revoked_at: string | null;
  status: string;
  clicks: number;
  purchases: number;
  renewals: number;
  pending_commission: Money;
  approved_commission: Money;
  currency?: string;
  /** Staff only. */
  partner_name?: string | null;
  partner_active?: boolean;
}

export interface AffiliateConversion {
  id: number;
  order_id: string;
  status: string;
  amount: Money;
  refunded_amount: Money | null;
  currency: string;
  occurred_at: string;
  partner_id: number | null;
  partner_name: string | null;
  partner_active: boolean;
  partner_state: string | null;
  is_renewal: boolean;
  initial_order_cancelled: boolean;
  flags: string[];
  flags_inherited: string[];
  attribution: string | null;
  coupon_code: string | null;
  coupon_ref: string | null;
  link_id: number | null;
  link_name: string | null;
  link_revoked: boolean;
  link_partner_name: string | null;
  commission: Money | null;
  commission_paid: boolean;
}

export interface AffiliateCoupon {
  id: number;
  code: string;
  partner_id: number;
  stripe_promotion_code_id: string | null;
  created_at: string;
  revoked_at: string | null;
  status: string;
  partner_name: string | null;
  partner_active: boolean;
}

/** What the partner sees of an order. */
export interface PartnerAffiliateOrder {
  id: number;
  order_id: string;
  status: string;
  amount: Money;
  currency: string;
  occurred_at: string;
  commission: Money | null;
  is_renewal: boolean;
  attribution: string | null;
}

export interface PartnerAffiliateSummary {
  enabled: boolean;
  link: { url: string; code: string } | null;
  links: AffiliateLink[];
  max_links: number;
  link_slots_left: number;
  coupons: { id: number; code: string; created_at: string }[];
  clicks: number;
  purchases: number;
  renewals: number;
  recurring_months: number;
  pending_commission: Money;
  approved_commission: Money;
  currency: string;
  orders: PartnerAffiliateOrder[];
}

export interface WebhookEndpoint {
  id: number;
  url: string;
  description: string;
  events: string[];
  enabled: boolean;
  secret_fingerprint: string;
  disabled_reason: string | null;
  disabled_at: string | null;
  last_success_at: string | null;
  created_at: string;
}

export interface WebhookDelivery {
  id: number;
  type: string;
  status: string;
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  last_attempt_at: string | null;
  delivered_at: string | null;
  is_test: boolean;
  created_at: string;
}

export interface KnowledgeDoc {
  id: number;
  title: string;
  description: string;
  filename: string;
  kind: string;
  size_bytes: number;
  created_at: string;
  is_new: boolean;
  /** Staff only. */
  uploaded_by_name?: string | null;
}

export interface KnowledgeUsage {
  used_bytes: number;
  /** null when the server's setting cannot be read. */
  quota_bytes: number | null;
  max_file_bytes: number;
}

export interface KnowledgeList {
  documents: KnowledgeDoc[];
  /** Staff only. */
  usage?: KnowledgeUsage;
}

export interface NotificationItem {
  id: number;
  type?: string;
  /** The sentence as it was written; the keys below translate it. */
  title: string;
  body?: string;
  title_key?: string;
  body_key?: string;
  params?: Record<string, string> | null;
  link?: string | null;
  is_read: number | boolean;
  created_at: string;
}

export interface AgentStatus {
  available: boolean;
  /** The assistant is switched off on this installation. */
  disabled?: boolean;
  engine?: string;
  model?: string;
  message?: string;
}

export interface AgentMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AgentActionProposal {
  id: string;
  title: string;
  summary: { label: string; value: string | number | null }[];
  risk: string;
  confirm_label?: string;
  expires_in?: number;
}

export interface TranslationItem {
  id?: number | string;
  polish?: string;
  english?: string;
  message?: string;
}

export interface TranslationOutcome {
  partial: boolean;
  written: TranslationItem[];
  failed: TranslationItem | null;
  outcome_unknown: TranslationItem | null;
  not_attempted: TranslationItem[];
}

export interface OAuthConsentRequest {
  client_name: string;
  redirect_host: string;
  redirect_host_punycode: boolean;
  redirect_is_loopback: boolean;
  user: { name: string; role: string };
}

/** A question on the public sign-up form. */
export interface PublicRegistrationField {
  id: number;
  label: string;
  label_en?: string;
  max_length?: number;
}

export interface RegistrationField {
  id: number;
  key?: string;
  label: string;
  label_en?: string;
  field_type: string;
  required: number | boolean;
  active: number | boolean;
  sort_order?: number;
  options?: string[];
}

export interface ApiKeyInfo {
  id: number;
  name: string;
  display_prefix: string;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  /** In the administrator's list only. */
  user_name?: string;
}

export interface OAuthConnectionInfo {
  id: number;
  client_name: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  redirect_host?: string;
  /** In the administrator's list only. */
  redirect_hosts?: string[];
  user_name?: string;
}

export interface IntegrationSettings {
  enabled: boolean;
  partners_enabled: boolean;
  field_groups: string[];
  field_group_catalogue: { key: string; fields: string[] }[];
  limits: { per_minute: number; per_day: number };
  operator_caps: { rate_per_minute: number; rate_per_day: number };
  mcp_url: string;
}
