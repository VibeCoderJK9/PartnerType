import { useI18n } from "../i18n";

export function LanguageSwitch() {
  const { lang, languages, setLang, languageName } = useI18n();
  return (
    <div className="header-lang">
      {languages.map((code) => (
        <button
          key={code}
          type="button"
          className={`header-lang-btn${lang === code ? " active" : ""}`}
          data-lang={code}
          title={languageName(code)}
          aria-pressed={lang === code}
          onClick={() => setLang(code)}
        >
          {code.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
