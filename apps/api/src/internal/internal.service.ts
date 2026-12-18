import { Inject, Injectable, Optional } from "@nestjs/common";
import { Prisma, type AppointmentStatus, type CallStatus } from "@ovozai/database";
import { computeWer, cosineSimilarity, type EmbeddingProvider } from "@ovozai/integrations";
import type {
  BookAppointmentToolRequest,
  BookAppointmentToolResponse,
  CallDto,
  CallEventReport,
  CallUpdateReport,
  CancelAppointmentToolRequest,
  CancelAppointmentToolResponse,
  CheckAvailabilityToolRequest,
  CheckAvailabilityToolResponse,
  InternalCreateCallRequest,
  InternalCreateCallResponse,
  KnowledgeRetrievalToolRequest,
  KnowledgeRetrievalToolResponse,
  Language,
  RecordWerRequest,
  RescheduleAppointmentToolRequest,
  RescheduleAppointmentToolResponse,
  RetrievalResult,
  TranscriptTurnReport,
  TransferCallToolRequest,
  TransferCallToolResponse,
  UsageReport,
  VoiceAgentConfig,
} from "@ovozai/contracts";
import { AuditService } from "../audit/audit.service";
import {
  checkSlotAvailability,
  durationMinutesBetween,
  formatWhen,
  parseBookingPolicy,
  toInstant,
  type BookingPolicy,
  type ExistingAppointment,
} from "../appointments/availability";
import { Problems } from "../common/problem.exception";
import { toCallDto } from "../common/mappers";
import { PrismaService } from "../prisma/prisma.service";
import { EMBEDDING_PROVIDER } from "../knowledge/embedding.provider";
import { WebhooksService } from "../webhooks/webhooks.service";
import { IntegrationsService } from "../integrations/integrations.service";
import { NotificationsService } from "../notifications/notifications.service";
import { CallAnalysisService } from "../calls/call-analysis.service";
import { PlanLimitsService } from "../billing/plan-limits.service";

function orderedLanguages(primary: Language): Language[] {
  const all: Language[] = ["UZ", "RU", "EN"];
  return [primary, ...all.filter((l) => l !== primary)];
}

/** The agent config the voice-worker loads at the start of a call (or a Telegram chat). */
export function toVoiceAgentConfig(agent: {
  id: string;
  name: string;
  defaultLanguage: Language;
  systemPrompt: string | null;
  greeting: string | null;
  voiceId: string | null;
  transferNumber: string | null;
  config: unknown;
}): VoiceAgentConfig {
  const config = agent.config as Record<string, unknown> | null;
  const consent =
    config && typeof config.consentAnnouncement === "string" ? config.consentAnnouncement : null;
  return {
    agentId: agent.id,
    name: agent.name,
    defaultLanguage: agent.defaultLanguage,
    languages: orderedLanguages(agent.defaultLanguage),
    systemPrompt: agent.systemPrompt ?? "You are a helpful voice receptionist.",
    greeting: agent.greeting ?? "Hello, thank you for calling. How can I help you?",
    consentAnnouncement: consent,
    voiceId: agent.voiceId ?? null,
    transferNumber: agent.transferNumber ?? null,
    config: config as VoiceAgentConfig["config"],
  };
}

/** Placeholder phone for a caller with no caller ID and no stated phone. */
export const PLACEHOLDER_PHONE = "+000000000000";

/** Appointment statuses that occupy capacity and can be rescheduled/canceled. */
const ACTIVE_APPOINTMENT_STATUSES: AppointmentStatus[] = ["PENDING", "CONFIRMED"];

/** Call states after which the in-call tools (book/check/reschedule/cancel) are refused. */
const TERMINAL_CALL_STATUSES = new Set<CallStatus>([
  "COMPLETED",
  "FAILED",
  "NO_ANSWER",
  "BUSY",
  "CANCELED",
  "TRANSFERRED",
]);

