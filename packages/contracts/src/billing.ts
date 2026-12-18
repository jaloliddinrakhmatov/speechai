import { z } from "zod";
import { usageMetricSchema } from "./call";

export const subscriptionStatusSchema = z.enum([
  "TRIALING",
  "ACTIVE",
  "PAST_DUE",
  "CANCELED",
  "INCOMPLETE",
]);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

export const planDtoSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  priceCents: z.number().int(),
  currency: z.string(),
  limits: z.record(z.string(), z.unknown()).nullable(),
  active: z.boolean(),
});
export type PlanDto = z.infer<typeof planDtoSchema>;

export const subscriptionDtoSchema = z.object({
  id: z.uuid(),
  organizationId: z.uuid(),
  planId: z.uuid(),
  planCode: z.string(),
  status: subscriptionStatusSchema,
  currentPeriodStart: z.string(),
  currentPeriodEnd: z.string(),
  createdAt: z.string(),
});
export type SubscriptionDto = z.infer<typeof subscriptionDtoSchema>;

export const createSubscriptionRequestSchema = z.object({
  planCode: z.string().min(1).max(100),
});
export type CreateSubscriptionRequest = z.infer<typeof createSubscriptionRequestSchema>;

export const usageSummaryItemSchema = z.object({
  metric: usageMetricSchema,
  periodKey: z.string(),
  quantity: z.number(),
  rawCount: z.number().int(),
});
export type UsageSummaryItem = z.infer<typeof usageSummaryItemSchema>;

export const usageSummaryResponseSchema = z.object({
  periodKey: z.string(),
  items: z.array(usageSummaryItemSchema),
});
export type UsageSummaryResponse = z.infer<typeof usageSummaryResponseSchema>;

/**
 * Monthly call-minute quota status (`GET /billing/quota`). A plan opts into a
 * hard monthly cap with `limits.callMinutesQuota`; plans without it are
 * unlimited (`limitMinutes: null`). The month runs in the org's timezone.
 */
export const callMinutesQuotaSchema = z.object({
  planCode: z.string(),
  limitMinutes: z.number().nullable(),
  usedMinutes: z.number(),
  remainingMinutes: z.number().nullable(),
  exceeded: z.boolean(),
  periodStart: z.string(),
  /** When the quota resets: the 1st of next month, 00:00 in `timezone`. */
  resetsAt: z.string(),
  timezone: z.string(),
});
export type CallMinutesQuota = z.infer<typeof callMinutesQuotaSchema>;

/**
 * What a voice channel should say when a call is refused because the org's
 * monthly minute quota is used up (problem code `quota_exceeded`).
 */
export const QUOTA_EXCEEDED_SPOKEN_MESSAGE = {
  UZ: "Kechirasiz, hozir qo‘ng‘iroqni qabul qila olmaymiz. Iltimos, keyinroq qayta qo‘ng‘iroq qiling.",
  RU: "Извините, сейчас мы не можем принять звонок. Пожалуйста, перезвоните позже.",
  EN: "Sorry, we can't take your call right now. Please call back later.",
} as const;
