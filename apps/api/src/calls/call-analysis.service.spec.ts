import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service";
import type { CallAnalysisQueue } from "./call-analysis.queue";
import { CallAnalysisService } from "./call-analysis.service";

const ORG = "11111111-1111-4111-8111-111111111111";
const CALL = "22222222-2222-4222-8222-222222222222";

describe("CallAnalysisService", () => {
  const now = new Date();
  const row = {
    id: "33333333-3333-4333-8333-333333333333",
    organizationId: ORG,
    callId: CALL,
    status: "PENDING",
    summary: null,
    sentiment: null,
    intent: null,
    outcome: null,
    qualityScore: null,
    customerName: null,
    followUpNeeded: false,
    followUpNote: null,
    model: null,
    error: null,
    analyzedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  const base = { callAnalysis: { upsert: vi.fn().mockResolvedValue(row) } };
  const tenant = { call: { findFirst: vi.fn() } };
  const queue = { enqueue: vi.fn().mockResolvedValue(undefined) };
  const service = new CallAnalysisService(
    { base, tenant } as unknown as PrismaService,
    queue as unknown as CallAnalysisQueue,
  );

  beforeEach(() => vi.clearAllMocks());

  it("trigger creates a PENDING row without clobbering an existing one, then enqueues", async () => {
    await service.trigger(ORG, CALL);
    expect(base.callAnalysis.upsert).toHaveBeenCalledWith({
      where: { callId: CALL },
      update: {},
      create: { organizationId: ORG, callId: CALL, status: "PENDING" },
    });
    expect(queue.enqueue).toHaveBeenCalledWith({ organizationId: ORG, callId: CALL });
  });

  it("rerun resets to PENDING and enqueues a forced job for a call in the org", async () => {
    tenant.call.findFirst.mockResolvedValue({ id: CALL });
    const res = await service.rerun(ORG, CALL);
    expect(res.queued).toBe(true);
    expect(res.analysis.status).toBe("PENDING");
    expect(base.callAnalysis.upsert.mock.calls[0]?.[0].update).toEqual({
      status: "PENDING",
      error: null,
    });
    expect(queue.enqueue).toHaveBeenCalledWith({ organizationId: ORG, callId: CALL, force: true });
  });

  it("rerun 404s for a call outside the tenant", async () => {
    tenant.call.findFirst.mockResolvedValue(null);
    await expect(service.rerun(ORG, CALL)).rejects.toMatchObject({ status: 404 });
    expect(queue.enqueue).not.toHaveBeenCalled();
  });
});
