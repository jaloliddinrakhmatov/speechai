import type { ProviderConfig } from "./types";

/** A tool/function call the assistant made (echoed back in history). */
export interface LlmToolCall {
  id: string;
  name: string;
  /** Raw JSON arguments string, exactly as the model produced it. */
  arguments: string;
}

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Present on tool-result messages. */
  toolCallId?: string;
  /** Present on an assistant message that requested tool calls. OpenAI-compatible
   *  APIs reject a `role:"tool"` message unless the preceding assistant message
   *  carries the matching `tool_calls`. */
  toolCalls?: LlmToolCall[];
}

/** A function/tool the model may call during a conversation. */
export interface LlmTool {
  name: string;
  description: string;
  /** JSON Schema for the tool arguments. */
  parameters: Record<string, unknown>;
}

/** A streamed piece of the model's response: text delta and/or a tool call. */
export interface LlmStreamChunk {
  textDelta?: string;
  toolCall?: {
    /** Position of this call among parallel tool calls in one response. Deltas
     *  sharing an index belong to the same call. Defaults to 0 when absent. */
    index?: number;
    /** Call id — typically only on the first delta of a call ("" otherwise). */
    id: string;
    /** Function name — typically only on the first delta of a call. */
    name: string;
    argumentsDelta: string;
  };
  done: boolean;
}

/**
 * Accumulates streamed tool-call deltas per `index`, so parallel tool calls in
 * one response never get their argument fragments concatenated together.
 */
export class ToolCallAccumulator {
  private readonly calls = new Map<number, { id: string; name: string; arguments: string }>();

  add(delta: NonNullable<LlmStreamChunk["toolCall"]>): void {
    const index = delta.index ?? 0;
    const current = this.calls.get(index) ?? { id: "", name: "", arguments: "" };
    if (!current.id && delta.id) current.id = delta.id;
    if (!current.name && delta.name) current.name = delta.name;
    current.arguments += delta.argumentsDelta ?? "";
    this.calls.set(index, current);
  }

  get size(): number {
    return this.calls.size;
  }

  /** Completed calls ordered by index; calls without a name are dropped and a
   *  missing id gets a stable synthetic one. */
  list(): LlmToolCall[] {
    return [...this.calls.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, call]) => call.name)
      .map(([index, call]) => ({
        id: call.id || `call_${index}`,
        name: call.name,
        arguments: call.arguments,
      }));
  }
}

export interface LlmCompletionOptions extends ProviderConfig {
  model: string;
  messages: LlmMessage[];
  tools?: LlmTool[];
  temperature?: number;
  maxTokens?: number;
}

/**
 * Streaming chat-completion provider with tool/function calling. Keeping this
 * provider-agnostic lets the voice-worker swap or fall back between LLMs.
 */
export interface LlmProvider {
  readonly name: string;
  complete(options: LlmCompletionOptions): AsyncIterable<LlmStreamChunk>;
}
