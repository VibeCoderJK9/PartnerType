import type { Point } from "./LineChart";

/** One measure compared across names, each with its number. */
export function BarList({ bars, label }: { bars: Point[]; label: string }) {
  const top = Math.max(1, ...bars.map((bar) => bar.value));
  return (
    <div className="bar-list" role="img" aria-label={label}>
      {bars.map((bar, index) => (
        <div key={index} className="bar-list-row">
          <span className="bar-list-name" title={bar.label}>
            {bar.label}
          </span>
          <span className="bar-list-track">
            <span className="bar-list-bar" style={{ width: `${(bar.value / top) * 100}%` }} />
          </span>
          <span className="bar-list-value">{bar.value}</span>
        </div>
      ))}
    </div>
  );
}
