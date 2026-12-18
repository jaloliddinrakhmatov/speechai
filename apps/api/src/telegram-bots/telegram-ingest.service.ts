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
/** At most one wake-up ping per this window (a burst of messages needs one). */
const WAKE_THROTTLE_MS = 60_000;

@Injectable()
export class TelegramIngestService {
  private lastWakeAt = 0;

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
      this.wakeVoiceWorker();
      await this.prisma.base.telegramBot
        .updateMany({
          where: { id: bot.id, organizationId: bot.organizationId },
          data: { lastMessageAt: new Date() },
        })
        .catch(() => undefined);
    }
    return { enqueued };
  }

  /**
   * The voice-worker consumes the queue, but on a free host that sleeps when it
   * gets no HTTP traffic (Render free) it would never see the job. When
   * `VOICE_WAKE_URL` is set (its public health URL), ping it — fire-and-forget,
   * throttled — so it boots and drains the queue. Unset → nothing is sent.
   */
  private wakeVoiceWorker(now = Date.now()): void {
    const url = process.env.VOICE_WAKE_URL?.trim();
    if (!url || now - this.lastWakeAt < WAKE_THROTTLE_MS) return;
    this.lastWakeAt = now;
    void fetch(url, { signal: AbortSignal.timeout(90_000) }).catch(() => undefined);
  }
}
