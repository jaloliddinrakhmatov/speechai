/**
 * Telegram AI receptionist — bot-side texts and pure update parsing.
 *
 * Fixed bot texts (errors, the contact request) are Uzbek (Latin), the product's
 * primary market; everything the agent says is LLM-generated and follows the
 * customer's language (Uzbek/Russian/English) via CallSession's detection.
 */
import type { Language } from "@ovozai/contracts";
import type { TelegramMessage, TelegramReplyMarkup, TelegramUpdate } from "@ovozai/integrations";

export const TEXTS = {
  contactButton: "📱 Telefon raqamni yuborish",
  /** Sent when someone shares a contact that is not their own. */
  contactNotOwn:
    "Iltimos, pastdagi tugma orqali o‘zingizning telefon raqamingizni yuboring (boshqa kontakt emas).",
  unsupported:
    "Hozircha faqat matnli va ovozli xabarlarni tushunaman. Iltimos, yozib yoki gapirib yuboring.",
  voiceNotUnderstood:
    "Kechirasiz, ovozli xabarni tushuna olmadim. Iltimos, qaytadan yuboring yoki yozib yuboring.",
  voiceTooLong:
    "Ovozli xabar juda uzun. Iltimos, qisqaroq (2 daqiqagacha) yuboring yoki yozib yuboring.",
  failure: "Kechirasiz, hozir javob bera olmayapman. Birozdan so‘ng qayta yozing.",
} as const;

/** Extra system-prompt lines describing the Telegram channel to the model. */
export const TELEGRAM_CHAT_DIRECTIVE = [
  "CHANNEL: this conversation is a Telegram text chat with the customer, not a phone call.",
  "Write short, friendly chat messages (1–3 sentences) in the customer's language; plain text, no markdown.",
  "The customer may write or send voice messages; treat them the same.",
  "To book, reschedule or cancel you need the customer's verified phone number: the system asks for it with a",
  "'share phone number' button when needed — never ask them to type their number.",
  "A line like [Shared phone number: …] means the customer just shared it; then continue what they asked for.",
].join(" ");

/** Fed to the model instead of running a booking tool while the phone is unknown. */
export const CONTACT_REQUIRED_TOOL_RESULT =
  "Not done yet: the customer's phone number is required first. A 'share phone number' button is now shown " +
  "under the chat. In one short sentence, in the customer's language, ask them to tap it so you can finish. " +
  "Do not ask them to type the number and do not say it is booked.";

export function transferUnavailableInChat(transferNumber: string | null | undefined): string {
  return transferNumber
    ? `There is no live call transfer in a Telegram chat. Give the customer this number to reach a colleague: ${transferNumber}. Keep helping them here.`
    : "There is no live call transfer in a Telegram chat and no colleague number is configured. Apologize briefly, offer to take a message, and keep helping them yourself.";
}

const END_TEXT: Record<Language, string> = {
  UZ: "Murojaatingiz uchun rahmat! Savollaringiz bo‘lsa, bemalol yozing.",
  RU: "Спасибо за обращение! Если будут вопросы — пишите.",
  EN: "Thanks for reaching out! Message us anytime.",
};

export function chatEndText(language: Language): string {
  return END_TEXT[language] ?? END_TEXT.UZ;
}

const TURN_FAILURE_TEXT: Record<Language, string> = {
  UZ: "Kechirasiz, javob berishda kechikish bo‘ldi. Iltimos, xabaringizni yana bir bor yuboring.",
  RU: "Извините, произошла задержка с ответом. Пожалуйста, отправьте сообщение ещё раз.",
  EN: "Sorry, I couldn't reply just now. Please send your message once more.",
};

/** Reply to a single failed turn; the conversation (and its context) stays open. */
export function chatTurnFailureText(language: Language): string {
  return TURN_FAILURE_TEXT[language] ?? TURN_FAILURE_TEXT.UZ;
}

const PHONE_MENTION = /(raqam|telefon|номер|телефон|phone|number)/i;
const PHONE_DIGITS = /\+?\d[\d\s\-()]{7,}\d/;

/**
 * Should the "share phone number" button be shown with the next reply? Yes when
 * the phone is still unverified and either the agent talks about the number or
 * the customer typed one (a typed number can't be verified — the button can).
 */
export function wantsContactButton(
  role: "CALLER" | "AGENT",
  text: string,
  phoneKnown: boolean,
): boolean {
  if (phoneKnown) return false;
  return role === "AGENT" ? PHONE_MENTION.test(text) : PHONE_DIGITS.test(text);
}

export const CONTACT_KEYBOARD: TelegramReplyMarkup = {
  keyboard: [[{ text: TEXTS.contactButton, request_contact: true }]],
  resize_keyboard: true,
  one_time_keyboard: true,
};

export const REMOVE_KEYBOARD: TelegramReplyMarkup = { remove_keyboard: true };

/** Longest voice note transcribed (bounds STT cost). */
export const MAX_VOICE_SECONDS = 120;
/** Telegram voice notes are well under this; anything bigger is refused. */
export const MAX_VOICE_BYTES = 5 * 1024 * 1024;

export type InboundMessage =
  | { kind: "start" }
  | { kind: "text"; text: string }
  | { kind: "voice"; fileId: string; duration: number; fileSize?: number }
  | { kind: "contact"; phone: string; own: boolean }
  | { kind: "unsupported" };

/**
 * A contact share is accepted only when the contact IS the sender: Telegram sets
 * `contact.user_id` to the account the phone belongs to, so a forwarded or
 * picked contact of someone else (different or missing user_id) is rejected.
 */
export function isOwnContact(message: TelegramMessage): boolean {
  const contact = message.contact;
  return Boolean(
    contact &&
    message.from &&
    typeof contact.user_id === "number" &&
    contact.user_id === message.from.id,
  );
}

/** Classify a message (only private chats with a human sender reach this). */
export function classifyMessage(message: TelegramMessage): InboundMessage {
  if (message.contact) {
    return { kind: "contact", phone: message.contact.phone_number, own: isOwnContact(message) };
  }
  const voice = message.voice ?? message.audio;
  if (voice?.file_id) {
    return {
      kind: "voice",
      fileId: voice.file_id,
      duration: Math.max(0, voice.duration ?? 0),
      fileSize: voice.file_size,
    };
  }
  const text = message.text?.trim();
  if (text) {
    if (/^\/start(?:@\w+)?(?:\s|$)/.test(text)) return { kind: "start" };
    return { kind: "text", text: text.slice(0, 4000) };
  }
  return { kind: "unsupported" };
}

/** The private-chat message of an update this receptionist handles, else null. */
export function receptionistMessage(update: TelegramUpdate): TelegramMessage | null {
  const message = update.message;
  if (!message || message.chat?.type !== "private") return null;
  if (!message.from || message.from.is_bot) return null;
  return message;
}

/**
 * Remembers recently ANSWERED `<bot>:<update_id>` keys so an update redelivered
 * to this worker (e.g. re-enqueued after its BullMQ job id expired) is not
 * answered twice. A key is recorded only after success, so a failed attempt can
 * still be retried. Bounded FIFO.
 */
export class RecentUpdates {
  private readonly seen = new Set<string>();
  constructor(private readonly capacity = 5_000) {}

  has(key: string): boolean {
    return this.seen.has(key);
  }

  remember(key: string): void {
    this.seen.add(key);
    if (this.seen.size > this.capacity) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
  }
}
