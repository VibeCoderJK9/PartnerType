import type { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, canAccessAdminSection, isPartnerRole, safePostLoginTarget, useAuth } from "./auth/AuthContext";
import { AskProvider } from "./components/Ask";
import { ToastProvider } from "./components/Toast";
import { I18nProvider, useI18n } from "./i18n";
import { AdminAffiliatePage } from "./pages/admin/AdminAffiliatePage";
import { AdminAnalyticsPage } from "./pages/admin/AdminAnalyticsPage";
import { AdminAuditPage } from "./pages/admin/AdminAuditPage";
import { AdminCommissionsPage } from "./pages/admin/AdminCommissionsPage";
import { AdminDashboardPage } from "./pages/admin/AdminDashboardPage";
import { AdminKnowledgePage } from "./pages/admin/AdminKnowledgePage";
import { AdminLeadsPage } from "./pages/admin/AdminLeadsPage";
import { AdminPartnersPage } from "./pages/admin/AdminPartnersPage";
import { AdminProfilePage } from "./pages/admin/AdminProfilePage";
import { AdminSettingsPage } from "./pages/admin/AdminSettingsPage";
import { AdminUsersPage } from "./pages/admin/AdminUsersPage";
import { LoginPage } from "./pages/auth/LoginPage";
import { OAuthConsentPage } from "./pages/auth/OAuthConsentPage";
import { RegisterPage } from "./pages/auth/RegisterPage";
import { SetPasswordPage } from "./pages/auth/SetPasswordPage";
import { PartnerAffiliatePage } from "./pages/partner/PartnerAffiliatePage";
import { PartnerDashboardPage } from "./pages/partner/PartnerDashboardPage";
import { PartnerEarningsPage } from "./pages/partner/PartnerEarningsPage";
import { PartnerKnowledgePage } from "./pages/partner/PartnerKnowledgePage";
import { PartnerLeadsPage } from "./pages/partner/PartnerLeadsPage";
import { PartnerNewLeadPage } from "./pages/partner/PartnerNewLeadPage";
import { PartnerProfilePage } from "./pages/partner/PartnerProfilePage";
import { ThemeProvider } from "./theme/ThemeContext";

function RequireArea({ area, children }: { area: "partner" | "admin"; children: ReactNode }) {
  const { user, loading } = useAuth();
  const { t } = useI18n();
  const { pathname } = useLocation();
  if (loading) {
    return (
      <main className="main-content">
        <span className="spinner" aria-label={t("loading")} />
      </main>
    );
  }
  if (!user) return <Navigate to="/" replace />;
  // "/admin/audit" and the older "/pages/admin/audit.html" name the same section.
  const section = pathname.split("/").pop()?.replace(".html", "") ?? "";
  const allowed = area === "partner" ? isPartnerRole(user.role) : canAccessAdminSection(section, user.role);
  if (!allowed) return <Navigate to={safePostLoginTarget(user.role)} replace />;
  return <>{children}</>;
}

