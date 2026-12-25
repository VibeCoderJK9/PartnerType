import { CopyField, useCopy } from "../../components/CopyField";
import { Button, FormField } from "../../components/FormControls";
import { useI18n } from "../../i18n";

/** The server's address for Claude, and the same as a terminal command. */
export function ConnectHelp({ prefix, url }: { prefix: string; url: string }) {
  const { t } = useI18n();
  const copy = useCopy();
  const command = `claude mcp add --transport http partnertype ${url}`;
  return (
    <>
      <FormField label={t("int_connect_url_label")} htmlFor={`${prefix}-mcp-url`}>
        <CopyField id={`${prefix}-mcp-url`} copyId={`${prefix}-copy-mcp`} value={url} />
      </FormField>
      <p className="text-sm text-secondary">{t("int_connect_claude_ai")}</p>
      <p className="text-sm text-secondary">{t("int_connect_claude_code")}</p>
      <div className="copy-row">
        <code className="secret-value">{command}</code>
        <Button id={`${prefix}-copy-cli`} variant="secondary" size="sm" onClick={() => void copy(command)}>
          {t("int_copy")}
        </Button>
      </div>
      <p className="form-hint">{t("int_connect_public_https")}</p>
    </>
  );
}
