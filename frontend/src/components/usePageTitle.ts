import { useEffect } from "react";

/** The browser's tab says which page is open and whose programme it is. */
export function usePageTitle(page: string, brand?: string | null) {
  useEffect(() => {
    document.title = [page, brand || "PartnerType"].filter(Boolean).join(" · ");
    return () => {
      document.title = "PartnerType";
    };
  }, [page, brand]);
}
