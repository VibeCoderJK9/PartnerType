import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  BarChart3,
  Bell,
  BookOpen,
  DollarSign,
  FilePlus2,
  FileText,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Moon,
  ScrollText,
  Settings,
  Sun,
  UserCircle,
  Users,
  Wallet,
} from "lucide-react";
import type { BrandingInfo, NotificationItem } from "../api/types";
import { canAccessAdminSection, useAuth } from "../auth/AuthContext";
import { useI18n } from "../i18n";
import { useTheme } from "../theme/ThemeContext";
import { AssistantDock } from "./AssistantDock";

export interface NavEntry {
  slug: string;
  to: string;
  labelKey: string;
  icon: ReactNode;
  sectionKey?: string;
}

const PARTNER_NAV: NavEntry[] = [
  { slug: "dashboard", to: "/partner/dashboard", labelKey: "nav_dashboard", icon: <LayoutDashboard size={18} /> },
  { slug: "leads", to: "/partner/leads", labelKey: "nav_my_leads", icon: <FileText size={18} /> },
  { slug: "new-lead", to: "/partner/new-lead", labelKey: "nav_new_lead", icon: <FilePlus2 size={18} /> },
  { slug: "earnings", to: "/partner/earnings", labelKey: "nav_earnings", icon: <Wallet size={18} /> },
  { slug: "affiliate", to: "/partner/affiliate", labelKey: "nav_affiliate", icon: <Link2 size={18} /> },
  { slug: "knowledge", to: "/partner/knowledge", labelKey: "nav_knowledge_base", icon: <BookOpen size={18} /> },
  { slug: "profile", to: "/partner/profile", labelKey: "nav_profile", icon: <UserCircle size={18} /> },
];

const ADMIN_NAV: NavEntry[] = [
  { slug: "dashboard", to: "/admin/dashboard", labelKey: "nav_dashboard", icon: <LayoutDashboard size={18} /> },
  { slug: "leads", to: "/admin/leads", labelKey: "nav_leads", icon: <FileText size={18} /> },
  { slug: "partners", to: "/admin/partners", labelKey: "nav_partners", icon: <Users size={18} /> },
  { slug: "commissions", to: "/admin/commissions", labelKey: "nav_commissions", icon: <DollarSign size={18} /> },
  { slug: "affiliate", to: "/admin/affiliate", labelKey: "nav_affiliate", icon: <Link2 size={18} /> },
  { slug: "analytics", to: "/admin/analytics", labelKey: "nav_analytics", icon: <BarChart3 size={18} /> },
  { slug: "knowledge", to: "/admin/knowledge", labelKey: "nav_knowledge_base", icon: <BookOpen size={18} /> },
  { slug: "settings", to: "/admin/settings", labelKey: "nav_settings", icon: <Settings size={18} /> },
  { slug: "users", to: "/admin/users", labelKey: "nav_users", icon: <Users size={18} /> },
  { slug: "audit", to: "/admin/audit", labelKey: "nav_audit", icon: <ScrollText size={18} /> },
  { slug: "profile", to: "/admin/profile", labelKey: "nav_profile", icon: <UserCircle size={18} /> },
];

const ROLE_LABEL_KEYS: Record<string, string> = {
  admin: "users_role_admin",
  manager: "users_role_manager",
  observer: "users_role_observer",
  partner: "tab_partner",
};

function initialsOf(name: string | undefined): string {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "??";
  if (parts.length === 1) return (parts[0] ?? "").slice(0, 2).toUpperCase();
  return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
}

export interface AppShellProps {
  area: "admin" | "partner";
  heading: string;
  headingClassName?: string;
  headerActions?: ReactNode;
  children: ReactNode;
  onLoggedOut?: () => void;
}

