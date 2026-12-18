/**
 * Monthly call-minute quota (pure helpers; unit-tested in `quota.spec.ts`).
 *
 * A plan opts into a HARD monthly cap with `Plan.limits.callMinutesQuota`
 * (minutes, ≥ 0). Plans without it are unlimited — `includedMinutes` on paid
 * plans is an allowance for billing, not a cap. Usage is the sum of the org's
 * `CALL_MINUTES` UsageRecords in the current org-local calendar month.
 */

/** The hard monthly cap in minutes, or null when the plan has none (unlimited). */
export function readCallMinutesQuota(limits: unknown): number | null {
  if (typeof limits !== "object" || limits === null) return null;
  const raw = (limits as Record<string, unknown>).callMinutesQuota;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

export interface QuotaEvaluation {
  remainingMinutes: number | null;
  exceeded: boolean;
}

/**
 * A call may start while used < limit (a call already in progress is allowed to
 * finish; its minutes count when it ends). `limit === null` → unlimited.
 */
export function evaluateQuota(limitMinutes: number | null, usedMinutes: number): QuotaEvaluation {
  if (limitMinutes === null) return { remainingMinutes: null, exceeded: false };
  const remaining = Math.max(0, limitMinutes - usedMinutes);
  return {
    remainingMinutes: Math.round(remaining * 100) / 100,
    exceeded: usedMinutes >= limitMinutes,
  };
}

/** Human-readable refusal for the problem+json `detail`. */
export function quotaExceededDetail(
  limitMinutes: number,
  resetsAt: Date,
  timezone: string,
): string {
  const when = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(resetsAt);
  return `Your plan's monthly limit of ${limitMinutes} call minutes is used up. It resets on ${when}; upgrade your plan to keep taking calls now.`;
}
