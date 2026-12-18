import { describe, expect, it } from "vitest";
import { evaluateQuota, quotaExceededDetail, readCallMinutesQuota } from "./quota";

describe("readCallMinutesQuota", () => {
  it("reads a hard monthly cap", () => {
    expect(readCallMinutesQuota({ maxAgents: 1, includedMinutes: 60, callMinutesQuota: 60 })).toBe(
      60,
    );
    expect(readCallMinutesQuota({ callMinutesQuota: 0 })).toBe(0);
  });

  it("treats plans without a cap as unlimited", () => {
    expect(readCallMinutesQuota({ maxAgents: 5, includedMinutes: 1000 })).toBeNull();
    expect(readCallMinutesQuota(null)).toBeNull();
    expect(readCallMinutesQuota({ callMinutesQuota: "60" })).toBeNull();
    expect(readCallMinutesQuota({ callMinutesQuota: -1 })).toBeNull();
    expect(readCallMinutesQuota({ callMinutesQuota: Number.POSITIVE_INFINITY })).toBeNull();
  });
});

describe("evaluateQuota", () => {
  it("allows calls while under the cap", () => {
    expect(evaluateQuota(60, 12.5)).toEqual({ remainingMinutes: 47.5, exceeded: false });
    expect(evaluateQuota(60, 59.99).exceeded).toBe(false);
  });

  it("refuses once the cap is reached or passed", () => {
    expect(evaluateQuota(60, 60)).toEqual({ remainingMinutes: 0, exceeded: true });
    expect(evaluateQuota(60, 75)).toEqual({ remainingMinutes: 0, exceeded: true });
    expect(evaluateQuota(0, 0).exceeded).toBe(true);
  });

  it("never limits unlimited plans", () => {
    expect(evaluateQuota(null, 1_000_000)).toEqual({ remainingMinutes: null, exceeded: false });
  });
});

describe("quotaExceededDetail", () => {
  it("names the limit and the org-local reset date", () => {
    const detail = quotaExceededDetail(60, new Date("2026-12-31T19:00:00Z"), "Asia/Tashkent");
    expect(detail).toContain("60 call minutes");
    expect(detail).toContain("1 January 2027");
  });
});
