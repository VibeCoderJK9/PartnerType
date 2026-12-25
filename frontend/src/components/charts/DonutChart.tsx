export interface Slice {
  key: string;
  label: string;
  value: number;
  color: string;
}

const RADIUS = 65;
const LENGTH = 2 * Math.PI * RADIUS;
const GAP = 2;

/** Parts of a whole. The legend names every part, empty ones included. */
export function DonutChart({ slices, label, unit, legendId }: {
  slices: Slice[];
  label: string;
  unit: string;
  legendId?: string;
}) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const shown = slices.filter((slice) => slice.value > 0);
  const gap = shown.length > 1 ? GAP : 0;
  let start = 0;
  return (
    <div className="donut-wrap">
      <svg className="donut" role="img" aria-label={label} viewBox="0 0 180 180">
        {shown.map((slice) => {
          const length = (slice.value / total) * LENGTH;
          const offset = -start;
          start += length;
          return (
            <circle
              key={slice.key}
              cx={90}
              cy={90}
              r={RADIUS}
              fill="none"
              stroke={slice.color}
              strokeWidth={30}
              strokeDasharray={`${Math.max(length - gap, 1)} ${LENGTH}`}
              strokeDashoffset={offset}
              transform="rotate(-90 90 90)"
            >
              <title>{`${slice.label}: ${slice.value}`}</title>
            </circle>
          );
        })}
        <text className="donut-total" x={90} y={92} textAnchor="middle">
          {total}
        </text>
        <text className="chart-tick" x={90} y={110} textAnchor="middle">
          {unit}
        </text>
      </svg>
      <div id={legendId} className="donut-legend">
        {slices.map((slice) => (
          <div key={slice.key} className="donut-legend-row">
            <span className="donut-legend-label">
              <span className="chart-legend-dot" style={{ background: slice.color }} />
              {slice.label}
            </span>
            <span className="donut-legend-val">{slice.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
