import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import {
  TELEGRAM_UPDATE_JOB_NAME,
  TELEGRAM_UPDATE_QUEUE,
  telegramUpdateJobId,
  type TelegramUpdateJob,
} from "@ovozai/contracts";
import { resolveRedisUrl } from "../redis/redis-url";

/**
 * BullMQ producer handing raw Telegram updates to the voice-worker (which runs
 * the conversation). `jobId = tg-<botId>-<update_id>` deduplicates a redelivered
 * update (webhook retry, re-polled batch) for as long as the job is retained.
 */
@Injectable()
export class TelegramUpdateQueue implements OnModuleDestroy {
  private readonly logger = new Logger(TelegramUpdateQueue.name);
  private readonly connection: IORedis;
  private readonly queue: Queue;

  constructor(config: ConfigService) {
    const url = resolveRedisUrl(config.get<string>("REDIS_URL"));
    this.connection = new IORedis(url, { maxRetriesPerRequest: null, lazyConnect: true });
    this.connection.on("error", (error) =>
      this.logger.debug(`Telegram-update Redis error: ${error.message}`),
    );
    this.queue = new Queue(TELEGRAM_UPDATE_QUEUE, { connection: this.connection });
  }

  /** Rejects after `timeoutMs` (Redis down) so a webhook can answer 503 promptly. */
  async enqueue(job: TelegramUpdateJob, updateId: number, timeoutMs = 5_000): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("telegram-update enqueue timed out")), timeoutMs);
    });
    try {
      await Promise.race([this.add(job, updateId), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async add(job: TelegramUpdateJob, updateId: number): Promise<void> {
    await this.queue.add(TELEGRAM_UPDATE_JOB_NAME, job, {
      jobId: telegramUpdateJobId(job.botId, updateId),
      attempts: 3,
      backoff: { type: "exponential", delay: 2_000 },
      // Keep finished ids for a day so redeliveries within that window dedupe.
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: { age: 7 * 86_400 },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close().catch(() => undefined);
    this.connection.disconnect();
  }
}
