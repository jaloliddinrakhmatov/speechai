import type { CallAnalysisResult, CallOutcome } from "@ovozai/contracts";

export type CallLanguage = "UZ" | "RU" | "EN";
export type TurnRole = "CALLER" | "AGENT" | "SYSTEM" | "TOOL";

/** What actually happened on the call, from server-side records (not the LLM). */
export interface CallFacts {
  booked: boolean;
  rescheduled: boolean;
  canceled: boolean;
  transferred: boolean;
  /** Names of LLM tools the agent invoked (`tool.invoked` events). */
  toolsInvoked: string[];
  /** Number of `tool.failed` events. */
  toolFailures: number;
}

export interface CallAnalysisInput {
  callId: string;
  language: CallLanguage;
  /** Final CallStatus (COMPLETED, TRANSFERRED, FAILED, …). */
  status: string;
  durationSec: number | null;
  endedReason: string | null;
  /** Customer name already on file (linked Customer), if any. */
  knownCustomerName: string | null;
  turns: Array<{ role: TurnRole; text: string }>;
  facts: CallFacts;
}

export interface CallAnalyzer {
  /** Provider id, e.g. "anthropic" | "local". */
  readonly name: string;
  /** Requested model id recorded with the result when the provider reports none. */
  readonly model: string;
  analyze(input: CallAnalysisInput): Promise<{ result: CallAnalysisResult; model: string }>;
}

/**
 * A terminal, non-retryable analysis failure (refusal, truncated or
 * schema-invalid output, a 4xx from the provider). The processor records it as
 * FAILED immediately instead of letting BullMQ retry.
 */
export class CallAnalysisRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CallAnalysisRejectedError";
  }
}

/** Outcome proven by server-side records, or null when the records are silent. */
export function groundTruthOutcome(facts: CallFacts, status: string): CallOutcome | null {
  if (facts.booked) return "BOOKED";
  if (facts.rescheduled) return "RESCHEDULED";
  if (facts.canceled) return "CANCELED";
  if (facts.transferred || status === "TRANSFERRED") return "TRANSFERRED";
  return null;
}

const EVIDENCE_OUTCOMES = new Set<CallOutcome>([
  "BOOKED",
  "RESCHEDULED",
  "CANCELED",
  "TRANSFERRED",
]);

/**
 * Reconcile the analyzer's outcome with the records: records win; an
 * evidence-requiring outcome (BOOKED/…/TRANSFERRED) the records don't back is
 * downgraded (UNRESOLVED for a booking-type request, else ANSWERED).
 */
export function reconcileOutcome(
  proposed: CallAnalysisResult,
  facts: CallFacts,
  status: string,
): CallOutcome {
  const truth = groundTruthOutcome(facts, status);
  if (truth) return truth;
  if (!EVIDENCE_OUTCOMES.has(proposed.outcome)) return proposed.outcome;
  return ["BOOKING", "RESCHEDULE", "CANCEL"].includes(proposed.intent) ? "UNRESOLVED" : "ANSWERED";
}
