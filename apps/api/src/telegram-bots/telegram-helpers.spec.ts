import { describe, expect, it } from "vitest";
import {
  botIdFromToken,
  generateWebhookSecret,
  hashWebhookSecret,
  nextUpdateOffset,
  normalizeContactPhone,
  telegramWebhookUrl,
  verifyWebhookSecret,
} from "./telegram-helpers";

describe("webhook secret", () => {
  const secret = generateWebhookSecret();
  const stored = hashWebhookSecret(secret);

  it("is a valid Telegram secret_token (1-256 of A-Za-z0-9_-)", () => {
    expect(secret).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
    expect(stored).not.toContain(secret);
  });

  it("accepts only the exact secret", () => {
    expect(verifyWebhookSecret(secret, stored)).toBe(true);
    expect(verifyWebhookSecret(`${secret}x`, stored)).toBe(false);
    expect(verifyWebhookSecret(secret.slice(1), stored)).toBe(false);
    expect(verifyWebhookSecret("", stored)).toBe(false);
    expect(verifyWebhookSecret(undefined, stored)).toBe(false);
    expect(verifyWebhookSecret([secret, secret], stored)).toBe(false);
  });

  it("rejects everything when no secret is stored (polling mode)", () => {
    expect(verifyWebhookSecret(secret, null)).toBe(false);
    expect(verifyWebhookSecret(secret, "")).toBe(false);
  });
});

describe("nextUpdateOffset", () => {
  it("advances to one past the highest update_id", () => {
    expect(
      nextUpdateOffset([{ update_id: 10 }, { update_id: 12 }, { update_id: 11 }], undefined),
    ).toBe(13);
    expect(nextUpdateOffset([{ update_id: 12 }], 5)).toBe(13);
  });

  it("keeps the offset for an empty batch and never goes backwards", () => {
    expect(nextUpdateOffset([], 7)).toBe(7);
    expect(nextUpdateOffset([], undefined)).toBeUndefined();
    expect(nextUpdateOffset([{ update_id: 3 }], 10)).toBe(10);
  });

  it("ignores malformed ids", () => {
    expect(nextUpdateOffset([{ update_id: Number.NaN }, { update_id: 4 }], undefined)).toBe(5);
  });
});

describe("token + phone helpers", () => {
  it("extracts the bot id from a BotFather token", () => {
    expect(botIdFromToken("123456:ABC-def")).toBe("123456");
    expect(botIdFromToken("nope")).toBeNull();
    expect(botIdFromToken(undefined)).toBeNull();
  });

  it("normalizes Telegram contact phones to +digits", () => {
    expect(normalizeContactPhone("998901234567")).toBe("+998901234567");
    expect(normalizeContactPhone("+998 (90) 123-45-67")).toBe("+998901234567");
    expect(normalizeContactPhone("12")).toBeNull();
  });

  it("builds the webhook URL under the public api prefix", () => {
    expect(telegramWebhookUrl("https://api.example.com/", "b1")).toBe(
      "https://api.example.com/api/v1/telegram-bots/b1/webhook",
    );
  });
});