export function AppShell({
  area,
  heading,
  headingClassName = "page-heading",
  headerActions,
  children,
  onLoggedOut,
}: AppShellProps) {
  const { user, api, logout } = useAuth();
  const { lang, languages, setLang, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [branding, setBranding] = useState<BrandingInfo | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  useEffect(() => {
    document.documentElement.dataset.nav = collapsed ? "collapsed" : "expanded";
    document.documentElement.classList.add("nav-ready");
  }, [collapsed]);

  useEffect(() => {
    let active = true;
    api
      .get<BrandingInfo>("/api/branding")
      .then((info) => {
        if (active) setBranding(info);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    api
      .get<{ notifications?: NotificationItem[] }>("/api/notifications")
      .then((res) => {
        if (active && Array.isArray(res.notifications)) {
          setNotifications(res.notifications);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, user]);

  const navItems = area === "admin" ? ADMIN_NAV : PARTNER_NAV;
  const unreadCount = notifications.filter((n) => !n.read).length;

  async function handleMarkAllRead() {
    try {
      await api.post("/api/notifications/read", {});
      setNotifications((prev) => prev.map((n) => ({ ...n, read: 1 })));
    } catch {
      // Ignore transient failure
    }
  }

  async function handleLogout() {
    await logout();
    if (onLoggedOut) onLoggedOut();
    else navigate("/");
  }

  return (
    <div className={`app-layout ${collapsed ? "sidebar-collapsed" : ""}`.trim()}>
      <aside className={`sidebar ${mobileOpen ? "open" : ""}`.trim()}>
        <div className="sidebar-logo">
          <img
            className="brand-logo sidebar-logo-image"
            src={
              branding?.logo_version
                ? `/api/branding/logo?v=${encodeURIComponent(branding.logo_version)}`
                : theme === "dark"
                  ? "/img/logo-dark-128.png"
                  : "/img/logo-light-128.png"
            }
            alt={branding?.company_name || "PartnerType"}
            width={32}
            height={32}
          />
          <span className="sidebar-logo-text">
            {branding?.company_name || "PartnerType"}
          </span>
        </div>

        <nav className="sidebar-nav" aria-label={t("nav_menu")}>
          {navItems.map((item) => {
            const permitted = area === "partner" || canAccessAdminSection(item.slug, user?.role);
            const active =
              location.pathname === item.to ||
              location.pathname.endsWith(`/${item.slug}.html`);

            if (!permitted) {
              return (
                <span
                  key={item.slug}
                  className="nav-item nav-item-disabled"
                  aria-disabled="true"
                  title={t("nav_section_forbidden")}
                >
                  <span className="nav-icon" aria-hidden="true">
                    {item.icon}
                  </span>
                  <span className="nav-label">{t(item.labelKey)}</span>
                </span>
              );
            }

            return (
              <Link
                key={item.slug}
                to={item.to}
                className={`nav-item ${active ? "active" : ""}`.trim()}
                onClick={() => setMobileOpen(false)}
              >
                <span className="nav-icon" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="nav-label">{t(item.labelKey)}</span>
              </Link>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-user">
            <div className="avatar" id="sidebar-avatar">
              {initialsOf(user?.name)}
            </div>
            <div className="sidebar-user-meta">
              <div className="sidebar-user-name" id="sidebar-user-name">
                {user?.name || ""}
              </div>
              <div className="sidebar-user-role text-xs text-tertiary" id="sidebar-user-role">
                {[
                  user?.role ? t(ROLE_LABEL_KEYS[user.role] || "users_role_observer") : "",
                  user?.company,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
          </div>

          <button
            type="button"
            id="logout-btn"
            className="btn btn-ghost btn-sm nav-logout-btn"
            onClick={() => void handleLogout()}
          >
            <LogOut size={16} aria-hidden="true" />
            <span>{t("nav_logout")}</span>
          </button>
        </div>
      </aside>

      <div className="main-area main-wrapper">
        <header className="top-header">
          <div className="header-left">
            <button
              type="button"
              id="mobile-menu-btn"
              className="btn btn-ghost btn-sm"
              aria-label={t("nav_menu")}
              aria-expanded={mobileOpen}
              onClick={() => {
                if (window.matchMedia?.("(max-width: 768px)")?.matches) {
                  setMobileOpen((prev) => !prev);
                } else {
                  setCollapsed((prev) => !prev);
                }
              }}
            >
              <Menu size={18} aria-hidden="true" />
            </button>
            <h1 className={headingClassName}>{heading}</h1>
          </div>

          <div className="header-right">
            {headerActions}

            <div className="lang-switcher" role="group" aria-label="Language">
              {languages.map((code) => (
                <button
                  key={code}
                  type="button"
                  className={`lang-btn lang-switcher-btn ${lang === code ? "active" : ""}`.trim()}
                  data-lang={code}
                  onClick={() => setLang(code)}
                >
                  {code.toUpperCase()}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label={theme === "dark" ? t("theme_light_title") : t("theme_dark_title")}
              onClick={toggleTheme}
            >
              {theme === "dark" ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
            </button>

            <div className="notif-wrapper">
              <button
                type="button"
                className="btn btn-ghost btn-sm notif-bell-btn"
                aria-label={t("notif_title")}
                aria-expanded={notifOpen}
                onClick={() => setNotifOpen((prev) => !prev)}
              >
                <Bell size={16} aria-hidden="true" />
                {unreadCount > 0 ? <span className="notif-badge">{unreadCount}</span> : null}
              </button>

              {notifOpen ? (
                <div className="notif-dropdown" role="region" aria-label={t("notif_title")}>
                  <div className="notif-dropdown-header">
                    <strong>{t("notif_title")}</strong>
                    {unreadCount > 0 ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void handleMarkAllRead()}
                      >
                        {t("notif_mark_all")}
                      </button>
                    ) : null}
                  </div>
                  {notifications.length === 0 ? (
                    <p className="text-sm text-tertiary">{t("notif_empty")}</p>
                  ) : (
                    <ul className="notif-list">
                      {notifications.slice(0, 15).map((item) => (
                        <li
                          key={item.id}
                          className={`notif-item ${item.read ? "" : "unread"}`.trim()}
                        >
                          <div className="notif-item-title">{item.title}</div>
                          {item.body ? <div className="notif-item-body text-xs">{item.body}</div> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </header>

        <main className="page-content main-content">{children}</main>
      </div>

      <AssistantDock />
    </div>
  );
}
