import { Injectable, Optional } from "@nestjs/common";
import type { Customer, Language, Prisma } from "@ovozai/database";
import type {
  OpenTelegramConversationRequest,
  OpenTelegramConversationResponse,
  ShareTelegramContactRequest,
  ShareTelegramContactResponse,
  TelegramBotRuntime,
  TelegramUser,
} from "@ovozai/contracts";
import { AuditService } from "../audit/audit.service";
import { PlanLimitsService } from "../billing/plan-limits.service";
import { Problems } from "../common/problem.exception";
import {
  InternalService,
  PLACEHOLDER_PHONE,
  toVoiceAgentConfig,
} from "../internal/internal.service";
import { PrismaService } from "../prisma/prisma.service";
import { normalizeContactPhone } from "./telegram-helpers";
import { TelegramTokenCrypto } from "./telegram-token-crypto";

/** Call statuses that mean "this conversation is still open". */
const OPEN_STATUSES = ["RINGING", "IN_PROGRESS"] as const;
/** Turns replayed into the LLM context when a conversation is resumed. */
const MAX_RESUME_TURNS = 40;
/** Extra slack before the sweeper closes a conversation a live worker may still hold. */
const SWEEP_GRACE_MS = 2 * 60_000;
const SWEEP_BATCH = 100;

/** Telegram user's display name. */
function displayName(user: TelegramUser): string | null {
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return name || (user.username ? `@${user.username}` : null);
}

function localeOf(languageCode: string | undefined): string {
  const code = languageCode?.slice(0, 2).toLowerCase();
  return code === "ru" || code === "en" || code === "uz" ? code : "uz";
}

export function telegramExternalRef(botId: string, chatId: string): string {
  return `tg:${botId}:${chatId}`;
}

/**
 * Internal-channel side of the Telegram AI receptionist (voice-worker → API).
 *
 * One conversation per (bot, chat) is one `Call` with `channel = TELEGRAM` and
 * `externalRef = tg:<botId>:<chatId>`, so transcripts, post-call analysis and
 * reports work unchanged. The voice-worker ends a conversation after its idle
 * window through the normal `PATCH /internal/v1/calls/:id` path; if the worker
 * died meanwhile, the next message (or the periodic sweep) closes the stale Call
 * the same way, so analysis is always enqueued.
 */
