import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORG_TIMEZONE,
  addDaysToKey,
  keyToInstant,
  localDateKey,
  monthWindow,
  pickOrgTimezone,
  utcPeriodKeysBetween,
  zonedMidnight,
} from "./org-timezone";

describe("pickOrgTimezone", () => {
  it("takes the first valid booking timezone", () => {
    expect(
      pickOrgTimezone([
        null,
        { booking: { timezone: "Not/AZone" } },
        { booking: { timezone: "Europe/Moscow" } },
        { booking: { timezone: "Asia/Tokyo" } },
      ]),
    ).toBe("Europe/Moscow");
  });

  it("falls back to Asia/Tashkent", () => {
    expect(pickOrgTimezone([])).toBe(DEFAULT_ORG_TIMEZONE);
    expect(pickOrgTimezone([{}, { booking: {} }, "x"])).toBe("Asia/Tashkent");
  });
});

describe("calendar helpers", () => {
  it("finds local midnight in Tashkent (UTC+5)", () => {
    expect(zonedMidnight(2026, 12, 1, "Asia/Tashkent").toISOString()).toBe(
      "2026-11-30T19:00:00.000Z",
    );
    expect(keyToInstant("2026-01-01", "UTC").toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("is DST-safe", () => {
    // New York switches to EDT on 2026-03-08; midnight that day is still EST (−5).
    expect(zonedMidnight(2026, 3, 8, "America/New_York").toISOString()).toBe(
      "2026-03-08T05:00:00.000Z",
    );
    expect(zonedMidnight(2026, 3, 9, "America/New_York").toISOString()).toBe(
      "2026-03-09T04:00:00.000Z",
    );
  });

  it("buckets instants into org-local dates", () => {
    const lateUtc = new Date("2026-12-17T20:30:00Z"); // 01:30 on the 18th in Tashkent
    expect(localDateKey(lateUtc, "Asia/Tashkent")).toBe("2026-12-18");
    expect(localDateKey(lateUtc, "UTC")).toBe("2026-12-17");
  });

  it("adds days across month/year boundaries", () => {
    expect(addDaysToKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToKey("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDaysToKey("2028-03-01", -1)).toBe("2028-02-29");
  });

  it("computes the org-local month window", () => {
    // 2026-11-30 20:00Z is already December 1st in Tashkent.
    const { start, end } = monthWindow(new Date("2026-11-30T20:00:00Z"), "Asia/Tashkent");
    expect(start.toISOString()).toBe("2026-11-30T19:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-31T19:00:00.000Z");
    const dec = monthWindow(new Date("2026-12-15T00:00:00Z"), "UTC");
    expect(dec.end.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("lists the UTC period keys a window overlaps", () => {
    const { start, end } = monthWindow(new Date("2026-12-10T00:00:00Z"), "Asia/Tashkent");
    expect(utcPeriodKeysBetween(start, end)).toEqual(["2026-11", "2026-12"]);
    expect(
      utcPeriodKeysBetween(new Date("2026-12-01T00:00:00Z"), new Date("2027-01-01T00:00:00Z")),
    ).toEqual(["2026-12"]);
  });
});
