import { formatCallAlertTelegramMessage, type TelegramBotApi } from "@ovozai/integrations";
import type { PrismaClient } from "@ovozai/database";

/** Placeholder phone used for callers without caller ID (never shown). */
const PLACEHOLDER_PHONE = "+000000000000";

export interface CallAlert {
  organizationId: string;
  callId: string;
  callerPhone: string | null;
  customerName: string | null;
  summary: string | null;
  sentiment: string | null;
  qualityScore: number | null;
  followUpNeeded: boolean;
  followUpNote: string | null;
}

export interface CallAlertSender {
  send(alert: CallAlert): Promise<boolean>;
}

/** An analysed call deserves a human's attention. */
export function needsAlert(a: {
  sentiment: string | null;
  qualityScore: number | null;
  followUpNeeded: boolean;
}): boolean {
  return (
    a.sentiment === "NEGATIVE" ||
    (typeof a.qualityScore === "number" && a.qualityScore < 50) ||
    a.followUpNeeded
  );
}

/**
 * Sends post-call alerts to the org's linked Telegram chat (if any, and if the
 * org's `notifyCallAlerts` toggle is on), recording a TELEGRAM Notification row
 * with the delivery status — the same contract as the API's TelegramService.
 */
export class TelegramCallAlerts implements CallAlertSender {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly bot: TelegramBotApi,
    private readonly webUrl: string,
  ) {}

  async send(alert: CallAlert): Promise<boolean> {
    const connection = await this.prisma.telegramConnection.findFirst({
      where: {
        organizationId: alert.organizationId,
        chatId: { not: null },
        notifyCallAlerts: true,
      },
      select: { chatId: true },
    });
    if (!connection?.chatId) return false;
    const html = formatCallAlertTelegramMessage({
      callerPhone:
        alert.callerPhone && alert.callerPhone !== PLACEHOLDER_PHONE ? alert.callerPhone : null,
      customerName: alert.customerName,
      summary: alert.summary,
      sentiment: alert.sentiment,
      qualityScore: alert.qualityScore,
      followUpNeeded: alert.followUpNeeded,
      followUpNote: alert.followUpNote,
      link: `${this.webUrl.replace(/\/$/, "")}/dashboard/calls/${alert.callId}`,
    });
    const notification = await this.prisma.notification.create({
      data: {
        organizationId: alert.organizationId,
        channel: "TELEGRAM",
        event: "call.alert",
        recipient: connection.chatId,
        body: html,
        metadata: { callId: alert.callId },
        status: "PENDING",
      },
    });
    try {
      await this.bot.sendMessage(connection.chatId, html);
      await this.prisma.notification.update({
        where: { id: notification.id },
        data: { status: "SENT", sentAt: new Date() },
      });
      return true;
    } catch (error) {
      console.warn(
        "[jobs-worker] telegram call alert %s failed: %s",
        notification.id,
        error instanceof Error ? error.message : String(error),
      );
      await this.prisma.notification.update({
        where: { id: notification.id },
        data: { status: "FAILED" },
      });
      return false;
    }
  }
}