export function App() {
  return (
    <I18nProvider>
      <ThemeProvider>
        <ToastProvider><AskProvider>
          <AuthProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/" element={<LoginPage />} />
                <Route path="/index.html" element={<LoginPage />} />
                <Route path="/register" element={<RegisterPage />} />
                <Route path="/register.html" element={<RegisterPage />} />
                <Route path="/set-password" element={<SetPasswordPage />} />
                <Route path="/set-password.html" element={<SetPasswordPage />} />
                <Route path="/oauth/consent" element={<OAuthConsentPage />} />
                <Route path="/pages/oauth/consent.html" element={<OAuthConsentPage />} />

                {/* Partner routes + legacy HTML path aliases */}
                <Route path="/partner/dashboard" element={<RequireArea area="partner"><PartnerDashboardPage /></RequireArea>} />
                <Route path="/pages/partner/dashboard.html" element={<RequireArea area="partner"><PartnerDashboardPage /></RequireArea>} />
                <Route path="/partner/leads" element={<RequireArea area="partner"><PartnerLeadsPage /></RequireArea>} />
                <Route path="/pages/partner/leads.html" element={<RequireArea area="partner"><PartnerLeadsPage /></RequireArea>} />
                <Route path="/partner/new-lead" element={<RequireArea area="partner"><PartnerNewLeadPage /></RequireArea>} />
                <Route path="/pages/partner/new-lead.html" element={<RequireArea area="partner"><PartnerNewLeadPage /></RequireArea>} />
                <Route path="/partner/earnings" element={<RequireArea area="partner"><PartnerEarningsPage /></RequireArea>} />
                <Route path="/pages/partner/earnings.html" element={<RequireArea area="partner"><PartnerEarningsPage /></RequireArea>} />
                <Route path="/partner/affiliate" element={<RequireArea area="partner"><PartnerAffiliatePage /></RequireArea>} />
                <Route path="/pages/partner/affiliate.html" element={<RequireArea area="partner"><PartnerAffiliatePage /></RequireArea>} />
                <Route path="/partner/knowledge" element={<RequireArea area="partner"><PartnerKnowledgePage /></RequireArea>} />
                <Route path="/pages/partner/knowledge.html" element={<RequireArea area="partner"><PartnerKnowledgePage /></RequireArea>} />
                <Route path="/partner/profile" element={<RequireArea area="partner"><PartnerProfilePage /></RequireArea>} />
                <Route path="/pages/partner/profile.html" element={<RequireArea area="partner"><PartnerProfilePage /></RequireArea>} />

                {/* Admin routes + legacy HTML path aliases */}
                <Route path="/admin/dashboard" element={<RequireArea area="admin"><AdminDashboardPage /></RequireArea>} />
                <Route path="/pages/admin/dashboard.html" element={<RequireArea area="admin"><AdminDashboardPage /></RequireArea>} />
                <Route path="/admin/leads" element={<RequireArea area="admin"><AdminLeadsPage /></RequireArea>} />
                <Route path="/pages/admin/leads.html" element={<RequireArea area="admin"><AdminLeadsPage /></RequireArea>} />
                <Route path="/admin/partners" element={<RequireArea area="admin"><AdminPartnersPage /></RequireArea>} />
                <Route path="/pages/admin/partners.html" element={<RequireArea area="admin"><AdminPartnersPage /></RequireArea>} />
                <Route path="/admin/commissions" element={<RequireArea area="admin"><AdminCommissionsPage /></RequireArea>} />
                <Route path="/pages/admin/commissions.html" element={<RequireArea area="admin"><AdminCommissionsPage /></RequireArea>} />
                <Route path="/admin/affiliate" element={<RequireArea area="admin"><AdminAffiliatePage /></RequireArea>} />
                <Route path="/pages/admin/affiliate.html" element={<RequireArea area="admin"><AdminAffiliatePage /></RequireArea>} />
                <Route path="/admin/analytics" element={<RequireArea area="admin"><AdminAnalyticsPage /></RequireArea>} />
                <Route path="/pages/admin/analytics.html" element={<RequireArea area="admin"><AdminAnalyticsPage /></RequireArea>} />
                <Route path="/admin/knowledge" element={<RequireArea area="admin"><AdminKnowledgePage /></RequireArea>} />
                <Route path="/pages/admin/knowledge.html" element={<RequireArea area="admin"><AdminKnowledgePage /></RequireArea>} />
                <Route path="/admin/settings" element={<RequireArea area="admin"><AdminSettingsPage /></RequireArea>} />
                <Route path="/pages/admin/settings.html" element={<RequireArea area="admin"><AdminSettingsPage /></RequireArea>} />
                <Route path="/admin/users" element={<RequireArea area="admin"><AdminUsersPage /></RequireArea>} />
                <Route path="/pages/admin/users.html" element={<RequireArea area="admin"><AdminUsersPage /></RequireArea>} />
                <Route path="/admin/audit" element={<RequireArea area="admin"><AdminAuditPage /></RequireArea>} />
                <Route path="/pages/admin/audit.html" element={<RequireArea area="admin"><AdminAuditPage /></RequireArea>} />
                <Route path="/admin/profile" element={<RequireArea area="admin"><AdminProfilePage /></RequireArea>} />
                <Route path="/pages/admin/profile.html" element={<RequireArea area="admin"><AdminProfilePage /></RequireArea>} />

                <Route path="/app" element={<Navigate to="/" replace />} />
                <Route path="/app/*" element={<Navigate to="/" replace />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </BrowserRouter>
          </AuthProvider>
        </AskProvider></ToastProvider>
      </ThemeProvider>
    </I18nProvider>
  );
}
