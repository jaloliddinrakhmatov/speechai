import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  AnthropicCallAnalyzer,
  CALL_ANALYSIS_SYSTEM_PROMPT,
  SERVER_SIDE_FALLBACK_BETA,
  buildUserMessage,
} from "./anthropic-analyzer";
import { CallAnalysisRejectedError, type CallAnalysisInput } from "./types";
import { createCallAnalyzerFromEnv } from "./index";

const INPUT: CallAnalysisInput = {
  callId: "c1",
  language: "UZ",
  status: "COMPLETED",
  durationSec: 42,
  endedReason: "caller_hangup",
  knownCustomerName: null,
  turns: [
    { role: "AGENT", text: "Assalomu alaykum" },
    { role: "CALLER", text: "Ertaga yozilsam bo‘ladimi?" },
    { role: "TOOL", text: '{"booked":true}' },
  ],
  facts: {
    booked: true,
    rescheduled: false,
    canceled: false,
    transferred: false,
    toolsInvoked: ["book_appointment"],
    toolFailures: 0,
  },
};

const VALID = {
  summary: "Mijoz ertaga yozildi.",
  sentiment: "POSITIVE",
  intent: "BOOKING",
  outcome: "BOOKED",
  qualityScore: 92,
  customerName: null,
  followUpNeeded: false,
  followUpNote: null,
};

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: JSON.stringify(VALID) },
    ],
    stop_reason: "end_turn",
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 10 },
    ...overrides,
  };
}

function analyzerWith(create: ReturnType<typeof vi.fn>) {
  const client = { beta: { messages: { create } } } as unknown as Anthropic;
  return new AnthropicCallAnalyzer({ client });
}

describe("AnthropicCallAnalyzer", () => {
  it("sends a structured-output request shaped for claude-opus-5-5", async () => {
    const create = vi.fn().mockResolvedValue(message());
    const { result, model } = await analyzerWith(create).analyze(INPUT);

    expect(result).toEqual(VALID);
    expect(model).toBe("claude-opus-5-5");
    const params = create.mock.calls[0]?.[0];
    expect(params.model).toBe("claude-opus-5-5");
    expect(params.betas).toEqual([SERVER_SIDE_FALLBACK_BETA]);
    expect(params.fallbacks).toBe("default");
    expect(params.output_config.effort).toBe("low");
    expect(params.output_config.format.type).toBe("json_schema");
    expect(params.output_config.format.schema.properties).toHaveProperty("qualityScore");
    // Thinking can't be disabled on Opus 5.5; never send it, never prefill, never force tools.
    expect(params).not.toHaveProperty("thinking");
    expect(params).not.toHaveProperty("tool_choice");
    expect(params.messages).toHaveLength(1);
    expect(params.messages[0].role).toBe("user");
    expect(params.system[0].text).toBe(CALL_ANALYSIS_SYSTEM_PROMPT);
    expect(params.system[0].cache_control).toEqual({ type: "ephemeral" });
  });

  it("puts the transcript (not tool rows) and facts in the user message", () => {
    const text = buildUserMessage(INPUT);
    expect(text).toContain("language: UZ");
    expect(text).toContain("booked=yes");
    expect(text).toContain("CALLER: Ertaga yozilsam bo‘ladimi?");
    expect(text).not.toContain('{"booked":true}');
  });

  it("records the fallback model that actually served", async () => {
    const create = vi.fn().mockResolvedValue(message({ model: "claude-opus-4-8" }));
    const { model } = await analyzerWith(create).analyze(INPUT);
    expect(model).toBe("claude-opus-4-8");
  });

  it("treats a refusal as a terminal failure (before reading content)", async () => {
    const create = vi
      .fn()
      .mockResolvedValue(
        message({
          stop_reason: "refusal",
          stop_details: { type: "refusal", category: "cyber" },
          content: [],
        }),
      );
    await expect(analyzerWith(create).analyze(INPUT)).rejects.toThrow(/refusal: cyber/);
    await expect(analyzerWith(create).analyze(INPUT)).rejects.toBeInstanceOf(
      CallAnalysisRejectedError,
    );
  });

  it("treats max_tokens truncation as terminal", async () => {
    const create = vi
      .fn()
      .mockResolvedValue(
        message({ stop_reason: "max_tokens", content: [{ type: "text", text: '{"summary":"x' }] }),
      );
    await expect(analyzerWith(create).analyze(INPUT)).rejects.toThrow(/max_tokens/);
  });

  it("rejects schema-invalid output", async () => {
    const create = vi
      .fn()
      .mockResolvedValue(
        message({
          content: [{ type: "text", text: JSON.stringify({ ...VALID, qualityScore: 140 }) }],
        }),
      );
    await expect(analyzerWith(create).analyze(INPUT)).rejects.toThrow(/schema validation/);
  });

  it("maps 4xx SDK errors to terminal failures and rethrows retryable ones", async () => {
    const bad = new Anthropic.BadRequestError(400, { type: "error" }, "bad request", new Headers());
    await expect(
      analyzerWith(vi.fn().mockRejectedValue(bad)).analyze(INPUT),
    ).rejects.toBeInstanceOf(CallAnalysisRejectedError);
    const limited = new Anthropic.RateLimitError(
      429,
      { type: "error" },
      "slow down",
      new Headers(),
    );
    const err = await analyzerWith(vi.fn().mockRejectedValue(limited))
      .analyze(INPUT)
      .catch((e: unknown) => e);
    expect(err).toBe(limited);
    expect(err).not.toBeInstanceOf(CallAnalysisRejectedError);
  });
});

describe("createCallAnalyzerFromEnv", () => {
  it("defaults to anthropic when a key is set, else local", () => {
    expect(createCallAnalyzerFromEnv({ ANTHROPIC_API_KEY: "sk-test" }).name).toBe("anthropic");
    expect(createCallAnalyzerFromEnv({ ANTHROPIC_API_KEY: "sk-test" }).model).toBe(
      "claude-opus-5-5",
    );
    expect(createCallAnalyzerFromEnv({}).name).toBe("local");
    expect(
      createCallAnalyzerFromEnv({ ANTHROPIC_API_KEY: "sk-test", CALL_ANALYSIS_PROVIDER: "local" })
        .name,
    ).toBe("local");
    expect(
      createCallAnalyzerFromEnv({
        ANTHROPIC_API_KEY: "sk",
        CALL_ANALYSIS_MODEL: "claude-sonnet-5-5",
      }).model,
    ).toBe("claude-sonnet-5-5");
  });
});
