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

export interface BrandingInfo {
  company_name?: string | null;
  logo_version?: string | null;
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
  note?: string;
  paid_at: string;
  reversed_at?: string | null;
  reversal_reason?: string | null;
}

export interface AffiliateSettings {
  enabled: boolean;
  shop_url: string;
  cookie_days: number;
  auto_approve_days: number;
  currency: string;
  recurring_months: number;
  max_links: number;
  has_secret?: boolean;
  has_stripe_secret?: boolean;
  flag_self_referral?: boolean;
  flag_burst_orders?: boolean;
  flag_high_refund_rate?: boolean;
  flag_fast_conversion?: boolean;
  burst_threshold?: number;
  refund_rate_threshold?: number;
  fast_conversion_seconds?: number;
}

export interface AffiliateLink {
  id: number;
  partner_id: number;
  partner_name?: string;
  code: string;
  name?: string | null;
  landing_path?: string | null;
  url: string;
  revoked_at?: string | null;
  clicks?: number;
  orders?: number;
  renewals?: number;
  pending_commission?: number;
  approved_commission?: number;
  currency?: string;
}

export interface AffiliateConversion {
  id: number;
  order_id: string;
  partner_id?: number | null;
  partner_name?: string | null;
  amount: number;
  refunded_amount?: number;
  commission: number;
  currency: string;
  status: string;
  attribution?: string;
  link_id?: number | null;
  link_name?: string | null;
  coupon_code?: string | null;
  is_renewal?: boolean;
  flags?: string[];
  occurred_at: string;
  created_at?: string;
}

export interface AffiliateCoupon {
  id: number;
  partner_id: number;
  partner_name?: string;
  code: string;
  stripe_promotion_code_id?: string | null;
  revoked_at?: string | null;
  created_at: string;
}

export interface WebhookEndpoint {
  id: number;
  url: string;
  description?: string;
  events: string[];
  enabled: boolean;
  secret_prefix: string;
  consecutive_failures?: number;
  last_delivery_status?: string | null;
  last_delivery_at?: string | null;
  created_at?: string;
}

export interface WebhookDelivery {
  id: number;
  event_type: string;
  status: string;
  http_status?: number | null;
  attempt: number;
  error?: string | null;
  created_at: string;
}

export interface KnowledgeDoc {
  id: number;
  title: string;
  description?: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  created_at: string;
  is_new?: boolean;
}

export interface KnowledgeUsage {
  used_bytes: number;
  quota_bytes: number | null;
  max_file_bytes: number;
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

export interface AuditEntry {
  id: number;
  user_id?: number | null;
  user_email?: string | null;
  user_name?: string | null;
  action: string;
  detail?: string;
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
  redirect_uri: string;
  scope: string;
  loopback?: boolean;
  punycode?: boolean;
  mfa_required?: boolean;
  user?: User;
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
  prefix: string;
  expires_at: string;
  revoked_at?: string | null;
  last_used_at?: string | null;
  created_at: string;
}

export interface OAuthConnectionInfo {
  id: number;
  client_name: string;
  scope: string;
  created_at: string;
  last_used_at?: string | null;
  user_email?: string;
  user_name?: string;
}
