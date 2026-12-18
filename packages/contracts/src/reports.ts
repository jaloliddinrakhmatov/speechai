import { z } from "zod";

/** Longest range `GET /reports/overview` accepts, in days. */
export const REPORTS_MAX_RANGE_DAYS = 366;
/** Default range when `from`/`to` are omitted, in days (ending today, org-local). */
export const REPORTS_DEFAULT_RANGE_DAYS = 30;
/** How many follow-ups the overview lists. */
export const REPORTS_FOLLOW_UP_LIMIT = 10;

/**
 * A report boundary: an org-local calendar date (`YYYY-MM-DD`; `from` = start
 * of that day, `to` = end of that day, inclusive) or an exact ISO-8601 instant.
 */
const reportBoundarySchema = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);

export const reportsOverviewQuerySchema = z.object({
  from: reportBoundarySchema.optional(),
  to: reportBoundarySchema.optional(),
});
export type ReportsOverviewQuery = z.infer<typeof reportsOverviewQuerySchema>;

/**
 * A KPI with its value for the selected period and the previous period of the
 * same length. `delta` = value − previous (absolute; percentage points for
 * rates); `deltaPct` = relative change (null when previous is 0/null).
 */
export const reportKpiSchema = z.object({
  value: z.number().nullable(),
  previous: z.number().nullable(),
  delta: z.number().nullable(),
  deltaPct: z.number().nullable(),
});
export type ReportKpi = z.infer<typeof reportKpiSchema>;

export const reportKpisSchema = z.object({
  totalCalls: reportKpiSchema,
  /** Share (0–1) of calls that were answered/completed/transferred. */
  answerRate: reportKpiSchema,
  avgDurationSec: reportKpiSchema,
  /** Appointments booked on calls in the period. */
  bookings: reportKpiSchema,
  /** Share (0–1) of calls that produced at least one appointment. */
  bookingConversion: reportKpiSchema,
  transfers: reportKpiSchema,
  /** Average AI quality score (0–100) of analysed calls. */
  avgQualityScore: reportKpiSchema,
  /** Share (0–1) of analysed calls with NEGATIVE caller sentiment. */
  negativeSentimentShare: reportKpiSchema,
  followUpsNeeded: reportKpiSchema,
});
export type ReportKpis = z.infer<typeof reportKpisSchema>;

export const reportSeriesPointSchema = z.object({
  /** Org-local calendar date, `YYYY-MM-DD`. */
  date: z.string(),
  calls: z.number().int(),
  bookings: z.number().int(),
  avgQuality: z.number().nullable(),
  positive: z.number().int(),
  neutral: z.number().int(),
  negative: z.number().int(),
});
export type ReportSeriesPoint = z.infer<typeof reportSeriesPointSchema>;

export const reportBucketSchema = z.object({ key: z.string(), count: z.number().int() });
export type ReportBucket = z.infer<typeof reportBucketSchema>;

export const reportDistributionsSchema = z.object({
  outcome: z.array(reportBucketSchema),
  intent: z.array(reportBucketSchema),
  sentiment: z.array(reportBucketSchema),
  language: z.array(reportBucketSchema),
  /** Present only when calls carry a `channel` (e.g. VOICE / TELEGRAM). */
  channel: z.array(reportBucketSchema).nullable(),
});
export type ReportDistributions = z.infer<typeof reportDistributionsSchema>;

export const reportFollowUpSchema = z.object({
  callId: z.uuid(),
  startedAt: z.string(),
  fromE164: z.string().nullable(),
  customerName: z.string().nullable(),
  followUpNote: z.string().nullable(),
  sentiment: z.string().nullable(),
  intent: z.string().nullable(),
  outcome: z.string().nullable(),
  qualityScore: z.number().int().nullable(),
  language: z.string(),
});
export type ReportFollowUp = z.infer<typeof reportFollowUpSchema>;

export const reportsOverviewResponseSchema = z.object({
  range: z.object({
    from: z.string(),
    /** Exclusive end instant. */
    to: z.string(),
    timezone: z.string(),
    days: z.number().int(),
  }),
  previousRange: z.object({ from: z.string(), to: z.string() }),
  kpis: reportKpisSchema,
  series: z.array(reportSeriesPointSchema),
  distributions: reportDistributionsSchema,
  /** 7×24 call counts: rows = weekday (0 = Monday … 6 = Sunday), cols = local hour. */
  heatmap: z.array(z.array(z.number().int())),
  followUps: z.array(reportFollowUpSchema),
});
export type ReportsOverviewResponse = z.infer<typeof reportsOverviewResponseSchema>;
