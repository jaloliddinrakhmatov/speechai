import { Injectable } from "@nestjs/common";
import type { TelegramUpdate } from "@ovozai/integrations";
import { PrismaService } from "../prisma/prisma.service";
import { TelegramUpdateQueue } from "./telegram-update.queue";

/**
 * The single hand-off point for inbound Telegram updates (webhook OR poller):
 * enqueue each `message` update for the voice-worker, then record the bot's
 * last message time. Other update kinds (edits, channel posts) are acknowledged
 * and dropped. Throws when the queue is unavailable so the caller can retry
 * (webhook → 503, Telegram redelivers; poller → offset is not advanced).
 */
@Injectable()
export class TelegramIngestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: TelegramUpdateQueue,
  ) {}

  async ingest(
    bot: { id: string; organizationId: string },
    updates: ReadonlyArray<TelegramUpdate>,
  ): Promise<{ enqueued: number }> {
    let enqueued = 0;
    for (const update of updates) {
      if (!Number.isSafeInteger(update.update_id) || !update.message) continue;
      await this.queue.enqueue(
        {
          botId: bot.id,
          organizationId: bot.organizationId,
          update: update as unknown as Record<string, unknown>,
        },
        update.update_id,
      );
      enqueued += 1;
    }
    if (enqueued > 0) {
      await this.prisma.base.telegramBot
        .updateMany({
          where: { id: bot.id, organizationId: bot.organizationId },
          data: { lastMessageAt: new Date() },
        })
        .catch(() => undefined);
    }
    return { enqueued };
  }
}
