import { describe, expect, it, vi } from "vitest";
import type { EmbeddingProvider } from "@ovozai/integrations";
import type { AuditService } from "../audit/audit.service";
import type { PlanLimitsService } from "../billing/plan-limits.service";
import type { CallAnalysisService } from "../calls/call-analysis.service";
import { Problems } from "../common/problem.exception";
import type { IntegrationsService } from "../integrations/integrations.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { WebhooksService } from "../webhooks/webhooks.service";
import { InternalService } from "./internal.service";

describe("InternalService.createCall minute quota", () => {
  function build(assertWithinCallQuota: ReturnType<typeof vi.fn>) {
    const create = vi.fn();
    const prisma = {
      base: {
        agent: {
          findFirst: vi.fn().mockResolvedValue({
            id: "agent-1",
            organizationId: "org-1",
            defaultLanguage: "UZ",
            config: null,
          }),
        },
        customer: { findFirst: vi.fn().mockResolvedValue(null) },
        call: { create },
      },
    } as unknown as PrismaService;
    const service = new InternalService(
      prisma,
      { record: vi.fn() } as unknown as AuditService,
      {} as WebhooksService,
      {} as IntegrationsService,
      {} as NotificationsService,
      {} as EmbeddingProvider,
      {} as CallAnalysisService,
      { assertWithinCallQuota } as unknown as PlanLimitsService,
    );
    return { service, create };
  }

  it("refuses before creating the call when the quota is used up", async () => {
    const assert = vi.fn().mockRejectedValue(Problems.quotaExceeded("used up"));
    const { service, create } = build(assert);
    await expect(
      service.createCall({ agentId: "agent-1", direction: "INBOUND" }),
    ).rejects.toMatchObject({
      code: "quota_exceeded",
    });
    expect(assert).toHaveBeenCalledWith("org-1");
    expect(create).not.toHaveBeenCalled();
  });
});
