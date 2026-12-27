import type { ApiKeyInfo, OAuthConnectionInfo } from "../../../api/types";
import { useI18n } from "../../../i18n";
import { DAY } from "../../../i18n/dateTime";
import { PlainTable, When } from "../../integrations/access";

export interface Overview {
  keys: ApiKeyInfo[];
  connections: OAuthConnectionInfo[];
}
export interface Call {
  id: number;
  created_at: string;
  connection_kind: string;
  connection_id: number;
  user_name: string | null;
  operation: string;
  outcome: string;
  records: number;
}
export interface UsageRow {
  day: string;
  connection_kind: string;
  connection_id: number;
  label: string | null;
  calls: number;
  denied: number;
  records: number;
}

const OUTCOMES = ["ok", "error", "denied", "rate_limited"];

/** The last calls and a month of usage. A list that could not be read says so on its own. */
export function CallLog({
  overview,
  calls,
  usage,
}: {
  overview: Overview | null;
  calls: Call[] | null;
  usage: UsageRow[] | null;
}) {
  const { t, formatDate } = useI18n();

  function nameOf({ connection_kind: kind, connection_id: id }: { connection_kind: string; connection_id: number }) {
    const known =
      kind === "key"
        ? overview?.keys.find((one) => one.id === id)?.name
        : overview?.connections.find((one) => one.id === id)?.client_name;
    return known || t(kind === "key" ? "int_kind_key" : "int_kind_oauth", { id });
  }

  return (
    <>
      <div id="int-log">
        {!calls || calls.length === 0 ? (
          <p className="form-hint">{t(calls ? "int_log_empty" : "int_load_failed")}</p>
        ) : (
          <PlainTable
            head={[
              t("int_col_time"),
              t("int_col_person"),
              t("int_col_connection"),
              t("int_col_operation"),
              t("int_col_result"),
              t("int_col_records"),
            ]}
          >
            {calls.map((call) => (
              <tr key={call.id}>
                <td className="cell-client">
                  <When at={call.created_at} />
                </td>
                <td data-label={t("int_col_person")}>{call.user_name}</td>
                <td data-label={t("int_col_connection")}>{nameOf(call)}</td>
                <td data-label={t("int_col_operation")}>{call.operation}</td>
                <td data-label={t("int_col_result")}>{OUTCOMES.includes(call.outcome) ? t(`int_outcome_${call.outcome}`) : call.outcome}</td>
                <td data-label={t("int_col_records")}>{call.records}</td>
              </tr>
            ))}
          </PlainTable>
        )}
      </div>
      <h4 className="section-title">{t("int_usage_title")}</h4>
      <div id="int-usage">
        {!usage || usage.length === 0 ? (
          <p className="form-hint">{t(usage ? "int_usage_empty" : "int_load_failed")}</p>
        ) : (
          <PlainTable
            head={[
              t("int_col_day"),
              t("int_col_connection"),
              t("int_col_calls"),
              t("int_col_denied"),
              t("int_col_records"),
            ]}
          >
            {usage.map((row) => (
              <tr key={`${row.day}-${row.connection_kind}-${row.connection_id}`}>
                <td className="cell-client nowrap">{formatDate(`${row.day}T00:00:00Z`, { ...DAY, timeZone: "UTC" })}</td>
                <td data-label={t("int_col_connection")}>{row.label || nameOf(row)}</td>
                <td data-label={t("int_col_calls")}>{row.calls}</td>
                <td data-label={t("int_col_denied")}>{row.denied}</td>
                <td data-label={t("int_col_records")}>{row.records}</td>
              </tr>
            ))}
          </PlainTable>
        )}
      </div>
    </>
  );
}
