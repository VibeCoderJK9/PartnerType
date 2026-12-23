import {
  BarChart3,
  BookOpen,
  CirclePlus,
  CircleUser,
  ClipboardList,
  DollarSign,
  Handshake,
  LayoutDashboard,
  Link2,
  Puzzle,
  ScrollText,
  Settings,
  UserCog,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export type Area = "admin" | "partner";

export interface NavEntry {
  slug: string;
  labelKey: string;
  icon: LucideIcon;
  /** Opens one tab of the page; the entry is current only on that tab. */
  hash?: string;
}

export interface NavGroup {
  labelKey: string;
  entries: NavEntry[];
}

export const NAVIGATION: Record<Area, NavGroup[]> = {
  admin: [
    {
      labelKey: "nav_menu",
      entries: [
        { slug: "dashboard", labelKey: "nav_dashboard", icon: LayoutDashboard },
        { slug: "analytics", labelKey: "nav_analytics", icon: BarChart3 },
      ],
    },
    {
      labelKey: "nav_management",
      entries: [
        { slug: "leads", labelKey: "nav_leads", icon: ClipboardList },
        { slug: "partners", labelKey: "nav_partners", icon: Handshake },
        { slug: "commissions", labelKey: "nav_commissions", icon: DollarSign },
        { slug: "affiliate", labelKey: "nav_affiliate", icon: Link2 },
      ],
    },
    {
      labelKey: "nav_system",
      entries: [
        { slug: "audit", labelKey: "nav_audit", icon: ScrollText },
        { slug: "settings", labelKey: "nav_settings", icon: Settings },
        { slug: "settings", hash: "#plugins", labelKey: "nav_plugins", icon: Puzzle },
      ],
    },
    {
      labelKey: "nav_account",
      entries: [
        { slug: "profile", labelKey: "nav_profile", icon: CircleUser },
        { slug: "users", labelKey: "nav_users", icon: UserCog },
        { slug: "knowledge", labelKey: "nav_knowledge_base", icon: BookOpen },
      ],
    },
  ],
  partner: [
    {
      labelKey: "nav_menu",
      entries: [{ slug: "dashboard", labelKey: "nav_dashboard", icon: LayoutDashboard }],
    },
    {
      labelKey: "nav_leads_section",
      entries: [
        { slug: "new-lead", labelKey: "nav_new_lead", icon: CirclePlus },
        { slug: "leads", labelKey: "nav_my_leads", icon: ClipboardList },
        { slug: "earnings", labelKey: "nav_earnings", icon: Wallet },
        { slug: "affiliate", labelKey: "nav_affiliate", icon: Link2 },
      ],
    },
    {
      labelKey: "nav_account",
      entries: [
        { slug: "profile", labelKey: "nav_profile", icon: CircleUser },
        { slug: "knowledge", labelKey: "nav_knowledge_base", icon: BookOpen },
      ],
    },
  ],
};

/**
 * Address of the page a stored notification points at. The server keeps links
 * as page names ("leads.html"), the same for both panels. Null for anything
 * that is not a page of this panel.
 */
export function linkedPage(link: string | null | undefined, area: Area): string | null {
  const [, slug, query = ""] = /^([a-z-]+)\.html(\?[^#]*)?$/.exec(link ?? "") ?? [];
  // Written before partners had a screen of their own.
  if (area === "admin" && slug === "users" && query === "?status=pending") return "/admin/partners";
  const known = NAVIGATION[area].some((group) => group.entries.some((entry) => entry.slug === slug));
  return known ? `/${area}/${slug}${query}` : null;
}
