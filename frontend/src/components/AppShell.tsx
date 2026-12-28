import { useEffect, useState, type ReactNode } from "react";
import { LogOut, Menu, Moon, Sun } from "lucide-react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import type { BrandingInfo } from "../api/types";
import { canAccessAdminSection, useAuth } from "../auth/AuthContext";
import { readStoredPreference, useI18n, writeStoredPreference } from "../i18n";
import { useTheme } from "../theme/ThemeContext";
import { AssistantDock } from "./AssistantDock";
import { LanguageSwitch } from "./LanguageSwitch";
import { NAVIGATION, type Area } from "./navigation";
import { usePageTitle } from "./usePageTitle";
import { NotificationBell } from "./NotificationBell";
import { TrialNotice } from "./TrialNotice";

const ROLE_LABEL_KEYS: Record<string, string> = {
  admin: "users_role_admin",
  manager: "users_role_manager",
  observer: "users_role_observer",
  partner: "tab_partner",
};

const BRAND_CHANGED = "partnertype:brand";

/** Call after the name, the logo or the currency is saved, so the whole panel shows it at once. */
export const announceBrand = () => window.dispatchEvent(new Event(BRAND_CHANGED));

// Up to this width the menu is a rail or absent (css/main.css), so opening it
// lays it over the page instead of narrowing the page.
const NARROW = "(max-width: 1000px)";

function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}

export interface AppShellProps {
  area: Area;
  heading: string;
  headerActions?: ReactNode;
  children: ReactNode;
  onLoggedOut?: () => void;
}

export function AppShell({
  area,
  heading,
  headerActions,
  children,
  onLoggedOut,
}: AppShellProps) {
  const { user, api, logout, mfaSetupRequired } = useAuth();
  const { t, setCurrency } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const narrow = useNarrow();
  const [overlay, setOverlay] = useState(false);
  const [collapsed, setCollapsed] = useState(() => readStoredPreference("ph_nav", "expanded") === "collapsed");
  const [branding, setBranding] = useState<BrandingInfo | null>(null);
  const menuOpen = narrow && overlay;

  useEffect(() => {
    document.documentElement.dataset.nav = collapsed ? "collapsed" : "expanded";
    // The first paint is over, so later changes may slide.
    document.documentElement.classList.add("nav-ready");
  }, [collapsed]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOverlay(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  useEffect(() => {
    let active = true;
    const read = () =>
      void api
        .get<BrandingInfo>("/api/branding")
        .then((info) => {
          if (!active) return;
          setBranding(info);
          if (info.currency) setCurrency(info.currency);
        })
        .catch(() => undefined);
    read();
    window.addEventListener(BRAND_CHANGED, read);
    return () => {
      active = false;
      window.removeEventListener(BRAND_CHANGED, read);
    };
  }, [api, setCurrency]);

  function toggleMenu() {
    if (narrow) {
      setOverlay(!overlay);
      return;
    }
    writeStoredPreference("ph_nav", collapsed ? "expanded" : "collapsed");
    setCollapsed(!collapsed);
  }

  async function handleLogout() {
    await logout();
    if (onLoggedOut) onLoggedOut();
    else navigate("/");
  }

  const onPage = (slug: string) =>
    location.pathname === `/${area}/${slug}` || location.pathname.endsWith(`/${slug}.html`);
  const brand = branding?.company_name || "PartnerType";
  // The dashboard greets the person, so its tab is named after the menu.
  const screenName = onPage("dashboard") ? t("nav_dashboard") : heading;
  usePageTitle(screenName, brand);

  // The server hands out no data until the code is set up, so go where that is done.
  if (mfaSetupRequired && !location.pathname.endsWith("/profile")) return <Navigate to={`/${area}/profile`} replace />;

  const menuLabel = t(narrow ? "otworz_menu" : collapsed ? "nav_expand_menu" : "nav_collapse_menu");
  const themeLabel = t(theme === "dark" ? "theme_light_title" : "theme_dark_title");

  return (
    <div className="app-layout">
      {menuOpen ? <div className="sidebar-backdrop" onClick={() => setOverlay(false)} /> : null}
      <aside className={`sidebar${menuOpen ? " open" : ""}`} id="sidebar">
        <div className="sidebar-logo">
          <img
            className="brand-logo sidebar-logo-image"
            src={
              branding?.logo_version
                ? `/api/branding/logo?v=${encodeURIComponent(branding.logo_version)}`
                : `/img/logo-${theme}-128.png`
            }
            alt={brand}
            width={28}
            height={28}
          />
          <span className="sidebar-logo-text">{brand}</span>
        </div>

        <nav className="sidebar-nav" aria-label={t("nav_menu")}>
          {NAVIGATION[area].flatMap((group) => [
            <span key={group.labelKey} className="sidebar-section-label">{t(group.labelKey)}</span>,
            ...group.entries.map(({ slug, hash = "", labelKey, icon: Icon }) => {
              const label = t(labelKey);
              const content = (
                <>
                  <Icon className="nav-icon" size={18} aria-hidden="true" />
                  <span>{label}</span>
                </>
              );
              if (area === "admin" && !canAccessAdminSection(slug, user?.role)) {
                return (
                  <span key={slug + hash} className="nav-item nav-item-disabled" aria-disabled="true" title={t("nav_section_forbidden")}>
                    {content}
                  </span>
                );
              }
              const hasOwnTab = NAVIGATION[area].some((g) => g.entries.some((e) => e.slug === slug && e.hash === location.hash));
              const current = onPage(slug) && (hash ? location.hash === hash : !hasOwnTab);
              return (
                <Link
                  key={slug + hash}
                  to={`/${area}/${slug}${hash}`}
                  className={`nav-item${current ? " active" : ""}`}
                  aria-current={current ? "page" : undefined}
                  title={label}
                  onClick={() => setOverlay(false)}
                >
                  {content}
                </Link>
              );
            }),
          ])}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-user">
            <div className="sidebar-user-info">
              <div className="sidebar-user-name" id="sidebar-user-name">{user?.name || ""}</div>
              <div className="sidebar-user-role" id="sidebar-user-role">
                {[user?.role ? t(ROLE_LABEL_KEYS[user.role] || "users_role_observer") : "", user?.company]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
          </div>
          <button
            type="button"
            id="logout-btn"
            className="nav-item nav-logout-btn"
            title={t("nav_logout")}
            onClick={() => void handleLogout()}
          >
            <LogOut className="nav-icon" size={18} aria-hidden="true" />
            <span>{t("nav_logout")}</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="top-header">
          <div className="header-left">
            <button
              type="button"
              id="mobile-menu-btn"
              className="header-action-btn"
              aria-label={menuLabel}
              title={menuLabel}
              aria-controls="sidebar"
              aria-expanded={narrow ? menuOpen : !collapsed}
              onClick={toggleMenu}
            >
              <Menu size={18} aria-hidden="true" />
            </button>
            <h1 className="page-heading">{heading}</h1>
          </div>

          <div className="header-right">
            {headerActions ? <div className="header-actions">{headerActions}</div> : null}
            <LanguageSwitch />
            <button type="button" className="header-action-btn" aria-label={themeLabel} title={themeLabel} onClick={toggleTheme}>
              {theme === "dark" ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
            </button>
            <NotificationBell area={area} />
            <AssistantDock />
          </div>
        </header>

        {area === "admin" ? <TrialNotice /> : null}
        <main className="page-content">{children}</main>
      </div>
    </div>
  );
}
