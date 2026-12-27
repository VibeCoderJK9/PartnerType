import { useState, type FormEvent, type ReactNode } from "react";
import type { ApiKeyInfo, OAuthConnectionInfo } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, FormField, SelectInput, TextInput } from "../../components/FormControls";
import { OneTimeSecret } from "../../components/OneTimeSecret";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { DATE_TIME } from "../../i18n/dateTime";
import { errorText } from "../admin/settings/shared";

export const live = <T extends { revoked_at: string | null }>(items: T[]) => items.filter((item) => !item.revoked_at);

/** A moment, or "never". */
export function When({ at }: { at: string | null }) {
  const { t, formatDate } = useI18n();
  return <span className="nowrap">{at ? formatDate(at, DATE_TIME) : t("int_never")}</span>;
}

export function PlainTable({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="table-scroll table-cards">
      <table className="data-table card-table">
        <thead>
          <tr>
            {head.map((label, index) => (
              <th key={index} className={index === 0 ? "cell-client" : label ? undefined : "cell-actions"}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** The first press asks, the second one revokes. */
function RevokeButton({ path, onChange }: { path: string; onChange: () => Promise<void> }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  async function revoke() {
    if (!asking) {
      setAsking(true);
      return;
    }
    setAsking(false);
    setBusy(true);
    try {
      await api.delete(`/api/integrations/${path}`);
      showToast("success", t("int_revoked"), "");
    } catch (err) {
      showToast("error", t("int_save_failed"), errorText(err, ""));
    }
    await onChange();
    setBusy(false);
  }

  return (
    <Button variant={asking ? "danger" : "secondary"} size="sm" disabled={busy} onClick={() => void revoke()}>
      {t(asking ? "int_revoke_confirm" : "int_revoke")}
    </Button>
  );
}

export function ConnectionTable({
  items,
  withPerson = false,
  onChange,
}: {
  items: OAuthConnectionInfo[];
  withPerson?: boolean;
  onChange: () => Promise<void>;
}) {
  const { t } = useI18n();
  return (
    <PlainTable
      head={[
        t("int_col_client"),
        ...(withPerson ? [t("int_col_person")] : []),
        t("int_col_created"),
        t("int_col_last_used"),
        "",
      ]}
    >
      {items.map((item) => (
        <tr key={item.id}>
          <td className="cell-client">
            <div className="font-medium text-primary">{item.client_name}</div>
            <div className="text-xs text-tertiary">{item.redirect_hosts?.join(", ") ?? item.redirect_host}</div>
          </td>
          {withPerson ? <td data-label={t("int_col_person")}>{item.user_name}</td> : null}
          <td data-label={t("int_col_created")}>
            <When at={item.created_at} />
          </td>
          <td data-label={t("int_col_last_used")}>
            <When at={item.last_used_at} />
          </td>
          <td className="cell-actions">
            <RevokeButton path={`connections/${item.id}`} onChange={onChange} />
          </td>
        </tr>
      ))}
    </PlainTable>
  );
}

export function KeyTable({
  items,
  withPerson = false,
  onChange,
}: {
  items: ApiKeyInfo[];
  withPerson?: boolean;
  onChange: () => Promise<void>;
}) {
  const { t } = useI18n();
  return (
    <PlainTable
      head={[
        t("int_col_key"),
        ...(withPerson ? [t("int_col_person")] : []),
        t("int_col_created"),
        t("int_col_last_used"),
        t("int_col_expires"),
        "",
      ]}
    >
      {items.map((item) => (
        <tr key={item.id}>
          <td className="cell-client">
            <div className="font-medium text-primary">{item.name}</div>
            <code className="text-xs text-tertiary">{item.display_prefix}…</code>
          </td>
          {withPerson ? <td data-label={t("int_col_person")}>{item.user_name}</td> : null}
          <td data-label={t("int_col_created")}>
            <When at={item.created_at} />
          </td>
          <td data-label={t("int_col_last_used")}>
            <When at={item.last_used_at} />
          </td>
          <td data-label={t("int_col_expires")}>{item.expires_at ? <When at={item.expires_at} /> : "—"}</td>
          <td className="cell-actions">
            <RevokeButton path={`keys/${item.id}`} onChange={onChange} />
          </td>
        </tr>
      ))}
    </PlainTable>
  );
}

/** Creates an API key and shows it this once. */
export function KeyForm({ prefix, onChange }: { prefix: string; onChange: () => Promise<void> }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [name, setName] = useState("");
  const [days, setDays] = useState("90");
  const [fresh, setFresh] = useState("");
  const [busy, setBusy] = useState(false);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      showToast("error", t("int_key_name_required"), "");
      document.getElementById(`${prefix}-key-name`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const answer = await api.post<{ key: string }>("/api/integrations/keys", {
        name: name.trim(),
        expires_in_days: Number(days),
      });
      setFresh(answer.key);
      setName("");
      showToast("success", t("int_key_created"), name.trim());
      await onChange();
    } catch (err) {
      showToast("error", t("int_save_failed"), errorText(err, ""));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {fresh ? (
        <OneTimeSecret
          id={`${prefix}-key-once`}
          ids={{ copy: `${prefix}-key-copy`, close: `${prefix}-key-close` }}
          note={t("int_key_once")}
          value={fresh}
          closeLabel={t("int_key_close")}
          onClose={() => setFresh("")}
        />
      ) : null}
      <form className="inline-form" onSubmit={(e) => void create(e)}>
        <FormField label={t("int_key_name")} htmlFor={`${prefix}-key-name`}>
          <TextInput id={`${prefix}-key-name`} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </FormField>
        <FormField label={t("int_key_expiry")} htmlFor={`${prefix}-key-expiry`}>
          <SelectInput id={`${prefix}-key-expiry`} value={days} onChange={(e) => setDays(e.target.value)}>
            {[30, 90, 365].map((option) => (
              <option key={option} value={option}>
                {t("int_key_days", { days: option })}
              </option>
            ))}
          </SelectInput>
        </FormField>
        <Button id={`${prefix}-key-create`} type="submit" disabled={busy}>
          {t("int_key_create")}
        </Button>
      </form>
    </>
  );
}
