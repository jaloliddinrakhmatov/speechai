import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  TelegramApiError,
  describeTelegramChat,
  formatAppointmentTelegramMessage,
  formatTelegramConnectedMessage,
  formatTelegramTestMessage,
  formatTransferTelegramMessage,
  parseStartCommand,
  telegramDeepLinks,
  type AppointmentEventKind,
  type TelegramBotApi,
  type TelegramUpdate,
} from "@ovozai/integrations";
import type {
  TelegramLinkResponse,
  TelegramStatusDto,
  TelegramVerifyResponse,
  UpdateTelegramSettingsRequest,
} from "@ovozai/contracts";
import type { TelegramConnection } from "@ovozai/database";
import { AuditService } from "../audit/audit.service";
import { parseBookingPolicy } from "../appointments/availability";
import { Problems } from "../common/problem.exception";
import type { UserPrincipal } from "../common/principal.types";
import { PrismaService } from "../prisma/prisma.service";
import { TELEGRAM_BOT } from "./telegram.provider";

/** Placeholder phone used for callers without caller ID (never shown). */
const PLACEHOLDER_PHONE = "+000000000000";

/** Notification events that may produce a Telegram message, and their toggle. */
const EVENT_TOGGLES: Record<
  string,
  keyof Pick<TelegramConnection, "notifyAppointments" | "notifyTransfers" | "notifyCallAlerts">
> = {
  "appointment.created": "notifyAppointments",
  "appointment.rescheduled": "notifyAppointments",
  "appointment.canceled": "notifyAppointments",
  "call.transferred": "notifyTransfers",
};

const APPOINTMENT_KIND: Record<string, AppointmentEventKind> = {
  "appointment.created": "created",
  "appointment.rescheduled": "rescheduled",
  "appointment.canceled": "canceled",
};

/** Max getUpdates pages processed per verify (100 updates each). */
const MAX_UPDATE_PAGES = 5;

export function hashLinkCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/**
 * Per-org Telegram connection for the shared platform bot.
 *
 * Storage: a tenant-scoped `TelegramConnection` row (one per org) rather than
 * columns on the global `Organization` — it gets RLS + the tenant extension like
 * every other tenant table, and keeps chat ids out of the auth/bootstrap model.
 *
 * All DB access uses the base client with an explicit `organizationId`: linking
 * must match a `/start <code>` against EVERY org's pending code (one bot's
 * getUpdates stream is shared, so whichever org verifies first also links the
 * others it sees — nothing is lost when updates are acknowledged), and event
 * notifications run from the internal channel outside any request context.
 */
