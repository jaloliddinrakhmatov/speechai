import { describe, expect, it } from "vitest";
import type { TelegramMessage } from "@ovozai/integrations";
import { RecentUpdates, classifyMessage, isOwnContact, receptionistMessage } from "./messages";

const from = { id: 5001, is_bot: false, first_name: "Ali" };
const base = { message_id: 1, date: 0, chat: { id: 5001, type: "private" as const }, from };

describe("contact-share rules", () => {
  it("accepts only the sender's own contact (user_id === from.id)", () => {
    const own: TelegramMessage = {
      ...base,
      contact: { phone_number: "998901234567", first_name: "Ali", user_id: 5001 },
    };
    expect(isOwnContact(own)).toBe(true);
    expect(classifyMessage(own)).toEqual({ kind: "contact", phone: "998901234567", own: true });
  });

  it("rejects someone else's contact, a contact without user_id, or no sender", () => {
    const other: TelegramMessage = {
      ...base,
      contact: { phone_number: "998900000000", first_name: "Vali", user_id: 6002 },
    };
    const noUserId: TelegramMessage = {
      ...base,
      contact: { phone_number: "998900000000", first_name: "Vali" },
    };
    const noFrom: TelegramMessage = {
      ...base,
      from: undefined,
      contact: { phone_number: "1", first_name: "x", user_id: 5001 },
    };
    expect(isOwnContact(other)).toBe(false);
    expect(isOwnContact(noUserId)).toBe(false);
    expect(isOwnContact(noFrom)).toBe(false);
    expect(classifyMessage(other)).toMatchObject({ kind: "contact", own: false });
  });
});

describe("classifyMessage", () => {
  it("recognizes /start, text, voice and unsupported messages", () => {
    expect(classifyMessage({ ...base, text: "/start" })).toEqual({ kind: "start" });
    expect(classifyMessage({ ...base, text: "/start@luxe_bot promo" })).toEqual({ kind: "start" });
    expect(classifyMessage({ ...base, text: "  Salom  " })).toEqual({
      kind: "text",
      text: "Salom",
    });
    expect(
      classifyMessage({ ...base, voice: { file_id: "f1", duration: 4, file_size: 9000 } }),
    ).toEqual({
      kind: "voice",
      fileId: "f1",
      duration: 4,
      fileSize: 9000,
    });
    expect(classifyMessage({ ...base })).toEqual({ kind: "unsupported" });
  });
});

describe("receptionistMessage", () => {
  it("handles private chats with human senders only", () => {
    expect(receptionistMessage({ update_id: 1, message: { ...base, text: "hi" } })).not.toBeNull();
    expect(
      receptionistMessage({
        update_id: 1,
        message: { ...base, chat: { id: -1, type: "group" }, text: "hi" },
      }),
    ).toBeNull();
    expect(
      receptionistMessage({
        update_id: 1,
        message: { ...base, from: { ...from, is_bot: true }, text: "hi" },
      }),
    ).toBeNull();
    expect(
      receptionistMessage({ update_id: 1, edited_message: { ...base, text: "x" } }),
    ).toBeNull();
  });
});

describe("RecentUpdates (dedup)", () => {
  it("remembers answered keys, bounded", () => {
    const recent = new RecentUpdates(2);
    expect(recent.has("b:1")).toBe(false);
    recent.remember("b:1");
    recent.remember("b:2");
    expect(recent.has("b:1")).toBe(true);
    recent.remember("b:3");
    expect(recent.has("b:1")).toBe(false);
    expect(recent.has("b:3")).toBe(true);
  });
});