/** Reject an explicit end that does not come after the start (422). */
function assertEndAfterStart(start: Date, end: Date | null): void {
  if (end && (Number.isNaN(end.getTime()) || end.getTime() <= start.getTime())) {
    throw Problems.unprocessable("The appointment end time must be after its start time.");
  }
}

function periodKeyFor(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

@Injectable()
export class InternalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly webhooks: WebhooksService,
    private readonly integrations: IntegrationsService,
    private readonly notifications: NotificationsService,
    @Inject(EMBEDDING_PROVIDER) private readonly embedder: EmbeddingProvider,
    private readonly callAnalysis: CallAnalysisService,
    // Optional so unit tests that construct the service positionally still work.
    @Optional() private readonly planLimits?: PlanLimitsService,
  ) {}

  /** Create a call and return the agent config the voice-worker loads at start. */
  async createCall(dto: InternalCreateCallRequest): Promise<InternalCreateCallResponse> {
    // Resolve the agent: directly by id (dev dispatch) or by the dialed number
    // (toE164 → PhoneNumber → Agent) for inbound routing.
    let phoneNumberId: string | null = null;
    let agentId = dto.agentId ?? null;
    if (!agentId && dto.toE164) {
      const number = await this.prisma.base.phoneNumber.findFirst({
        where: { e164: dto.toE164, status: "ACTIVE", deletedAt: null },
      });
      if (!number || !number.agentId) {
        throw Problems.notFound("No active agent is routed to the dialed number.");
      }
      agentId = number.agentId;
      phoneNumberId = number.id;
    }
    if (!agentId) {
      throw Problems.notFound("Unable to route the call: no agent or dialed number.");
    }

    const agent = await this.prisma.base.agent.findFirst({
      where: { id: agentId, deletedAt: null },
    });
    if (!agent) {
      throw Problems.notFound("Agent not found.");
    }
    const organizationId = agent.organizationId;
    const language = dto.language ?? agent.defaultLanguage;

    // Free-tier minute quota: refuse before creating the call (402
    // `quota_exceeded`; the channel should play QUOTA_EXCEEDED_SPOKEN_MESSAGE).
    await this.planLimits?.assertWithinCallQuota(organizationId);

    // Link a returning caller (by carrier caller ID only) so the call shows up in
    // the customer's history and right-to-erasure finds every one of their calls.
    const knownCustomer = dto.fromE164
      ? await this.prisma.base.customer.findFirst({
          where: { organizationId, phoneE164: dto.fromE164, deletedAt: null },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        })
      : null;

    const call = await this.prisma.base.call.create({
      data: {
        organizationId,
        agentId: agent.id,
        customerId: knownCustomer?.id ?? null,
        phoneNumberId,
        direction: dto.direction,
        status: "RINGING",
        fromE164: dto.fromE164,
        toE164: dto.toE164,
        externalRef: dto.externalRef,
        language,
      },
    });

    await this.audit.record({
      organizationId,
      actorType: "SYSTEM",
      action: "call.created",
      targetType: "Call",
      targetId: call.id,
    });

    return { callId: call.id, organizationId, agent: toVoiceAgentConfig(agent) };
  }

  async appendEvent(callId: string, dto: CallEventReport): Promise<{ id: string }> {
    const call = await this.loadCall(callId);
    const occurredAt = dto.occurredAt ? new Date(dto.occurredAt) : new Date();
    const existing = await this.prisma.base.callEvent.findFirst({
      where: { callId, type: dto.type, occurredAt },
    });
    if (existing) {
      return { id: existing.id };
    }
    const event = await this.prisma.base.callEvent.create({
      data: {
        callId,
        organizationId: call.organizationId,
        type: dto.type,
        payload: { ...(dto.payload ?? {}), eventId: dto.eventId } as Prisma.InputJsonValue,
        occurredAt,
      },
    });
    return { id: event.id };
  }

  async appendTranscriptTurn(callId: string, dto: TranscriptTurnReport): Promise<{ id: string }> {
    const call = await this.loadCall(callId);
    let transcript = await this.prisma.base.transcript.findFirst({ where: { callId } });
    transcript ??= await this.prisma.base.transcript.create({
      data: { callId, organizationId: call.organizationId, language: call.language },
    });

    const duplicate = await this.prisma.base.transcriptTurn.findFirst({
      where: { transcriptId: transcript.id, startMs: dto.startMs, role: dto.role, text: dto.text },
    });
    if (duplicate) {
      return { id: duplicate.id };
    }

    const turn = await this.prisma.base.transcriptTurn.create({
      data: {
        transcriptId: transcript.id,
        organizationId: call.organizationId,
        role: dto.role,
        text: dto.text,
        startMs: dto.startMs,
        endMs: dto.endMs,
        confidence: dto.confidence,
        language: dto.language,
      },
    });

    const prefix = transcript.fullText ? `${transcript.fullText}\n` : "";
    await this.prisma.base.transcript.update({
      where: { id: transcript.id },
      data: { fullText: `${prefix}${dto.role}: ${dto.text}` },
    });

    return { id: turn.id };
  }

  async updateCall(callId: string, dto: CallUpdateReport): Promise<CallDto> {
    await this.loadCall(callId);
    const updated = await this.prisma.base.call.update({
      where: { id: callId },
      data: {
        status: dto.status,
        answeredAt: dto.answeredAt ? new Date(dto.answeredAt) : undefined,
        endedAt: dto.endedAt ? new Date(dto.endedAt) : undefined,
        durationSec: dto.durationSec,
        endedReason: dto.endedReason,
        recordingObjectKey: dto.recordingObjectKey,
        recordingConsent: dto.recordingConsent,
        transferredTo: dto.transferredTo,
        costCents: dto.costCents,
      },
    });
    if (dto.status === "COMPLETED") {
      await this.webhooks
        .dispatch(updated.organizationId, "call.completed", {
          callId: updated.id,
          status: updated.status,
          durationSec: updated.durationSec,
          language: updated.language,
        })
        .catch(() => undefined);
    }
    if (dto.status && TERMINAL_CALL_STATUSES.has(dto.status)) {
      // Post-call AI analysis (jobs-worker `call-analysis` queue). Idempotent per
      // call (jobId = callId); best-effort so a Redis outage never fails the call.
      await this.callAnalysis.trigger(updated.organizationId, updated.id).catch(() => undefined);
    }
    return toCallDto(updated);
  }

  /** `transfer_call` tool — record warm/cold handoff; the actual SIP bridge is the */
  /** SIP provider (deployment config; not wired in this environment). */
  async transferCall(
    callId: string,
    dto: TransferCallToolRequest,
  ): Promise<TransferCallToolResponse> {
    const call = await this.loadCall(callId);
    await this.prisma.base.call.update({
      where: { id: call.id },
      data: {
        status: "TRANSFERRED",
        transferredTo: dto.target,
        endedReason: `transfer_${dto.mode}`,
      },
    });
    await this.prisma.base.callEvent.create({
      data: {
        callId: call.id,
        organizationId: call.organizationId,
        type: "call.transferred",
        payload: {
          target: dto.target,
          mode: dto.mode,
          reason: dto.reason,
        } as Prisma.InputJsonValue,
      },
    });
    await this.webhooks
      .dispatch(call.organizationId, "call.transferred", {
        callId: call.id,
        target: dto.target,
        mode: dto.mode,
      })
      .catch(() => undefined);
    await this.audit.record({
      organizationId: call.organizationId,
      actorType: "SYSTEM",
      action: "call.transferred",
      targetType: "Call",
      targetId: call.id,
      metadata: { target: dto.target, mode: dto.mode },
    });
    await this.notifications
      .dispatch(call.organizationId, {
        event: "call.transferred",
        channel: "IN_APP",
        body: `A call was transferred to a human (${dto.mode}).`,
        metadata: {
          callId: call.id,
          target: dto.target,
          ...(dto.reason ? { reason: dto.reason } : {}),
        },
      })
      .catch(() => undefined);
    return { status: "transferred", target: dto.target, mode: dto.mode };
  }

  /** Record a WER sample for the call's STT provider/language (server computes it). */
  async recordWer(callId: string, dto: RecordWerRequest): Promise<{ id: string }> {
    const call = await this.loadCall(callId);
    const result = computeWer(dto.reference, dto.hypothesis);
    const measurement = await this.prisma.base.werMeasurement.create({
      data: {
        organizationId: call.organizationId,
        provider: dto.provider,
        language: dto.language,
        wer: result.wer,
        substitutions: result.substitutions,
        deletions: result.deletions,
        insertions: result.insertions,
        referenceWords: result.referenceWords,
        callId: call.id,
      },
    });
    return { id: measurement.id };
  }

  async reportUsage(callId: string, dto: UsageReport): Promise<{ id: string }> {
    const call = await this.loadCall(callId);
    const occurredAt = dto.occurredAt ? new Date(dto.occurredAt) : new Date();
    const record = await this.prisma.base.usageRecord.create({
      data: {
        organizationId: call.organizationId,
        metric: dto.metric,
        quantity: new Prisma.Decimal(dto.quantity),
        callId,
        occurredAt,
        periodKey: dto.periodKey ?? periodKeyFor(occurredAt),
      },
    });
    return { id: record.id };
  }

  /** `knowledge_retrieval` tool — org-scoped from the call. */
  async knowledgeRetrieval(
    callId: string,
    dto: KnowledgeRetrievalToolRequest,
  ): Promise<KnowledgeRetrievalToolResponse> {
    const call = await this.loadCall(callId);
    const [queryVector] = await this.embedder.embed([dto.query]);
    if (!queryVector) {
      return { results: [] };
    }
    const chunks = await this.prisma.base.knowledgeChunk.findMany({
      where: { organizationId: call.organizationId, embeddingModel: this.embedder.model },
      select: { id: true, documentId: true, ordinal: true, content: true, embedding: true },
    });
    const ranked = chunks
      .map((chunk) => ({ chunk, score: cosineSimilarity(queryVector, chunk.embedding) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, dto.topK);

    const documentIds = [...new Set(ranked.map((r) => r.chunk.documentId))];
    const documents = await this.prisma.base.knowledgeDocument.findMany({
      where: { organizationId: call.organizationId, id: { in: documentIds } },
      select: { id: true, title: true },
    });
    const titleById = new Map(documents.map((d) => [d.id, d.title]));

    const results: RetrievalResult[] = ranked.map(({ chunk, score }) => ({
      chunkId: chunk.id,
      documentId: chunk.documentId,
      documentTitle: titleById.get(chunk.documentId) ?? "",
      ordinal: chunk.ordinal,
      content: chunk.content,
      score,
    }));
    return { results };
  }

  /**
   * `book_appointment` tool — org-scoped from the call. Enforces the agent's
   * booking policy: no past slots, inside business hours, and never past
   * capacity (no double-booking). On a clash it returns `booked: false` with the
   * nearest open alternatives so the agent can offer them instead of failing.
   *
   * The availability check and the insert run inside one transaction holding a
   * per-org advisory lock, so two concurrent bookings for the same slot serialize
   * (the second sees the first and is refused). Side effects (calendar sync,
   * notifications, webhooks) run after commit, outside the lock.
   */
  async bookAppointment(
    callId: string,
    dto: BookAppointmentToolRequest,
  ): Promise<BookAppointmentToolResponse> {
    const call = await this.loadActiveCall(callId);
    const organizationId = call.organizationId;
    const now = new Date();
    const policy = await this.loadBookingPolicy(call.agentId);
    const start = toInstant(dto.startsAt, policy.timezone);
    if (Number.isNaN(start.getTime())) {
      throw Problems.unprocessable("Could not understand the requested appointment time.");
    }
    const explicitEnd = dto.endsAt ? toInstant(dto.endsAt, policy.timezone) : null;
    assertEndAfterStart(start, explicitEnd);
    const durationMin =
      dto.durationMinutes ?? durationMinutesBetween(start, explicitEnd, policy.slotMinutes);
    // Store exactly the interval that was checked for conflicts.
    const endsAt = new Date(start.getTime() + durationMin * 60_000);
    const spokenName = dto.customerName?.trim() || undefined;

    const outcome = await this.withBookingLock(organizationId, async (tx) => {
      const existing = await this.loadActiveAppointments(tx, organizationId, call.agentId);
      const check = checkSlotAvailability(start, durationMin, existing, policy, now);
      if (!check.available) {
        return { booked: false as const, reason: check.reason, suggestions: check.suggestions };
      }
      const customerId = await this.resolveCallerCustomer(tx, call, dto.phone, spokenName);
      const appointment = await tx.appointment.create({
        data: {
          organizationId,
          customerId,
          agentId: call.agentId,
          callId: call.id,
          title: dto.title,
          notes: dto.notes,
          startsAt: start,
          endsAt,
        },
      });
      return { booked: true as const, appointment, customerId };
    });
    if (!outcome.booked) {
      return this.unavailableBooking(outcome.reason, outcome.suggestions, policy, call.language);
    }
    const { appointment, customerId } = outcome;

    await this.audit.record({
      organizationId,
      actorType: "SYSTEM",
      action: "appointment.booked_by_agent",
      targetType: "Appointment",
      targetId: appointment.id,
      metadata: { callId },
    });

    const externalCalendarId = await this.integrations.syncAppointmentToCalendar(organizationId, {
      title: dto.title,
      startsAt: start.toISOString(),
      endsAt: endsAt.toISOString(),
      customerName: dto.customerName,
    });
    if (externalCalendarId) {
      await this.prisma.base.appointment.update({
        where: { id: appointment.id },
        data: { externalCalendarId },
      });
    }
    await this.notifications
      .dispatch(organizationId, {
        event: "appointment.created",
        channel: "IN_APP",
        body: `Appointment "${dto.title}" was booked by the agent during a call.`,
        metadata: { appointmentId: appointment.id, callId, source: "agent" },
      })
      .catch(() => undefined);
    await this.recordOutcomeEvent(call, "appointment.booked", appointment.id);
    await this.webhooks
      .dispatch(organizationId, "appointment.created", {
        appointmentId: appointment.id,
        startsAt: start.toISOString(),
      })
      .catch(() => undefined);

    return {
      booked: true,
      appointmentId: appointment.id,
      customerId,
      status: appointment.status,
      startsAt: appointment.startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      startsAtText: formatWhen(start, policy.timezone, call.language),
    };
  }

  /** `check_availability` tool — is a slot bookable, and if not, the nearest openings. */
  async checkAvailability(
    callId: string,
    dto: CheckAvailabilityToolRequest,
  ): Promise<CheckAvailabilityToolResponse> {
    const call = await this.loadActiveCall(callId);
    const now = new Date();
    const policy = await this.loadBookingPolicy(call.agentId);
    const start = toInstant(dto.startsAt, policy.timezone);
    if (Number.isNaN(start.getTime())) {
      throw Problems.unprocessable("Could not understand the requested appointment time.");
    }
    const durationMin = dto.durationMinutes ?? policy.slotMinutes;
    const existing = await this.loadActiveAppointments(
      this.prisma.base,
      call.organizationId,
      call.agentId,
    );
    const check = checkSlotAvailability(start, durationMin, existing, policy, now);
    return {
      available: check.available,
      reason: check.reason,
      requestedStartsAt: start.toISOString(),
      requestedStartsAtText: formatWhen(start, policy.timezone, call.language),
      suggestions: check.suggestions.map((d) => d.toISOString()),
      suggestionsText: check.suggestions.map((d) => formatWhen(d, policy.timezone, call.language)),
    };
  }

  /** `reschedule_appointment` tool — move the caller's upcoming appointment. */
  async rescheduleAppointment(
    callId: string,
    dto: RescheduleAppointmentToolRequest,
  ): Promise<RescheduleAppointmentToolResponse> {
    const call = await this.loadActiveCall(callId);
    const organizationId = call.organizationId;
    const now = new Date();
    const policy = await this.loadBookingPolicy(call.agentId);

    const start = toInstant(dto.newStartsAt, policy.timezone);
    if (Number.isNaN(start.getTime())) {
      throw Problems.unprocessable("Could not understand the requested appointment time.");
    }
    const explicitEnd = dto.newEndsAt ? toInstant(dto.newEndsAt, policy.timezone) : null;
    assertEndAfterStart(start, explicitEnd);

    const outcome = await this.withBookingLock(organizationId, async (tx) => {
      const target = await this.findTargetAppointment(tx, call, dto.appointmentId);
      if (!target) return { rescheduled: false as const, reason: "not_found" as const };

      const durationMin =
        dto.durationMinutes ??
        durationMinutesBetween(
          start,
          explicitEnd,
          durationMinutesBetween(target.startsAt, target.endsAt, policy.slotMinutes),
        );
      const existing = await this.loadActiveAppointments(tx, organizationId, call.agentId);
      const check = checkSlotAvailability(start, durationMin, existing, policy, now, target.id);
      if (!check.available) {
        return {
          rescheduled: false as const,
          reason: check.reason,
          suggestions: check.suggestions,
        };
      }
      const endsAt = new Date(start.getTime() + durationMin * 60_000);
      await tx.appointment.update({
        where: { id: target.id },
        data: { startsAt: start, endsAt },
      });
      return { rescheduled: true as const, target };
    });

    if (!outcome.rescheduled) {
      if (outcome.reason === "not_found") return { rescheduled: false, reason: "not_found" };
      return {
        rescheduled: false,
        reason: outcome.reason,
        suggestions: outcome.suggestions.map((d) => d.toISOString()),
        suggestionsText: outcome.suggestions.map((d) =>
          formatWhen(d, policy.timezone, call.language),
        ),
      };
    }
    const { target } = outcome;

    await this.audit.record({
      organizationId,
      actorType: "SYSTEM",
      action: "appointment.rescheduled_by_agent",
      targetType: "Appointment",
      targetId: target.id,
      metadata: { callId, from: target.startsAt.toISOString(), to: start.toISOString() },
    });
    await this.notifications
      .dispatch(organizationId, {
        event: "appointment.rescheduled",
        channel: "IN_APP",
        body: `An appointment was rescheduled by the agent during a call.`,
        metadata: {
          appointmentId: target.id,
          callId,
          source: "agent",
          previousStartsAt: target.startsAt.toISOString(),
        },
      })
      .catch(() => undefined);
    await this.recordOutcomeEvent(call, "appointment.rescheduled", target.id);
    await this.webhooks
      .dispatch(organizationId, "appointment.rescheduled", {
        appointmentId: target.id,
        startsAt: start.toISOString(),
      })
      .catch(() => undefined);

    return {
      rescheduled: true,
      appointmentId: target.id,
      startsAt: start.toISOString(),
      startsAtText: formatWhen(start, policy.timezone, call.language),
      status: target.status,
    };
  }

  /** `cancel_appointment` tool — cancel the caller's upcoming appointment. */
  async cancelAppointment(
    callId: string,
    dto: CancelAppointmentToolRequest,
  ): Promise<CancelAppointmentToolResponse> {
    const call = await this.loadActiveCall(callId);
    const organizationId = call.organizationId;
    const policy = await this.loadBookingPolicy(call.agentId);

    const target = await this.findTargetAppointment(this.prisma.base, call, dto.appointmentId);
    if (!target) return { canceled: false, reason: "not_found" };

    const result = await this.prisma.base.appointment.updateMany({
      where: { id: target.id, organizationId, status: { in: ACTIVE_APPOINTMENT_STATUSES } },
      data: { status: "CANCELED" },
    });
    if (result.count === 0) return { canceled: false, reason: "not_found" };
    await this.audit.record({
      organizationId,
      actorType: "SYSTEM",
      action: "appointment.canceled_by_agent",
      targetType: "Appointment",
      targetId: target.id,
      metadata: { callId, reason: dto.reason },
    });
    await this.notifications
      .dispatch(organizationId, {
        event: "appointment.canceled",
        channel: "IN_APP",
        body: `An appointment was canceled by the agent during a call.`,
        metadata: { appointmentId: target.id, callId, source: "agent" },
      })
      .catch(() => undefined);
    await this.recordOutcomeEvent(call, "appointment.canceled", target.id);
    await this.webhooks
      .dispatch(organizationId, "appointment.canceled", { appointmentId: target.id })
      .catch(() => undefined);

    return {
      canceled: true,
      appointmentId: target.id,
      startsAt: target.startsAt.toISOString(),
      startsAtText: formatWhen(target.startsAt, policy.timezone, call.language),
    };
  }

  /**
   * Run `fn` in a transaction holding a per-organization advisory lock, so the
   * availability check + write of concurrent bookings/reschedules serialize.
   */
  private withBookingLock<T>(
    organizationId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.base.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${organizationId}))`;
        return fn(tx);
      },
      { maxWait: 5_000, timeout: 15_000 },
    );
  }

  /**
   * The customer a booking is attached to. Identity comes ONLY from the call
   * (an already-linked customer, or the carrier caller ID `fromE164`). The
   * LLM-supplied `phone` is caller-controlled, so it is never used to match,
   * link, or rename an existing customer — it is only stored as contact info on
   * a freshly created customer when the call has no caller ID.
   */
  private async resolveCallerCustomer(
    db: Prisma.TransactionClient,
    call: {
      id: string;
      organizationId: string;
      customerId: string | null;
      fromE164: string | null;
    },
    statedPhone: string | undefined,
    spokenName: string | undefined,
  ): Promise<string> {
    const organizationId = call.organizationId;
    if (call.customerId) {
      // Linked via the carrier caller ID; the caller just gave a name — keep it current.
      if (spokenName) {
        await db.customer.updateMany({
          where: {
            id: call.customerId,
            organizationId,
            deletedAt: null,
            name: { not: spokenName },
          },
          data: { name: spokenName },
        });
      }
      return call.customerId;
    }

    let customerId: string;
    if (call.fromE164) {
      const existingCustomer = await db.customer.findFirst({
        where: { organizationId, phoneE164: call.fromE164, deletedAt: null },
        orderBy: { createdAt: "asc" },
      });
      if (existingCustomer) {
        customerId = existingCustomer.id;
        if (spokenName && spokenName !== existingCustomer.name) {
          await db.customer.update({ where: { id: customerId }, data: { name: spokenName } });
        }
      } else {
        customerId = (
          await db.customer.create({
            data: { organizationId, phoneE164: call.fromE164, name: spokenName },
          })
        ).id;
      }
    } else {
      // No caller ID: always a fresh customer; the stated phone is contact info only.
      customerId = (
        await db.customer.create({
          data: {
            organizationId,
            phoneE164: statedPhone?.trim() || PLACEHOLDER_PHONE,
            name: spokenName ?? "Caller",
          },
        })
      ).id;
    }
    await db.call.update({ where: { id: call.id }, data: { customerId } });
    return customerId;
  }

  /** Build an unavailable `book_appointment` response with speakable alternatives. */
  private unavailableBooking(
    reason: BookAppointmentToolResponse["reason"],
    suggestions: Date[],
    policy: BookingPolicy,
    language: Language,
  ): BookAppointmentToolResponse {
    return {
      booked: false,
      reason,
      suggestions: suggestions.map((d) => d.toISOString()),
      suggestionsText: suggestions.map((d) => formatWhen(d, policy.timezone, language)),
    };
  }

  /** The agent's booking policy (business hours, slot length, capacity), or UZ defaults. */
  private async loadBookingPolicy(agentId: string | null): Promise<BookingPolicy> {
    if (!agentId) return parseBookingPolicy(null);
    const agent = await this.prisma.base.agent.findFirst({
      where: { id: agentId },
      select: { config: true },
    });
    return parseBookingPolicy(agent?.config ?? null);
  }

  /**
   * Active (bookable) appointments from ~now onward, for conflict detection.
   * Capacity is per agent (each agent carries its own booking policy): counts the
   * agent's appointments plus unassigned ones (staff-booked without an agent),
   * which conservatively occupy every agent's capacity.
   */
  private async loadActiveAppointments(
    db: Prisma.TransactionClient,
    organizationId: string,
    agentId: string | null,
  ): Promise<ExistingAppointment[]> {
    const rows = await db.appointment.findMany({
      where: {
        organizationId,
        status: { in: ACTIVE_APPOINTMENT_STATUSES },
        startsAt: { gte: new Date(Date.now() - 3_600_000) },
        ...(agentId ? { OR: [{ agentId }, { agentId: null }] } : {}),
      },
      select: { id: true, startsAt: true, endsAt: true },
    });
    return rows.map((r) => ({ id: r.id, startsAt: r.startsAt, endsAt: r.endsAt }));
  }

  /**
   * The appointment a reschedule/cancel acts on — always one of the CALLER's own
   * (customer resolved from the call / carrier caller ID): an explicit id that
   * belongs to that customer and is still active, else their soonest upcoming
   * appointment. Null when the call has no identifiable customer.
   */
  private async findTargetAppointment(
    db: Prisma.TransactionClient,
    call: { organizationId: string; customerId: string | null; fromE164: string | null },
    appointmentId: string | undefined,
  ) {
    let customerId = call.customerId;
    if (!customerId && call.fromE164) {
      const customer = await db.customer.findFirst({
        where: { organizationId: call.organizationId, phoneE164: call.fromE164, deletedAt: null },
        orderBy: { createdAt: "asc" },
      });
      customerId = customer?.id ?? null;
    }
    if (!customerId) return null;
    if (appointmentId) {
      return db.appointment.findFirst({
        where: {
          id: appointmentId,
          organizationId: call.organizationId,
          customerId,
          status: { in: ACTIVE_APPOINTMENT_STATUSES },
        },
      });
    }
    return db.appointment.findFirst({
      where: {
        organizationId: call.organizationId,
        customerId,
        status: { in: ACTIVE_APPOINTMENT_STATUSES },
        startsAt: { gte: new Date(Date.now() - 3_600_000) },
      },
      orderBy: { startsAt: "asc" },
    });
  }

  /**
   * Append a server-side CallEvent for a successful booking tool action. The
   * post-call analyzer treats these as ground truth for the call's outcome
   * (the worker's own `tool.invoked` events don't say whether the tool succeeded).
   */
  private async recordOutcomeEvent(
    call: { id: string; organizationId: string },
    type: "appointment.booked" | "appointment.rescheduled" | "appointment.canceled",
    appointmentId: string,
  ): Promise<void> {
    try {
      await this.prisma.base.callEvent.create({
        data: {
          callId: call.id,
          organizationId: call.organizationId,
          type,
          payload: { appointmentId } as Prisma.InputJsonValue,
        },
      });
    } catch {
      // Best-effort: the appointment row (callId) is the fallback ground truth.
    }
  }

  /** Load a call that is still live — tool routes are refused once it has ended. */
  private async loadActiveCall(callId: string) {
    const call = await this.loadCall(callId);
    if (TERMINAL_CALL_STATUSES.has(call.status)) {
      throw Problems.conflict("The call has already ended; this action is no longer allowed.");
    }
    return call;
  }

  private async loadCall(callId: string) {
    const call = await this.prisma.base.call.findFirst({ where: { id: callId } });
    if (!call) {
      throw Problems.notFound("Call not found.");
    }
    return call;
  }
}
