import { z } from "zod";

/** Lifecycle of a post-call AI analysis. */
export const callAnalysisStatusSchema = z.enum(["PENDING", "DONE", "FAILED"]);
export type CallAnalysisStatus = z.infer<typeof callAnalysisStatusSchema>;

export const callSentimentSchema = z.enum(["POSITIVE", "NEUTRAL", "NEGATIVE"]);
export type CallSentiment = z.infer<typeof callSentimentSchema>;

/** What the caller primarily wanted. */
export const callIntentSchema = z.enum([
  "BOOKING",
  "PRICE_INQUIRY",
  "INFO",
  "RESCHEDULE",
  "CANCEL",
  "COMPLAINT",
  "OTHER",
]);
export type CallIntent = z.infer<typeof callIntentSchema>;

/** How the call ended from the business's point of view. */
export const callOutcomeSchema = z.enum([
  "BOOKED",
  "RESCHEDULED",
  "CANCELED",
  "ANSWERED",
  "TRANSFERRED",
  "UNRESOLVED",
  "ABANDONED",
]);
export type CallOutcome = z.infer<typeof callOutcomeSchema>;

/**
 * The structured result an analyzer (Claude or the local heuristic) must
 * produce. Also used as the Claude structured-output schema, so keep it flat and
 * free of exotic constraints; numeric bounds are re-checked here after parsing.
 */
export const callAnalysisResultSchema = z
  .object({
    summary: z
      .string()
      .min(1)
      .max(600)
      .describe("1-2 sentence summary of the call, written in the call's language."),
    sentiment: callSentimentSchema.describe("The caller's overall sentiment."),
    intent: callIntentSchema.describe("What the caller primarily wanted."),
    outcome: callOutcomeSchema.describe("How the call ended for the business."),
    qualityScore: z
      .number()
      .int()
      .min(0)
      .max(100)
      .describe("0-100: how well the AI agent handled the call."),
    customerName: z
      .string()
      .max(120)
      .nullable()
      .describe("The caller's name if they stated it, else null."),
    followUpNeeded: z
      .boolean()
      .describe("True if a human should contact the caller after this call."),
    followUpNote: z
      .string()
      .max(300)
      .nullable()
      .describe("Short reason/next step when followUpNeeded is true, else null."),
  })
  .strict();
export type CallAnalysisResult = z.infer<typeof callAnalysisResultSchema>;

/** Public shape of a call's analysis (call detail endpoint). */
export const callAnalysisDtoSchema = z.object({
  id: z.uuid(),
  callId: z.uuid(),
  status: callAnalysisStatusSchema,
  summary: z.string().nullable(),
  sentiment: callSentimentSchema.nullable(),
  intent: callIntentSchema.nullable(),
  outcome: callOutcomeSchema.nullable(),
  qualityScore: z.number().int().nullable(),
  customerName: z.string().nullable(),
  followUpNeeded: z.boolean(),
  followUpNote: z.string().nullable(),
  model: z.string().nullable(),
  error: z.string().nullable(),
  analyzedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CallAnalysisDto = z.infer<typeof callAnalysisDtoSchema>;

/** Response of `POST /calls/:id/analysis` (re-run). */
export const callAnalysisRerunResponseSchema = z.object({
  queued: z.literal(true),
  analysis: callAnalysisDtoSchema,
});
export type CallAnalysisRerunResponse = z.infer<typeof callAnalysisRerunResponseSchema>;
