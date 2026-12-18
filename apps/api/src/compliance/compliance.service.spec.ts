import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageProvider } from "@ovozai/integrations";
import type { AuditService } from "../audit/audit.service";
import type { UserPrincipal } from "../common/principal.types";
import type { PrismaService } from "../prisma/prisma.service";
import { ComplianceService } from "./compliance.service";
import type { RetentionQueue } from "./retention.queue";

describe("ComplianceService.eraseCustomer", () => {
  const tenant = {
    customer: { findFirst: vi.fn(), updateMany: vi.fn() },
    call: { findMany: vi.fn(), updateMany: vi.fn() },
    transcript: { findMany: vi.fn(), deleteMany: vi.fn() },
    transcriptTurn: { deleteMany: vi.fn() },
    callAnalysis: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    appointment: { findMany: vi.fn(), updateMany: vi.fn() },
    notification: { updateMany: vi.fn() },
  };
  const prisma = { tenant } as unknown as PrismaService;
  const audit = { record: vi.fn() };
  const storage = { delete: vi.fn() } as unknown as StorageProvider;
  const service = new ComplianceService(
    prisma,
    audit as unknown as AuditService,
    {} as RetentionQueue,
    storage,
  );
  const principal: UserPrincipal = {
    type: "user",
    userId: "u1",
    sessionId: "s1",
    organizationId: "org-1",
    role: "OWNER",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    tenant.call.findMany.mockResolvedValue([
      { id: "linked-call", recordingObjectKey: null },
      { id: "unlinked-call", recordingObjectKey: "rec/1.wav" },
    ]);
    tenant.transcript.findMany.mockResolvedValue([]);
    tenant.transcript.deleteMany.mockResolvedValue({ count: 0 });
    tenant.call.updateMany.mockResolvedValue({ count: 2 });
    tenant.appointment.findMany.mockResolvedValue([{ id: "a1" }, { id: "a2" }]);
    tenant.appointment.updateMany.mockResolvedValue({ count: 2 });
    tenant.notification.updateMany.mockResolvedValue({ count: 3 });
  });

  it("selects calls linked to the customer OR from the customer's number", async () => {
    tenant.customer.findFirst.mockResolvedValue({ id: "c1", phoneE164: "+998901234567" });

    const result = await service.eraseCustomer(principal, { customerId: "c1" }, { ip: "1.2.3.4" });

    expect(tenant.call.findMany.mock.calls[0]![0].where).toEqual({
      OR: [{ customerId: "c1" }, { fromE164: "+998901234567" }],
    });
    expect(tenant.call.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: { in: ["linked-call", "unlinked-call"] } },
      data: { fromE164: null, recordingObjectKey: null, customerId: null, externalRef: null },
    });
    expect(storage.delete).toHaveBeenCalledWith("rec/1.wav");
    expect(result.redactedCalls).toBe(2);
  });

  it("does not match by phone for the no-caller-ID placeholder", async () => {
    tenant.customer.findFirst.mockResolvedValue({ id: "c2", phoneE164: "+000000000000" });
    await service.eraseCustomer(principal, { customerId: "c2" }, { ip: "1.2.3.4" });
    expect(tenant.call.findMany.mock.calls[0]![0].where).toEqual({ customerId: "c2" });
  });

  it("scrubs appointment free text and linked notifications, and audits it", async () => {
    tenant.customer.findFirst.mockResolvedValue({ id: "c1", phoneE164: "+998901234567" });
    await service.eraseCustomer(principal, { customerId: "c1" }, { ip: "1.2.3.4" });

    expect(tenant.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["a1", "a2"] } },
      data: { title: "[erased]", notes: null },
    });
    expect(tenant.notification.updateMany.mock.calls[0]![0].where.OR).toEqual([
      { metadata: { path: ["appointmentId"], equals: "a1" } },
      { metadata: { path: ["appointmentId"], equals: "a2" } },
    ]);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "customer.erased",
        metadata: expect.objectContaining({ redactedAppointments: 2, redactedNotifications: 3 }),
      }),
    );
  });
});
