import { useCallback, useEffect, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { useAuth } from "../../../auth/AuthContext";
import { TextInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";

export const errorText = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

export type StoredSettings = Record<string, string | null | undefined>;

export interface SettingsProps {
  settings: StoredSettings | null;
  onSaved: (next: StoredSettings) => void;
}

/** The answer of one address; null until it arrives and when it is refused. */
export function useAnswer<T>(path: string | null): T | null {
  const { api } = useAuth();
  const [answer, setAnswer] = useState<T | null>(null);
  useEffect(() => {
    if (!path) return;
    let current = true;
    api.get<T>(path).then((data) => current && setAnswer(data), () => undefined);
    return () => {
      current = false;
    };
  }, [api, path]);
  return answer;
}

/** Reads one list and keeps the last good copy when a later read fails. */
export function useList<T>(path: string, key: string) {
  const { api } = useAuth();
  const { t } = useI18n();
  const [items, setItems] = useState<T[]>([]);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      const data = await api.get<Record<string, T[] | undefined>>(path);
      const rows = data[key];
      setItems(Array.isArray(rows) ? rows : []);
      return true;
    } catch (err) {
      setError(errorText(err, t("st_fields_load_failed")));
      return false;
    }
  }, [api, path, key, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Runs a write, then re-reads the list so the screen shows what the server kept. */
  const change = useCallback(
    async (write: () => Promise<unknown>) => {
      let refusal = "";
      try {
        await write();
      } catch (err) {
        refusal = errorText(err, t("st_save_failed"));
      }
      const fresh = await reload();
      if (refusal) setError(refusal);
      else if (fresh) setError("");
      return !refusal;
    },
    [reload, t],
  );

  return { items, error, reload, change };
}

/** Saves when the field is left. A refused value gives way to the stored one. */
export function AutosaveInput({
  value,
  onSave,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur"> & {
  value: string;
  onSave: (next: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <TextInput
      {...props}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={async () => {
        const next = draft.trim();
        if (next === value) {
          setDraft(value);
          return;
        }
        if (!(await onSave(next))) setDraft(value);
      }}
    />
  );
}

export function Check({
  id,
  label,
  checked,
  onChange,
  disabled,
}: {
  id?: string;
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="checkbox-inline text-sm">
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export interface EnglishNames {
  shown: boolean;
  setShown: (next: boolean) => void;
}

export function EnglishToggle({ english }: { english: EnglishNames }) {
  const { t } = useI18n();
  return <Check label={t("st_show_english_names")} checked={english.shown} onChange={english.setShown} />;
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return children ? (
    <div className="error-box" role="alert">
      {children}
    </div>
  ) : null;
}
