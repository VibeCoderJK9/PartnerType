import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { ApiKeyInfo, OAuthConnectionInfo } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, FormField, StatusBadge, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

interface MfaStatusPayload {
  enabled: boolean;
  required?: boolean;
  backup_codes_remaining?: number;
}

interface MfaBeginPayload {
  secret: string;
  uri?: string;
  qr_svg?: string;
}

export function ProfileView({ area }: { area: "partner" | "admin" }) {
  const { user, api, refreshUser } = useAuth();
  const { t, formatDate } = useI18n();
  const { showToast } = useToast();

  const [name, setName] = useState(user?.name || "");
  const [company, setCompany] = useState(user?.company || "");
  const [phone, setPhone] = useState(user?.phone || "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  const [mfa, setMfa] = useState<MfaStatusPayload | null>(null);
  const [mfaSetup, setMfaSetup] = useState<MfaBeginPayload | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);

  const [keys, setKeys] = useState<ApiKeyInfo[]>([]);
  const [connections, setConnections] = useState<OAuthConnectionInfo[]>([]);
  const [integrationsEnabled, setIntegrationsEnabled] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [freshKey, setFreshKey] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setName(user.name || "");
      setCompany(user.company || "");
      setPhone(user.phone || "");
    }
  }, [user]);

  const loadSecurity = useCallback(async () => {
    const [mfaRes, intRes] = await Promise.all([
      api.get<MfaStatusPayload>("/api/auth/mfa").catch(() => null),
      api
        .get<{ enabled?: boolean; keys?: ApiKeyInfo[]; connections?: OAuthConnectionInfo[] }>("/api/integrations/me")
        .catch(() => null),
    ]);
    setMfa(mfaRes);
    if (intRes) {
      setIntegrationsEnabled(Boolean(intRes.enabled));
      setKeys(Array.isArray(intRes.keys) ? intRes.keys : []);
      setConnections(Array.isArray(intRes.connections) ? intRes.connections : []);
    }
  }, [api]);

  useEffect(() => {
    void loadSecurity();
  }, [loadSecurity]);

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    try {
      await api.patch(`/api/users/${user.id}`, { name: name.trim(), company: company.trim(), phone: phone.trim() });
      await refreshUser();
      showToast("success", t("int_saved"), "");
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    try {
      await api.post(`/api/users/${user.id}/password`, {
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      showToast("success", t("int_saved"), "");
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function beginMfa() {
    try {
      const res = await api.post<MfaBeginPayload>("/api/auth/mfa/begin", {});
      setMfaSetup(res);
      setBackupCodes(null);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function confirmMfa(e: FormEvent) {
    e.preventDefault();
    try {
      const res = await api.post<{ backup_codes?: string[] }>("/api/auth/mfa/confirm", { code: mfaCode.trim() });
      setMfaSetup(null);
      setMfaCode("");
      setBackupCodes(res.backup_codes ?? null);
      await loadSecurity();
      await refreshUser();
      showToast("success", t("mfa_title"), "");
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function disableMfa(e: FormEvent) {
    e.preventDefault();
    try {
      await api.post("/api/auth/mfa/disable", { code: mfaCode.trim() });
      setMfaCode("");
      await loadSecurity();
      await refreshUser();
      showToast("success", t("mfa_title"), "");
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function createApiKey(e: FormEvent) {
    e.preventDefault();
    if (!keyName.trim()) return;
    try {
      const res = await api.post<{ key?: string }>("/api/integrations/keys", { name: keyName.trim(), days: 90 });
      setFreshKey(res.key ?? null);
      setKeyName("");
      await loadSecurity();
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function revokeKey(id: number) {
    await api.delete(`/api/integrations/keys/${id}`);
    await loadSecurity();
  }

  async function revokeConnection(id: number) {
    await api.delete(`/api/integrations/connections/${id}`);
    await loadSecurity();
  }

  return (
    <AppShell area={area} heading={t("nav_profile")}>
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <Card title={t("nav_profile")}>
          <form onSubmit={(e) => void saveProfile(e)} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            <FormField label={t("form_lead_client_name")} htmlFor="prof-name">
              <TextInput id="prof-name" value={name} onChange={(e) => setName(e.target.value)} />
            </FormField>
            <FormField label={t("form_lead_company")} htmlFor="prof-company">
              <TextInput id="prof-company" value={company} onChange={(e) => setCompany(e.target.value)} />
            </FormField>
            <FormField label={t("form_lead_client_phone")} htmlFor="prof-phone">
              <TextInput id="prof-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </FormField>
            <div style={{ alignSelf: "flex-end", marginBottom: 16 }}>
              <Button type="submit">{t("action_save")}</Button>
            </div>
          </form>
        </Card>

        <Card title={t("password_label")}>
          <form onSubmit={(e) => void changePassword(e)} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 12 }}>
            <FormField label={t("password_label")} htmlFor="prof-cur-pw">
              <TextInput id="prof-cur-pw" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
            </FormField>
            <FormField label={t("setpw_reset_account")} htmlFor="prof-new-pw">
              <TextInput id="prof-new-pw" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            </FormField>
            <div style={{ alignSelf: "flex-end", marginBottom: 16 }}>
              <Button type="submit">{t("action_save")}</Button>
            </div>
          </form>
        </Card>

        <Card title={t("mfa_title")}>
          {mfa?.enabled ? (
            <div>
              <p className="text-sm">{t("mfa_on", { n: mfa.backup_codes_remaining ?? 0 })}</p>
              <form onSubmit={(e) => void disableMfa(e)} style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <TextInput placeholder={t("mfa_code_label")} value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} />
                <Button type="submit" variant="danger" size="sm">
                  {t("mfa_disable_btn")}
                </Button>
              </form>
            </div>
          ) : mfaSetup ? (
            <form onSubmit={(e) => void confirmMfa(e)}>
              <p className="text-sm">{t("mfa_manual")}</p>
              <code>{mfaSetup.secret}</code>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <TextInput placeholder={t("mfa_code_label")} value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} />
                <Button type="submit" size="sm">
                  {t("mfa_confirm_btn")}
                </Button>
              </div>
            </form>
          ) : (
            <div>
              <p className="text-sm text-secondary" style={{ marginBottom: 12 }}>
                {t(mfa?.required ? "mfa_off_required" : "mfa_off")}
              </p>
              <Button size="sm" onClick={() => void beginMfa()}>
                {t("mfa_start_btn")}
              </Button>
            </div>
          )}

          {backupCodes ? (
            <div style={{ marginTop: 12 }}>
              <code>{backupCodes.join("  ")}</code>
            </div>
          ) : null}
        </Card>

        {integrationsEnabled ? (
          <Card title="API / MCP">
            {freshKey ? (
              <div style={{ marginBottom: 12 }}>
                <code>{freshKey}</code>{" "}
                <Button size="sm" variant="secondary" onClick={() => setFreshKey(null)}>
                  {t("agent_close")}
                </Button>
              </div>
            ) : null}
            <form onSubmit={(e) => void createApiKey(e)} style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <TextInput placeholder="Key name" value={keyName} onChange={(e) => setKeyName(e.target.value)} />
              <Button type="submit" size="sm">
                + API key
              </Button>
            </form>
            {keys.map((k) => (
              <div key={k.id} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0" }}>
                <span>
                  {k.name} (<code>{k.prefix}…</code>) · {formatDate(k.expires_at)}
                </span>
                {!k.revoked_at ? (
                  <Button variant="danger" size="sm" onClick={() => void revokeKey(k.id)}>
                    {t("aff_link_revoke")}
                  </Button>
                ) : (
                  <StatusBadge tone="neutral">{t("aff_link_revoked")}</StatusBadge>
                )}
              </div>
            ))}
            {connections.map((c) => (
              <div key={c.id} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0" }}>
                <span>
                  {c.client_name} ({c.scope})
                </span>
                <Button variant="danger" size="sm" onClick={() => void revokeConnection(c.id)}>
                  {t("aff_link_revoke")}
                </Button>
              </div>
            ))}
          </Card>
        ) : null}
      </div>
    </AppShell>
  );
}

export function PartnerProfilePage() {
  return <ProfileView area="partner" />;
}
