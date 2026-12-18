import { describe, expect, it } from "vitest";
import { createVoiceProviders, textToAudio } from "@ovozai/integrations";
import { TelegramConversationManager, transcribeVoiceNote } from "./conversation-manager";
import { CONTACT_KEYBOARD, REMOVE_KEYBOARD, TEXTS } from "./messages";
import { FakeInternal, ScriptedLlm, fakeBotApi, messageUpdate, text, tool } from "./test-fakes";

function setup(llm: ScriptedLlm, files: Record<string, Uint8Array> = {}) {
  const bot = fakeBotApi(files);
  const internal = new FakeInternal();
  const local = createVoiceProviders();
  const manager = new TelegramConversationManager({
    internal,
    providers: { stt: local.stt, tts: local.tts, llm },
    idleMinutes: 30,
    botFactory: () => bot.api,
  });
  return { bot, internal, manager };
}

describe("TelegramConversationManager", () => {
  it("answers a text question in one conversation per chat (Call opened once, idle window passed)", async () => {
    const llm = new ScriptedLlm([
      tool("knowledge_retrieval", { query: "ish vaqti" }),
      text("Ish vaqtimiz 9:00–18:00."),
      text("Manzil: Toshkent."),
    ]);
    const { bot, internal, manager } = setup(llm);
    await manager.handleUpdate(messageUpdate(1, { text: "Ish vaqtingiz qanday?" }));
    await manager.handleUpdate(messageUpdate(2, { text: "Manzil qayerda?" }));

    expect(internal.opens).toHaveLength(1);
    expect(internal.opens[0]).toMatchObject({ botId: "bot-1", chatId: "5001", idleMinutes: 30 });
    expect(internal.opens[0]!.user).toMatchObject({
      id: "5001",
      username: "ali",
      firstName: "Ali",
    });
    expect(bot.sent.map((m) => m.text)).toEqual(["Ish vaqtimiz 9:00–18:00.", "Manzil: Toshkent."]);
    expect(internal.turns.map((t) => t.role)).toEqual(["CALLER", "AGENT", "CALLER", "AGENT"]);
  });

  it("deduplicates a redelivered update_id", async () => {
    const { bot, manager } = setup(new ScriptedLlm([text("Salom!"), text("Again?")]));
    await manager.handleUpdate(messageUpdate(7, { text: "Salom" }));
    await manager.handleUpdate(messageUpdate(7, { text: "Salom" }));
    expect(bot.sent).toHaveLength(1);
  });

  it("asks for the phone via a contact button, rejects a foreign contact, then books after the own contact", async () => {
    const startsAt = "2026-12-19T10:00:00+05:00";
    const llm = new ScriptedLlm([
      tool("book_appointment", { title: "Konsultatsiya", startsAt }),
      text("Iltimos, pastdagi tugma orqali raqamingizni yuboring."),
      tool("book_appointment", { title: "Konsultatsiya", startsAt }),
      text("Band qilindi: 19-dekabr, 10:00."),
    ]);
    const { bot, internal, manager } = setup(llm);

    await manager.handleUpdate(messageUpdate(1, { text: "Ertaga soat 10 ga yozib qo'ying" }));
    expect(internal.booked).toHaveLength(0);
    expect(bot.sent.at(-1)!.replyMarkup).toEqual(CONTACT_KEYBOARD);

    // Someone else's contact is refused without touching the conversation.
    await manager.handleUpdate(
      messageUpdate(2, {
        contact: { phone_number: "998900000000", first_name: "Vali", user_id: 6002 },
      }),
    );
    expect(internal.contacts).toHaveLength(0);
    expect(bot.sent.at(-1)).toMatchObject({
      text: TEXTS.contactNotOwn,
      replyMarkup: CONTACT_KEYBOARD,
    });

    await manager.handleUpdate(
      messageUpdate(3, {
        contact: { phone_number: "998901234567", first_name: "Ali", user_id: 5001 },
      }),
    );
    expect(internal.contacts).toEqual([{ phone: "998901234567", telegramUserId: "5001" }]);
    expect(internal.booked).toHaveLength(1);
    expect(internal.booked[0]).toMatchObject({ startsAt });
    expect(bot.sent.at(-1)).toMatchObject({
      text: "Band qilindi: 19-dekabr, 10:00.",
      replyMarkup: REMOVE_KEYBOARD,
    });
    // The shared phone reached the model as a caller turn.
    expect(
      internal.turns.some(
        (t) => t.role === "CALLER" && t.text === "[Shared phone number: +998901234567]",
      ),
    ).toBe(true);
  });

  it("transcribes a voice note (getFile → download → STT) and meters STT seconds", async () => {
    const note = textToAudio("Bugun ochiqmisizlar?").data;
    const llm = new ScriptedLlm([text("Ha, 18:00 gacha ochiqmiz.")]);
    const { bot, internal, manager } = setup(llm, { f1: note });
    internal.runtime = { ...internal.runtime, voiceReplies: true };

    await manager.handleUpdate(
      messageUpdate(1, { voice: { file_id: "f1", duration: 3, mime_type: "audio/ogg" } }),
    );

    expect(bot.mock.getFile).toHaveBeenCalledWith("f1");
    expect(internal.turns[0]).toMatchObject({ role: "CALLER", text: "Bugun ochiqmisizlar?" });
    expect(internal.usages).toContainEqual(
      expect.objectContaining({ metric: "STT_SECONDS", quantity: 3 }),
    );
    expect(bot.sent.at(-1)!.text).toBe("Ha, 18:00 gacha ochiqmiz.");
    expect(bot.audio).toHaveLength(1); // voice reply (local TTS → WAV → sendAudio)
  });

  it("refuses over-long voice notes and unsupported messages without calling the agent", async () => {
    const llm = new ScriptedLlm([]);
    const { bot, internal, manager } = setup(llm);
    await manager.handleUpdate(messageUpdate(1, { voice: { file_id: "big", duration: 600 } }));
    await manager.handleUpdate(messageUpdate(2, { sticker: { file_id: "s" } }));
    expect(bot.sent.map((m) => m.text)).toEqual([TEXTS.voiceTooLong, TEXTS.unsupported]);
    expect(llm.seen).toHaveLength(0);
    expect(internal.opens).toHaveLength(1); // the voice note opened the conversation
  });

  it("ignores updates for a disabled bot", async () => {
    const { bot, internal, manager } = setup(new ScriptedLlm([text("x")]));
    internal.runtime = { ...internal.runtime, enabled: false };
    await manager.handleUpdate(messageUpdate(1, { text: "Salom" }));
    expect(bot.sent).toHaveLength(0);
    expect(internal.opens).toHaveLength(0);
  });

  it("resumes after a worker restart: replays the transcript into the LLM and skips the greeting", async () => {
    const llm = new ScriptedLlm([text("Ha, eslayman.")]);
    const { bot, internal, manager } = setup(llm);
    internal.resume = {
      resumed: true,
      history: [
        { role: "CALLER", text: "Narxlar qancha?", language: "UZ" },
        { role: "AGENT", text: "Konsultatsiya 200 000 so'm.", language: "UZ" },
      ],
    };
    await manager.handleUpdate(messageUpdate(9, { text: "Yana bir savol" }));
    const seen = llm.seen[0]!;
    expect(seen.slice(1, 3)).toEqual([
      { role: "user", content: "Narxlar qancha?" },
      { role: "assistant", content: "Konsultatsiya 200 000 so'm." },
    ]);
    expect(bot.sent.map((m) => m.text)).toEqual(["Ha, eslayman."]);
    expect(internal.events).toContain("conversation.resumed");
    expect(internal.updates[0]).toEqual({ status: "IN_PROGRESS" }); // answeredAt kept
  });
});

