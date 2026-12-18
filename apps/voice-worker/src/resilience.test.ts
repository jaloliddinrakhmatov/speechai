import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAiLlmProvider, llmRetryDelayMs } from "@ovozai/integrations";
import { upcomingCalendar } from "./call-session";
import { chatTurnFailureText, wantsContactButton } from "./telegram/messages";

afterEach(() => {
  vi.unstubAllGlobals();
});

function sse(text: string): Response {
  const event = { choices: [{ delta: { content: text } }] };
  return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, { status: 200 });
}

async function collectText(provider: OpenAiLlmProvider): Promise<string> {
  let text = "";
  for await (const chunk of provider.complete({
    model: "m",
    messages: [{ role: "user", content: "hi" }],
  })) {
    text += chunk.textDelta ?? "";
  }
  return text;
}

const GROQ_429 =
  '{"error":{"message":"Rate limit reached ... Please try again in 9.248571428s. Need more tokens?"}}';

describe("LLM retry on rate limits", () => {
  it("reads retry-after, then the body hint, then falls back to backoff (capped)", () => {
    expect(llmRetryDelayMs("2", "", 0)).toBe(2250);
    expect(llmRetryDelayMs(null, GROQ_429, 0)).toBe(Math.round(9.248571428 * 1000 + 250));
    expect(llmRetryDelayMs(null, "please try again in 350ms", 0)).toBe(600);
    expect(llmRetryDelayMs(null, "busy", 1)).toBe(2000);
    expect(llmRetryDelayMs("120", "", 0)).toBe(15_000);
  });

  it("waits and retries a 429, then streams the answer", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(GROQ_429, { status: 429 }))
      .mockResolvedValueOnce(sse("Salom!"));
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const llm = new OpenAiLlmProvider({ apiKey: "k", sleep });

    await expect(collectText(llm)).resolves.toBe("Salom!");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(Math.round(9.248571428 * 1000 + 250));
  });

  it("gives up after 3 attempts and does not retry a 400", async () => {
    const limited = vi.fn().mockImplementation(async () => new Response(GROQ_429, { status: 429 }));
    vi.stubGlobal("fetch", limited);
    const sleep = vi.fn().mockResolvedValue(undefined);
    await expect(collectText(new OpenAiLlmProvider({ apiKey: "k", sleep }))).rejects.toThrow(
      "OpenAI LLM error 429",
    );
    expect(limited).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);

    const bad = vi.fn().mockResolvedValue(new Response("bad request", { status: 400 }));
    vi.stubGlobal("fetch", bad);
    await expect(collectText(new OpenAiLlmProvider({ apiKey: "k", sleep }))).rejects.toThrow(
      "OpenAI LLM error 400",
    );
    expect(bad).toHaveBeenCalledTimes(1);
  });
});

describe("upcomingCalendar", () => {
  it("lists dates with the right weekday in en/uz/ru for the booking timezone", () => {
    // 2026-12-18 13:00Z = Friday 18:00 in Tashkent.
    const calendar = upcomingCalendar("Asia/Tashkent", new Date("2026-12-18T13:00:00Z"), 5);
    expect(calendar).toContain("2026-12-18 Fri / Juma / пятница (today)");
    expect(calendar).toContain("2026-12-19 Sat / Shanba / суббота (tomorrow)");
    expect(calendar).toContain("2026-12-21 Mon / Dushanba / понедельник");
    expect(calendar).toContain("2026-12-22 Tue / Seshanba / вторник");
  });

  it("uses the local date, not UTC, near midnight", () => {
    // 2026-12-18 20:30Z is already Saturday 01:30 in Tashkent.
    const calendar = upcomingCalendar("Asia/Tashkent", new Date("2026-12-18T20:30:00Z"), 1);
    expect(calendar).toContain("2026-12-19 Sat / Shanba / суббота (today)");
  });

  it("returns nothing for an invalid timezone", () => {
    expect(upcomingCalendar("Not/AZone")).toBe("");
  });
});

describe("Telegram chat helpers", () => {
  it("apologizes per language without ending the chat", () => {
    expect(chatTurnFailureText("UZ")).toMatch(/yana bir bor/);
    expect(chatTurnFailureText("RU")).toMatch(/ещё раз/);
    expect(chatTurnFailureText("EN")).toMatch(/once more/);
  });

  it("shows the contact button when the number comes up and is still unverified", () => {
    expect(wantsContactButton("AGENT", "Iltimos, telefon raqamingizni ulashing.", false)).toBe(
      true,
    );
    expect(wantsContactButton("CALLER", "+998941884722", false)).toBe(true);
    expect(wantsContactButton("CALLER", "94 188 47 22", false)).toBe(true);
    expect(wantsContactButton("CALLER", "Seshanba soat 3 ga", false)).toBe(false);
    expect(wantsContactButton("AGENT", "Qaysi kun qulay?", false)).toBe(false);
    expect(wantsContactButton("AGENT", "Telefon raqamingiz?", true)).toBe(false);
  });
});
