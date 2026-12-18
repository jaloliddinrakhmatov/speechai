import { describe, expect, it } from "vitest";
import { workerTuningFromEnv } from "./worker-tuning";

describe("workerTuningFromEnv", () => {
  it("keeps BullMQ defaults when unset or invalid", () => {
    expect(workerTuningFromEnv({})).toEqual({});
    expect(
      workerTuningFromEnv({ BULLMQ_DRAIN_DELAY_S: "abc", BULLMQ_STALLED_INTERVAL_MS: "-5" }),
    ).toEqual({});
  });

  it("reads the idle-polling knobs", () => {
    expect(
      workerTuningFromEnv({ BULLMQ_DRAIN_DELAY_S: "300", BULLMQ_STALLED_INTERVAL_MS: "300000" }),
    ).toEqual({ drainDelay: 300, stalledInterval: 300_000 });
  });
});
