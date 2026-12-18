import { describe, expect, it } from "vitest";
import {
  ToolCallAccumulator,
  createVoiceProviders,
  type LlmCompletionOptions,
  type LlmMessage,
  type LlmProvider,
  type LlmStreamChunk,
  type SttProvider,
} from "@ovozai/integrations";
import type {
  BookAppointmentToolRequest,
  BookAppointmentToolResponse,
  CallEventReport,
  CallUpdateReport,
  CancelAppointmentToolResponse,
  CheckAvailabilityToolResponse,
  KnowledgeRetrievalToolRequest,
  KnowledgeRetrievalToolResponse,
  RecordWerRequest,
  RescheduleAppointmentToolResponse,
  TranscriptTurnReport,
  TransferCallToolRequest,
  TransferCallToolResponse,
  UsageReport,
  VoiceAgentConfig,
} from "@ovozai/contracts";
import { CallSession, detectLanguage } from "./call-session";
import { SimulatedTransport } from "./transport";
import type { VoiceInternalClient } from "./internal-client";

/** An LLM that replays scripted responses and snapshots the history it saw. */
class ScriptedLlm implements LlmProvider {
  readonly name = "scripted";
  readonly seen: LlmMessage[][] = [];
  private call = 0;
  constructor(private readonly responses: LlmStreamChunk[][]) {}
  async *complete(options: LlmCompletionOptions): AsyncIterable<LlmStreamChunk> {
    this.seen.push(structuredClone(options.messages));
    const response = this.responses[this.call] ?? [{ textDelta: "Okay.", done: false }];
    this.call += 1;
    for (const chunk of response) yield chunk;
    yield { done: true };
  }
}

function toolDelta(index: number, id: string, name: string, args: string): LlmStreamChunk {
  return { toolCall: { index, id, name, argumentsDelta: args }, done: false };
}

class FakeInternalClient implements VoiceInternalClient {
  booked: BookAppointmentToolRequest[] = [];
  availabilityChecks = 0;
  events: string[] = [];
  turns: Array<{ role: string; text: string }> = [];
  updates: CallUpdateReport[] = [];
  usages: UsageReport[] = [];

  createCall(): never {
    throw new Error("not used in this test");
  }
  async appendEvent(_callId: string, req: CallEventReport): Promise<{ id: string }> {
    this.events.push(req.type);
    return { id: "evt" };
  }
  async appendTranscriptTurn(_callId: string, req: TranscriptTurnReport): Promise<{ id: string }> {
    this.turns.push({ role: req.role, text: req.text });
    return { id: "turn" };
  }
  async updateCall(_callId: string, req: CallUpdateReport): Promise<unknown> {
    this.updates.push(req);
    return {};
  }
  async reportUsage(_callId: string, req: UsageReport): Promise<{ id: string }> {
    this.usages.push(req);
    return { id: "usage" };
  }
  async knowledgeRetrieval(
    _callId: string,
    _req: KnowledgeRetrievalToolRequest,
  ): Promise<KnowledgeRetrievalToolResponse> {
    return {
      results: [
        {
          chunkId: "11111111-1111-1111-1111-111111111111",
          documentId: "22222222-2222-2222-2222-222222222222",
          documentTitle: "hours",
          ordinal: 0,
          content: "We are open from 9 to 6.",
          score: 0.9,
        },
      ],
    };
  }
  async bookAppointment(
    _callId: string,
    req: BookAppointmentToolRequest,
  ): Promise<BookAppointmentToolResponse> {
    this.booked.push(req);
    return {
      booked: true,
      appointmentId: "33333333-3333-3333-3333-333333333333",
      customerId: "44444444-4444-4444-4444-444444444444",
      status: "PENDING",
      startsAt: req.startsAt,
      startsAtText: req.startsAt,
    };
  }
  async checkAvailability(): Promise<CheckAvailabilityToolResponse> {
    this.availabilityChecks += 1;
    return {
      available: true,
      requestedStartsAt: new Date().toISOString(),
      requestedStartsAtText: "soon",
      suggestions: [],
      suggestionsText: [],
    };
  }
  async rescheduleAppointment(): Promise<RescheduleAppointmentToolResponse> {
    return {
      rescheduled: true,
      appointmentId: "33333333-3333-3333-3333-333333333333",
      startsAt: new Date().toISOString(),
    };
  }
  async cancelAppointment(): Promise<CancelAppointmentToolResponse> {
    return {
      canceled: true,
      appointmentId: "33333333-3333-3333-3333-333333333333",
      startsAt: new Date().toISOString(),
    };
  }
  transfers: TransferCallToolRequest[] = [];
  async transferCall(
    _callId: string,
    req: TransferCallToolRequest,
  ): Promise<TransferCallToolResponse> {
    this.transfers.push(req);
    return { status: "transferred", target: req.target, mode: req.mode };
  }
  async recordWer(_callId: string, _req: RecordWerRequest): Promise<{ id: string }> {
    return { id: "wer" };
  }
}

