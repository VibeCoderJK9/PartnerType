import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  I18nProvider,
  availableLanguages,
  detectLanguage,
  initialLanguage,
  languageName,
  pluralize,
  translate,
  useI18n,
} from "./index";

function Probe() {
  const { lang, languages, setLang, t, pluralize: fmtPlural } = useI18n();
  return (
    <div>
      <span data-testid="lang">{lang}</span>
      <span data-testid="langs">{languages.join(",")}</span>
      <span data-testid="title">{t("login_title")}</span>
      <span data-testid="interp">{t("mfa_on", { n: 6 })}</span>
      <span data-testid="plural">{fmtPlural(3, "unit_partner")}</span>
      <button onClick={() => setLang("pl")}>PL</button>
      <button onClick={() => setLang("en")}>EN</button>
    </div>
  );
}

describe("React i18n (locales/*.json)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.lang = "en";
  });

  it("discovers every shipped locale with English first and exposes native names", () => {
    const langs = availableLanguages();
    expect(langs[0]).toBe("en");
    expect(langs).toContain("pl");
    expect(languageName("pl")).toBe("Polski");
    expect(languageName("en")).toBe("English");
  });

  it("detects preferred browser language and falls back to English", () => {
    expect(detectLanguage(["pl-PL", "en-US"])).toBe("pl");
    expect(detectLanguage(["de-DE", "fr-FR"])).toBe("en");
    expect(detectLanguage([])).toBe("en");
  });

  it("handles blocked localStorage gracefully during initial detection", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("SecurityError");
    });
    try {
      expect(["en", "pl"]).toContain(initialLanguage());
    } finally {
      spy.mockRestore();
    }
  });

  it("interpolates placeholders and pluralizes Polish 3-form and English 2-form rules", () => {
    expect(translate("pl", "mfa_on", { n: 5 })).toContain("5");
    expect(translate("en", "mfa_on", { n: 5 })).toContain("5");
    expect(pluralize("pl", 1, "unit_partner")).toBe("1 partner");
    expect(pluralize("pl", 3, "unit_partner")).toBe("3 partnerzy");
    expect(pluralize("pl", 5, "unit_partner")).toBe("5 partnerów");
    expect(pluralize("en", 1, "unit_partner")).toBe("1 partner");
    expect(pluralize("en", 3, "unit_partner")).toBe("3 partners");
  });

  it("switches language, persists ph_lang, and updates <html lang>", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLang="en">
        <Probe />
      </I18nProvider>,
    );

    expect(screen.getByTestId("lang")).toHaveTextContent("en");
    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByTestId("plural")).toHaveTextContent("3 partners");

    await user.click(screen.getByRole("button", { name: "PL" }));
    expect(screen.getByTestId("lang")).toHaveTextContent("pl");
    expect(document.documentElement.lang).toBe("pl");
    expect(window.localStorage.getItem("ph_lang")).toBe("pl");
    expect(screen.getByTestId("plural")).toHaveTextContent("3 partnerzy");
  });
});
