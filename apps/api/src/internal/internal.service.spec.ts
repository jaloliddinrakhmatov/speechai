import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmbeddingProvider } from "@ovozai/integrations";
import type { AuditService } from "../audit/audit.service";
import type { CallAnalysisService } from "../calls/call-analysis.service";
import type { IntegrationsService } from "../integrations/integrations.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { WebhooksService } from "../webhooks/webhooks.service";
import { InternalService, PLACEHOLDER_PHONE } from "./internal.service";

const ORG = "org-1";
const CALL_ID = "call-1";

/** A future, hour-aligned slot (the default policy is always-open, 30-min slots). */
function futureSlot(): string {
  const d = new Date(Date.now() + 2 * 86_400_000);
  d.setUTCHours(10, 0, 0, 0);
  return d.toISOString();
}

describe("InternalService booking", () => {
  const tx = {
    $executeRaw: vi.fn(),
    appointment: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    customer: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    call: { update: vi.fn() },
  };
  const base = {
    ...tx,
    call: { findFirst: vi.fn(), update: vi.fn() },
    callEvent: { create: vi.fn().mockResolvedValue({}) },
    agent: { findFirst: vi.fn() },
    appointment: { ...tx.appointment, updateMany: vi.fn() },
    $transaction: vi.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const prisma = { base } as unknown as PrismaService;
  const audit = { record: vi.fn() } as unknown as AuditService;
  const webhooks = { dispatch: vi.fn().mockResolvedValue(undefined) } as unknown as WebhooksService;
  const integrations = {
    syncAppointmentToCalendar: vi.fn().mockResolvedValue(null),
  } as unknown as IntegrationsService;
  const notifications = {
    dispatch: vi.fn().mockResolvedValue(undefined),
  } as unknown as NotificationsService;
  const embedder = {} as EmbeddingProvider;
  const callAnalysis = {
    trigger: vi.fn().mockResolvedValue(undefined),
  } as unknown as CallAnalysisService;

  const service = new InternalService(
    prisma,
    audit,
    webhooks,
    integrations,
    notifications,
    embedder,
    callAnalysis,
  );

  function givenCall(overrides: Record<string, unknown> = {}) {
    base.call.findFirst.mockResolvedValue({
      id: CALL_ID,
      organizationId: ORG,
      agentId: "agent-1",
      customerId: null,
      fromE164: null,
      status: "IN_PROGRESS",
      language: "EN",
      ...overrides,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    base.agent.findFirst.mockResolvedValue({ config: null });
    tx.appointment.findMany.mockResolvedValue([]);
    tx.appointment.create.mockImplementation(({ data }: { data: { startsAt: Date } }) =>
      Promise.resolve({ id: "appt-1", status: "PENDING", startsAt: data.startsAt }),
    );
    tx.customer.create.mockResolvedValue({ id: "new-customer" });
  });

  it("never matches an existing customer by the LLM-supplied phone (no caller ID)", async () => {
    givenCall({ fromE164: null });
    // A victim's customer record exists with this number — it must not be touched.
    tx.customer.findFirst.mockResolvedValue({ id: "victim", name: "Victim" });

    const res = await service.bookAppointment(CALL_ID, {
      title: "Haircut",
      startsAt: futureSlot(),
      customerName: "Mallory",
      phone: "+998901234567",
    });

    expect(res.booked).toBe(true);
    expect(res.customerId).toBe("new-customer");
    expect(tx.customer.findFirst).not.toHaveBeenCalled();
    expect(tx.customer.update).not.toHaveBeenCalled();
    expect(tx.customer.updateMany).not.toHaveBeenCalled();
    expect(tx.customer.create).toHaveBeenCalledWith({
      data: { organizationId: ORG, phoneE164: "+998901234567", name: "Mallory" },
    });
    expect(tx.call.update).toHaveBeenCalledWith({
      where: { id: CALL_ID },
      data: { customerId: "new-customer" },
    });
  });

  it("matches only by the carrier caller ID, ignoring a different stated phone", async () => {
    givenCall({ fromE164: "+998911111111" });
    tx.customer.findFirst.mockResolvedValue({ id: "caller", name: "Ali" });

    const res = await service.bookAppointment(CALL_ID, {
      title: "Haircut",
      startsAt: futureSlot(),
      phone: "+998902222222",
    });

    expect(res.customerId).toBe("caller");
    expect(tx.customer.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.customer.findFirst.mock.calls[0]![0].where.phoneE164).toBe("+998911111111");
    expect(tx.customer.create).not.toHaveBeenCalled();
  });

  it("uses the placeholder phone when there is neither caller ID nor a stated phone", async () => {
    givenCall();
    await service.bookAppointment(CALL_ID, { title: "Haircut", startsAt: futureSlot() });
    expect(tx.customer.create.mock.calls[0]![0].data.phoneE164).toBe(PLACEHOLDER_PHONE);
  });

  it("checks and inserts under a per-org advisory lock inside one transaction", async () => {
    givenCall();
    await service.bookAppointment(CALL_ID, { title: "Haircut", startsAt: futureSlot() });
    expect(base.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [sql, orgParam] = tx.$executeRaw.mock.calls[0]! as [TemplateStringsArray, string];
    expect(sql.join("?")).toContain("pg_advisory_xact_lock");
    expect(orgParam).toBe(ORG);
    // Capacity is counted per agent (plus unassigned appointments).
    expect(tx.appointment.findMany.mock.calls[0]![0].where.OR).toEqual([
      { agentId: "agent-1" },
      { agentId: null },
    ]);
  });

  it("stores endsAt from the checked duration, not the explicit end", async () => {
    givenCall();
    const startsAt = futureSlot();
    const farEnd = new Date(new Date(startsAt).getTime() + 5 * 3_600_000).toISOString();
    const res = await service.bookAppointment(CALL_ID, {
      title: "Haircut",
      startsAt,
      endsAt: farEnd,
      durationMinutes: 30,
    });
    const stored = tx.appointment.create.mock.calls[0]![0].data as { endsAt: Date };
    expect(stored.endsAt.getTime() - new Date(startsAt).getTime()).toBe(30 * 60_000);
    expect(res.endsAt).toBe(stored.endsAt.toISOString());
  });

  it("rejects an end at or before the start with 422", async () => {
    givenCall();
    const startsAt = futureSlot();
    await expect(
      service.bookAppointment(CALL_ID, { title: "Haircut", startsAt, endsAt: startsAt }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("refuses tools on an ended call", async () => {
    for (const status of ["COMPLETED", "FAILED", "TRANSFERRED"]) {
      givenCall({ status });
      await expect(
        service.bookAppointment(CALL_ID, { title: "Haircut", startsAt: futureSlot() }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(service.cancelAppointment(CALL_ID, {})).rejects.toMatchObject({ status: 409 });
    }
    expect(base.$transaction).not.toHaveBeenCalled();
  });

  it("an explicit appointmentId must belong to the call's customer", async () => {
    givenCall({ customerId: "caller" });
    base.appointment.findFirst.mockResolvedValue(null);
    const res = await service.cancelAppointment(CALL_ID, { appointmentId: "someone-elses" });
    expect(res).toEqual({ canceled: false, reason: "not_found" });
    expect(base.appointment.findFirst.mock.calls[0]![0].where).toMatchObject({
      id: "someone-elses",
      organizationId: ORG,
      customerId: "caller",
    });
    expect(base.appointment.updateMany).not.toHaveBeenCalled();
  });

  it("an explicit appointmentId on a call with no customer resolves to nothing", async () => {
    givenCall({ customerId: null, fromE164: null });
    const res = await service.cancelAppointment(CALL_ID, { appointmentId: "any" });
    expect(res).toEqual({ canceled: false, reason: "not_found" });
    expect(base.appointment.findFirst).not.toHaveBeenCalled();
  });

  it("records a server-side outcome event + agent-sourced notification on a booking", async () => {
    givenCall({ fromE164: "+998901234567" });
    tx.customer.findFirst.mockResolvedValue({ id: "cust-1", name: null });
    const res = await service.bookAppointment(CALL_ID, {
      title: "Haircut",
      startsAt: futureSlot(),
    });
    expect(res.booked).toBe(true);
    expect(base.callEvent.create.mock.calls[0]![0].data).toMatchObject({
      callId: CALL_ID,
      organizationId: ORG,
      type: "appointment.booked",
      payload: { appointmentId: "appt-1" },
    });
    expect(notifications.dispatch).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({
        event: "appointment.created",
        metadata: expect.objectContaining({ appointmentId: "appt-1", source: "agent" }),
      }),
    );
  });
});

describe("InternalService end-of-call + transfer", () => {
  const base = {
    call: { findFirst: vi.fn(), update: vi.fn() },
    callEvent: { create: vi.fn().mockResolvedValue({}) },
  };
  const prisma = { base } as unknown as PrismaService;
  const audit = { record: vi.fn() } as unknown as AuditService;
  const webhooks = { dispatch: vi.fn().mockResolvedValue(undefined) } as unknown as WebhooksService;
  const notifications = {
    dispatch: vi.fn().mockResolvedValue(undefined),
  } as unknown as NotificationsService;
  const callAnalysis = { trigger: vi.fn().mockResolvedValue(undefined) };
  const service = new InternalService(
    prisma,
    audit,
    webhooks,
    {} as IntegrationsService,
    notifications,
    {} as EmbeddingProvider,
    callAnalysis as unknown as CallAnalysisService,
  );
  const now = new Date();
  const callRow = {
    id: CALL_ID,
    organizationId: ORG,
    agentId: null,
    customerId: null,
    direction: "INBOUND",
    status: "IN_PROGRESS",
    fromE164: "+998901234567",
    toE164: null,
    language: "UZ",
    startedAt: now,
    answeredAt: null,
    endedAt: null,
    durationSec: null,
    endedReason: null,
    recordingObjectKey: null,
    recordingConsent: false,
    costCents: null,
    phoneNumberId: null,
    transferredTo: null,
    externalRef: null,
    createdAt: now,
    updatedAt: now,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    base.call.findFirst.mockResolvedValue(callRow);
  });

  it("queues the post-call analysis when the call reaches a terminal status", async () => {
    base.call.update.mockResolvedValue({ ...callRow, status: "COMPLETED", durationSec: 30 });
    await service.updateCall(CALL_ID, { status: "COMPLETED", durationSec: 30 });
    expect(callAnalysis.trigger).toHaveBeenCalledWith(ORG, CALL_ID);
  });

  it("does not queue analysis for non-terminal updates, and survives a queue outage", async () => {
    base.call.update.mockResolvedValue({ ...callRow, status: "IN_PROGRESS" });
    await service.updateCall(CALL_ID, { status: "IN_PROGRESS" });
    expect(callAnalysis.trigger).not.toHaveBeenCalled();

    callAnalysis.trigger.mockRejectedValueOnce(new Error("redis down"));
    base.call.update.mockResolvedValue({ ...callRow, status: "TRANSFERRED" });
    await expect(service.updateCall(CALL_ID, { status: "TRANSFERRED" })).resolves.toMatchObject({
      status: "TRANSFERRED",
    });
  });

  it("dispatches a call.transferred notification (→ Telegram) on transfer", async () => {
    await service.transferCall(CALL_ID, { target: "+998712000000", mode: "warm", reason: "VIP" });
    expect(notifications.dispatch).toHaveBeenCalledWith(ORG, {
      event: "call.transferred",
      channel: "IN_APP",
      body: expect.any(String),
      metadata: { callId: CALL_ID, target: "+998712000000", reason: "VIP" },
    });
  });
});