const AGENT: VoiceAgentConfig = {
  agentId: "a1",
  name: "Reception",
  defaultLanguage: "EN",
  languages: ["EN", "UZ", "RU"],
  systemPrompt: "You are a helpful receptionist.",
  greeting: "Hello, thanks for calling.",
  consentAnnouncement: "This call may be recorded.",
  voiceId: null,
  transferNumber: null,
  config: null,
};

describe("detectLanguage", () => {
  it("detects Russian from Cyrillic", () => {
    expect(detectLanguage("Здравствуйте, когда вы работаете?")).toBe("RU");
  });
  it("detects Uzbek from markers and orthography", () => {
    expect(detectLanguage("Ish vaqtingiz qanday?")).toBe("UZ");
    expect(detectLanguage("Soat 10:00 ga yozmoqchiman")).toBe("UZ");
  });
  it("detects English", () => {
    expect(detectLanguage("What are your opening hours?")).toBe("EN");
    expect(detectLanguage("I want to book an appointment")).toBe("EN");
  });
  it("returns undefined for short ambiguous input", () => {
    expect(detectLanguage("15:00")).toBeUndefined();
    expect(detectLanguage("ok")).toBeUndefined();
  });
});

describe("CallSession (simulated call through the real local pipeline)", () => {
  it("runs STT→LLM→TTS, tools, barge-in, and reports to the internal channel", async () => {
    const internal = new FakeInternalClient();
    const transport = new SimulatedTransport([
      { text: "What are your opening hours?", language: "en" },
      { text: "I want to book an appointment", language: "en" },
      { text: "Thanks, goodbye", language: "en", bargeInAfterChunks: 1 },
    ]);

    const session = new CallSession({
      callId: "call-1",
      organizationId: "org-1",
      agent: AGENT,
      providers: createVoiceProviders({ provider: "local" }),
      internal,
      transport,
    });

    await session.run();

    expect(session.currentState).toBe("ended");

    // Caller turns transcribed, greeting + replies reported.
    const callerTexts = internal.turns.filter((t) => t.role === "CALLER").map((t) => t.text);
    expect(callerTexts).toContain("What are your opening hours?");
    const agentTexts = internal.turns.filter((t) => t.role === "AGENT").map((t) => t.text);
    expect(agentTexts.some((t) => t.includes("Hello, thanks for calling."))).toBe(true);

    // Knowledge-grounded answer surfaced from the tool result.
    expect(agentTexts.some((t) => t.includes("We are open from 9 to 6."))).toBe(true);
    expect(transport.spokenText.some((t) => t.includes("We are open from 9 to 6."))).toBe(true);

    // Booking happened.
    expect(agentTexts.some((t) => t.toLowerCase().includes("booked"))).toBe(true);

    // Lifecycle + tools + barge-in + end reported.
    expect(internal.events).toContain("call.started");
    expect(internal.events).toContain("tool.invoked");
    expect(internal.events).toContain("barge_in");
    expect(internal.events).toContain("call.ended");

    // Call marked in-progress then completed; usage metered.
    expect(internal.updates.some((u) => u.status === "IN_PROGRESS")).toBe(true);
    expect(internal.updates.some((u) => u.status === "COMPLETED")).toBe(true);
    expect(internal.usages.some((u) => u.metric === "CALL_MINUTES")).toBe(true);
  });

  it("transfers the call to a human when the caller asks for one", async () => {
    const internal = new FakeInternalClient();
    const transport = new SimulatedTransport([
      { text: "Please connect me to a human operator", language: "en" },
    ]);
    const session = new CallSession({
      callId: "call-2",
      organizationId: "org-1",
      agent: { ...AGENT, transferNumber: "+998901112233" },
      providers: createVoiceProviders({ provider: "local" }),
      internal,
      transport,
    });

    await session.run();

    expect(internal.transfers).toHaveLength(1);
    expect(internal.transfers[0]!.target).toBe("+998901112233");
    expect(internal.updates.some((u) => u.status === "TRANSFERRED")).toBe(true);
  });

  function scriptedSession(
    llm: LlmProvider,
    overrides: Partial<{ agent: VoiceAgentConfig; stt: SttProvider }> = {},
  ) {
    const internal = new FakeInternalClient();
    const local = createVoiceProviders({ provider: "local" });
    const transport = new SimulatedTransport([{ text: "Hi there", language: "en" }]);
    const session = new CallSession({
      callId: "call-x",
      organizationId: "org-1",
      agent: overrides.agent ?? AGENT,
      providers: { stt: overrides.stt ?? local.stt, llm, tts: local.tts },
      internal,
      transport,
    });
    return { internal, session };
  }

  it("accumulates parallel tool-call deltas per index and echoes tool_calls in history", async () => {
    const llm = new ScriptedLlm([
      [
        toolDelta(0, "call_a", "check_availability", '{"startsAt":'),
        toolDelta(1, "call_b", "knowledge_retrieval", '{"query":'),
        toolDelta(0, "", "", '"2030-01-02T10:00:00Z"}'),
        toolDelta(1, "", "", '"hours"}'),
      ],
      [{ textDelta: "We are open and 10am is free.", done: false }],
    ]);
    const { internal, session } = scriptedSession(llm);
    await session.run();

    expect(internal.availabilityChecks).toBe(1);
    const second = llm.seen[1]!;
    const assistant = second.find((m) => m.role === "assistant" && m.toolCalls);
    expect(assistant?.toolCalls).toEqual([
      {
        id: "call_a",
        name: "check_availability",
        arguments: '{"startsAt":"2030-01-02T10:00:00Z"}',
      },
      { id: "call_b", name: "knowledge_retrieval", arguments: '{"query":"hours"}' },
    ]);
    const toolResults = second.filter((m) => m.role === "tool").map((m) => m.toolCallId);
    expect(toolResults).toEqual(["call_a", "call_b"]);
  });

  it("asks for a date/time instead of booking when startsAt is missing", async () => {
    const llm = new ScriptedLlm([
      [toolDelta(0, "call_b", "book_appointment", '{"title":"Haircut"}')],
      [{ textDelta: "What day and time would you like?", done: false }],
    ]);
    const { internal, session } = scriptedSession(llm);
    await session.run();

    expect(internal.booked).toHaveLength(0);
    const toolMsg = llm.seen[1]!.find((m) => m.role === "tool");
    expect(toolMsg?.content).toMatch(/ask the caller/i);
  });

  it("refuses a transfer when the agent has no configured transfer number", async () => {
    const llm = new ScriptedLlm([
      [toolDelta(0, "call_t", "transfer_call", '{"target":"+19995550000","mode":"cold"}')],
      [{ textDelta: "Sorry, nobody is available right now.", done: false }],
    ]);
    const { internal, session } = scriptedSession(llm);
    await session.run();

    expect(internal.transfers).toHaveLength(0);
    expect(internal.updates.some((u) => u.status === "TRANSFERRED")).toBe(false);
    expect(llm.seen[1]!.find((m) => m.role === "tool")?.content).toMatch(/unavailable/i);
  });

  it("ends the call as FAILED (usage still reported) when a provider throws", async () => {
    const failingStt: SttProvider = {
      name: "broken",
      // eslint-disable-next-line require-yield
      async *transcribe() {
        throw new Error("stt down");
      },
    };
    const { internal, session } = scriptedSession(new ScriptedLlm([]), { stt: failingStt });
    await expect(session.run()).resolves.toBeUndefined();

    expect(session.currentState).toBe("ended");
    expect(internal.updates.some((u) => u.status === "FAILED")).toBe(true);
    expect(internal.events).toContain("call.failed");
    expect(internal.usages.some((u) => u.metric === "CALL_MINUTES")).toBe(true);
  });
});

describe("ToolCallAccumulator", () => {
  it("keeps interleaved calls apart and synthesizes missing ids", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 1, id: "", name: "end_call", argumentsDelta: "{}" });
    acc.add({ index: 0, id: "x", name: "knowledge_retrieval", argumentsDelta: '{"q"' });
    acc.add({ index: 0, id: "", name: "", argumentsDelta: ':"a"}' });
    expect(acc.list()).toEqual([
      { id: "x", name: "knowledge_retrieval", arguments: '{"q":"a"}' },
      { id: "call_1", name: "end_call", arguments: "{}" },
    ]);
  });
});