@Injectable()
export class TelegramService {
  private readonly logger = new Logger(TelegramService.name);
  private readonly webUrl: string;
  private readonly linkTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    config: ConfigService,
    @Inject(TELEGRAM_BOT) private readonly bot: TelegramBotApi | null,
  ) {
    this.webUrl = (config.get<string>("APP_WEB_URL") ?? "http://localhost:3000").replace(/\/$/, "");
    this.linkTtlMs = (config.get<number>("TELEGRAM_LINK_TTL_SECONDS") ?? 900) * 1000;
  }

  get configured(): boolean {
    return Boolean(this.bot?.username);
  }

  async status(organizationId: string): Promise<TelegramStatusDto> {
    const row = await this.find(organizationId);
    return this.toStatus(row);
  }

  /** Issue a fresh one-time code (replacing any pending one) and its deep links. */
  async createLink(
    principal: UserPrincipal,
    organizationId: string,
  ): Promise<TelegramLinkResponse> {
    const bot = this.requireBot();
    const code = randomBytes(16).toString("base64url");
    const expiresAt = new Date(Date.now() + this.linkTtlMs);
    const data = { linkCodeHash: hashLinkCode(code), linkCodeExpiresAt: expiresAt };
    const existing = await this.find(organizationId);
    if (existing) {
      await this.prisma.base.telegramConnection.updateMany({ where: { organizationId }, data });
    } else {
      await this.prisma.base.telegramConnection.create({ data: { organizationId, ...data } });
    }
    await this.audit.record({
      organizationId,
      actorId: principal.userId,
      action: "telegram.link_requested",
      targetType: "TelegramConnection",
    });
    return {
      code,
      ...telegramDeepLinks(bot.username as string, code),
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Poll getUpdates for `/start <code>` messages and link every org whose pending
   * code appears. Updates are acknowledged (offset = last update_id + 1) once
   * processed, so they are not seen again.
   */
  async verify(organizationId: string): Promise<TelegramVerifyResponse> {
    const bot = this.requireBot();
    const before = await this.find(organizationId);
    if (!before?.linkCodeHash) {
      return {
        connected: Boolean(before?.chatId),
        reason: before?.chatId ? null : "no_pending_link",
        status: this.toStatus(before),
      };
    }
    const ownHash = before.linkCodeHash;
    let sawOwnExpired = false;

    let offset: number | undefined;
    try {
      for (let page = 0; page < MAX_UPDATE_PAGES; page += 1) {
        const updates = await bot.getUpdates(offset === undefined ? {} : { offset });
        if (updates.length === 0) break;
        for (const update of updates) {
          const outcome = await this.processUpdate(bot, update);
          if (outcome === "expired:" + ownHash) sawOwnExpired = true;
        }
        offset = Math.max(...updates.map((u) => u.update_id)) + 1;
      }
      // Acknowledge the last processed page (no-op if the loop already fetched past it).
      if (offset !== undefined) await bot.getUpdates({ offset, limit: 1 });
    } catch (error) {
      throw this.toProblem(error);
    }

    const after = await this.find(organizationId);
    const linkedNow = Boolean(after?.chatId) && !after?.linkCodeHash;
    let reason: TelegramVerifyResponse["reason"] = null;
    if (!linkedNow) {
      const expired =
        sawOwnExpired ||
        (after?.linkCodeExpiresAt ? after.linkCodeExpiresAt.getTime() < Date.now() : false);
      reason = expired ? "expired" : "not_found";
    }
    return { connected: linkedNow, reason, status: this.toStatus(after) };
  }

  async updateSettings(
    organizationId: string,
    dto: UpdateTelegramSettingsRequest,
  ): Promise<TelegramStatusDto> {
    const existing = await this.find(organizationId);
    if (existing) {
      await this.prisma.base.telegramConnection.updateMany({
        where: { organizationId },
        data: dto,
      });
    } else {
      await this.prisma.base.telegramConnection.create({ data: { organizationId, ...dto } });
    }
    return this.status(organizationId);
  }

  async disconnect(principal: UserPrincipal, organizationId: string): Promise<void> {
    await this.prisma.base.telegramConnection.deleteMany({ where: { organizationId } });
    await this.audit.record({
      organizationId,
      actorId: principal.userId,
      action: "telegram.disconnected",
      targetType: "TelegramConnection",
    });
  }

  async sendTest(organizationId: string): Promise<{ delivered: boolean }> {
    this.requireBot();
    const row = await this.find(organizationId);
    if (!row?.chatId) throw Problems.conflict("Telegram is not connected for this organization.");
    const org = await this.prisma.base.organization.findUnique({
      where: { id: organizationId },
      select: { name: true },
    });
    const delivered = await this.deliver(
      organizationId,
      row.chatId,
      "telegram.test",
      formatTelegramTestMessage(org?.name ?? "SpeechAI"),
    );
    return { delivered };
  }

  /**
   * Best-effort Telegram fan-out for a notification event (called from
   * NotificationsService.dispatch). Never throws.
   */
  async notifyEvent(
    organizationId: string,
    event: string,
    metadata: Record<string, string> = {},
  ): Promise<void> {
    const toggle = EVENT_TOGGLES[event];
    if (!toggle || !this.bot) return;
    try {
      const row = await this.find(organizationId);
      if (!row?.chatId || !row[toggle]) return;
      const html = APPOINTMENT_KIND[event]
        ? await this.appointmentMessage(organizationId, APPOINTMENT_KIND[event], metadata)
        : await this.transferMessage(organizationId, metadata);
      if (!html) return;
      await this.deliver(organizationId, row.chatId, event, html, metadata);
    } catch (error) {
      this.logger.warn(`Telegram notify (${event}) failed: ${String(error)}`);
    }
  }

  // --- internals -------------------------------------------------------------

  private async processUpdate(
    bot: TelegramBotApi,
    update: TelegramUpdate,
  ): Promise<"linked" | `expired:${string}` | "ignored"> {
    const message = update.message ?? update.channel_post;
    const code = parseStartCommand(message?.text, bot.username ?? undefined);
    if (!message || !code) return "ignored";
    const hash = hashLinkCode(code);
    const pending = await this.prisma.base.telegramConnection.findFirst({
      where: { linkCodeHash: hash },
    });
    if (!pending) return "ignored";
    if (!pending.linkCodeExpiresAt || pending.linkCodeExpiresAt.getTime() < Date.now()) {
      return `expired:${hash}`;
    }
    const chat = message.chat;
    // Guarded on the hash so concurrent verifies link (and confirm) only once.
    const result = await this.prisma.base.telegramConnection.updateMany({
      where: { id: pending.id, organizationId: pending.organizationId, linkCodeHash: hash },
      data: {
        chatId: String(chat.id),
        chatType: chat.type,
        chatTitle: describeTelegramChat(chat),
        chatUsername: chat.username ?? null,
        connectedAt: new Date(),
        linkCodeHash: null,
        linkCodeExpiresAt: null,
      },
    });
    if (result.count === 0) return "ignored";
    await this.audit.record({
      organizationId: pending.organizationId,
      actorType: "SYSTEM",
      action: "telegram.connected",
      targetType: "TelegramConnection",
      targetId: pending.id,
      metadata: { chatType: chat.type },
    });
    const org = await this.prisma.base.organization.findUnique({
      where: { id: pending.organizationId },
      select: { name: true },
    });
    await this.deliver(
      pending.organizationId,
      String(chat.id),
      "telegram.connected",
      formatTelegramConnectedMessage(org?.name ?? "SpeechAI"),
    );
    return "linked";
  }

  /** Record a TELEGRAM Notification row, send, and mark it SENT/FAILED. */
  private async deliver(
    organizationId: string,
    chatId: string,
    event: string,
    html: string,
    metadata?: Record<string, string>,
  ): Promise<boolean> {
    if (!this.bot) return false;
    const notification = await this.prisma.base.notification.create({
      data: {
        organizationId,
        channel: "TELEGRAM",
        event,
        recipient: chatId,
        body: html,
        metadata,
        status: "PENDING",
      },
    });
    try {
      await this.bot.sendMessage(chatId, html);
      await this.prisma.base.notification.update({
        where: { id: notification.id },
        data: { status: "SENT", sentAt: new Date() },
      });
      return true;
    } catch (error) {
      this.logger.warn(`Telegram send ${notification.id} failed: ${String(error)}`);
      await this.prisma.base.notification.update({
        where: { id: notification.id },
        data: { status: "FAILED" },
      });
      return false;
    }
  }

  private async appointmentMessage(
    organizationId: string,
    kind: AppointmentEventKind,
    metadata: Record<string, string>,
  ): Promise<string | null> {
    if (!metadata.appointmentId) return null;
    const appointment = await this.prisma.base.appointment.findFirst({
      where: { id: metadata.appointmentId, organizationId },
      include: { customer: { select: { name: true, phoneE164: true } } },
    });
    if (!appointment) return null;
    const timeZone = await this.timezoneFor(organizationId, appointment.agentId);
    return formatAppointmentTelegramMessage({
      kind,
      title: appointment.title,
      startsAt: appointment.startsAt,
      previousStartsAt: metadata.previousStartsAt ? new Date(metadata.previousStartsAt) : null,
      customerName: appointment.customer.name,
      customerPhone: visiblePhone(appointment.customer.phoneE164),
      byAgent: metadata.source === "agent",
      timeZone,
      link: appointment.callId
        ? `${this.webUrl}/dashboard/calls/${appointment.callId}`
        : `${this.webUrl}/dashboard/appointments`,
    });
  }

  private async transferMessage(
    organizationId: string,
    metadata: Record<string, string>,
  ): Promise<string | null> {
    if (!metadata.callId) return null;
    const call = await this.prisma.base.call.findFirst({
      where: { id: metadata.callId, organizationId },
      include: { customer: { select: { name: true } } },
    });
    if (!call) return null;
    return formatTransferTelegramMessage({
      callerPhone: visiblePhone(call.fromE164),
      customerName: call.customer?.name ?? null,
      target: metadata.target ?? call.transferredTo,
      reason: metadata.reason ?? null,
      link: `${this.webUrl}/dashboard/calls/${call.id}`,
    });
  }

  private async timezoneFor(organizationId: string, agentId: string | null): Promise<string> {
    if (!agentId) return parseBookingPolicy(null).timezone;
    const agent = await this.prisma.base.agent.findFirst({
      where: { id: agentId, organizationId },
      select: { config: true },
    });
    return parseBookingPolicy(agent?.config ?? null).timezone;
  }

  private find(organizationId: string): Promise<TelegramConnection | null> {
    return this.prisma.base.telegramConnection.findFirst({ where: { organizationId } });
  }

  private requireBot(): TelegramBotApi {
    if (!this.bot?.username) {
      throw Problems.conflict(
        "Telegram is not configured on this server (set TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_USERNAME).",
      );
    }
    return this.bot;
  }

  private toProblem(error: unknown): Error {
    if (error instanceof TelegramApiError) {
      return Problems.conflict(`Telegram API error: ${error.description}`);
    }
    return error instanceof Error ? error : new Error(String(error));
  }

  private toStatus(row: TelegramConnection | null): TelegramStatusDto {
    const pending =
      row?.linkCodeHash && row.linkCodeExpiresAt && row.linkCodeExpiresAt.getTime() > Date.now()
        ? row.linkCodeExpiresAt.toISOString()
        : null;
    return {
      configured: this.configured,
      botUsername: this.bot?.username ?? null,
      connected: Boolean(row?.chatId),
      chat: row?.chatId
        ? {
            type: row.chatType,
            title: row.chatTitle,
            username: row.chatUsername,
            connectedAt: row.connectedAt?.toISOString() ?? null,
          }
        : null,
      pendingLinkExpiresAt: pending,
      settings: {
        notifyAppointments: row?.notifyAppointments ?? true,
        notifyTransfers: row?.notifyTransfers ?? true,
        notifyCallAlerts: row?.notifyCallAlerts ?? true,
      },
    };
  }
}

function visiblePhone(phone: string | null | undefined): string | null {
  return phone && phone !== PLACEHOLDER_PHONE ? phone : null;
}
