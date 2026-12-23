import { Button } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";

export function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  const { t } = useI18n();
  if (pages <= 1) return null;
  return (
    <div className="action-row pager">
      <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        {t("aff_prev")}
      </Button>
      <span className="text-sm text-secondary">{t("aff_page", { page, pages })}</span>
      <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        {t("aff_next")}
      </Button>
    </div>
  );
}
