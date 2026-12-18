import { describe, expect, it } from "vitest";
import {
  daysBetweenKeys,
  describeDelta,
  formatKpiValue,
  formatSeconds,
  shiftKey,
  shortDate,
  todayKey,
} from "./report-format";

const kpi = (value: number | null, previous: number | null) => {
  const delta = value !== null && previous !== null ? value - previous : null;
  return {
    value,
    previous,
    delta,
    deltaPct: delta !== null && previous ? delta / Math.abs(previous) : null,
  };
};

describe("formatKpiValue", () => {
  it("formats each kind", () => {
    expect(formatKpiValue(1234, "count")).toBe("1,234");
    expect(formatKpiValue(0.756, "rate")).toBe("75.6%");
    expect(formatKpiValue(1, "rate")).toBe("100%");
    expect(formatKpiValue(75, "duration")).toBe("1m 15s");
    expect(formatKpiValue(81.5, "score")).toBe("81.5");
    expect(formatKpiValue(null, "count")).toBe("—");
  });

  it("formats durations", () => {
    expect(formatSeconds(42)).toBe("42s");
    expect(formatSeconds(3725)).toBe("1h 2m");
  });
});

describe("describeDelta", () => {
  it("uses relative change for counts and tints by direction", () => {
    expect(describeDelta(kpi(120, 100), "count", "up")).toEqual({
      label: "+20%",
      trend: "up",
      tone: "good",
    });
    expect(describeDelta(kpi(80, 100), "count", "up").tone).toBe("bad");
    expect(describeDelta(kpi(80, 100), "count", "down").tone).toBe("good");
    expect(describeDelta(kpi(80, 100), "count", "neutral").tone).toBe("neutral");
  });

  it("uses points for rates and scores", () => {
    expect(describeDelta(kpi(0.5, 0.45), "rate", "up").label).toBe("+5.0 pts");
    expect(describeDelta(kpi(70, 75.5), "score", "up").label).toBe("−5.5 pts");
  });

  it("falls back to an absolute change from zero, and handles no data", () => {
    expect(describeDelta(kpi(5, 0), "count", "up").label).toBe("+5");
    expect(describeDelta(kpi(5, null), "count", "up").trend).toBe("none");
    expect(describeDelta(kpi(3, 3), "count", "up")).toEqual({
      label: "±0%",
      trend: "flat",
      tone: "neutral",
    });
  });
});

describe("date keys", () => {
  it("computes today in the org timezone", () => {
    // 20:30Z on the 17th is already the 18th in Tashkent (UTC+5).
    expect(todayKey("Asia/Tashkent", new Date("2026-12-17T20:30:00Z"))).toBe("2026-12-18");
    expect(todayKey("UTC", new Date("2026-12-17T20:30:00Z"))).toBe("2026-12-17");
  });

  it("shifts and counts days", () => {
    expect(shiftKey("2026-12-18", -6)).toBe("2026-12-12");
    expect(shiftKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(daysBetweenKeys("2026-12-12", "2026-12-18")).toBe(7);
    expect(daysBetweenKeys("2026-12-18", "2026-12-12")).toBeLessThan(1);
    expect(shortDate("2026-12-18")).toBe("Dec 18");
  });
});
