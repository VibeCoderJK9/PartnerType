import { useEffect, useRef, useState } from "react";

export interface Point {
  label: string;
  value: number;
}

const TOP = 26;
const RIGHT = 26;
const BOTTOM = 26;
const LEFT = 36;

/** Follows the width it is given, so the text keeps its size. */
function useWidth(initial: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Whole numbers over time. Pointing at a month shows its count. */
export function LineChart({ points, label, height = 200 }: { points: Point[]; label: string; height?: number }) {
  const [ref, width] = useWidth(600);
  // The scale ends on a multiple of four, so each grid line is a whole number.
  const top = Math.max(4, Math.ceil(Math.max(...points.map((point) => point.value)) / 4) * 4);
  const plotWidth = width - LEFT - RIGHT;
  const plotHeight = height - TOP - BOTTOM;
  const step = plotWidth / Math.max(points.length - 1, 1);
  const x = (index: number) => LEFT + index * step;
  const y = (value: number) => TOP + plotHeight * (1 - value / top);
  const line = points.map((point, index) => `${index ? "L" : "M"}${x(index)} ${y(point.value)}`).join("");
  const base = TOP + plotHeight;

  return (
    <div ref={ref} className="chart">
      <svg role="img" aria-label={label} width={width} height={height}>
        {[0, 1, 2, 3, 4].map((tick) => {
          const value = (top / 4) * tick;
          return (
            <g key={tick}>
              <line className="chart-grid" x1={LEFT} x2={width - RIGHT} y1={y(value)} y2={y(value)} />
              <text className="chart-tick" x={LEFT - 8} y={y(value) + 4} textAnchor="end">
                {value}
              </text>
            </g>
          );
        })}
        <path className="chart-area" d={`${line}L${x(points.length - 1)} ${base}L${x(0)} ${base}Z`} />
        <path className="chart-line" d={line} />
        {points.map((point, index) => (
          <g key={point.label} className="chart-point">
            <text className="chart-tick" x={x(index)} y={height - 6} textAnchor="middle">
              {point.label}
            </text>
            <circle cx={x(index)} cy={y(point.value)} r={5} />
            <rect x={x(index) - step / 2} y={0} width={step} height={height} fill="transparent" />
            <text className="chart-value" x={x(index)} y={y(point.value) - 12} textAnchor="middle">
              {`${point.label}: ${point.value}`}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
