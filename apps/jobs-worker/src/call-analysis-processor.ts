import type { CallAnalysisJob, CallAnalysisResult } from "@ovozai/contracts";
import type { PrismaClient } from "@ovozai/database";
import {
  CallAnalysisRejectedError,
  reconcileOutcome,
  type CallAnalysisInput,
  type CallAnalyzer,
  type CallFacts,
  type CallLanguage,
  type TurnRole,
} from "./call-analysis";
import { needsAlert, type CallAlertSender } from "./telegram-alerts";

export interface CallAnalysisProcessorDeps {
  prisma: PrismaClient;
  analyzer: CallAnalyzer;
  /** Telegram (or other) alert sink for calls that need attention; optional. */
  alerts?: CallAlertSender | null;
}

export type CallAnalysisJobResult =
  | { status: "SKIPPED"; reason: "call_not_found" | "already_done" }
  | { status: "DONE"; outcome: string; model: string; alerted: boolean }
  | { status: "FAILED"; error: string };

/** Model id recorded when no LLM ran (no caller speech → ABANDONED). */
export const RULES_MODEL = "rules";

/** Derive what happened from server-side records (events + linked appointments). */
export function collectFacts(
  events: Array<{ type: string; payload: unknown }>,
  bookedAppointments: number,
): CallFacts {
  const types = new Set(events.map((e) => e.type));
  const toolsInvoked = events
    .filter((e) => e.type === "tool.invoked")
    .map((e) => (e.payload as { name?: unknown } | null)?.name)
    .filter((n): n is string => typeof n === "string");
  return {
    booked: types.has("appointment.booked") || bookedAppointments > 0,
    rescheduled: types.has("appointment.rescheduled"),
    canceled: types.has("appointment.canceled"),
    transferred: types.has("call.transferred"),
    toolsInvoked,
    toolFailures: events.filter((e) => e.type === "tool.failed").length,
  };
}

/**
 * Analyse one finished call and upsert its CallAnalysis (base client, explicit
 * organizationId — the worker runs outside any tenant context).
 *
 * Idempotent: an already-DONE analysis is skipped unless `job.force`. Calls with
 * no caller speech are marked ABANDONED without calling the LLM. A terminal
 * analyzer failure (CallAnalysisRejectedError) is recorded as FAILED and not
 * retried; any other error propagates so BullMQ retries with backoff (the
 * worker marks FAILED on the final attempt).
 */
export async function processCallAnalysisJob(
  deps: CallAnalysisProcessorDeps,
  job: CallAnalysisJob,
): Promise<CallAnalysisJobResult> {
  const { prisma, analyzer } = deps;
  const { callId, organizationId } = job;

  const call = await prisma.call.findFirst({
    where: { id: callId, organizationId },
    include: { customer: { select: { name: true } } },
  });
  if (!call) return { status: "SKIPPED", reason: "call_not_found" };

  const existing = await prisma.callAnalysis.findFirst({
    where: { callId, organizationId },
    select: { status: true },
  });
  if (existing?.status === "DONE" && !job.force)
    return { status: "SKIPPED", reason: "already_done" };

  const [turns, events, bookedAppointments] = await Promise.all([
    prisma.transcriptTurn.findMany({
      where: { organizationId, transcript: { callId } },
      orderBy: { startMs: "asc" },
      select: { role: true, text: true },
    }),
    prisma.callEvent.findMany({
      where: { callId, organizationId },
      orderBy: { occurredAt: "asc" },
      select: { type: true, payload: true },
    }),
    prisma.appointment.count({ where: { callId, organizationId } }),
  ]);

  const input: CallAnalysisInput = {
    callId,
    language: call.language as CallLanguage,
    status: call.status,
    durationSec: call.durationSec,
    endedReason: call.endedReason,
    knownCustomerName: call.customer?.name ?? null,
    turns: turns.map((t) => ({ role: t.role as TurnRole, text: t.text })),
    facts: collectFacts(events, bookedAppointments),
  };

  const hasCallerSpeech = input.turns.some((t) => t.role === "CALLER" && t.text.trim());
  let result: CallAnalysisResult;
  let qualityScore: number | null;
  let model: string;

  if (!hasCallerSpeech) {
    result = {
      summary: "—",
      sentiment: "NEUTRAL",
      intent: "OTHER",
      outcome: "ABANDONED",
      qualityScore: 0,
      customerName: input.knownCustomerName,
      followUpNeeded: false,
      followUpNote: null,
    };
    qualityScore = null; // nothing to judge
    model = RULES_MODEL;
    if (input.facts.transferred || call.status === "TRANSFERRED") result.outcome = "TRANSFERRED";
  } else {
    try {
      const analysed = await analyzer.analyze(input);
      result = analysed.result;
      model = analysed.model;
      qualityScore = result.qualityScore;
    } catch (error) {
      if (!(error instanceof CallAnalysisRejectedError)) throw error;
      await prisma.callAnalysis.upsert({
        where: { callId },
        update: { status: "FAILED", error: error.message, model: analyzer.model },
        create: {
          organizationId,
          callId,
          status: "FAILED",
          error: error.message,
          model: analyzer.model,
        },
      });
      return { status: "FAILED", error: error.message };
    }
    result.outcome = reconcileOutcome(result, input.facts, call.status);
  }

  const data = {
    status: "DONE" as const,
    summary: hasCallerSpeech ? result.summary : null,
    sentiment: result.sentiment,
    intent: result.intent,
    outcome: result.outcome,
    qualityScore,
    customerName: result.customerName,
    followUpNeeded: result.followUpNeeded,
    followUpNote: result.followUpNote,
    model,
    error: null,
    analyzedAt: new Date(),
  };
  await prisma.callAnalysis.upsert({
    where: { callId },
    update: data,
    create: { organizationId, callId, ...data },
  });

  // Alert once: on the first successful analysis of the call.
  let alerted = false;
  if (deps.alerts && hasCallerSpeech && existing?.status !== "DONE" && needsAlert(data)) {
    alerted = await deps.alerts
      .send({
        organizationId,
        callId,
        callerPhone: call.fromE164,
        customerName: data.customerName,
        summary: data.summary,
        sentiment: data.sentiment,
        qualityScore: data.qualityScore,
        followUpNeeded: data.followUpNeeded,
        followUpNote: data.followUpNote,
      })
      .catch((error: unknown) => {
        console.warn(
          "[jobs-worker] call alert failed: %s",
          error instanceof Error ? error.message : String(error),
        );
        return false;
      });
  }

  return { status: "DONE", outcome: result.outcome, model, alerted };
}
