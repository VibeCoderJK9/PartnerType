import { useState } from "react";
import { AppShell } from "../../components/AppShell";
import { useI18n } from "../../i18n";
import { DocumentList, KnowledgeSearch, useKnowledge } from "../knowledge/DocumentList";

export function PartnerKnowledgePage() {
  const { t } = useI18n();
  const { data, failed, load } = useKnowledge();
  const [query, setQuery] = useState("");
  return (
    <AppShell area="partner" heading={t("kb_title")}>
      <p className="page-subheading">{t("kb_subtitle_partner")}</p>
      <div className="kb-toolbar">
        <KnowledgeSearch value={query} onChange={setQuery} />
      </div>
      <DocumentList data={data} failed={failed} query={query} emptyKey="kb_empty_partner" onRetry={() => void load()} />
    </AppShell>
  );
}
