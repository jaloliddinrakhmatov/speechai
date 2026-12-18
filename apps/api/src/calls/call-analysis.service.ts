import { Injectable } from "@nestjs/common";
import type { CallAnalysisRerunResponse } from "@ovozai/contracts";
import { Problems } from "../common/problem.exception";
import { toCallAnalysisDto } from "../common/mappers";
import { PrismaService } from "../prisma/prisma.service";
import { CallAnalysisQueue } from "./call-analysis.queue";

/**
 * Creates the PENDING CallAnalysis row and enqueues the jobs-worker. Rows are
 * written with the base client + explicit org (the tenant extension forbids
 * `upsert`, and the end-of-call trigger runs on the internal channel, outside a
 * request's tenant context).
 */
@Injectable()
export class CallAnalysisService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: CallAnalysisQueue,
  ) {}

  /** End-of-call trigger (internal channel). Leaves an existing analysis as-is. */
  async trigger(organizationId: string, callId: string): Promise<void> {
    await this.prisma.base.callAnalysis.upsert({
      where: { callId },
      update: {},
      create: { organizationId, callId, status: "PENDING" },
    });
    await this.queue.enqueue({ organizationId, callId });
  }

  /** Dashboard "Re-run analysis" for a call in the active org. */
  async rerun(organizationId: string, callId: string): Promise<CallAnalysisRerunResponse> {
    const call = await this.prisma.tenant.call.findFirst({
      where: { id: callId },
      select: { id: true },
    });
    if (!call) throw Problems.notFound("Call not found.");
    const analysis = await this.prisma.base.callAnalysis.upsert({
      where: { callId },
      update: { status: "PENDING", error: null },
      create: { organizationId, callId, status: "PENDING" },
    });
    try {
      await this.queue.enqueue({ organizationId, callId, force: true });
    } catch {
      throw Problems.conflict("The job queue is unavailable; try again shortly.");
    }
    return { queued: true, analysis: toCallAnalysisDto(analysis) };
  }
}
