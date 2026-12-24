import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

export interface Trend {
  pct: number;
  dir: string;
}

/** One headline figure. With an address the whole card opens the list behind it. */
export function KpiCard({ label, value, icon: Icon, tone, to, note, trend, money = false }: {
  label: string;
  value: ReactNode;
  icon?: LucideIcon;
  tone?: "purple" | "green" | "orange" | "blue";
  to?: string;
  note?: string;
  trend?: Trend;
  money?: boolean;
}) {
  const className = `kpi-card ${tone ?? ""}`.trim();
  const content = (
    <>
      {Icon ? (
        <div className="kpi-header">
          <div className="kpi-icon">
            <Icon size={20} aria-hidden="true" />
          </div>
          {trend ? <TrendBadge trend={trend} /> : null}
        </div>
      ) : null}
      <div className={`kpi-value${money ? " is-money" : ""}`}>{value}</div>
      <div className="kpi-label">{label}</div>
      {note ? <div className="kpi-sub text-xs text-tertiary">{note}</div> : null}
    </>
  );
  return to ? <Link className={className} to={to}>{content}</Link> : <div className={className}>{content}</div>;
}

/** Nothing when nothing changed: a dash here would read as a missing value. */
function TrendBadge({ trend: { pct, dir } }: { trend: Trend }) {
  if (!(pct > 0)) return null;
  const arrow = dir === "up" ? "↑ " : dir === "down" ? "↓ " : "";
  return <span className={`trend-badge trend-${arrow ? dir : "neutral"}`}>{`${arrow}${pct}%`}</span>;
}
