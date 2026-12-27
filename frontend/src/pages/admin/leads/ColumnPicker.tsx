import { PopMenu } from "../../../components/PopMenu";
import { useI18n } from "../../../i18n";
import { LEAD_COLUMNS, type useLeadColumns } from "./columns";

/** Chooses what the table of leads shows. A change shows at once. */
export function ColumnPicker({ chosen, toggle, restore }: ReturnType<typeof useLeadColumns>) {
  const { t } = useI18n();
  return (
    <PopMenu id="leads-columns" label={t("leads_columns")}>
      {() => (
        <>
          {LEAD_COLUMNS.map((column) => (
            <label key={column.id} className="pop-item">
              <input type="checkbox" checked={chosen.includes(column.id)} onChange={() => toggle(column.id)} />
              {t(column.label)}
            </label>
          ))}
          <button type="button" className="pop-item pop-item-last" onClick={restore}>
            {t("leads_columns_restore")}
          </button>
        </>
      )}
    </PopMenu>
  );
}
