import type { ReportKpi } from "@ovozai/contracts";

/**
 * Pure formatting helpers for the Reports page (unit-tested in
 * `report-format.test.ts`).
 */

export type KpiKind = "count" | "rate" | "duration" | "score";
export type KpiDirection = "up" | "down" | "neutral";

const whole = new Intl.NumberFormat("en-US");

export function formatKpiValue(value: number | null, kind: KpiKind): string {
  if (value === null) return "—";
  switch (kind) {
    case "rate":
      return `${(value * 100).toFixed(value >= 0.995 || value === 0 ? 0 : 1)}%`;
    case "duration":
      return formatSeconds(value);
    case "score":
      return value.toFixed(value % 1 === 0 ? 0 : 1);
    default:
      return whole.format(Math.round(value));
  }
}

/** 75 → "1m 15s", 42 → "42s", 3725 → "1h 2m". */
export function formatSeconds(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export interface DeltaView {
  /** e.g. "+20%", "−4.0 pts", "+3". */
  label: string;
  /** "up"/"down": direction of change; "flat": no change; "none": no comparison. */
  trend: "up" | "down" | "flat" | "none";
  /** Whether the change is good for the business (drives the tint). */
  tone: "good" | "bad" | "neutral";
}

/**
 * How to present a KPI's change vs the previous period. Rates change in
 * percentage points, scores in points, counts/durations relative (%).
 * `better` says which direction is good.
 */
export function describeDelta(kpi: ReportKpi, kind: KpiKind, better: KpiDirection): DeltaView {
  if (kpi.delta === null || kpi.value === null || kpi.previous === null) {
    return { label: "no prior data", trend: "none", tone: "neutral" };
  }
  const trend = Math.abs(kpi.delta) < 1e-9 ? "flat" : kpi.delta > 0 ? "up" : "down";
  const sign = kpi.delta > 0 ? "+" : kpi.delta < 0 ? "−" : "±";
  let label: string;
  if (kind === "rate") {
    label = `${sign}${Math.abs(kpi.delta * 100).toFixed(1)} pts`;
  } else if (kind === "score") {
    label = `${sign}${Math.abs(kpi.delta).toFixed(1)} pts`;
  } else if (kpi.deltaPct !== null) {
    label = `${sign}${Math.round(Math.abs(kpi.deltaPct) * 100)}%`;
  } else {
    // Previous was zero: show the absolute change.
    label =
      kind === "duration"
        ? `${sign}${formatSeconds(Math.abs(kpi.delta))}`
        : `${sign}${whole.format(Math.abs(kpi.delta))}`;
  }
  const tone =
    trend === "flat" || better === "neutral"
      ? "neutral"
      : (trend === "up") === (better === "up")
        ? "good"
        : "bad";
  return { label, trend, tone };
}

/** Today's calendar date (`YYYY-MM-DD`) in `timezone`. */
export function todayKey(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** `YYYY-MM-DD` ± days (pure calendar arithmetic). */
export function shiftKey(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Inclusive day count between two `YYYY-MM-DD` keys (negative when inverted). */
export function daysBetweenKeys(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

/** "Dec 18" style short label for a `YYYY-MM-DD` key. */
export function shortDate(key: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${key}T00:00:00Z`));
}
