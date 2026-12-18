import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@ovozai/database";
import {
  TelegramApiError,
  TelegramBotApi,
  createTelegramBot,
  escapeTelegramHtml,
  formatAppointmentTelegramMessage,
  formatCallAlertTelegramMessage,
  formatUzDateTime,
  parseStartCommand,
  telegramDeepLinks,
  type FetchLike,
} from "@ovozai/integrations";
import { TelegramCallAlerts, needsAlert } from "./telegram-alerts";

function fetchReturning(payload: unknown, status = 200) {
  return vi.fn<FetchLike>().mockResolvedValue({
    ok: status < 400,
    status,
    json: () => Promise.resolve(payload),
  });
}

describe("Telegram provider (@ovozai/integrations)", () => {
  it("escapes HTML special characters", () => {
    expect(escapeTelegramHtml(`<b>"A&B"</b>`)).toBe(`&lt;b&gt;"A&amp;B"&lt;/b&gt;`);
  });

  it("parses /start codes, including the group form addressed to the bot", () => {
    expect(parseStartCommand("/start abc_DEF-123")).toBe("abc_DEF-123");
    expect(parseStartCommand("/start@SpeechAIBot abc", "speechaibot")).toBe("abc");
    expect(parseStartCommand("/start@OtherBot abc", "SpeechAIBot")).toBeNull();
    expect(parseStartCommand("/start")).toBeNull();
    expect(parseStartCommand("hello abc")).toBeNull();
    expect(parseStartCommand("/start a<b")).toBeNull();
  });

  it("builds private and group deep links", () => {
    expect(telegramDeepLinks("@SpeechAIBot", "xyz")).toEqual({
      deepLink: "https://t.me/SpeechAIBot?start=xyz",
      groupDeepLink: "https://t.me/SpeechAIBot?startgroup=xyz",
    });
  });

  it("is unconfigured without a token", () => {
    expect(createTelegramBot({ token: "" })).toBeNull();
    expect(createTelegramBot({ token: "123:abc", username: "@Bot" })?.username).toBe("Bot");
  });

  it("sends HTML messages via the Bot API", async () => {
    const fetch = fetchReturning({
      ok: true,
      result: { message_id: 7, date: 0, chat: { id: 5, type: "private" } },
    });
    const bot = new TelegramBotApi({ token: "123:secret", fetch });
    const sent = await bot.sendMessage("-100200", "<b>hi</b>");
    expect(sent.message_id).toBe(7);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.telegram.org/bot123:secret/sendMessage");
    expect(JSON.parse(init?.body ?? "{}")).toMatchObject({
      chat_id: "-100200",
      text: "<b>hi</b>",
      parse_mode: "HTML",
    });
  });

  it("passes the getUpdates offset and surfaces API errors without the token", async () => {
    const ok = fetchReturning({ ok: true, result: [] });
    await new TelegramBotApi({ token: "t", fetch: ok }).getUpdates({ offset: 42 });
    expect(JSON.parse(ok.mock.calls[0]?.[1]?.body ?? "{}")).toMatchObject({
      offset: 42,
      timeout: 0,
    });

    const conflict = fetchReturning(
      { ok: false, error_code: 409, description: "Conflict: webhook is active" },
      409,
    );
    const error = await new TelegramBotApi({ token: "123:secret", fetch: conflict })
      .getUpdates()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TelegramApiError);
    expect((error as Error).message).toContain("409");
    expect((error as Error).message).not.toContain("secret");
  });

  it("formats Uzbek dates in Asia/Tashkent", () => {
    // 09:30 UTC = 14:30 in Tashkent (UTC+5).
    expect(formatUzDateTime(new Date("2026-12-18T09:30:00Z"))).toBe("18-dekabr 2026, 14:30");
  });

  it("formats appointment messages in Uzbek with escaped values", () => {
    const html = formatAppointmentTelegramMessage({
      kind: "rescheduled",
      title: "Tish <tozalash>",
      startsAt: new Date("2026-12-19T05:00:00Z"),
      previousStartsAt: new Date("2026-12-18T05:00:00Z"),
      customerName: "Aziz & Co",
      customerPhone: "+998901234567",
      byAgent: true,
      link: "https://app.example.com/dashboard/calls/1",
    });
    expect(html).toContain("Uchrashuv vaqti o‘zgartirildi");
    expect(html).toContain("Tish &lt;tozalash&gt;");
    expect(html).toContain("Aziz &amp; Co");
    expect(html).toContain("<s>18-dekabr 2026, 10:00</s> → 19-dekabr 2026, 10:00");
    expect(html).toContain('href="https://app.example.com/dashboard/calls/1"');
    expect(html).toContain("AI agent");
  });
});

