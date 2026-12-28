import { useState } from "react";
import { useAuth } from "../../../auth/AuthContext";
import { useAsk } from "../../../components/Ask";
import { Button, Card, FormField, TextInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { ErrorBox, errorText } from "../settings/shared";
import { ROLE_LABELS } from "./roles";

interface ErasurePreview {
  subject: string;
  account_found: boolean;
  account_role: string | null;
  leads_to_delete: string[];
  leads_to_anonymise: string[];
  drafts_to_delete: number;
  keeps: string;
}

function saveFile(name: string, content: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** Answers a person who asks what is held about them, or asks to be forgotten. */
export function DataRequests({ onDone }: { onDone: () => void }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const ask = useAsk();
  const [email, setEmail] = useState("");
  const [preview, setPreview] = useState<ErasurePreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(errorText(err, t("err_generic_title")));
    } finally {
      setBusy(false);
    }
  }

  const download = () =>
    run(async () => {
      const file = await api.post<unknown>("/api/data-requests/export", { email: email.trim() });
      saveFile("personal-data.json", file);
      showToast("success", t("data_requests_exported"), "");
      onDone();
    });

  const check = () =>
    run(async () => {
      setPreview(null);
      setPreview(await api.post<ErasurePreview>("/api/data-requests/erasure-preview", { email: email.trim() }));
    });

  const erase = async (subject: string) => {
    if (!(await ask({ text: t("data_requests_erase_q", { email: subject }), action: t("data_requests_erase"), danger: true }))) return;
    void run(async () => {
      await api.post("/api/data-requests/erase", { email: subject, confirm: true });
      setPreview(null);
      setEmail("");
      showToast("success", t("data_requests_erased"), "");
      onDone();
    });
  };

  const found =
    preview &&
    (preview.account_found ||
      preview.leads_to_delete.length > 0 ||
      preview.leads_to_anonymise.length > 0 ||
      preview.drafts_to_delete > 0);

  return (
    <Card title={t("data_requests_title")} id="data-requests">
      <p className="text-sm text-secondary">{t("data_requests_intro")}</p>
      <div className="inline-form">
        <FormField label={t("data_requests_email")} htmlFor="data-request-email">
          <TextInput
            id="data-request-email"
            type="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              // What was shown belonged to the previous address.
              setPreview(null);
            }}
          />
        </FormField>
        <Button variant="secondary" disabled={busy || !email.trim()} onClick={() => void download()}>
          {t("data_requests_export")}
        </Button>
        <Button variant="secondary" disabled={busy || !email.trim()} onClick={() => void check()}>
          {t("data_requests_preview")}
        </Button>
      </div>
      <ErrorBox>{error}</ErrorBox>
      {preview ? (
        <div id="data-request-preview" className="notice-box text-sm">
          {found ? (
            <>
              {preview.account_found ? (
                <p>{t("data_requests_account", { role: t(ROLE_LABELS[preview.account_role ?? ""] ?? "role_partner") })}</p>
              ) : null}
              <p>{t("data_requests_to_delete", { count: preview.leads_to_delete.length })}</p>
              <p>{t("data_requests_to_anonymise", { count: preview.leads_to_anonymise.length })}</p>
              {preview.drafts_to_delete > 0 ? (
                <p>{t("data_requests_drafts", { count: preview.drafts_to_delete })}</p>
              ) : null}
              <p className="text-secondary">{preview.keeps}</p>
              <Button variant="danger" size="sm" disabled={busy} onClick={() => void erase(preview.subject)}>
                {t("data_requests_erase")}
              </Button>
            </>
          ) : (
            <p>{t("data_requests_none")}</p>
          )}
        </div>
      ) : null}
    </Card>
  );
}
