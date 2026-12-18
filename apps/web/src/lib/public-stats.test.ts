import { describe, expect, it, vi } from "vitest";
import { fetchPublicStats, formatStat } from "./public-stats";

function respond(status: number, body: unknown): typeof fetch {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }) as unknown as typeof fetch;
}

const BIG = {
  callsHandled: 1_250,
  minutesTalked: 4_100,
  appointmentsBooked: 310,
  languagesServed: 3,
  generatedAt: "2026-12-18T00:00:00.000Z",
};

describe("fetchPublicStats", () => {
  it("returns totals above the threshold", async () => {
    await expect(fetchPublicStats(respond(200, BIG))).resolves.toEqual(BIG);
  });

  it("hides small numbers on a fresh install", async () => {
    await expect(
      fetchPublicStats(respond(200, { ...BIG, callsHandled: 3, minutesTalked: 4 })),
    ).resolves.toBeNull();
  });

  it("is graceful when the API is down or returns garbage", async () => {
    const down = vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;
    await expect(fetchPublicStats(down)).resolves.toBeNull();
    await expect(fetchPublicStats(respond(503, {}))).resolves.toBeNull();
    await expect(fetchPublicStats(respond(200, { nope: true }))).resolves.toBeNull();
  });
});

describe("formatStat", () => {
  it("compacts large numbers only", () => {
    expect(formatStat(950)).toBe("950");
    expect(formatStat(4_100)).toBe("4,100");
    expect(formatStat(12_400)).toBe("12.4K");
  });
});
