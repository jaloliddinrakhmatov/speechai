import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAiLlmProvider, ToolCallAccumulator, toOpenAiMessage } from "@ovozai/integrations";

function sseResponse(events: unknown[]): Response {
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200 });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("OpenAiLlmProvider tool calls", () => {
  it("forwards every parallel tool-call delta with its index", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_a",
                      function: { name: "check_availability", arguments: "" },
                    },
                    {
                      index: 1,
                      id: "call_b",
                      function: { name: "knowledge_retrieval", arguments: "" },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 1, function: { arguments: '{"query":"hours"}' } }] },
              },
            ],
          },
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 0, function: { arguments: '{"startsAt":"x"}' } }] },
              },
            ],
          },
        ]),
      ),
    );
    const llm = new OpenAiLlmProvider({ apiKey: "k" });
    const acc = new ToolCallAccumulator();
    for await (const chunk of llm.complete({ model: "m", messages: [] })) {
      if (chunk.toolCall) acc.add(chunk.toolCall);
    }
    expect(acc.list()).toEqual([
      { id: "call_a", name: "check_availability", arguments: '{"startsAt":"x"}' },
      { id: "call_b", name: "knowledge_retrieval", arguments: '{"query":"hours"}' },
    ]);
  });

  it("serializes an assistant tool-call message with tool_calls", () => {
    expect(
      toOpenAiMessage({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_a", name: "end_call", arguments: "" }],
      }),
    ).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "call_a", type: "function", function: { name: "end_call", arguments: "{}" } },
      ],
    });
    expect(toOpenAiMessage({ role: "tool", content: "ok", toolCallId: "call_a" })).toEqual({
      role: "tool",
      content: "ok",
      tool_call_id: "call_a",
    });
  });
});
