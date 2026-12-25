import { useState, type FormEvent } from "react";
import type { KnowledgeDoc } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, FormField, TextareaInput, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { ErrorBox, errorText } from "../admin/settings/shared";

const MAX_TITLE = 200;
/** A large file over a slow line takes a while. */
const UPLOAD_TIMEOUT_MS = 180_000;

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("read"));
    reader.readAsDataURL(file);
  });
}

/** Adds a document, or edits the title and description of the given one. */
export function DocumentForm({
  doc,
  maxBytes,
  onSaved,
  onCancel,
}: {
  doc: KnowledgeDoc | null;
  maxBytes: number;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [title, setTitle] = useState(doc?.title ?? "");
  const [description, setDescription] = useState(doc?.description ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mb = Math.round(maxBytes / (1024 * 1024));

  function choose(chosen: File | null) {
    setFile(chosen);
    if (chosen && !title.trim()) setTitle(chosen.name.replace(/\.[^.]+$/, "").slice(0, MAX_TITLE));
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const text = { title: title.trim(), description: description.trim() };
    if (!text.title) return setError(t("kb_title_required"));
    if (!doc && !file) return setError(t("kb_file_required"));
    if (file && file.size > maxBytes) return setError(t("kb_file_too_large", { mb }));
    setError("");
    setBusy(true);
    try {
      if (doc) await api.patch(`/api/knowledge/${doc.id}`, text);
      else if (file) {
        await api.post(
          "/api/knowledge",
          { ...text, filename: file.name, data: await readFile(file) },
          { timeoutMs: UPLOAD_TIMEOUT_MS },
        );
      }
      showToast("success", t(doc ? "kb_saved" : "kb_uploaded"), "");
      onSaved();
    } catch (err) {
      setError(errorText(err, t("kb_save_failed")));
      setBusy(false);
    }
  }

  return (
    <form noValidate className="kb-form" onSubmit={(e) => void save(e)}>
      <FormField label={t("kb_field_title")} htmlFor="kb-title" required>
        <TextInput id="kb-title" maxLength={MAX_TITLE} value={title} onChange={(e) => setTitle(e.target.value)} />
      </FormField>
      <FormField label={t("kb_field_description")} htmlFor="kb-description">
        <TextareaInput
          id="kb-description"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </FormField>
      {doc ? null : (
        <FormField label={t("kb_field_file")} htmlFor="kb-file" hint={t("kb_file_hint", { mb })} required>
          <TextInput
            id="kb-file"
            type="file"
            accept=".pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg"
            onChange={(e) => choose(e.target.files?.[0] ?? null)}
          />
        </FormField>
      )}
      <ErrorBox>{error}</ErrorBox>
      <div className="action-row">
        <Button id="kb-save-btn" type="submit" disabled={busy}>
          {t(doc ? "kb_save_changes" : busy ? "kb_uploading" : "kb_save")}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onCancel}>
          {t("action_cancel")}
        </Button>
      </div>
    </form>
  );
}
