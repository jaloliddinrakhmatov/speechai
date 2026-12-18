import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { CALL_ANALYSIS_JOB_NAME, JOB_QUEUES, type CallAnalysisJob } from "@ovozai/contracts";
import { resolveRedisUrl } from "../redis/redis-url";

/** Grace period before analysing, so late transcript turns/events land first. */
const ANALYSIS_DELAY_MS = 5_000;

/** BullMQ producer for post-call analysis jobs (consumed by apps/jobs-worker). */
@Injectable()
export class CallAnalysisQueue implements OnModuleDestroy {
  private readonly logger = new Logger(CallAnalysisQueue.name);
  private readonly connection: IORedis;
  private readonly queue: Queue;

  constructor(config: ConfigService) {
    const url = resolveRedisUrl(config.get<string>("REDIS_URL"));
    this.connection = new IORedis(url, { maxRetriesPerRequest: null, lazyConnect: true });
    this.connection.on("error", (error) =>
      this.logger.debug(`Call-analysis Redis error: ${error.message}`),
    );
    this.queue = new Queue(JOB_QUEUES.callAnalysis, { connection: this.connection });
  }

  /**
   * Enqueue an analysis. The end-of-call trigger uses `jobId = callId`, so
   * repeated "call ended" reports collapse into one job; a forced re-run gets a
   * unique id (and the processor skips an already-DONE analysis unless forced).
   */
  async enqueue(job: CallAnalysisJob): Promise<void> {
    await this.queue.add(CALL_ANALYSIS_JOB_NAME, job, {
      jobId: job.force ? `${job.callId}-rerun-${Date.now()}` : job.callId,
      delay: job.force ? 0 : ANALYSIS_DELAY_MS,
      attempts: 4,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: 200,
      removeOnFail: 500,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close().catch(() => undefined);
    this.connection.disconnect();
  }
}
