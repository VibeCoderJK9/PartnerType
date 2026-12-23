import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { ApiKeyInfo, OAuthConnectionInfo, User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, StatusBadge, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { AccountCard, TierLadder } from "../profile/AccountCard";
import { PasswordCard } from "../profile/PasswordCard";
import { TwoFactor } from "../profile/TwoFactor";

export function ProfileView({ area }: { area: "partner" | "admin" }) {
  const { user, api, refreshUser } = useAuth();
  const { t, formatDate } = useI18n();
  const { showToast } = useToast();

  // The session carries the basics; the account adds the tier and the note.
  const [account, setAccount] = useState<User | null>(null);
  const [keys, setKeys] = useState<ApiKeyInfo[]>([]);
  const [connections, setConnections] = useState<OAuthConnectionInfo[]>([]);
  const [integrationsEnabled, setIntegrationsEnabled] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const userId = user?.id;

  const loadAccount = useCallback(async () => {
    if (!userId) return;
    const data = await api.get<{ user?: User }>(`/api/users/${userId}`).catch(() => null);
    if (data?.user) setAccount(data.user);
  }, [api, userId]);

  const loadSecurity = useCallback(async () => {
    const intRes = await api
      .get<{ enabled?: boolean; keys?: ApiKeyInfo[]; connections?: OAuthConnectionInfo[] }>("/api/integrations/me")
      .catch(() => null);
    if (intRes) {
      setIntegrationsEnabled(Boolean(intRes.enabled));
      setKeys(Array.isArray(intRes.keys) ? intRes.keys : []);
      setConnections(Array.isArray(intRes.connections) ? intRes.connections : []);
    }
  }, [api]);

  useEffect(() => {
    void loadAccount();
    void loadSecurity();
  }, [loadAccount, loadSecurity]);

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

  const shown = account ?? user;

  return (
    <AppShell area={area} heading={t("nav_profile")}>
      <div className="profile-stack">
        {shown ? (
          <>
            <AccountCard
              user={shown}
              onSaved={async () => {
                await refreshUser();
                await loadAccount();
              }}
            />
            {shown.role === "partner" ? <TierLadder user={shown} /> : null}
            <PasswordCard userId={shown.id} />
          </>
        ) : null}
        <TwoFactor />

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
