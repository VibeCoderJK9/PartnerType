import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, FormField, SelectInput, StatusBadge, TextInput } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

export function AdminUsersPage() {
  const { api, user: currentUser } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();

  const [members, setMembers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"manager" | "observer" | "admin">("manager");
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<{ users?: User[] }>("/api/users?scope=team");
      setMembers(Array.isArray(res.users) ? res.users : []);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleInvite(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !email.trim()) {
      setFormError(t("users_required_fields"));
      return;
    }
    setBusy(true);
    setFormError("");
    setInviteLink(null);
    try {
      const res = await api.post<{ invite_url?: string; email_sent?: boolean }>("/api/users/team-invite", {
        name: name.trim(),
        email: email.trim(),
        role,
      });
      if (res.invite_url) {
        setInviteLink(res.invite_url);
      } else {
        showToast("success", t("users_invite_sent", { email: email.trim() }), "");
        setInviteOpen(false);
      }
      setName("");
      setEmail("");
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t("users_try_again"));
    } finally {
      setBusy(false);
    }
  }

  async function handleRoleChange(member: User, nextRole: string) {
    const label = t(`users_role_${nextRole}`);
    if (!window.confirm(t("users_change_role_q", { name: member.name, role: label }))) return;
    try {
      await api.patch(`/api/users/${member.id}`, { role: nextRole });
      showToast("success", t("users_role_changed"), "");
      await load();
    } catch (err) {
      showToast("error", t("users_role_not_changed"), err instanceof Error ? err.message : "");
    }
  }

  async function handleMfaReset(member: User) {
    if (!window.confirm(t("users_reset_mfa_q", { name: member.name }))) return;
    try {
      await api.post(`/api/users/${member.id}/mfa/reset`, {});
      showToast("success", t("users_reset_mfa_done"), "");
      await load();
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function handleDelete(member: User) {
    if (!window.confirm(t("users_delete_account_q", { name: member.name, email: member.email }))) return;
    try {
      await api.delete(`/api/users/${member.id}`);
      showToast("success", t("users_account_deleted"), "");
      await load();
    } catch (err) {
      showToast("error", t("users_account_not_deleted"), err instanceof Error ? err.message : "");
    }
  }

  const columns: Column<User>[] = [
    {
      key: "name",
      header: t("form_lead_client_name"),
      render: (m) => (
        <div>
          <strong>{m.name}</strong>{" "}
          {m.id === currentUser?.id ? <StatusBadge tone="brand">{t("users_you")}</StatusBadge> : null}
          <div className="text-muted text-sm">{m.email}</div>
        </div>
      ),
    },
    {
      key: "role",
      header: t("col_status"),
      render: (m) =>
        m.id === currentUser?.id ? (
          <StatusBadge tone="neutral">{t(`users_role_${m.role}`)}</StatusBadge>
        ) : (
          <SelectInput
            aria-label={m.name}
            value={m.role}
            onChange={(e) => void handleRoleChange(m, e.target.value)}
          >
            <option value="admin">{t("users_role_admin")}</option>
            <option value="manager">{t("users_role_manager")}</option>
            <option value="observer">{t("users_role_observer")}</option>
          </SelectInput>
        ),
    },
    {
      key: "actions",
      header: "",
      render: (m) =>
        m.id === currentUser?.id ? null : (
          <div className="action-row">
            <Button type="button" variant="secondary" size="sm" onClick={() => void handleMfaReset(m)}>
              {t("users_reset_mfa")}
            </Button>
            <Button type="button" variant="danger" size="sm" onClick={() => void handleDelete(m)}>
              {t("users_delete")}
            </Button>
          </div>
        ),
    },
  ];

  return (
    <AppShell
      area="admin"
      heading={t("nav_users")}
      headerActions={
        <Button
          type="button"
          id="invite-team-btn"
          onClick={() => {
            setInviteLink(null);
            setFormError("");
            setInviteOpen(true);
          }}
        >
          {t("users_invite_to_team")}
        </Button>
      }
    >
      <Card>
        {loading ? <p className="text-muted">{t("loading")}</p> : <DataTable columns={columns} rows={members} rowKey={(m) => m.id} />}
      </Card>

      <Modal open={inviteOpen} onClose={() => setInviteOpen(false)} title={t("users_invite_to_team")} id="invite-modal">
        <form onSubmit={handleInvite} className="stack-md">
          <FormField label={t("form_lead_client_name")} htmlFor="invite-name" required>
            <TextInput id="invite-name" value={name} onChange={(e) => setName(e.target.value)} />
          </FormField>
          <FormField label={t("email_label")} htmlFor="invite-email" required>
            <TextInput id="invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </FormField>
          <FormField label={t("col_status")} htmlFor="invite-role">
            <SelectInput
              id="invite-role"
              value={role}
              onChange={(e) => setRole(e.target.value as "manager" | "observer" | "admin")}
            >
              <option value="manager">{t("users_invite_role_manager")}</option>
              <option value="observer">{t("users_invite_role_observer")}</option>
              <option value="admin">{t("users_role_admin")}</option>
            </SelectInput>
          </FormField>
          {formError ? (
            <div className="error-box" role="alert">
              {formError}
            </div>
          ) : null}
          {inviteLink ? (
            <div className="callout-box" id="invite-link-box">
              <p className="text-sm">{t("users_smtp_missing")}</p>
              <code>{inviteLink}</code>
            </div>
          ) : null}
          <div className="action-row">
            <Button type="submit" id="invite-submit-btn" disabled={busy}>
              {t("users_invite_to_team")}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setInviteOpen(false)}>
              {t("action_close")}
            </Button>
          </div>
        </form>
      </Modal>
    </AppShell>
  );
}
