import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { serverDate } from "./serverDate";

export interface LocaleMeta {
  name: string;
  english_name?: string;
  locale: string;
}

export type MessageValue = string | Record<string, string>;

export interface LocaleFile {
  meta: LocaleMeta;
  messages: Record<string, MessageValue>;
}

const localeModules = import.meta.glob<LocaleFile>("../../../locales/*.json", {
  eager: true,
  import: "default",
});

const CATALOGS: Record<string, Record<string, MessageValue>> = {};
const META: Record<string, LocaleMeta> = {};

for (const [modulePath, content] of Object.entries(localeModules)) {
  const match = modulePath.match(/\/([a-z]{2,3})\.json$/i);
  if (!match?.[1] || !content || typeof content.messages !== "object") continue;
  const code = match[1].toLowerCase();
  CATALOGS[code] = content.messages;
  META[code] = content.meta ?? { name: code.toUpperCase(), locale: code };
}

if (!CATALOGS.en) {
  CATALOGS.en = {};
  META.en = { name: "English", english_name: "English", locale: "en-US" };
}

export function readStoredPreference(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

export function writeStoredPreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private browsing or blocked storage keeps the in-memory preference only.
  }
}

/** Codes of every shipped locale, English first and remaining locales sorted by code. */
export function availableLanguages(): string[] {
  return Object.keys(CATALOGS).sort((a, b) => (a === "en" ? -1 : b === "en" ? 1 : a.localeCompare(b)));
}

/** First preferred browser language available in locales/, falling back to English. */
export function detectLanguage(preferred: readonly string[] | undefined): string {
  for (const tag of preferred ?? []) {
    const code = String(tag || "").toLowerCase().split("-")[0] ?? "";
    if (code && CATALOGS[code]) return code;
  }
  return "en";
}

/** Initial language: persisted choice if still offered, otherwise browser preference. */
export function initialLanguage(): string {
  const stored = readStoredPreference("ph_lang", "");
  if (stored && CATALOGS[stored]) return stored;
  if (typeof navigator !== "undefined") {
    const preferred =
      navigator.languages && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : [];
    return detectLanguage(preferred);
  }
  return "en";
}

export function languageName(code: string): string {
  return META[code]?.name || code.toUpperCase();
}

export function localeTag(code: string): string {
  return META[code]?.locale || code || "en-US";
}

export type TranslationParams = Record<string, string | number | undefined>;

export function translate(lang: string, key: string, params?: TranslationParams): string {
  const own = CATALOGS[lang]?.[key];
  const fallback = CATALOGS.en?.[key];
  const value = own !== undefined ? own : fallback;
  if (typeof value !== "string") return key;
  if (!params) return value;
  return value.replace(/\{(\w+)\}/g, (whole, name: string) =>
    params[name] === undefined ? whole : String(params[name]),
  );
}

export function pluralForm(lang: string, count: number, key: string): string {
  const own = CATALOGS[lang]?.[key];
  const useOwn = own !== undefined && typeof own === "object";
  const forms = useOwn ? own : CATALOGS.en?.[key];
  if (!forms || typeof forms !== "object") return key;
  const n = Math.abs(Number(count));
  let category = "other";
  try {
    category = new Intl.PluralRules(useOwn ? localeTag(lang) : "en").select(Number.isFinite(n) ? n : 0);
  } catch {
    category = n === 1 ? "one" : "other";
  }
  return forms[category] ?? forms.other ?? forms.many ?? Object.values(forms).at(-1) ?? key;
}

export function pluralize(lang: string, count: number, key: string): string {
  return `${count} ${pluralForm(lang, count, key)}`;
}

export interface I18nContextValue {
  lang: string;
  locale: string;
  languages: string[];
  setLang: (code: string) => void;
  t: (key: string, params?: TranslationParams) => string;
  plural: (count: number, key: string) => string;
  pluralize: (count: number, key: string) => string;
  languageName: (code: string) => string;
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
  /** The currency of the instance, chosen in the settings; `{currency}` in a text stands for it. */
  currency: string;
  setCurrency: (code: string) => void;
  formatCurrency: (value: number, currency?: string) => string;
  formatDate: (value: string | Date | null | undefined, options?: Intl.DateTimeFormatOptions) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  children,
  initialLang,
}: {
  children: ReactNode;
  initialLang?: string;
}) {
  const [lang, setLangState] = useState<string>(() => {
    if (initialLang && CATALOGS[initialLang]) return initialLang;
    return initialLanguage();
  });

  // Remembered, so the first paint of the next page already has the right one.
  const [currency, setCurrencyState] = useState(() => readStoredPreference("ph_currency", "PLN"));

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setCurrency = useCallback((code: string) => {
    setCurrencyState(code);
    writeStoredPreference("ph_currency", code);
  }, []);

  const setLang = useCallback((next: string) => {
    const resolved = CATALOGS[next] ? next : "en";
    setLangState(resolved);
    writeStoredPreference("ph_lang", resolved);
    document.documentElement.lang = resolved;
  }, []);

  const value = useMemo<I18nContextValue>(() => {
    const locale = localeTag(lang);
    const languages = availableLanguages();
    return {
      lang,
      locale,
      languages,
      setLang,
      t: (key, params) => translate(lang, key, { currency, ...params }),
      plural: (count, key) => pluralForm(lang, count, key),
      pluralize: (count, key) => pluralize(lang, count, key),
      languageName,
      formatNumber: (n, options) => new Intl.NumberFormat(locale, options).format(Number(n) || 0),
      currency,
      setCurrency,
      formatCurrency: (n, code = currency) => {
        try {
          return new Intl.NumberFormat(locale, {
            style: "currency",
            currency: code,
            maximumFractionDigits: 2,
          }).format(Number(n) || 0);
        } catch {
          return `${new Intl.NumberFormat(locale).format(Number(n) || 0)} ${code}`;
        }
      },
      formatDate: (input, options) => {
        if (!input) return "—";
        const date = input instanceof Date ? input : serverDate(input);
        if (!date || Number.isNaN(date.getTime())) return String(input);
        return new Intl.DateTimeFormat(locale, options ?? { dateStyle: "medium" }).format(date);
      },
    };
  }, [lang, setLang, currency, setCurrency]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
