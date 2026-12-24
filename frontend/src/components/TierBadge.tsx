import type { ReactNode } from "react";

/** A tier in the producer's own colour, darkened towards the text colour so it stays readable. */
export function TierBadge({ color, className = "badge", title, children }: {
  color?: string | null;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const ink = /^#[0-9a-f]{6}$/i.test(color ?? "") ? `color-mix(in srgb, ${color} 55%, var(--text-primary))` : null;
  return (
    <span
      className={ink ? className : `${className} badge-neutral`}
      style={ink ? { color: ink, border: `1px solid ${color}`, background: "transparent" } : undefined}
      title={title}
    >
      {children}
    </span>
  );
}
