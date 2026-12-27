import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { useAsk } from "../../components/Ask";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, FormField, SelectInput, StatusBadge, TextInput, type BadgeTone } from "../../components/FormControls";
import { InvitationResult } from "../../components/InvitationResult";
import { Modal } from "../../components/Modal";
import { PopMenu } from "../../components/PopMenu";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { useLeadLabels } from "../../leads/labels";
import { messageOf } from "../../leads/model";
import { ErrorBox } from "./settings/shared";

const ROLES = ["admin", "manager", "observer"];
const STATE_TONES: Record<string, BadgeTone> = {
  active: "success", pending: "warning", suspended: "danger", rejected: "danger",
};

export function AdminUsersPage() {
  const { api, user: me } = useAuth();
  const { t } = useI18n();
  const labels = useLeadLabels();
  const { showToast } = useToast();
  const ask = useAsk();
  const [members, setMembers] = useState<User[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [inviting, setInviting] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ users?: User[] }>("/api/users?scope=team");
      setMembers(data.users ?? []);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Asks, sends the change and reads the list again. */
  async function change(question: Parameters<typeof ask>[0], send: () => Promise<unknown>, done: string, refused: string, detail: string) {
    if (!(await ask(question))) return;
    try {
      await send();
      showToast("success", done, detail);
      await load();
    } catch (err) {
      showToast("error", refused, messageOf(err));
    }
  }

  const changeRole = (member: User, role: string) => {
    const label = t(`users_role_${role}`);
    return change(
      { text: t("users_change_role_q", { name: member.name, role: label }), action: t("users_change_role") },
      () => api.patch(`/api/users/${member.id}`, { role }),
      t("users_role_changed"), t("users_role_not_changed"), `${member.name} — ${label}`,
    );
  };
  const resetMfa = (member: User) => change(
    { text: t("users_reset_mfa_q", { name: member.name }), action: t("users_reset_mfa"), danger: true },
    () => api.post(`/api/users/${member.id}/mfa/reset`, {}),
    t("users_reset_mfa_done"), t("err_generic_title"), member.name,
  );
  const remove = (member: User) => change(
    { text: t("users_delete_account_q", { name: member.name, email: member.email }), action: t("users_delete_account"), danger: true },
    () => api.delete(`/api/users/${member.id}`),
    t("users_account_deleted"), t("users_account_not_deleted"), member.name,
  );

  const columns: Column<User>[] = [
    {
      key: "name",
      className: "cell-client",
      header: t("label_person"),
      render: (member) => (
        <>
          <strong>{member.name}</strong>{" "}
          {member.id === me?.id ? <StatusBadge tone="success">{t("users_you")}</StatusBadge> : null}
          <div className="text-xs text-tertiary">{member.email}</div>
        </>
      ),
    },
    {
      key: "role",
      header: t("label_role"),
      render: (member) => (
        <>
          {member.id === me?.id ? t(`users_role_${member.role}`) : (
            <SelectInput
              aria-label={`${t("label_role")}: ${member.name}`}
              value={member.role}
              onChange={(event) => void changeRole(member, event.target.value)}
            >
              {ROLES.map((role) => <option key={role} value={role}>{t(`users_role_${role}`)}</option>)}
            </SelectInput>
          )}
          <div className="text-xs text-tertiary">{t(`users_hint_${member.role}`)}</div>
        </>
      ),
    },
    {
      key: "state",
      header: t("label_account_state"),
      render: ({ account_status: state = "active" }) => (
        <StatusBadge tone={STATE_TONES[state] ?? "neutral"}>{t(`users_status_${state}`)}</StatusBadge>
      ),
    },
    { key: "joined", header: t("dolaczyl_a"), render: (member) => <span className="nowrap">{labels.date(member.created_at)}</span> },
    {
      key: "actions",
      className: "cell-actions",
      header: "",
      render: (member) => member.id === me?.id ? null : (
        <div className="row-actions">
          <PopMenu label={t("row_more")}>
            {(close) => (
              <>
                <button type="button" className="pop-item" onClick={() => { close(); void resetMfa(member); }}>{t("users_reset_mfa")}</button>
                <button type="button" className="pop-item" onClick={() => { close(); void remove(member); }}>{t("users_delete_account")}</button>
              </>
            )}
          </PopMenu>
        </div>
      ),
    },
  ];

  return (
    <AppShell
      area="admin"
      heading={t("nav_users")}
      headerActions={<Button id="invite-team-btn" onClick={() => setInviting(true)}>{t("zapros_do_zespolu")}</Button>}
    >
      <p className="page-subheading">{t("osoby_z_twojej_firmy_ktore_obsluguja_kanal_partn")}</p>
      <Card title={t("zespol")}>
        {failed ? (
          <div role="alert">
            <p>{t("nie_udalo_sie_zaladowac_zespolu_sprobuj_ponownie")}</p>
            <Button variant="secondary" size="sm" onClick={() => void load()}>{t("sprobuj_ponownie")}</Button>
          </div>
        ) : members ? (
          <DataTable cards columns={columns} rows={members} rowKey={(member) => member.id} emptyText={t("brak_osob_na_liscie")} />
        ) : <p className="text-tertiary">{t("loading")}</p>}
      </Card>
      {inviting ? <InviteMember onClose={() => setInviting(false)} onInvited={() => void load()} /> : null}
    </AppShell>
  );
}

function InviteMember({ onClose, onInvited }: { onClose: () => void; onInvited: () => void }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("manager");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [invitation, setInvitation] = useState<{ invite_url: string; sent: boolean } | null>(null);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !email.trim()) {
      setError(t("users_required_fields"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      setInvitation(await api.post("/api/users/team-invite", { name: name.trim(), email: email.trim(), role }));
      onInvited();
    } catch (err) {
      setError(messageOf(err) || t("users_try_again"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal id="invite-modal" open title={t("zapros_do_zespolu")} onClose={onClose}>
      {invitation ? (
        <InvitationResult
          url={invitation.invite_url}
          mailText={invitation.sent ? t("users_invite_sent", { email: email.trim() }) : t("users_smtp_missing")}
          manualText={t("users_copy_manually")}
          onClose={onClose}
        />
      ) : (
        <form className="spaced-form" onSubmit={(event) => void send(event)} noValidate>
          <p className="text-sm text-secondary">{t("osoba_dostanie_link_ktorym_sama_ustawi_sobie_has")}</p>
          <FormField label={t("imie_i_nazwisko_2")} htmlFor="invite-name" required>
            <TextInput id="invite-name" placeholder={t("ph_full_name")} value={name} onChange={(event) => setName(event.target.value)} />
          </FormField>
          <FormField label={t("email_label")} htmlFor="invite-email" required>
            <TextInput id="invite-email" type="email" placeholder={t("jan_firma_pl")} value={email} onChange={(event) => setEmail(event.target.value)} />
          </FormField>
          <FormField label={t("label_role")} htmlFor="invite-role" required hint={t("ani_moderator_ani_obserwator_nie_widzi_dziennika")}>
            <SelectInput id="invite-role" value={role} onChange={(event) => setRole(event.target.value)}>
              <option value="manager">{t("users_invite_role_manager")}</option>
              <option value="observer">{t("users_invite_role_observer")}</option>
            </SelectInput>
          </FormField>
          <ErrorBox>{error}</ErrorBox>
          <Button type="submit" id="invite-submit-btn" disabled={busy}>{t("wyslij_zaproszenie")}</Button>
        </form>
      )}
    </Modal>
  );
}
