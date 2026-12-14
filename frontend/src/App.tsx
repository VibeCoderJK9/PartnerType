import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, isPartnerRole, isStaffRole, useAuth } from "./auth/AuthContext";
import { AppShell } from "./components/AppShell";
import { Button, Card, StatusBadge } from "./components/FormControls";
import { ToastProvider } from "./components/Toast";
import { I18nProvider, useI18n } from "./i18n";
import { ThemeProvider } from "./theme/ThemeContext";

function FoundationHome() {
  const { user, loading } = useAuth();
  const { t, lang, languages, setLang } = useI18n();

  if (loading) {
    return (
      <main className="main-content">
        <span className="spinner" aria-label="Loading" />
      </main>
    );
  }

  if (user && (isStaffRole(user.role) || isPartnerRole(user.role))) {
    const area = isPartnerRole(user.role) ? "partner" : "admin";
    return (
      <AppShell
        area={area}
        heading={t("nav_dashboard")}
        onLoggedOut={() => {
          window.location.href = "/index.html";
        }}
      >
        <Card title={t("partner_center")}>
          <p className="text-sm">{user.name}</p>
          <StatusBadge tone="brand">{user.role}</StatusBadge>
        </Card>
      </AppShell>
    );
  }

  return (
    <main className="main-content" style={{ maxWidth: 560, margin: "48px auto" }}>
      <Card
        title={t("partner_center")}
        actions={
          <div className="lang-switcher">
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
        }
      >
        <p className="text-sm">{t("login_subtitle")}</p>
        <div style={{ marginTop: 16 }}>
          <Button
            onClick={() => {
              window.location.href = "/index.html";
            }}
          >
            {t("login_btn")}
          </Button>
        </div>
      </Card>
    </main>
  );
}

export function App() {
  return (
    <I18nProvider>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <BrowserRouter basename="/app">
              <Routes>
                <Route path="/" element={<FoundationHome />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </BrowserRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </I18nProvider>
  );
}
