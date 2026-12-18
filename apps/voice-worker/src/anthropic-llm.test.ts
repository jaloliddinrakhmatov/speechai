import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  AnthropicLlmProvider,
  ToolCallAccumulator,
  createVoiceProviders,
  toAnthropicRequest,
  type LlmMessage,
} from "@ovozai/integrations";
import { parseLlmEffort } from "./config";

type StreamEvent = Record<string, unknown>;

/** A stand-in for the SDK client: records the request, replays stream events. */
function fakeClient(events: StreamEvent[], final: Record<string, unknown> = {}) {
  const stream = vi.fn((_params: Record<string, unknown>) => ({
    async *[Symbol.asyncIterator]() {
      for (const event of events) yield event;
    },
    finalMessage: async () => ({ stop_reason: "end_turn", content: [], ...final }),
  }));
  return { client: { messages: { stream } } as unknown as Anthropic, stream };
}

async function drain(provider: AnthropicLlmProvider, messages: LlmMessage[], tools = true) {
  let text = "";
  const acc = new ToolCallAccumulator();
  for await (const chunk of provider.complete({
    model: "gpt-4o-mini",
    messages,
    temperature: 0.3,
    maxTokens: 512,
    tools: tools
      ? [{ name: "book_appointment", description: "Book", parameters: { type: "object" } }]
      : undefined,
  })) {
    text += chunk.textDelta ?? "";
    if (chunk.toolCall) acc.add(chunk.toolCall);
  }
  return { text, calls: acc.list() };
}

describe("toAnthropicRequest", () => {
  it("moves system to the top level, maps tool calls/results and merges adjacent turns", () => {
    const { system, messages } = toAnthropicRequest([
      { role: "system", content: "You are a receptionist." },
      { role: "assistant", content: "Assalomu alaykum!" },
      { role: "user", content: "Ertaga soat 3 ga yozing" },
      { role: "user", content: "Soch olish" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "toolu_1", name: "check_availability", arguments: '{"startsAt":"x"}' },
          { id: "toolu_2", name: "knowledge_retrieval", arguments: "not json" },
        ],
      },
      { role: "tool", content: '{"available":true}', toolCallId: "toolu_1" },
      { role: "tool", content: "", toolCallId: "toolu_2" },
    ]);

    expect(system).toBe("You are a receptionist.");
    // A greeting-first history gets a leading user turn; the two user texts merge.
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(messages[2]!.content).toEqual([
      { type: "text", text: "Ertaga soat 3 ga yozing" },
      { type: "text", text: "Soch olish" },
    ]);
    expect(messages[3]!.content).toEqual([
      { type: "tool_use", id: "toolu_1", name: "check_availability", input: { startsAt: "x" } },
      { type: "tool_use", id: "toolu_2", name: "knowledge_retrieval", input: {} },
    ]);
    // Both results of the round share one user message; empty content is padded.
    expect(messages[4]!.content).toEqual([
      { type: "tool_result", tool_use_id: "toolu_1", content: '{"available":true}' },
      { type: "tool_result", tool_use_id: "toolu_2", content: "(empty)" },
    ]);
  });

  it("never ends on an assistant turn (no prefill)", () => {
    const { messages } = toAnthropicRequest([
      { role: "user", content: "Salom" },
      { role: "assistant", content: "Salom!" },
    ]);
    expect(messages.at(-1)!.role).toBe("user");
  });
});

describe("AnthropicLlmProvider", () => {
  it("sends a Haiku-5.5-safe request and streams text + tool calls", async () => {
    const { client, stream } = fakeClient([
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Bir " } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "soniya." } },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "toolu_9", name: "book_appointment", input: {} },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"startsAt":' },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '"2026-12-22T10:00:00Z"}' },
      },
    ]);
    const llm = new AnthropicLlmProvider({ client });

    const { text, calls } = await drain(llm, [
      { role: "system", content: "SYS" },
      { role: "user", content: "Seshanba 15:00" },
    ]);

    expect(text).toBe("Bir soniya.");
    expect(calls).toEqual([
      { id: "toolu_9", name: "book_appointment", arguments: '{"startsAt":"2026-12-22T10:00:00Z"}' },
    ]);
    const params = stream.mock.calls[0]![0];
    expect(params).toMatchObject({
      model: "claude-haiku-5-5",
      max_tokens: 1024,
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      cache_control: { type: "ephemeral" },
      system: "SYS",
    });
    expect(params).not.toHaveProperty("temperature");
    expect(params.tools).toEqual([
      {
        name: "book_appointment",
        description: "Book",
        input_schema: { type: "object" },
        eager_input_streaming: true,
      },
    ]);
  });

  it("uses an explicit Claude model and effort", async () => {
    const { client, stream } = fakeClient([]);
    const llm = new AnthropicLlmProvider({ client, model: "claude-sonnet-5-5", effort: "medium" });
    await drain(llm, [{ role: "user", content: "hi" }], false);
    expect(stream.mock.calls[0]![0]).toMatchObject({
      model: "claude-sonnet-5-5",
      output_config: { effort: "medium" },
    });
    expect(stream.mock.calls[0]![0]).not.toHaveProperty("tools");
  });

  it("throws on a refusal and on a tool input truncated at max_tokens", async () => {
    const refused = fakeClient([], { stop_reason: "refusal", stop_details: { category: "cyber" } });
    await expect(
      drain(new AnthropicLlmProvider({ client: refused.client }), [{ role: "user", content: "x" }]),
    ).rejects.toThrow("refusal: cyber");

    const truncated = fakeClient([], {
      stop_reason: "max_tokens",
      content: [{ type: "tool_use", id: "t", name: "book_appointment", input: {} }],
    });
    await expect(
      drain(new AnthropicLlmProvider({ client: truncated.client }), [
        { role: "user", content: "x" },
      ]),
    ).rejects.toThrow("truncated");
  });
});

describe("wiring", () => {
  it("createVoiceProviders builds the Claude LLM and needs a key", () => {
    const providers = createVoiceProviders({ llmProvider: "anthropic", llmApiKey: "sk-ant-test" });
    expect(providers.llm.name).toBe("anthropic-llm");
    expect(() => createVoiceProviders({ llmProvider: "anthropic" })).toThrow(
      /LLM provider requires an API key/,
    );
  });

  it("parses VOICE_LLM_EFFORT, rejecting levels invalid with thinking off", () => {
    expect(parseLlmEffort("Medium")).toBe("medium");
    expect(parseLlmEffort("xhigh")).toBeUndefined();
    expect(parseLlmEffort(undefined)).toBeUndefined();
  });
});
