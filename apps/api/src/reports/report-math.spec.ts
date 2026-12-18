import { describe, expect, it } from "vitest";
import {
  buildHeatmap,
  buildKpi,
  dayKeysBetween,
  fillSeries,
  ratio,
  resolveReportRange,
  sortBuckets,
} from "./report-math";

const TZ = "Asia/Tashkent";
// 2026-12-18 10:00 in Tashkent.
const NOW = new Date("2026-12-18T05:00:00Z");

describe("resolveReportRange", () => {
  it("defaults to the last 30 org-local days ending today", () => {
    const result = resolveReportRange({}, NOW, TZ);
    if (!result.ok) throw new Error(result.error);
    const { range } = result;
    expect(range.dayKeys).toHaveLength(30);
    expect(range.dayKeys[0]).toBe("2026-11-19");
    expect(range.dayKeys.at(-1)).toBe("2026-12-18");
    expect(range.from.toISOString()).toBe("2026-11-18T19:00:00.000Z");
    expect(range.to.toISOString()).toBe("2026-12-18T19:00:00.000Z");
    // Previous period: the 30 days before, same length.
    expect(range.prevTo.toISOString()).toBe(range.from.toISOString());
    expect(range.prevFrom.toISOString()).toBe("2026-10-19T19:00:00.000Z");
  });

  it("treats date-only bounds as org-local, inclusive days", () => {
    const result = resolveReportRange({ from: "2026-12-01", to: "2026-12-07" }, NOW, TZ);
    if (!result.ok) throw new Error(result.error);
    expect(result.range.from.toISOString()).toBe("2026-11-30T19:00:00.000Z");
    expect(result.range.to.toISOString()).toBe("2026-12-07T19:00:00.000Z");
    expect(result.range.dayKeys).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
    ]);
    expect(result.range.prevFrom.toISOString()).toBe("2026-11-23T19:00:00.000Z");
  });

  it("accepts exact ISO instants", () => {
    const result = resolveReportRange(
      { from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" },
      NOW,
      TZ,
    );
    if (!result.ok) throw new Error(result.error);
    // 00:00Z → 05:00 local on the 1st; 23:59:59Z → 04:59 local on the 2nd.
    expect(result.range.dayKeys).toEqual(["2026-12-01", "2026-12-02"]);
  });

  it("rejects inverted and over-long ranges", () => {
    expect(resolveReportRange({ from: "2026-12-10", to: "2026-12-01" }, NOW, TZ).ok).toBe(false);
    expect(resolveReportRange({ from: "2025-01-01", to: "2026-12-18" }, NOW, TZ).ok).toBe(false);
    expect(resolveReportRange({ from: "2025-12-18", to: "2026-12-18" }, NOW, TZ).ok).toBe(true);
  });
});

describe("dayKeysBetween", () => {
  it("buckets by the org timezone, not UTC", () => {
    const keys = dayKeysBetween(
      new Date("2026-12-17T19:00:00Z"),
      new Date("2026-12-18T19:00:00Z"),
      TZ,
    );
    expect(keys).toEqual(["2026-12-18"]);
    expect(
      dayKeysBetween(new Date("2026-12-17T19:00:00Z"), new Date("2026-12-18T19:00:00Z"), "UTC"),
    ).toEqual(["2026-12-17", "2026-12-18"]);
  });
});

describe("KPI math", () => {
  it("computes absolute and relative deltas", () => {
    expect(buildKpi(120, 100)).toEqual({ value: 120, previous: 100, delta: 20, deltaPct: 0.2 });
    expect(buildKpi(50, 100)).toEqual({ value: 50, previous: 100, delta: -50, deltaPct: -0.5 });
  });

  it("has no relative change from zero or unknown", () => {
    expect(buildKpi(5, 0)).toEqual({ value: 5, previous: 0, delta: 5, deltaPct: null });
    expect(buildKpi(null, 3)).toEqual({ value: null, previous: 3, delta: null, deltaPct: null });
    expect(buildKpi(0.4, null).delta).toBeNull();
  });

  it("expresses rate deltas in points", () => {
    const kpi = buildKpi(ratio(3, 4), ratio(1, 2));
    expect(kpi.value).toBe(0.75);
    expect(kpi.delta).toBeCloseTo(0.25);
    expect(ratio(1, 0)).toBeNull();
  });
});

describe("fillSeries", () => {
  it("adds zero points for empty days and keeps order", () => {
    const series = fillSeries(
      ["2026-12-01", "2026-12-02", "2026-12-03"],
      [
        {
          day: "2026-12-03",
          calls: 2,
          bookings: 1,
          avg_quality: 81.25,
          positive: 1,
          neutral: 1,
          negative: 0,
        },
        {
          day: "2026-12-01",
          calls: 1,
          bookings: 0,
          avg_quality: null,
          positive: 0,
          neutral: 0,
          negative: 1,
        },
      ],
    );
    expect(series.map((p) => p.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(series[1]).toEqual({
      date: "2026-12-02",
      calls: 0,
      bookings: 0,
      avgQuality: null,
      positive: 0,
      neutral: 0,
      negative: 0,
    });
    expect(series[2]?.avgQuality).toBe(81.3);
  });
});

describe("buildHeatmap", () => {
  it("maps ISO weekdays to rows (Mon = 0) and hours to columns", () => {
    const grid = buildHeatmap([
      { dow: 1, hour: 9, n: 3 },
      { dow: 7, hour: 23, n: 2 },
      { dow: 8, hour: 1, n: 99 }, // ignored
    ]);
    expect(grid).toHaveLength(7);
    expect(grid.every((row) => row.length === 24)).toBe(true);
    expect(grid[0]?.[9]).toBe(3);
    expect(grid[6]?.[23]).toBe(2);
    expect(grid.flat().reduce((a, b) => a + b, 0)).toBe(5);
  });
});

describe("sortBuckets", () => {
  it("sorts by count then key and drops null keys", () => {
    expect(
      sortBuckets([
        { key: "B", n: 2 },
        { key: null, n: 9 },
        { key: "A", n: 2 },
        { key: "C", n: 5 },
      ]),
    ).toEqual([
      { key: "C", count: 5 },
      { key: "A", count: 2 },
      { key: "B", count: 2 },
    ]);
  });
});
