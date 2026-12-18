import { describe, expect, it, vi } from "vitest";
import { shouldShowPublicStats } from "@ovozai/contracts";
import type { PrismaService } from "../prisma/prisma.service";
import { PUBLIC_STATS_TTL_MS, PublicStatsService, toPublicStats } from "./public-stats.service";

const NOW = new Date("2026-12-18T00:00:00Z");

describe("toPublicStats", () => {
  it("rounds seconds to minutes and coerces numbers", () => {
    expect(
      toPublicStats(
        { calls_handled: 250, seconds_talked: 9_029, languages: 3, appointments: 41 },
        NOW,
      ),
    ).toEqual({
      callsHandled: 250,
      minutesTalked: 150,
      appointmentsBooked: 41,
      languagesServed: 3,
      generatedAt: NOW.toISOString(),
    });
    expect(toPublicStats(undefined, NOW).callsHandled).toBe(0);
  });

  it("is hidden on the landing page below the threshold", () => {
    expect(
      shouldShowPublicStats(toPublicStats({ calls_handled: 3, seconds_talked: 300 }, NOW)),
    ).toBe(false);
    expect(
      shouldShowPublicStats(toPublicStats({ calls_handled: 250, seconds_talked: 9_000 }, NOW)),
    ).toBe(true);
    expect(shouldShowPublicStats(null)).toBe(false);
  });
});

describe("PublicStatsService caching", () => {
  it("queries once per TTL and shares in-flight requests", async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([
        { calls_handled: 120, seconds_talked: 600, languages: 2, appointments: 7 },
      ]);
    const service = new PublicStatsService({
      base: { $queryRaw: queryRaw },
    } as unknown as PrismaService);

    const [a, b] = await Promise.all([service.stats(), service.stats()]);
    expect(a.callsHandled).toBe(120);
    expect(b).toEqual(a);
    await service.stats();
    expect(queryRaw).toHaveBeenCalledTimes(1);

    await service.stats(Date.now() + PUBLIC_STATS_TTL_MS + 1);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("serves stale totals when the database fails", async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        { calls_handled: 120, seconds_talked: 600, languages: 2, appointments: 7 },
      ])
      .mockRejectedValueOnce(new Error("db down"));
    const service = new PublicStatsService({
      base: { $queryRaw: queryRaw },
    } as unknown as PrismaService);
    await service.stats();
    const stale = await service.stats(Date.now() + PUBLIC_STATS_TTL_MS + 1);
    expect(stale.callsHandled).toBe(120);
  });
});
