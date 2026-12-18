import Link from "next/link";
import type { ReactNode } from "react";

/**
 * Small, dependency-free building blocks for dashboard pages: a page header,
 * KPI stat tiles with a sparkline, section cards, skeletons and empty states.
 * They render inside `.app-shell` and use its surface tokens.
 */

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow ? (
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/40">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-white sm:text-[32px]">
          {title}
        </h1>
        {description ? (
          <p className="mt-1.5 max-w-2xl text-sm text-white/55">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export type StatTone = "indigo" | "fuchsia" | "emerald" | "amber";

const TONES: Record<StatTone, { icon: string; stroke: string; fill: string }> = {
  indigo: {
    icon: "bg-indigo-500/15 text-indigo-300",
    stroke: "#818cf8",
    fill: "rgba(129,140,248,0.18)",
  },
  fuchsia: {
    icon: "bg-fuchsia-500/15 text-fuchsia-300",
    stroke: "#e879f9",
    fill: "rgba(232,121,249,0.16)",
  },
  emerald: {
    icon: "bg-emerald-500/15 text-emerald-300",
    stroke: "#34d399",
    fill: "rgba(52,211,153,0.16)",
  },
  amber: {
    icon: "bg-amber-500/15 text-amber-300",
    stroke: "#fbbf24",
    fill: "rgba(251,191,36,0.16)",
  },
};

export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = "indigo",
  series,
  loading,
  href,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon: ReactNode;
  tone?: StatTone;
  /** Optional small series (oldest → newest) drawn as a sparkline. */
  series?: number[];
  loading?: boolean;
  href?: string;
}) {
  const t = TONES[tone];
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <span className={`grid h-9 w-9 place-items-center rounded-xl ${t.icon}`}>{icon}</span>
        {series && series.some((v) => v > 0) ? (
          <Sparkline values={series} stroke={t.stroke} fill={t.fill} />
        ) : null}
      </div>
      <p className="mt-4 text-[13px] text-white/50">{label}</p>
      {loading ? (
        <div className="skeleton mt-2 h-8 w-20" />
      ) : (
        <p className="mt-1 font-display text-[30px] font-semibold leading-none tracking-tight text-white tabular-nums">
          {value}
        </p>
      )}
      {hint ? <p className="mt-2 text-xs text-white/40">{hint}</p> : null}
    </>
  );
  const className = "surface surface-hover block p-5";
  return href ? (
    <Link href={href} className={className}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

/** Minimal SVG area sparkline (no chart library). */
export function Sparkline({
  values,
  stroke,
  fill,
  width = 96,
  height = 36,
}: {
  values: number[];
  stroke: string;
  fill: string;
  width?: number;
  height?: number;
}) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const step = width / (values.length - 1);
  const points = values.map((v, i) => [i * step, height - 3 - (v / max) * (height - 6)] as const);
  const line = points
    .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
    .join(" ");
  const area = `${line} L${width},${height} L0,${height} Z`;
  const last = points[points.length - 1];
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
      className="overflow-visible"
    >
      <path d={area} fill={fill} />
      <path
        d={line}
        fill="none"
        stroke={stroke}
        strokeWidth={1.75}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {last ? <circle cx={last[0]} cy={last[1]} r={2.5} fill={stroke} /> : null}
    </svg>
  );
}

export function SectionCard({
  title,
  description,
  action,
  children,
  className = "",
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`surface flex flex-col ${className}`}>
      <header className="flex items-start justify-between gap-3 px-5 pb-3 pt-5">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-tight text-white">{title}</h2>
          {description ? <p className="mt-0.5 text-xs text-white/45">{description}</p> : null}
        </div>
        {action}
      </header>
      <div className="flex-1 px-2 pb-2">{children}</div>
    </section>
  );
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-1 px-3 py-2" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 py-2.5">
          <div className="skeleton h-9 w-9 shrink-0 rounded-xl" />
          <div className="flex flex-1 flex-col gap-1.5">
            <div className="skeleton h-3 w-2/5" />
            <div className="skeleton h-2.5 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-2xl border border-white/10 bg-white/[0.04] text-white/50">
        {icon}
      </span>
      <p className="mt-3 text-sm font-medium text-white/80">{title}</p>
      {description ? (
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-white/45">{description}</p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** Initials avatar with a deterministic brand-tinted gradient. */
export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  const initials =
    name
      .split(/[\s@._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "?";
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center rounded-full font-semibold text-white ring-1 ring-white/15"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.38),
        background: `linear-gradient(135deg, hsl(${hue} 70% 55%), hsl(${(hue + 50) % 360} 70% 45%))`,
      }}
    >
      {initials}
    </span>
  );
}

/** Pill-shaped link button used for page-level quick actions. */
export function ActionLink({
  href,
  children,
  primary,
}: {
  href: string;
  children: ReactNode;
  primary?: boolean;
}) {
  return (
    <Link
      href={href}
      className={
        primary
          ? "inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-black shadow-[0_8px_24px_-8px_rgba(255,255,255,0.35)] transition-transform hover:-translate-y-px"
          : "inline-flex items-center gap-2 rounded-full border border-white/12 bg-white/[0.04] px-4 py-2 text-sm font-medium text-white/80 transition-colors hover:bg-white/[0.08] hover:text-white"
      }
    >
      {children}
    </Link>
  );
}
