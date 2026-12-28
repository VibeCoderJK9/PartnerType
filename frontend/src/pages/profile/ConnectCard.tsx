import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { ApiKeyInfo, OAuthConnectionInfo } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Card } from "../../components/FormControls";
import { useI18n } from "../../i18n";
import { ConnectionTable, KeyForm, KeyTable, live } from "../integrations/access";
import { ConnectHelp } from "../integrations/ConnectHelp";

interface MyAccess {
  can_connect: boolean;
  refusal_code: string | null;
  mcp_url: string;
  keys: ApiKeyInfo[];
  connections: OAuthConnectionInfo[];
}

const REFUSALS: Record<string, string> = {
  integrations_disabled: "connect_off_admin",
  partners_disabled: "connect_partner_off",
  mfa_setup_required: "connect_mfa_required",
  role_not_allowed: "connect_role_off",
};

/** The person's own way in for Claude: the address, their keys and their applications. */
export function ConnectCard() {
  const { api, user } = useAuth();
  const { t } = useI18n();
  const [access, setAccess] = useState<MyAccess | null>(null);
  const [stale, setStale] = useState(false);

  const load = useCallback(async () => {
    try {
      setAccess(await api.get<MyAccess>("/api/integrations/me"));
      setStale(false);
    } catch {
      setStale(true);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  // Without an address there is nothing to connect to.
  if (!access?.mcp_url) return null;
  const keys = live(access.keys);
  const connections = live(access.connections);
  const refusal = access.can_connect ? null : (REFUSALS[access.refusal_code ?? ""] ?? "connect_role_off");
  // The person who can turn it on is shown where.
  const switchHere = refusal === "connect_off_admin" && user?.role === "admin";
  // A partner who can neither connect nor revoke anything has no use for this card.
  if (refusal && user?.role === "partner" && keys.length === 0 && connections.length === 0) return null;

  return (
    <Card id="connect-card" title={t("connect_title")}>
      <p className="text-sm text-secondary">{t(switchHere ? "connect_off_here" : refusal ?? "connect_intro")}</p>
      {switchHere ? <Link className="btn btn-secondary btn-sm" to="/admin/settings#integrations">{t("connect_open_settings")}</Link> : null}
      {stale ? (
        <p className="notice-box is-warning text-sm" role="alert">
          {t("connect_list_stale")}
        </p>
      ) : null}
      {refusal ? null : (
        <>
          <p className="notice-box is-warning text-sm">{t("int_eu_warning")}</p>
          <ConnectHelp prefix="connect" url={access.mcp_url} />
        </>
      )}
      {connections.length > 0 ? (
        <div id="connect-connections">
          <h4 className="section-title">{t("connect_connections_title")}</h4>
          <ConnectionTable items={connections} onChange={load} />
        </div>
      ) : null}
      {!refusal || keys.length > 0 ? <h4 className="section-title">{t("connect_keys_title")}</h4> : null}
      {keys.length > 0 ? (
        <div id="connect-keys">
          <KeyTable items={keys} onChange={load} />
        </div>
      ) : refusal ? null : (
        <p className="form-hint">{t("int_keys_empty")}</p>
      )}
      {refusal ? null : <KeyForm prefix="connect" onChange={load} />}
    </Card>
  );
}
