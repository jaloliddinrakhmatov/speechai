import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Pure helpers for the Telegram AI receptionist (unit-tested in
 * telegram-helpers.spec.ts): webhook secret handling, polling offsets, phone
 * normalization.
 */

/** A fresh webhook `secret_token` (Telegram allows 1–256 chars of A-Za-z0-9_-). */
export function generateWebhookSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashWebhookSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/**
 * Constant-time check of the `X-Telegram-Bot-Api-Secret-Token` header against
 * the stored SHA-256. Hashing first makes both sides equal-length, so
 * `timingSafeEqual` never leaks the secret's length or content via timing.
 */
export function verifyWebhookSecret(
  header: string | string[] | undefined,
  storedHash: string | null | undefined,
): boolean {
  if (!storedHash || typeof header !== "string" || header.length === 0 || header.length > 256) {
    return false;
  }
  const presented = Buffer.from(hashWebhookSecret(header), "hex");
  const expected = Buffer.from(storedHash, "hex");
  if (expected.length !== presented.length) return false;
  return timingSafeEqual(presented, expected);
}

/**
 * The getUpdates offset after handing off a batch: one past the highest
 * `update_id` seen (which acknowledges — permanently drops — everything below
 * it on Telegram's side). Unchanged for an empty batch.
 */
export function nextUpdateOffset(
  updates: ReadonlyArray<{ update_id: number }>,
  current: number | undefined,
): number | undefined {
  let max = current === undefined ? undefined : current - 1;
  for (const update of updates) {
    if (Number.isSafeInteger(update.update_id) && (max === undefined || update.update_id > max)) {
      max = update.update_id;
    }
  }
  return max === undefined ? current : max + 1;
}

/** Telegram's numeric bot id is the token's prefix (`<id>:<secret>`). */
export function botIdFromToken(token: string | undefined | null): string | null {
  const match = /^(\d+):/.exec(token?.trim() ?? "");
  return match ? match[1]! : null;
}

/**
 * Normalize a Telegram contact phone to E.164-ish `+<digits>`. Telegram sends
 * digits without "+" (e.g. "998901234567"), sometimes with it. Null when it is
 * not 7–15 digits.
 */
export function normalizeContactPhone(raw: string): string | null {
  const digits = raw.replace(/[^\d]/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return `+${digits}`;
}

/** Webhook URL for a bot, from the public API base URL. */
export function telegramWebhookUrl(publicApiUrl: string, botId: string): string {
  return `${publicApiUrl.replace(/\/+$/, "")}/api/v1/telegram-bots/${botId}/webhook`;
}
