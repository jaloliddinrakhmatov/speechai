import { describe, expect, it } from "vitest";
import { createVoiceProviders } from "@ovozai/integrations";
import { CallSession } from "../call-session";
import { CONTACT_KEYBOARD, TELEGRAM_CHAT_DIRECTIVE, chatEndText } from "./messages";
import { TelegramChatTransport } from "./telegram-transport";
import { AGENT, FakeInternal, ScriptedLlm, fakeBotApi, text, tool } from "./test-fakes";

function chatSession(options: {
  idleMs: number;
  llm: ScriptedLlm;
  voiceReplies?: boolean;
  skipGreeting?: boolean;
}) {
  const bot = fakeBotApi();
  const internal = new FakeInternal();
  const transport = new TelegramChatTransport({
    api: bot.api,
    chatId: 5001,
    idleMs: options.idleMs,
    voiceRepliesEnabled: () => options.voiceReplies ?? false,
    onVoiceReply: (chars) =>
      void internal.reportUsage("call-1", { metric: "TTS_CHARS", quantity: chars }),
    typingIntervalMs: 10,
  });
  const local = createVoiceProviders();
  const session = new CallSession({
    callId: "call-1",
    organizationId: "org-1",
    agent: AGENT,
    providers: { stt: local.stt, tts: local.tts, llm: options.llm },
    internal,
    transport,
    onTranscript: (turn) => {
      if (turn.role === "AGENT") transport.setReplyText(turn.text);
    },
    chat: {
      directive: TELEGRAM_CHAT_DIRECTIVE,
      skipGreeting: options.skipGreeting ?? true,
      startedAtMs: Date.now(),
      endText: chatEndText,
      gateTool: async (name) => {
        if (name === "book_appointment") {
          transport.requestContact();
          return "phone needed";
        }
        return undefined;
      },
    },
  });
  return { bot, internal, transport, session, done: session.run() };
}

describe("TelegramChatTransport + CallSession (chat mode)", () => {
  it("answers a text turn, then ends on idle → COMPLETED/idle_timeout, no CALL_MINUTES", async () => {
    const ctx = chatSession({ idleMs: 60, llm: new ScriptedLlm([text("Ish vaqti 9:00–18:00.")]) });
    const outcome = await ctx.transport.push({ text: "Ish vaqti qanday?", viaVoice: false });
    expect(outcome).toBe("replied");
    expect(ctx.bot.sent.map((m) => m.text)).toEqual(["Ish vaqti 9:00–18:00."]);
    expect(ctx.bot.actions).toContain("typing");

    await ctx.done; // idle window elapses
    const final = ctx.internal.updates.at(-1)!;
    expect(final).toMatchObject({
      status: "COMPLETED",
      endedReason: "idle_timeout",
      recordingConsent: false,
    });
    expect(final.durationSec).toBeGreaterThanOrEqual(1);
    expect(ctx.internal.usages.map((u) => u.metric)).not.toContain("CALL_MINUTES");
    expect(ctx.internal.usages.map((u) => u.metric)).toContain("LLM_TOKENS");
    // Real-time transcript offsets; no consent announcement in a chat.
    expect(ctx.internal.turns.map((t) => t.role)).toEqual(["CALLER", "AGENT"]);
    expect(ctx.internal.turns.some((t) => t.text.includes("recorded"))).toBe(false);
    // A closed conversation drops (so the manager re-sends to a new one).
    expect(await ctx.transport.push({ text: "late", viaVoice: false })).toBe("dropped");
  });

  it("greets on /start (agent greeting only) and adds the channel directive to the prompt", async () => {
    const llm = new ScriptedLlm([text("Albatta!")]);
    const ctx = chatSession({ idleMs: 40, llm, skipGreeting: false });
    await ctx.transport.push({ text: "Salom", viaVoice: false });
    expect(ctx.bot.sent.map((m) => m.text)).toEqual([AGENT.greeting, "Albatta!"]);
    expect(llm.seen[0]![0]!.content).toContain("Telegram text chat");
    await ctx.done;
  });

  it("gated booking shows the contact keyboard and never calls the booking tool", async () => {
    const llm = new ScriptedLlm([
      tool("book_appointment", { title: "Konsultatsiya", startsAt: "2026-12-19T10:00:00+05:00" }),
      text("Iltimos, raqamingizni yuboring."),
    ]);
    const ctx = chatSession({ idleMs: 40, llm });
    await ctx.transport.push({ text: "Ertaga 10 ga yozilmoqchiman", viaVoice: false });
    expect(ctx.internal.booked).toHaveLength(0);
    expect(ctx.internal.events).toContain("tool.gated");
    expect(ctx.bot.sent.at(-1)).toMatchObject({ replyMarkup: CONTACT_KEYBOARD });
    await ctx.done;
  });

  it("sends a voice reply (WAV → sendAudio) for a voice turn when enabled, and meters TTS", async () => {
    const ctx = chatSession({
      idleMs: 40,
      llm: new ScriptedLlm([text("Ha, ochiqmiz.")]),
      voiceReplies: true,
    });
    await ctx.transport.push({ text: "Bugun ochiqmisiz?", viaVoice: true });
    expect(ctx.bot.audio).toEqual([
      expect.objectContaining({ method: "sendAudio", mimeType: "audio/wav" }),
    ]);
    expect(ctx.internal.usages).toContainEqual(
      expect.objectContaining({ metric: "TTS_CHARS", quantity: 13 }),
    );
    await ctx.done;
  });

  it("end_call closes the chat with a localized closing line", async () => {
    const ctx = chatSession({ idleMs: 5_000, llm: new ScriptedLlm([tool("end_call", {})]) });
    await ctx.transport.push({ text: "Rahmat, xayr", viaVoice: false });
    await ctx.done;
    expect(ctx.bot.sent.at(-1)!.text).toBe(chatEndText("UZ"));
    expect(ctx.internal.updates.at(-1)).toMatchObject({
      status: "COMPLETED",
      endedReason: "agent_ended",
    });
  });

  it("tells the customer when the agent fails mid-turn", async () => {
    const failing = new ScriptedLlm([]);
    failing.complete = () => ({
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error("LLM down")) }),
    });
    const ctx = chatSession({ idleMs: 5_000, llm: failing });
    await ctx.transport.push({ text: "Salom", viaVoice: false });
    await ctx.done;
    expect(ctx.internal.updates.at(-1)).toMatchObject({ status: "FAILED" });
    expect(ctx.bot.sent.at(-1)!.text).toMatch(/Kechirasiz/);
  });
});
