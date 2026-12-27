import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { ErrorBox, errorText } from "./shared";

export interface Removal {
  /** The word on the button. */
  label: string;
  question: string;
  done: string;
  run: () => Promise<unknown>;
}

/**
 * The one place where a setting is changed. It works on a copy: nothing is
 * sent before Save, a refusal stays inside with everything that was typed,
 * and leaving with changes asks first.
 */
export function EditPanel<T extends object>({ title, name, start, problem, onSave, onClose, remove, children }: {
  title: string;
  /** What the notice after saving names; the title when left out. */
  name?: (draft: T) => string;
  start: T;
  /** Says what is wrong with the draft, or nothing. */
  problem?: (draft: T) => string | undefined;
  onSave: (draft: T) => Promise<unknown>;
  onClose: () => void;
  remove?: Removal;
  children: (draft: T, set: (part: Partial<T>) => void) => ReactNode;
}) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [first] = useState(start);
  const [draft, setDraft] = useState(start);
  const [asking, setAsking] = useState<"remove" | "leave" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed = JSON.stringify(draft) !== JSON.stringify(first);

  function set(part: Partial<T>) {
    setDraft((now) => ({ ...now, ...part }));
    setAsking(null);
    setError("");
  }

  async function run(write: () => Promise<unknown>, done: string, about: string) {
    setBusy(true);
    setError("");
    try {
      await write();
      showToast("success", done, about);
      onClose();
    } catch (err) {
      setError(errorText(err, t("st_save_failed")));
      setAsking(null);
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const mistake = problem?.(draft) ?? "";
    setError(mistake);
    if (!mistake) void run(() => onSave(draft), t("st_saved"), name?.(draft) ?? title);
  }

  const saveButton = (
    <Button type="submit" form="edit-panel-form" id="panel-save" disabled={busy}>
      {t("st_save")}
    </Button>
  );
  return (
    <Modal
      open
      id="edit-panel"
      size="side"
      title={title}
      onClose={() => (busy ? undefined : changed && asking !== "leave" ? setAsking("leave") : asking === "leave" ? undefined : onClose())}
      footer={
        asking === "remove" && remove ? (
          <>
            <p className="panel-question">{remove.question}</p>
            <Button variant="danger" disabled={busy} onClick={() => void run(remove.run, remove.done, name?.(first) ?? title)}>
              {remove.label}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setAsking(null)}>
              {t("st_keep")}
            </Button>
          </>
        ) : asking === "leave" ? (
          <>
            <p className="panel-question">{t("st_unsaved")}</p>
            {saveButton}
            <Button variant="secondary" onClick={onClose}>
              {t("st_discard")}
            </Button>
          </>
        ) : (
          <>
            {saveButton}
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              {t("action_cancel")}
            </Button>
            {remove ? (
              <button type="button" className="panel-remove" disabled={busy} onClick={() => setAsking("remove")}>
                {remove.label}
              </button>
            ) : null}
          </>
        )
      }
    >
      <form id="edit-panel-form" className="edit-form" onSubmit={save} noValidate>
        {children(draft, set)}
        <ErrorBox>{error}</ErrorBox>
      </form>
    </Modal>
  );
}