describe("TelegramCallAlerts", () => {
  it("alerts on negative sentiment, low quality, or follow-up", () => {
    expect(needsAlert({ sentiment: "NEGATIVE", qualityScore: 90, followUpNeeded: false })).toBe(
      true,
    );
    expect(needsAlert({ sentiment: "NEUTRAL", qualityScore: 49, followUpNeeded: false })).toBe(
      true,
    );
    expect(needsAlert({ sentiment: "POSITIVE", qualityScore: null, followUpNeeded: true })).toBe(
      true,
    );
    expect(needsAlert({ sentiment: "POSITIVE", qualityScore: 80, followUpNeeded: false })).toBe(
      false,
    );
  });

  const alert = {
    organizationId: "org",
    callId: "call-1",
    callerPhone: "+000000000000",
    customerName: "Aziz",
    summary: "Mijoz norozi",
    sentiment: "NEGATIVE",
    qualityScore: 40,
    followUpNeeded: true,
    followUpNote: "Qayta qo'ng'iroq",
  };

  function prismaWith(connection: { chatId: string } | null) {
    return {
      telegramConnection: { findFirst: vi.fn().mockResolvedValue(connection) },
      notification: {
        create: vi.fn().mockResolvedValue({ id: "n1" }),
        update: vi.fn().mockResolvedValue({}),
      },
    };
  }

  it("sends to the linked chat and records a SENT TELEGRAM notification", async () => {
    const prisma = prismaWith({ chatId: "-100" });
    const bot = { sendMessage: vi.fn().mockResolvedValue({}) } as unknown as TelegramBotApi;
    const sent = await new TelegramCallAlerts(
      prisma as unknown as PrismaClient,
      bot,
      "https://web/",
    ).send(alert);
    expect(sent).toBe(true);
    expect(prisma.telegramConnection.findFirst.mock.calls[0]?.[0].where).toEqual({
      organizationId: "org",
      chatId: { not: null },
      notifyCallAlerts: true,
    });
    expect(prisma.notification.create.mock.calls[0]?.[0].data).toMatchObject({
      organizationId: "org",
      channel: "TELEGRAM",
      event: "call.alert",
      recipient: "-100",
    });
    const html = (bot.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as string;
    expect(html).toContain("e’tibor talab qiladi");
    expect(html).toContain("40/100");
    expect(html).not.toContain("+000000000000");
    expect(html).toContain("https://web/dashboard/calls/call-1");
    expect(prisma.notification.update.mock.calls[0]?.[0].data.status).toBe("SENT");
  });

  it("records FAILED when Telegram rejects the send, and skips unlinked orgs", async () => {
    const prisma = prismaWith({ chatId: "-100" });
    const bot = {
      sendMessage: vi.fn().mockRejectedValue(new Error("403 blocked")),
    } as unknown as TelegramBotApi;
    expect(
      await new TelegramCallAlerts(prisma as unknown as PrismaClient, bot, "w").send(alert),
    ).toBe(false);
    expect(prisma.notification.update.mock.calls[0]?.[0].data.status).toBe("FAILED");

    const none = prismaWith(null);
    expect(
      await new TelegramCallAlerts(none as unknown as PrismaClient, bot, "w").send(alert),
    ).toBe(false);
    expect(none.notification.create).not.toHaveBeenCalled();
  });

  it("call alert template mentions follow-up", () => {
    expect(formatCallAlertTelegramMessage({ followUpNeeded: true, followUpNote: "a<b" })).toContain(
      "Qayta bog‘lanish kerak: a&lt;b",
    );
  });
});
