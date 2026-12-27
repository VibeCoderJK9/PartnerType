import { useMemo, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  sortValue?: (row: T) => string | number;
  align?: "left" | "right" | "center";
  className?: string;
}

export interface DataTableProps<T> {
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T) => string | number;
  tbodyId?: string;
  tableId?: string;
  loading?: boolean;
  emptyText?: string;
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T) => string;
  /** On a narrow screen every row is a card. `cell-client` heads it, `cell-actions` ends it. */
  cards?: boolean;
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  tbodyId,
  tableId,
  loading = false,
  emptyText,
  onRowClick,
  rowClassName,
  cards = false,
}: DataTableProps<T>) {
  const { t } = useI18n();
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const sortedRows = useMemo(() => {
    if (!sortKey) return rows;
    const col = columns.find((c) => c.key === sortKey);
    if (!col?.sortValue) return rows;
    const getter = col.sortValue;
    return [...rows].sort((a, b) => {
      const av = getter(a);
      const bv = getter(b);
      if (typeof av === "number" && typeof bv === "number") {
        return sortDir === "asc" ? av - bv : bv - av;
      }
      const cmp = String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [rows, columns, sortKey, sortDir]);

  function toggleSort(key: string) {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  return (
    <div className={`table-wrap table-scroll${cards ? " table-cards" : ""}`}>
      <table className={`data-table${cards ? " card-table" : ""}`} id={tableId}>
        <thead>
          <tr>
            {columns.map((col) => {
              const sortable = Boolean(col.sortValue);
              const isSorted = sortKey === col.key;
              return (
                <th
                  key={col.key}
                  className={col.className}
                  style={col.align ? { textAlign: col.align } : undefined}
                  aria-sort={
                    sortable ? (isSorted ? (sortDir === "asc" ? "ascending" : "descending") : "none") : undefined
                  }
                >
                  {sortable ? (
                    <button
                      type="button"
                      className="table-sort-btn"
                      onClick={() => toggleSort(col.key)}
                    >
                      {col.header}
                      {isSorted ? (sortDir === "asc" ? " ▲" : " ▼") : ""}
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody id={tbodyId}>
          {loading ? (
            <tr>
              <td colSpan={columns.length} className="text-center text-tertiary">
                <span className="spinner" aria-label={t("loading")} />
              </td>
            </tr>
          ) : sortedRows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="text-center text-tertiary">
                {emptyText ?? t("no_data")}
              </td>
            </tr>
          ) : (
            sortedRows.map((row) => (
              <tr
                key={rowKey(row)}
                className={rowClassName ? rowClassName(row) : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                style={onRowClick ? { cursor: "pointer" } : undefined}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={col.className}
                    data-label={cards && !/^cell-(check|client|actions)$/.test(col.className ?? "") ? col.header : undefined}
                    style={col.align ? { textAlign: col.align } : undefined}
                  >
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
