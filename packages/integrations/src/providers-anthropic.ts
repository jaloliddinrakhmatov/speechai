import Anthropic from "@anthropic-ai/sdk";
import type { LlmCompletionOptions, LlmMessage, LlmProvider, LlmStreamChunk } from "./llm";

/**
 * Claude (Anthropic Messages API) as the voice/chat agent's LLM — official
 * `@anthropic-ai/sdk`, streaming, with the agent's tools.
 *
 * Defaults are tuned for a real-time receptionist on `claude-haiku-5-5`:
 * - `thinking: {type: "disabled"}` + `output_config.effort: "low"` — short turns,
 *   lowest latency (Haiku 5.5 accepts `disabled` at effort low/medium/high; at
 *   xhigh/max it is a 400, so the effort is clamped below).
 * - No `temperature`/`top_p`: non-default sampling params are a 400 on Haiku 5.5.
 * - No assistant prefill: the request always ends with a user turn (or tool results).
 * - Top-level `cache_control` caches the (append-only) conversation prefix, so
 *   the system prompt + tools + earlier turns are cache reads on later turns.
 * - Tools use `eager_input_streaming`; inputs are parsed by CallSession and
 *   validated again by the internal API (zod) before anything is booked.
 * - Refusals (`stop_reason: "refusal"`; Haiku 5.5 has no server-side fallback)
 *   and tool input truncated at `max_tokens` throw, so the turn fails cleanly.
 * The SDK retries 429/5xx itself (`maxRetries`).
 */
export const ANTHROPIC_DEFAULT_LLM_MODEL = "claude-haiku-5-5";

export type AnthropicEffort = "low" | "medium" | "high";

export interface AnthropicLlmConfig {
  apiKey?: string;
  model?: string;
  /** Thinking stays disabled, so only low/medium/high are valid. Default "low". */
  effort?: AnthropicEffort;
  /** Test seam / custom client. */
  client?: Anthropic;
}

/** Floor for `max_tokens` so a short-answer cap never truncates a tool call. */
const MIN_MAX_TOKENS = 1024;

type Block =
  Anthropic.TextBlockParam | Anthropic.ToolUseBlockParam | Anthropic.ToolResultBlockParam;

function parseArguments(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Map the provider-neutral history to Messages API params. System messages go
 * to `system`; tool results become `tool_result` blocks in a user turn; adjacent
 * same-role turns are merged (tool results of one round must share a message);
 * the list starts and ends with a user turn. Exported for unit tests.
 */
export function toAnthropicRequest(messages: readonly LlmMessage[]): {
  system: string;
  messages: Anthropic.MessageParam[];
} {
  const system: string[] = [];
  const out: Array<{ role: "user" | "assistant"; content: Block[] }> = [];
  const push = (role: "user" | "assistant", blocks: Block[]) => {
    if (blocks.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };

  for (const m of messages) {
    if (m.role === "system") {
      if (m.content.trim()) system.push(m.content);
      continue;
    }
    if (m.role === "tool") {
      push("user", [
        { type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content || "(empty)" },
      ]);
      continue;
    }
    const blocks: Block[] = [];
    if (m.content.trim()) blocks.push({ type: "text", text: m.content });
    if (m.role === "assistant") {
      for (const call of m.toolCalls ?? []) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: parseArguments(call.arguments),
        });
      }
    }
    push(m.role, blocks);
  }

  // The API needs the first turn to be the user's (a resumed chat can start with
  // the agent's greeting) and rejects a trailing assistant turn (prefill).
  if (out[0]?.role !== "user") {
    out.unshift({ role: "user", content: [{ type: "text", text: "(The conversation begins.)" }] });
  }
  if (out[out.length - 1]?.role !== "user") {
    out.push({ role: "user", content: [{ type: "text", text: "(Please continue.)" }] });
  }
  return { system: system.join("\n\n"), messages: out };
}

export class AnthropicLlmProvider implements LlmProvider {
  readonly name = "anthropic-llm";
  private readonly client: Anthropic;

  constructor(private readonly config: AnthropicLlmConfig = {}) {
    this.client =
      config.client ?? new Anthropic({ apiKey: config.apiKey, maxRetries: 2, timeout: 30_000 });
  }

  async *complete(options: LlmCompletionOptions): AsyncIterable<LlmStreamChunk> {
    const { system, messages } = toAnthropicRequest(options.messages);
    // CallSession sends a generic default model name; only a Claude id is used as is.
    const model = options.model?.startsWith("claude-")
      ? options.model
      : (this.config.model ?? ANTHROPIC_DEFAULT_LLM_MODEL);

    const stream = this.client.messages.stream({
      model,
      max_tokens: Math.max(options.maxTokens ?? MIN_MAX_TOKENS, MIN_MAX_TOKENS),
      thinking: { type: "disabled" },
      output_config: { effort: this.config.effort ?? "low" },
      cache_control: { type: "ephemeral" },
      ...(system ? { system } : {}),
      messages,
      ...(options.tools?.length
        ? {
            tools: options.tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.parameters as Anthropic.Tool.InputSchema,
              eager_input_streaming: true,
            })),
          }
        : {}),
    });

    for await (const event of stream) {
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
        yield {
          toolCall: {
            index: event.index,
            id: event.content_block.id,
            name: event.content_block.name,
            argumentsDelta: "",
          },
          done: false,
        };
      } else if (event.type === "content_block_delta") {
        if (event.delta.type === "text_delta") {
          yield { textDelta: event.delta.text, done: false };
        } else if (event.delta.type === "input_json_delta") {
          yield {
            toolCall: {
              index: event.index,
              id: "",
              name: "",
              argumentsDelta: event.delta.partial_json,
            },
            done: false,
          };
        }
      }
    }

    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") {
      const category = final.stop_details?.category ?? "unspecified";
      throw new Error(`Claude declined this turn (refusal: ${category})`);
    }
    if (final.stop_reason === "max_tokens" && final.content.some((b) => b.type === "tool_use")) {
      throw new Error("Claude tool input was truncated (max_tokens)");
    }
    yield { done: true };
  }
}