@Injectable()
export class TelegramConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: TelegramTokenCrypto,
    private readonly internal: InternalService,
    @Optional() private readonly planLimits?: PlanLimitsService,
  ) {}

  /** Bot config + decrypted token for the voice-worker (internal channel only). */
  async runtime(botId: string): Promise<TelegramBotRuntime> {
    const bot = await this.prisma.base.telegramBot.findFirst({ where: { id: botId } });
    if (!bot) throw Problems.notFound("Telegram bot not found.");
    return {
      botId: bot.id,
      organizationId: bot.organizationId,
      agentId: bot.agentId ?? null,
      username: bot.username,
      token: this.crypto.decrypt(bot.tokenCiphertext, bot.organizationId),
      enabled: bot.enabled,
      greeting: bot.greeting ?? null,
      voiceReplies: bot.voiceReplies,
    };
  }

  /**
   * Resume the chat's open conversation if it was active within the idle window
   * (returning its turns so the worker can rebuild the LLM context after a
   * restart), else close any stale one and start a new Call.
   */
  async open(dto: OpenTelegramConversationRequest): Promise<OpenTelegramConversationResponse> {
    const bot = await this.prisma.base.telegramBot.findFirst({ where: { id: dto.botId } });
    if (!bot) throw Problems.notFound("Telegram bot not found.");
    if (!bot.enabled) throw Problems.conflict("This Telegram bot is disabled.");
    const agent = bot.agentId
      ? await this.prisma.base.agent.findFirst({
          where: { id: bot.agentId, organizationId: bot.organizationId, deletedAt: null },
        })
      : null;
    if (!agent) throw Problems.conflict("This Telegram bot has no agent assigned.");

    const organizationId = bot.organizationId;
    const externalRef = telegramExternalRef(bot.id, dto.chatId);
    const idleMs = dto.idleMinutes * 60_000;
    const agentConfig = toVoiceAgentConfig(agent);
    if (bot.greeting) agentConfig.greeting = bot.greeting;

    // Serialize opens for one chat (two workers / two jobs) so only one Call is created.
    const outcome = await this.prisma.base.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${externalRef}))`;
        const customer = await this.upsertCustomer(tx, organizationId, dto.user);
        const open = await tx.call.findFirst({
          where: {
            organizationId,
            channel: "TELEGRAM",
            externalRef,
            status: { in: [...OPEN_STATUSES] },
          },
          orderBy: { startedAt: "desc" },
        });
        let stale: { id: string; lastActivity: Date; startedAt: Date } | null = null;
        if (open) {
          const lastActivity = await this.lastActivity(tx, open.id, open.startedAt);
          if (Date.now() - lastActivity.getTime() <= idleMs) {
            return { kind: "resume" as const, call: open, customer };
          }
          stale = { id: open.id, lastActivity, startedAt: open.startedAt };
        }
        // Free-tier quota: a NEW conversation is refused like a new call (402
        // `quota_exceeded`; the worker replies QUOTA_EXCEEDED_SPOKEN_MESSAGE). A
        // conversation already in progress may finish.
        await this.planLimits?.assertWithinCallQuota(organizationId);
        const call = await tx.call.create({
          data: {
            organizationId,
            agentId: agent.id,
            customerId: customer.id,
            direction: "INBOUND",
            status: "RINGING",
            channel: "TELEGRAM",
            fromE164: customer.phoneE164 === PLACEHOLDER_PHONE ? null : customer.phoneE164,
            externalRef,
            language: agent.defaultLanguage,
          },
        });
        return { kind: "new" as const, call, customer, stale };
      },
      { maxWait: 5_000, timeout: 15_000 },
    );

    if (outcome.kind === "new" && outcome.stale) {
      await this.closeStale(outcome.stale);
    }
    if (outcome.kind === "new") {
      await this.audit.record({
        organizationId,
        actorType: "SYSTEM",
        action: "call.created",
        targetType: "Call",
        targetId: outcome.call.id,
        metadata: { channel: "TELEGRAM", botId: bot.id },
      });
    }

    const history = outcome.kind === "resume" ? await this.history(outcome.call.id) : [];
    return {
      callId: outcome.call.id,
      organizationId,
      agent: agentConfig,
      resumed: outcome.kind === "resume",
      startedAtMs: outcome.call.startedAt.getTime(),
      history,
      customerId: outcome.customer.id,
      phoneKnown: outcome.customer.phoneE164 !== PLACEHOLDER_PHONE,
    };
  }

  /**
   * Store a VERIFIED phone (the worker only forwards a `contact` whose user_id is
   * the sender). If another customer already has that phone (e.g. they called
   * before), the Telegram identity is linked to that customer — so their existing
   * appointments can be rescheduled/cancelled here — and the Telegram-only
   * placeholder customer is merged into it. A phone typed as text is never used
   * to link identities.
   */
  async shareContact(
    callId: string,
    dto: ShareTelegramContactRequest,
  ): Promise<ShareTelegramContactResponse> {
    const call = await this.prisma.base.call.findFirst({
      where: { id: callId, channel: "TELEGRAM" },
    });
    if (!call) throw Problems.notFound("Conversation not found.");
    if (!(OPEN_STATUSES as readonly string[]).includes(call.status)) {
      throw Problems.conflict("The conversation has already ended.");
    }
    const phone = normalizeContactPhone(dto.phone);
    if (!phone) throw Problems.unprocessable("The shared phone number is not valid.");
    const organizationId = call.organizationId;
    const current = call.customerId
      ? await this.prisma.base.customer.findFirst({
          where: { id: call.customerId, organizationId, deletedAt: null },
        })
      : null;
    if (!current || current.telegramUserId !== dto.telegramUserId) {
      throw Problems.forbidden("The contact does not belong to this conversation's customer.");
    }

    const result = await this.prisma.base.$transaction(async (tx) => {
      const existing = await tx.customer.findFirst({
        where: { organizationId, phoneE164: phone, deletedAt: null, id: { not: current.id } },
        orderBy: { createdAt: "asc" },
      });
      const canLink =
        existing &&
        current.phoneE164 === PLACEHOLDER_PHONE &&
        (existing.telegramUserId === null || existing.telegramUserId === dto.telegramUserId);
      if (existing && canLink) {
        // Merge the Telegram-only placeholder into the known customer.
        await tx.call.updateMany({
          where: { organizationId, customerId: current.id },
          data: { customerId: existing.id },
        });
        await tx.appointment.updateMany({
          where: { organizationId, customerId: current.id },
          data: { customerId: existing.id },
        });
        await tx.customer.updateMany({
          where: { id: current.id, organizationId },
          data: { telegramUserId: null, telegramUsername: null, deletedAt: new Date() },
        });
        await tx.customer.updateMany({
          where: { id: existing.id, organizationId },
          data: {
            telegramUserId: dto.telegramUserId,
            telegramUsername: current.telegramUsername,
            name: existing.name ?? current.name,
          },
        });
        await tx.call.updateMany({
          where: { id: call.id, organizationId },
          data: { customerId: existing.id, fromE164: phone },
        });
        return { customerId: existing.id, linkedExisting: true };
      }
      await tx.customer.updateMany({
        where: { id: current.id, organizationId },
        data: { phoneE164: phone },
      });
      await tx.call.updateMany({
        where: { id: call.id, organizationId },
        data: { fromE164: phone },
      });
      return { customerId: current.id, linkedExisting: false };
    });

    await this.audit.record({
      organizationId,
      actorType: "SYSTEM",
      action: "customer.telegram_contact_shared",
      targetType: "Customer",
      targetId: result.customerId,
      metadata: { callId, linkedExisting: result.linkedExisting },
    });
    return { ...result, phoneE164: phone };
  }

  /** Close Telegram conversations idle past the window (a dead worker's leftovers). */
  async sweep(idleMinutes: number): Promise<{ closed: number }> {
    const cutoff = new Date(Date.now() - idleMinutes * 60_000 - SWEEP_GRACE_MS);
    const candidates = await this.prisma.base.call.findMany({
      where: { channel: "TELEGRAM", status: { in: [...OPEN_STATUSES] }, startedAt: { lt: cutoff } },
      select: { id: true, startedAt: true },
      orderBy: { startedAt: "asc" },
      take: SWEEP_BATCH,
    });
    let closed = 0;
    for (const call of candidates) {
      const lastActivity = await this.lastActivity(this.prisma.base, call.id, call.startedAt);
      if (lastActivity < cutoff) {
        await this.closeStale({ id: call.id, lastActivity, startedAt: call.startedAt });
        closed += 1;
      }
    }
    return { closed };
  }

  /** End a stale conversation through the normal internal end path (webhook + analysis). */
  private async closeStale(stale: {
    id: string;
    lastActivity: Date;
    startedAt: Date;
  }): Promise<void> {
    await this.internal
      .updateCall(stale.id, {
        status: "COMPLETED",
        endedAt: stale.lastActivity.toISOString(),
        durationSec: Math.max(
          1,
          Math.round((stale.lastActivity.getTime() - stale.startedAt.getTime()) / 1000),
        ),
        endedReason: "idle_timeout",
      })
      .catch(() => undefined);
  }

  private async lastActivity(
    db: Prisma.TransactionClient,
    callId: string,
    startedAt: Date,
  ): Promise<Date> {
    const turn = await db.transcriptTurn.findFirst({
      where: { transcript: { callId } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    return turn && turn.createdAt > startedAt ? turn.createdAt : startedAt;
  }

  private async history(callId: string): Promise<OpenTelegramConversationResponse["history"]> {
    const turns = await this.prisma.base.transcriptTurn.findMany({
      where: { transcript: { callId }, role: { in: ["CALLER", "AGENT"] } },
      orderBy: [{ createdAt: "desc" }],
      take: MAX_RESUME_TURNS,
      select: { role: true, text: true, language: true },
    });
    return turns.reverse().map((t) => ({
      role: t.role as "CALLER" | "AGENT",
      text: t.text,
      language: (t.language as Language | null) ?? null,
    }));
  }

  /** The org's customer for a Telegram user (created on first contact, phone unknown). */
  private async upsertCustomer(
    tx: Prisma.TransactionClient,
    organizationId: string,
    user: TelegramUser,
  ): Promise<Customer> {
    const existing = await tx.customer.findFirst({
      where: { organizationId, telegramUserId: user.id, deletedAt: null },
      orderBy: { createdAt: "asc" },
    });
    const name = displayName(user);
    if (existing) {
      const username = user.username ?? null;
      if (existing.telegramUsername !== username || (!existing.name && name)) {
        await tx.customer.updateMany({
          where: { id: existing.id, organizationId },
          data: { telegramUsername: username, ...(!existing.name && name ? { name } : {}) },
        });
      }
      return existing;
    }
    return tx.customer.create({
      data: {
        organizationId,
        phoneE164: PLACEHOLDER_PHONE,
        name,
        locale: localeOf(user.languageCode),
        telegramUserId: user.id,
        telegramUsername: user.username ?? null,
        tags: ["telegram"],
      },
    });
  }
}
