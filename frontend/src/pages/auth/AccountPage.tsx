import type { ReactNode } from "react";
import { usePageTitle } from "../../components/usePageTitle";
import type { BrandingInfo } from "../../api/types";
import { LanguageSwitch } from "../../components/LanguageSwitch";
import { useI18n } from "../../i18n";

/** An address the vendor typed, when it is one a browser may safely open. */
export function safeAddress(value: string | null | undefined): string | undefined {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Frame of the pages somebody opens before having an account. */
export function AccountPage({ title, branding, pitch, children }: {
  title: string;
  branding: BrandingInfo | null;
  /** What the programme offers, beside the form on a wide screen. */
  pitch?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const name = branding?.company_name || t("partner_center");
  usePageTitle(title, branding?.company_name);
  const website = safeAddress(branding?.company_url);
  const brand = (
    <div className="account-brand">
      {branding?.logo_version ? (
        <img src={`/api/branding/logo?v=${encodeURIComponent(branding.logo_version)}`} alt="" width={36} height={36} />
      ) : (
        <>
          <img className="brand-logo brand-logo-light" src="/img/logo-light-128.png" alt="" width={36} height={36} />
          <img className="brand-logo brand-logo-dark" src="/img/logo-dark-128.png" alt="" width={36} height={36} />
        </>
      )}
      {website ? <a href={website} target="_blank" rel="noopener noreferrer">{name}</a> : <span>{name}</span>}
    </div>
  );
  return (
    <div className="register-page">
      {pitch ? <div className="register-brand"><div>{brand}{pitch}</div></div> : null}
      <main className="register-form-area">
        <div className={`register-form-wrap${pitch ? "" : " account-narrow"}`}>
          <div className="account-top">
            <div className={pitch ? "account-brand-small" : undefined}>{brand}</div>
            <LanguageSwitch />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
