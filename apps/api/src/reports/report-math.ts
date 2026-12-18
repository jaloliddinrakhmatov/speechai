import {
  REPORTS_DEFAULT_RANGE_DAYS,
  REPORTS_MAX_RANGE_DAYS,
  type ReportBucket,
  type ReportKpi,
  type ReportSeriesPoint,
  type ReportsOverviewQuery,
} from "@ovozai/contracts";
import { addDaysToKey, keyToInstant, localDateKey } from "../common/org-timezone";

/**
 * Pure helpers behind `GET /reports/overview` (range resolution in the org's
 * timezone, KPI deltas, gap-filling the daily series, the weekday×hour heatmap).
 * Unit-tested in `report-math.spec.ts`; the SQL in `reports.service.ts` only
 * aggregates, these functions shape the result.
 */

const DAY_MS = 86_400_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export interface ReportRange {
  from: Date;
  /** Exclusive end. */
  to: Date;
  prevFrom: Date;
  prevTo: Date;
  /** Org-local calendar dates covered, oldest first. */
  dayKeys: string[];
}

export type RangeResult = { ok: true; range: ReportRange } | { ok: false; error: string };

/**
 * Resolve `from`/`to` (org-local `YYYY-MM-DD` dates, `to` inclusive, or exact
 * ISO instants) into an exclusive instant range plus the previous period of
 * equal length. Defaults to the last {@link REPORTS_DEFAULT_RANGE_DAYS} days
 * ending today (org-local).
 */
export function resolveReportRange(
  query: ReportsOverviewQuery,
  now: Date,
  timezone: string,
): RangeResult {
  const todayKey = localDateKey(now, timezone);
  const to = query.to
    ? DATE_ONLY.test(query.to)
      ? keyToInstant(addDaysToKey(query.to, 1), timezone)
      : new Date(query.to)
    : keyToInstant(addDaysToKey(todayKey, 1), timezone);
  const from = query.from
    ? DATE_ONLY.test(query.from)
      ? keyToInstant(query.from, timezone)
      : new Date(query.from)
    : keyToInstant(
        addDaysToKey(
          localDateKey(new Date(to.getTime() - 1), timezone),
          1 - REPORTS_DEFAULT_RANGE_DAYS,
        ),
        timezone,
      );

  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return { ok: false, error: "Invalid date range." };
  }
  if (from.getTime() >= to.getTime()) {
    return { ok: false, error: "`from` must be before `to`." };
  }
  // Allow an hour of slack for DST-length days.
  if (to.getTime() - from.getTime() > REPORTS_MAX_RANGE_DAYS * DAY_MS + 3_600_000) {
    return { ok: false, error: `The range may span at most ${REPORTS_MAX_RANGE_DAYS} days.` };
  }

  const length = to.getTime() - from.getTime();
  const prevTo = from;
  const prevFrom = new Date(from.getTime() - length);
  return {
    ok: true,
    range: { from, to, prevFrom, prevTo, dayKeys: dayKeysBetween(from, to, timezone) },
  };
}

/** Every org-local date touched by [from, to), oldest first. */
export function dayKeysBetween(from: Date, to: Date, timezone: string): string[] {
  const first = localDateKey(from, timezone);
  const last = localDateKey(new Date(to.getTime() - 1), timezone);
  const keys: string[] = [];
  for (let key = first; key <= last && keys.length <= 400; key = addDaysToKey(key, 1)) {
    keys.push(key);
  }
  return keys;
}

/** n / d, or null when there is no denominator. */
export function ratio(n: number, d: number): number | null {
  return d > 0 ? n / d : null;
}

/** A KPI with its absolute and relative change vs the previous period. */
export function buildKpi(value: number | null, previous: number | null): ReportKpi {
  const delta = value !== null && previous !== null ? value - previous : null;
  const deltaPct =
    delta !== null && previous !== null && previous !== 0 ? delta / Math.abs(previous) : null;
  return { value, previous, delta, deltaPct };
}

export interface SeriesRow {
  day: string;
  calls: number;
  bookings: number;
  avg_quality: number | null;
  positive: number;
  neutral: number;
  negative: number;
}

/** Daily series with a zero point for every day without calls. */
export function fillSeries(
  dayKeys: readonly string[],
  rows: readonly SeriesRow[],
): ReportSeriesPoint[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return dayKeys.map((date) => {
    const r = byDay.get(date);
    return {
      date,
      calls: r ? Number(r.calls) : 0,
      bookings: r ? Number(r.bookings) : 0,
      avgQuality: r && r.avg_quality !== null ? Math.round(Number(r.avg_quality) * 10) / 10 : null,
      positive: r ? Number(r.positive) : 0,
      neutral: r ? Number(r.neutral) : 0,
      negative: r ? Number(r.negative) : 0,
    };
  });
}

export interface HeatmapRow {
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  dow: number;
  hour: number;
  n: number;
}

/** 7×24 matrix (row 0 = Monday) from sparse (weekday, hour, count) rows. */
export function buildHeatmap(rows: readonly HeatmapRow[]): number[][] {
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const r of rows) {
    const day = Number(r.dow) - 1;
    const hour = Number(r.hour);
    const row = grid[day];
    if (!row || hour < 0 || hour > 23) continue;
    row[hour] = (row[hour] ?? 0) + Number(r.n);
  }
  return grid;
}

/** Buckets sorted by count (desc), then key, dropping empty keys. */
export function sortBuckets(
  rows: ReadonlyArray<{ key: string | null; n: number }>,
): ReportBucket[] {
  return rows
    .filter((r): r is { key: string; n: number } => typeof r.key === "string" && r.key.length > 0)
    .map((r) => ({ key: r.key, count: Number(r.n) }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}
