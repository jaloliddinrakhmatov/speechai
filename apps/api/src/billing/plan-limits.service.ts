import { Injectable } from "@nestjs/common";
import type { CallMinutesQuota } from "@ovozai/contracts";
import { Problems } from "../common/problem.exception";
import { monthWindow, resolveOrgTimezone, utcPeriodKeysBetween } from "../common/org-timezone";
import { PrismaService } from "../prisma/prisma.service";
import { evaluateQuota, quotaExceededDetail, readCallMinutesQuota } from "./quota";

interface EffectivePlan {
  code: string;
  limits: unknown;
}

/**
 * Enforces plan limits (gates feature access by the org's subscription plan).
 * Uses the base client with an explicit org so it is callable from request
 * handlers and from the internal voice channel (no tenant context) alike.
 */
@Injectable()
export class PlanLimitsService {
  constructor(private readonly prisma: PrismaService) {}

  async assertCanCreateAgent(organizationId: string): Promise<void> {
    const max = await this.maxAgents(organizationId);
    if (max === null) return;
    const count = await this.prisma.base.agent.count({
      where: { organizationId, deletedAt: null },
    });
    if (count >= max) {
      throw Problems.forbidden(
        `Plan limit reached: your plan allows ${max} agent(s). Upgrade your plan to add more.`,
      );
    }
  }

  /** Current-month call-minute quota status (org-local month). */
  async getCallMinutesQuota(organizationId: string, now = new Date()): Promise<CallMinutesQuota> {
    const [plan, timezone] = await Promise.all([
      this.effectivePlan(organizationId),
      resolveOrgTimezone(this.prisma.base, organizationId),
    ]);
    const limitMinutes = readCallMinutesQuota(plan.limits);
    const { start, end } = monthWindow(now, timezone);
    const usedMinutes = await this.usedCallMinutes(organizationId, start, end);
    const { remainingMinutes, exceeded } = evaluateQuota(limitMinutes, usedMinutes);
    return {
      planCode: plan.code,
      limitMinutes,
      usedMinutes,
      remainingMinutes,
      exceeded,
      periodStart: start.toISOString(),
      resetsAt: end.toISOString(),
      timezone,
    };
  }

  /**
   * Refuse a new call / test session once a capped plan's monthly minutes are
   * used up (402 problem+json, code `quota_exceeded`). Unlimited plans pass.
   */
  async assertWithinCallQuota(organizationId: string): Promise<void> {
    const quota = await this.getCallMinutesQuota(organizationId);
    if (quota.exceeded && quota.limitMinutes !== null) {
      throw Problems.quotaExceeded(
        quotaExceededDetail(quota.limitMinutes, new Date(quota.resetsAt), quota.timezone),
      );
    }
  }

  private async usedCallMinutes(organizationId: string, start: Date, end: Date): Promise<number> {
    const aggregate = await this.prisma.base.usageRecord.aggregate({
      where: {
        organizationId,
        metric: "CALL_MINUTES",
        // periodKey narrows to the (org, metric, periodKey) index; occurredAt
        // applies the exact org-local month boundaries.
        periodKey: { in: utcPeriodKeysBetween(start, end) },
        occurredAt: { gte: start, lt: end },
      },
      _sum: { quantity: true },
    });
    const sum = aggregate._sum.quantity;
    return sum === null ? 0 : Math.round(Number(sum) * 100) / 100;
  }

  private async maxAgents(organizationId: string): Promise<number | null> {
    const numeric = (limits: unknown): number | null => {
      const value = (limits ?? null) as { maxAgents?: unknown } | null;
      return value && typeof value.maxAgents === "number" ? value.maxAgents : null;
    };
    const plan = await this.effectivePlan(organizationId);
    const fromPlan = numeric(plan.limits);
    if (fromPlan !== null || plan.code === "free") return fromPlan;
    // A paid plan without a maxAgents entry falls back to the free plan's limit
    // (pre-existing behaviour).
    const free = await this.prisma.base.plan.findFirst({ where: { code: "free" } });
    return numeric(free?.limits);
  }

  private async effectivePlan(organizationId: string): Promise<EffectivePlan> {
    // Only a live subscription (ACTIVE/TRIALING, inside its paid period) grants
    // the paid plan; past-due/canceled/incomplete/expired ones fall back to free.
    const subscription = await this.prisma.base.subscription.findFirst({
      where: {
        organizationId,
        status: { in: ["ACTIVE", "TRIALING"] },
        currentPeriodEnd: { gt: new Date() },
      },
      include: { plan: true },
    });
    if (subscription) {
      return { code: subscription.plan.code, limits: subscription.plan.limits };
    }
    // No live subscription → the free plan's limits (unlimited if it isn't seeded).
    const free = await this.prisma.base.plan.findFirst({ where: { code: "free" } });
    return { code: "free", limits: free?.limits ?? null };
  }
}
