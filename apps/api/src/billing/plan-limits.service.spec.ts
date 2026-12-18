import { describe, expect, it, vi } from "vitest";
import { ProblemException } from "../common/problem.exception";
import type { PrismaService } from "../prisma/prisma.service";
import { PlanLimitsService } from "./plan-limits.service";

const ORG = "org-1";

function service(opts: {
  subscriptionLimits?: unknown;
  freeLimits?: unknown;
  usedMinutes: number;
}) {
  const aggregate = vi.fn().mockResolvedValue({
    _sum: { quantity: opts.usedMinutes === 0 ? null : opts.usedMinutes },
  });
  const prisma = {
    base: {
      subscription: {
        findFirst: vi
          .fn()
          .mockResolvedValue(
            opts.subscriptionLimits === undefined
              ? null
              : { plan: { code: "growth", limits: opts.subscriptionLimits } },
          ),
      },
      plan: {
        findFirst: vi.fn().mockResolvedValue({ code: "free", limits: opts.freeLimits ?? null }),
      },
      agent: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ config: { booking: { timezone: "Asia/Tashkent" } } }]),
      },
      usageRecord: { aggregate },
    },
  } as unknown as PrismaService;
  return { limits: new PlanLimitsService(prisma), aggregate };
}

describe("PlanLimitsService call-minute quota", () => {
  it("reports and allows usage under the free cap", async () => {
    const { limits, aggregate } = service({
      freeLimits: { callMinutesQuota: 60 },
      usedMinutes: 12.5,
    });
    const quota = await limits.getCallMinutesQuota(ORG, new Date("2026-12-18T05:00:00Z"));
    expect(quota).toMatchObject({
      planCode: "free",
      limitMinutes: 60,
      usedMinutes: 12.5,
      remainingMinutes: 47.5,
      exceeded: false,
      periodStart: "2026-11-30T19:00:00.000Z",
      resetsAt: "2026-12-31T19:00:00.000Z",
      timezone: "Asia/Tashkent",
    });
    // Usage is summed for the org's CALL_MINUTES in the org-local month only.
    expect(aggregate.mock.calls[0]?.[0]).toMatchObject({
      where: {
        organizationId: ORG,
        metric: "CALL_MINUTES",
        periodKey: { in: ["2026-11", "2026-12"] },
        occurredAt: {
          gte: new Date("2026-11-30T19:00:00.000Z"),
          lt: new Date("2026-12-31T19:00:00.000Z"),
        },
      },
    });
    await expect(limits.assertWithinCallQuota(ORG)).resolves.toBeUndefined();
  });

  it("refuses with 402 quota_exceeded once the free cap is used", async () => {
    const { limits } = service({ freeLimits: { callMinutesQuota: 60 }, usedMinutes: 60.2 });
    const error = await limits.assertWithinCallQuota(ORG).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemException);
    expect((error as ProblemException).getStatus()).toBe(402);
    expect((error as ProblemException).code).toBe("quota_exceeded");
  });

  it("keeps paid plans without a cap unlimited", async () => {
    const { limits } = service({
      subscriptionLimits: { maxAgents: 20, includedMinutes: 5000 },
      freeLimits: { callMinutesQuota: 60 },
      usedMinutes: 9_999,
    });
    const quota = await limits.getCallMinutesQuota(ORG);
    expect(quota.planCode).toBe("growth");
    expect(quota.limitMinutes).toBeNull();
    expect(quota.exceeded).toBe(false);
    await expect(limits.assertWithinCallQuota(ORG)).resolves.toBeUndefined();
  });
});
