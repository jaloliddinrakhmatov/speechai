import { z } from "zod";

/** Platform-wide, aggregate-only totals for the public landing page (`GET /public/stats`). */
export const publicStatsResponseSchema = z.object({
  callsHandled: z.number().int(),
  minutesTalked: z.number().int(),
  appointmentsBooked: z.number().int(),
  languagesServed: z.number().int(),
  generatedAt: z.string(),
});
export type PublicStatsResponse = z.infer<typeof publicStatsResponseSchema>;

/**
 * Minimum handled calls before the landing page shows the live numbers, so a
 * fresh install doesn't advertise "3 calls handled".
 */
export const PUBLIC_STATS_MIN_CALLS = 100;

/** Whether the totals are large enough to be worth showing publicly. */
export function shouldShowPublicStats(stats: PublicStatsResponse | null | undefined): boolean {
  return Boolean(stats && stats.callsHandled >= PUBLIC_STATS_MIN_CALLS && stats.minutesTalked > 0);
}