describe("transcribeVoiceNote", () => {
  it("hands the downloaded OGG/Opus bytes to STT as an `ogg` chunk", async () => {
    const bot = fakeBotApi({ f9: new Uint8Array([1, 2, 3]) });
    let encoding: string | undefined;
    const result = await transcribeVoiceNote({
      api: bot.api,
      fileId: "f9",
      languages: ["uz", "uz", "ru"],
      stt: {
        name: "spy",
        async *transcribe(audio, options) {
          for await (const chunk of audio) encoding = chunk.encoding;
          expect(options.languages).toEqual(["uz", "ru"]);
          yield { transcript: " salom ", isFinal: true, detectedLanguage: "uz" };
        },
      },
    });
    expect(encoding).toBe("ogg");
    expect(result).toEqual({ text: "salom", language: "uz" });
  });
});

describe("TelegramConversationManager — free-tier quota", () => {
  it("replies with the quota message in the customer's language when no conversation can start", async () => {
    const { InternalApiError } = await import("../internal-client");
    const { QUOTA_EXCEEDED_SPOKEN_MESSAGE } = await import("@ovozai/contracts");
    const llm = new ScriptedLlm([text("never")]);
    const { bot, internal, manager } = setup(llm);
    internal.openTelegramConversation = async () => {
      throw new InternalApiError("402", 402, "quota_exceeded");
    };

    await manager.handleUpdate(messageUpdate(1, { text: "Здравствуйте, вы работаете сегодня?" }));
    await manager.handleUpdate(messageUpdate(2, { text: "Salom, bugun ishlaysizmi?" }));
    const english = messageUpdate(3, { voice: { file_id: "f", duration: 2 } });
    (english.update.message.from as { language_code: string }).language_code = "en";
    await manager.handleUpdate(english);

    expect(bot.sent.map((m) => m.text)).toEqual([
      QUOTA_EXCEEDED_SPOKEN_MESSAGE.RU,
      QUOTA_EXCEEDED_SPOKEN_MESSAGE.UZ,
      QUOTA_EXCEEDED_SPOKEN_MESSAGE.EN,
    ]);
    expect(llm.seen).toHaveLength(0);
    // Handled (not retried by BullMQ): a redelivery is deduplicated.
    await manager.handleUpdate(messageUpdate(1, { text: "Здравствуйте" }));
    expect(bot.sent).toHaveLength(3);
  });
});
