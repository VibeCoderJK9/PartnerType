import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useAuth } from "../../../auth/AuthContext";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";

export const errorText = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

export type StoredSettings = Record<string, string | null | undefined>;

export interface SettingsProps {
  settings: StoredSettings | null;
  onSaved: (next: StoredSettings) => void;
}

/** Sends a few settings and hands over everything the server keeps; a refusal is thrown. */
export function useSettingsWriter(onSaved: SettingsProps["onSaved"]) {
  const { api } = useAuth();
  return useCallback(
    async (body: StoredSettings) => onSaved((await api.patch<{ settings: StoredSettings }>("/api/settings", body)).settings),
    [api, onSaved],
  );
}

/** For a switch or a choice in a row: runs the write at once and names the outcome. */
export function useAtOnce() {
  const { t } = useI18n();
  const { showToast } = useToast();
  return useCallback(
    async (name: string, write: () => Promise<unknown>) => {
      try {
        await write();
        showToast("success", t("st_saved"), name);
      } catch (err) {
        showToast("error", name, errorText(err, t("st_save_failed")));
      }
    },
    [showToast, t],
  );
}

/** Reads one list and keeps the last good copy when a later read fails. */
export function useList<T>(path: string, key: string) {
  const { api } = useAuth();
  const { t } = useI18n();
  const [items, setItems] = useState<T[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      const data = await api.get<Record<string, T[] | undefined>>(path);
      const rows = data[key];
      setItems(Array.isArray(rows) ? rows : []);
      setLoaded(true);
      setError("");
    } catch (err) {
      setError(errorText(err, t("st_load_failed")));
    }
  }, [api, path, key, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Runs a write, then re-reads the list so the screen shows what the server kept. A refusal is thrown. */
  const change = useCallback(
    async (write: () => Promise<unknown>) => {
      try {
        await write();
      } finally {
        await reload();
      }
    },
    [reload],
  );

  return { items, loaded, error, reload, change };
}

/** The name in the language of the panel, or the one that exists. */
export function useOwnName() {
  const { own } = useLeadLabels();
  return ({ name, name_en }: { name: string; name_en?: string | null }) => own(name, name_en ?? undefined);
}

/** Empty for a number within the limits; otherwise says what is expected. */
export function useNumberCheck() {
  const { t } = useI18n();
  return (value: string, min: number, max?: number) => {
    const number = Number(value);
    if (value.trim() && Number.isFinite(number) && number >= min && (max === undefined || number <= max)) return "";
    return max === undefined ? t("st_number_from", { min }) : t("st_number_range", { min, max });
  };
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

export function ErrorBox({ children }: { children: ReactNode }) {
  return children ? (
    <div className="error-box" role="alert">
      {children}
    </div>
  ) : null;
}
