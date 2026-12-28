import type { ReactNode } from "react";
import { useI18n } from "../i18n";

/** A CSV file. The link names the panel's language, because the browser would send its own. */
export function ExportLink({ of, filters = "", children }: {
  of: "leads" | "commissions";
  filters?: string;
  children: ReactNode;
}) {
  const { lang } = useI18n();
  const query = new URLSearchParams(filters);
  query.set("lang", lang);
  return <a className="btn btn-secondary btn-sm" href={`/api/export/${of}?${query}`} download>{children}</a>;
}
