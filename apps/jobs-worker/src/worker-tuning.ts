/**
 * Idle-polling knobs shared by every BullMQ `Worker` in this process.
 *
 * A metered Redis (e.g. Upstash's free tier, ~500k commands/month) is drained
 * mostly by IDLE workers: each one long-polls (`drainDelay`) and runs a stalled-job
 * check (`stalledInterval`) forever. New jobs wake a blocked worker immediately,
 * so a longer drainDelay doesn't add latency; a longer stalledInterval only slows
 * recovery of jobs whose worker crashed. Defaults keep BullMQ's own values.
 */
export interface WorkerTuning {
  drainDelay?: number;
  stalledInterval?: number;
}

function positive(raw: string | undefined): number | undefined {
  const value = Number(raw);
  return raw && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function workerTuningFromEnv(env: NodeJS.ProcessEnv = process.env): WorkerTuning {
  const tuning: WorkerTuning = {};
  const drainDelay = positive(env.BULLMQ_DRAIN_DELAY_S);
  const stalledInterval = positive(env.BULLMQ_STALLED_INTERVAL_MS);
  if (drainDelay !== undefined) tuning.drainDelay = drainDelay;
  if (stalledInterval !== undefined) tuning.stalledInterval = stalledInterval;
  return tuning;
}
