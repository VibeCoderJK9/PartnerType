import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { CommissionTier, User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, FormField, SelectInput, StatusBadge, TextInput } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

export function AdminPartnersPage() {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();

  const [partners, setPartners] = useState<User[]>([]);
  const [tiers, setTiers] = useState<CommissionTier[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteCompany, setInviteCompany] = useState("");
  const [inviteTier, setInviteTier] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [pRes, tRes] = await Promise.all([
        api.get<{ partners?: User[] }>("/api/partners"),
        api.get<{ tiers?: CommissionTier[] }>("/api/tiers"),
      ]);
      setPartners(Array.isArray(pRes.partners) ? pRes.partners : []);
      setTiers(Array.isArray(tRes.tiers) ? tRes.tiers : []);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleInvite(e: FormEvent) {
    e.preventDefault();
    if (!inviteEmail.trim() || !inviteName.trim()) return;
    try {
      await api.post("/api/users/invite", {
        email: inviteEmail.trim(),
        name: inviteName.trim(),
        company: inviteCompany.trim(),
        tier_id: inviteTier ? Number(inviteTier) : undefined,
      });
      setInviteOpen(false);
      setInviteEmail("");
      setInviteName("");
      setInviteCompany("");
      showToast("success", t("int_saved"), "");
      await load();
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function handleChangeTier(partnerId: number, tierId: number) {
    try {
      await api.post(`/api/partner-bonuses/${partnerId}/tier`, { tier_id: tierId });
      showToast("success", t("int_saved"), "");
      await load();
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  const filtered = partners.filter((p) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.email.toLowerCase().includes(q) ||
      (p.company || "").toLowerCase().includes(q)
    );
  });

  const cols: Column<User>[] = [
    { key: "name", header: t("form_lead_client_name"), render: (r) => r.name, sortValue: (r) => r.name },
    { key: "company", header: t("form_lead_company"), render: (r) => r.company || "—" },
    { key: "email", header: t("email_label"), render: (r) => r.email },
    {
      key: "tier",
      header: t("earn_total_rate"),
      render: (r) => (
        <SelectInput
          aria-label={r.name}
          value={String(r.tier_id || "")}
          onChange={(e) => {
            if (e.target.value) void handleChangeTier(r.id, Number(e.target.value));
          }}
        >
          <option value="">{r.level || "—"}</option>
          {tiers.map((tier) => (
            <option key={tier.id} value={String(tier.id)}>
              {tier.name} ({tier.rate}%)
            </option>
          ))}
        </SelectInput>
      ),
    },
    {
      key: "status",
      header: t("status"),
      render: (r) => <StatusBadge tone={r.active ? "success" : "neutral"}>{r.active ? t("wh_on") : t("wh_off")}</StatusBadge>,
    },
  ];

  return (
    <AppShell
      area="admin"
      heading={t("nav_partners")}
      headerActions={
        <Button size="sm" onClick={() => setInviteOpen(true)}>
          + {t("tab_partner")}
        </Button>
      }
    >
      <Card>
        <div style={{ marginBottom: 16, maxWidth: 320 }}>
          <TextInput placeholder={t("search_placeholder")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <DataTable rows={filtered} columns={cols} rowKey={(r) => r.id} loading={loading} emptyText={t("no_data")} />
      </Card>

      <Modal id="invite-partner-modal" open={inviteOpen} title={t("nav_partners")} onClose={() => setInviteOpen(false)}>
        <form onSubmit={(e) => void handleInvite(e)}>
          <FormField label={t("form_lead_client_name")} htmlFor="inv-name" required>
            <TextInput id="inv-name" value={inviteName} onChange={(e) => setInviteName(e.target.value)} required />
          </FormField>
          <FormField label={t("email_label")} htmlFor="inv-email" required>
            <TextInput id="inv-email" type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} required />
          </FormField>
          <FormField label={t("form_lead_company")} htmlFor="inv-company">
            <TextInput id="inv-company" value={inviteCompany} onChange={(e) => setInviteCompany(e.target.value)} />
          </FormField>
          <FormField label={t("earn_total_rate")} htmlFor="inv-tier">
            <SelectInput id="inv-tier" value={inviteTier} onChange={(e) => setInviteTier(e.target.value)}>
              <option value="">—</option>
              {tiers.map((tier) => (
                <option key={tier.id} value={String(tier.id)}>
                  {tier.name} ({tier.rate}%)
                </option>
              ))}
            </SelectInput>
          </FormField>
          <Button type="submit">{t("agent_send")}</Button>
        </form>
      </Modal>
    </AppShell>
  );
}
