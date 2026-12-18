import { Worker, type Job } from "bullmq";
import IORedis from "ioredis";
import { TELEGRAM_UPDATE_QUEUE, telegramUpdateJobSchema } from "@ovozai/contracts";
import type { TelegramConversationManager } from "./conversation-manager";

export interface TelegramConsumerOptions {
  redisUrl: string;
  /** Updates processed in parallel (different chats; one chat is always sequential). */
  concurrency: number;
  manager: TelegramConversationManager;
  /** How often to close conversations a dead worker left open. */
  sweepIntervalMs: number;
  logger: (message: string) => void;
}

/**
 * Consume the `telegram-update` queue (produced by the API's webhook/poller) and
 * run each update through the conversation manager. A job completes once the
 * reply is sent; a failure is retried by BullMQ (attempts set by the producer).
 */
export function startTelegramConsumer(options: TelegramConsumerOptions): {
  close: () => Promise<void>;
} {
  const connection = new IORedis(options.redisUrl, {
    maxRetriesPerRequest: null,
    retryStrategy: (attempts: number) => Math.min(attempts * 200, 5_000),
  });
  connection.on("error", (error) => options.logger(`[telegram] Redis error: ${error.message}`));

  const worker = new Worker(
    TELEGRAM_UPDATE_QUEUE,
    async (job: Job) => {
      await options.manager.handleUpdate(telegramUpdateJobSchema.parse(job.data));
    },
    {
      connection,
      concurrency: options.concurrency,
      // Same idle-polling knobs as the jobs-worker (metered Redis, e.g. Upstash free).
      ...(Number(process.env.BULLMQ_DRAIN_DELAY_S) > 0
        ? { drainDelay: Number(process.env.BULLMQ_DRAIN_DELAY_S) }
        : {}),
      ...(Number(process.env.BULLMQ_STALLED_INTERVAL_MS) > 0
        ? { stalledInterval: Number(process.env.BULLMQ_STALLED_INTERVAL_MS) }
        : {}),
    },
  );
  worker.on("failed", (job, error) =>
    options.logger(`[telegram] update ${job?.id ?? "?"} failed: ${error.message}`),
  );
  worker.on("error", (error) => options.logger(`[telegram] worker error: ${error.message}`));

  const sweep = () =>
    void options.manager
      .sweep()
      .then((closed) => {
        if (closed > 0) options.logger(`[telegram] closed ${closed} idle conversation(s)`);
      })
      .catch((error: unknown) =>
        options.logger(
          `[telegram] sweep failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  const firstSweep = setTimeout(sweep, 15_000);
  const timer = setInterval(sweep, options.sweepIntervalMs);

  return {
    close: async () => {
      clearTimeout(firstSweep);
      clearInterval(timer);
      await worker.close();
      connection.disconnect();
    },
  };
}
