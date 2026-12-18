import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@ovozai/database";
import { collectFacts, processCallAnalysisJob } from "./call-analysis-processor";
import { CallAnalysisRejectedError, LocalCallAnalyzer, type CallAnalyzer } from "./call-analysis";

const ORG = "11111111-1111-4111-8111-111111111111";
const CALL = "22222222-2222-4222-8222-222222222222";

function makePrisma() {
  return {
    call: { findFirst: vi.fn() },
    callAnalysis: { findFirst: vi.fn(), upsert: vi.fn().mockResolvedValue({}) },
    transcriptTurn: { findMany: vi.fn() },
    callEvent: { findMany: vi.fn() },
    appointment: { count: vi.fn() },
  };
}

describe("processCallAnalysisJob", () => {
  let prisma: ReturnType<typeof makePrisma>;
  const alerts = { send: vi.fn().mockResolvedValue(true) };

  beforeEach(() => {
    vi.clearAllMocks();
    prisma = makePrisma();
    prisma.call.findFirst.mockResolvedValue({
      id: CALL,
      organizationId: ORG,
      language: "UZ",
      status: "COMPLETED",
      durationSec: 50,
      endedReason: null,
      fromE164: "+998901234567",
      customer: null,
    });
    prisma.callAnalysis.findFirst.mockResolvedValue({ status: "PENDING" });
    prisma.transcriptTurn.findMany.mockResolvedValue([
      { role: "AGENT", text: "Assalomu alaykum" },
      { role: "CALLER", text: "Ertaga soat 10 ga yozilmoqchiman" },
    ]);
    prisma.callEvent.findMany.mockResolvedValue([
      { type: "tool.invoked", payload: { name: "book_appointment" } },
      { type: "appointment.booked", payload: { appointmentId: "a1" } },
    ]);
    prisma.appointment.count.mockResolvedValue(1);
  });

  const run = (analyzer: CallAnalyzer = new LocalCallAnalyzer(), force = false) =>
    processCallAnalysisJob(
      { prisma: prisma as unknown as PrismaClient, analyzer, alerts },
      { callId: CALL, organizationId: ORG, force },
    );

  it("analyses with org-scoped queries and upserts a DONE row", async () => {
    const result = await run();
    expect(result).toMatchObject({
      status: "DONE",
      outcome: "BOOKED",
      model: "local-heuristic-v1",
    });
    expect(prisma.call.findFirst.mock.calls[0]?.[0].where).toEqual({
      id: CALL,
      organizationId: ORG,
    });
    expect(prisma.transcriptTurn.findMany.mock.calls[0]?.[0].where).toEqual({
      organizationId: ORG,
      transcript: { callId: CALL },
    });
    const upsert = prisma.callAnalysis.upsert.mock.calls[0]?.[0];
    expect(upsert.where).toEqual({ callId: CALL });
    expect(upsert.create).toMatchObject({
      organizationId: ORG,
      callId: CALL,
      status: "DONE",
      outcome: "BOOKED",
    });
    expect(upsert.update.error).toBeNull();
    expect(alerts.send).not.toHaveBeenCalled();
  });

  it("is idempotent: skips an already-DONE analysis unless forced", async () => {
    prisma.callAnalysis.findFirst.mockResolvedValue({ status: "DONE" });
    expect(await run()).toEqual({ status: "SKIPPED", reason: "already_done" });
    expect(prisma.callAnalysis.upsert).not.toHaveBeenCalled();
    expect((await run(undefined, true)).status).toBe("DONE");
  });

  it("marks a call with no caller speech ABANDONED without calling the analyzer", async () => {
    prisma.transcriptTurn.findMany.mockResolvedValue([{ role: "AGENT", text: "Allo?" }]);
    prisma.callEvent.findMany.mockResolvedValue([]);
    prisma.appointment.count.mockResolvedValue(0);
    const analyzer = { name: "x", model: "x", analyze: vi.fn() };
    const result = await run(analyzer);
    expect(analyzer.analyze).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "DONE", outcome: "ABANDONED", model: "rules" });
    expect(prisma.callAnalysis.upsert.mock.calls[0]?.[0].update).toMatchObject({
      outcome: "ABANDONED",
      qualityScore: null,
      summary: null,
    });
  });

  it("overrides an unbacked outcome with the records", async () => {
    const analyzer: CallAnalyzer = {
      name: "fake",
      model: "fake-1",
      analyze: vi.fn().mockResolvedValue({
        model: "fake-1",
        result: {
          summary: "s",
          sentiment: "NEUTRAL",
          intent: "INFO",
          outcome: "ANSWERED",
          qualityScore: 80,
          customerName: null,
          followUpNeeded: false,
          followUpNote: null,
        },
      }),
    };
    expect(await run(analyzer)).toMatchObject({ outcome: "BOOKED" });
  });

  it("records a terminal analyzer rejection as FAILED without throwing", async () => {
    const analyzer: CallAnalyzer = {
      name: "fake",
      model: "fake-1",
      analyze: vi.fn().mockRejectedValue(new CallAnalysisRejectedError("refused")),
    };
    expect(await run(analyzer)).toEqual({ status: "FAILED", error: "refused" });
    expect(prisma.callAnalysis.upsert.mock.calls[0]?.[0].update).toMatchObject({
      status: "FAILED",
      error: "refused",
    });
  });

  it("rethrows retryable errors so BullMQ retries", async () => {
    const analyzer: CallAnalyzer = {
      name: "fake",
      model: "fake-1",
      analyze: vi.fn().mockRejectedValue(new Error("503")),
    };
    await expect(run(analyzer)).rejects.toThrow("503");
    expect(prisma.callAnalysis.upsert).not.toHaveBeenCalled();
  });

  it("sends one alert for a negative call that needs follow-up", async () => {
    prisma.transcriptTurn.findMany.mockResolvedValue([
      { role: "CALLER", text: "Juda yomon xizmat, shikoyat qilaman!" },
      { role: "AGENT", text: "Uzr" },
    ]);
    prisma.callEvent.findMany.mockResolvedValue([]);
    prisma.appointment.count.mockResolvedValue(0);
    const result = await run();
    expect(result).toMatchObject({ status: "DONE", alerted: true });
    expect(alerts.send).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG,
        callId: CALL,
        sentiment: "NEGATIVE",
        followUpNeeded: true,
      }),
    );
  });

  it("returns SKIPPED when the call no longer exists", async () => {
    prisma.call.findFirst.mockResolvedValue(null);
    expect(await run()).toEqual({ status: "SKIPPED", reason: "call_not_found" });
  });
});

describe("collectFacts", () => {
  it("reads outcome events and tool usage", () => {
    const facts = collectFacts(
      [
        { type: "tool.invoked", payload: { name: "cancel_appointment" } },
        { type: "appointment.canceled", payload: {} },
        { type: "tool.failed", payload: { name: "x" } },
        { type: "call.transferred", payload: {} },
      ],
      0,
    );
    expect(facts).toEqual({
      booked: false,
      rescheduled: false,
      canceled: true,
      transferred: true,
      toolsInvoked: ["cancel_appointment"],
      toolFailures: 1,
    });
    expect(collectFacts([], 2).booked).toBe(true);
  });
});
