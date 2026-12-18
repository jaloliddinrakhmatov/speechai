/**
 * Telegram Bot API client (one platform bot shared by every organization) plus
 * the Uzbek (Latin) message templates used by the API and the jobs-worker.
 *
 * Transport is plain `fetch` against `https://api.telegram.org/bot<token>/…`
 * (injectable for tests). Messages use `parse_mode: "HTML"`, so every dynamic
 * value MUST go through {@link escapeTelegramHtml}.
 *
 * Linking is webhook-free: the dashboard hands out a deep link
 * `https://t.me/<bot>?start=<code>`; the user presses Start, and the API polls
 * `getUpdates` for `/start <code>` (see {@link parseStartCommand}). Updates are
 * acknowledged by calling getUpdates again with `offset = last update_id + 1`.
 * Note: getUpdates is refused (409) while a webhook is set on the bot.
 */

import type {
  NotificationMessage,
  NotificationProvider,
  NotificationResult,
} from "./business-providers";

export const TELEGRAM_API_BASE_URL = "https://api.telegram.org";

/** Minimal `fetch` signature for JSON Bot API calls (so tests can inject a stub). */
export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** `fetch` for multipart uploads (sendVoice/sendAudio) and file downloads. */
export type RawFetchLike = (
  input: string,
  init?: { method?: string; body?: FormData; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

/** A voice note (OGG/Opus) or an audio file attached to a message. */
export interface TelegramVoice {
  file_id: string;
  file_unique_id?: string;
  duration: number;
  mime_type?: string;
  file_size?: number;
}

/** A shared contact. `user_id` is present only when it is a Telegram user. */
export interface TelegramContact {
  phone_number: string;
  first_name: string;
  last_name?: string;
  user_id?: number;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  voice?: TelegramVoice;
  audio?: TelegramVoice;
  contact?: TelegramContact;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
}

/** `getMe` result (the bot's own identity). */
export interface TelegramBotInfo {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
}

export interface TelegramFile {
  file_id: string;
  file_unique_id?: string;
  file_size?: number;
  /** Relative path for `<base>/file/bot<token>/<file_path>`; valid ≥ 1 hour. */
  file_path?: string;
}

/** Reply-keyboard markup (only the parts the receptionist uses). */
export type TelegramReplyMarkup =
  | {
      keyboard: { text: string; request_contact?: boolean }[][];
      resize_keyboard?: boolean;
      one_time_keyboard?: boolean;
      is_persistent?: boolean;
    }
  | { remove_keyboard: true };

/** Bot API cap on files a bot may download with getFile. */
export const TELEGRAM_MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

/** A Bot API error (`ok: false`), carrying Telegram's `error_code`/`description`. */
export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly errorCode: number,
    readonly description: string,
  ) {
    super(`Telegram ${method} failed (${errorCode}): ${description}`);
    this.name = "TelegramApiError";
  }
}

export interface TelegramBotOptions {
  token: string;
  /** Bot username without "@" (for deep links). */
  username?: string;
  baseUrl?: string;
  fetch?: FetchLike;
  /** Multipart uploads + file downloads (default: global fetch). */
  rawFetch?: RawFetchLike;
  /** Per-request timeout (ms). Default 10s. */
  timeoutMs?: number;
}

/** Escape text for Telegram `parse_mode: "HTML"` (only &, <, > are special). */
export function escapeTelegramHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escape for use inside a double-quoted HTML attribute (e.g. an href). */
function escapeAttr(value: string): string {
  return escapeTelegramHtml(value).replace(/"/g, "&quot;");
}

/**
 * Extract the deep-link payload from `/start <code>` or `/start@BotName <code>`
 * (the form Telegram sends in groups). Returns null for anything else.
 */
export function parseStartCommand(text: string | undefined, botUsername?: string): string | null {
  if (!text) return null;
  const match = /^\/start(?:@([A-Za-z0-9_]+))?\s+([A-Za-z0-9_-]{1,64})\s*$/.exec(text.trim());
  if (!match) return null;
  const addressedTo = match[1];
  if (addressedTo && botUsername && addressedTo.toLowerCase() !== botUsername.toLowerCase()) {
    return null;
  }
  return match[2] ?? null;
}

/** Human label for a chat (group title, or the user's name / @username). */
export function describeTelegramChat(chat: TelegramChat): string {
  if (chat.title) return chat.title;
  const name = [chat.first_name, chat.last_name].filter(Boolean).join(" ");
  if (name) return name;
  return chat.username ? `@${chat.username}` : String(chat.id);
}

export function telegramDeepLinks(
  botUsername: string,
  code: string,
): { deepLink: string; groupDeepLink: string } {
  const bot = encodeURIComponent(botUsername.replace(/^@/, ""));
  const payload = encodeURIComponent(code);
  return {
    deepLink: `https://t.me/${bot}?start=${payload}`,
    groupDeepLink: `https://t.me/${bot}?startgroup=${payload}`,
  };
}

export class TelegramBotApi {
  readonly username: string | null;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly rawFetchImpl: RawFetchLike;
  private readonly timeoutMs: number;

  constructor(private readonly options: TelegramBotOptions) {
    if (!options.token) throw new Error("TelegramBotApi requires a bot token");
    this.username = options.username?.replace(/^@/, "") || null;
    this.baseUrl = (options.baseUrl ?? TELEGRAM_API_BASE_URL).replace(/\/$/, "");
    this.fetchImpl = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.rawFetchImpl = options.rawFetch ?? (globalThis.fetch as unknown as RawFetchLike);
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  /** The bot's identity — also validates the token (401 on a bad one). */
  async getMe(): Promise<TelegramBotInfo> {
    return this.call<TelegramBotInfo>("getMe", {});
  }

  /**
   * Point the bot at an HTTPS webhook. Telegram then sends every update with the
   * `X-Telegram-Bot-Api-Secret-Token: <secretToken>` header (1–256 of A-Za-z0-9_-).
   */
  async setWebhook(params: {
    url: string;
    secretToken: string;
    allowedUpdates?: string[];
    dropPendingUpdates?: boolean;
  }): Promise<boolean> {
    return this.call<boolean>("setWebhook", {
      url: params.url,
      secret_token: params.secretToken,
      allowed_updates: params.allowedUpdates ?? ["message"],
      drop_pending_updates: params.dropPendingUpdates ?? false,
    });
  }

  /** Remove any webhook (required before getUpdates long-polling works). */
  async deleteWebhook(params: { dropPendingUpdates?: boolean } = {}): Promise<boolean> {
    return this.call<boolean>("deleteWebhook", {
      drop_pending_updates: params.dropPendingUpdates ?? false,
    });
  }

  /** Plain-text message (no parse_mode — LLM output must not be parsed as markup). */
  async sendText(
    chatId: string | number,
    text: string,
    options: { replyMarkup?: TelegramReplyMarkup } = {},
  ): Promise<TelegramMessage> {
    return this.call<TelegramMessage>("sendMessage", {
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: true },
      ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
    });
  }

  /** "typing…" / "recording voice…" indicator (lasts ≤ 5 s or until a message). */
  async sendChatAction(
    chatId: string | number,
    action: "typing" | "record_voice" | "upload_voice",
  ): Promise<boolean> {
    return this.call<boolean>("sendChatAction", { chat_id: chatId, action });
  }

  async getFile(fileId: string): Promise<TelegramFile> {
    return this.call<TelegramFile>("getFile", { file_id: fileId });
  }

  /** Download a file returned by getFile. Throws past `maxBytes`. */
  async downloadFile(
    filePath: string,
    maxBytes: number = TELEGRAM_MAX_DOWNLOAD_BYTES,
  ): Promise<Uint8Array> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(this.timeoutMs, 30_000));
    try {
      const path = filePath.split("/").map(encodeURIComponent).join("/");
      const res = await this.rawFetchImpl(`${this.baseUrl}/file/bot${this.options.token}/${path}`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!res.ok) {
        // Never echo the URL (it contains the token).
        throw new TelegramApiError("downloadFile", res.status, "download failed");
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > maxBytes) {
        throw new TelegramApiError("downloadFile", 413, "file too large");
      }
      return bytes;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Upload audio as a voice note (`sendVoice`: OGG/Opus, MP3 or M4A render as a
   * playable voice message) or as an audio file (`sendAudio`, any other format —
   * Telegram may present it as a document).
   */
  async sendAudioFile(
    method: "sendVoice" | "sendAudio",
    chatId: string | number,
    file: { data: Uint8Array; filename: string; mimeType: string },
    options: { replyMarkup?: TelegramReplyMarkup } = {},
  ): Promise<TelegramMessage> {
    const form = new FormData();
    form.set("chat_id", String(chatId));
    form.set(
      method === "sendVoice" ? "voice" : "audio",
      new Blob([file.data], { type: file.mimeType }),
      file.filename,
    );
    if (options.replyMarkup) form.set("reply_markup", JSON.stringify(options.replyMarkup));
    return this.call<TelegramMessage>(method, form, Math.max(this.timeoutMs, 30_000));
  }

  /** Send an HTML message. Link previews are disabled (dashboard links are noise). */
  async sendMessage(chatId: string | number, html: string): Promise<TelegramMessage> {
    return this.call<TelegramMessage>("sendMessage", {
      chat_id: chatId,
      text: html,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  }

  /**
   * Fetch pending updates. Passing `offset` acknowledges (permanently drops)
   * every update with a lower `update_id`. Short-poll by default (`timeout: 0`).
   */
  async getUpdates(
    params: {
      offset?: number;
      limit?: number;
      timeout?: number;
      allowedUpdates?: string[];
      /** Aborts an in-flight long poll (graceful shutdown). */
      signal?: AbortSignal;
    } = {},
  ): Promise<TelegramUpdate[]> {
    const timeout = params.timeout ?? 0;
    return this.call<TelegramUpdate[]>(
      "getUpdates",
      {
        ...(params.offset !== undefined ? { offset: params.offset } : {}),
        limit: params.limit ?? 100,
        timeout,
        allowed_updates: params.allowedUpdates ?? ["message", "channel_post"],
      },
      // A long poll legitimately holds the request for `timeout` seconds.
      this.timeoutMs + timeout * 1000,
      params.signal,
    );
  }

  private async call<T>(
    method: string,
    body: Record<string, unknown> | FormData,
    timeoutMs: number = this.timeoutMs,
    signal?: AbortSignal,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const url = `${this.baseUrl}/bot${this.options.token}/${method}`;
      const res =
        body instanceof FormData
          ? // fetch sets the multipart boundary itself.
            await this.rawFetchImpl(url, { method: "POST", body, signal: controller.signal })
          : await this.fetchImpl(url, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
              signal: controller.signal,
            });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: T;
        error_code?: number;
        description?: string;
      } | null;
      if (!payload || payload.ok !== true) {
        // Never echo the URL (it contains the token).
        throw new TelegramApiError(
          method,
          payload?.error_code ?? res.status,
          payload?.description ?? "invalid response",
        );
      }
      return payload.result as T;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

/** Build the platform bot from env-style config; null when no token is configured. */
export function createTelegramBot(config: {
  token?: string | null;
  username?: string | null;
  baseUrl?: string;
  fetch?: FetchLike;
}): TelegramBotApi | null {
  const token = config.token?.trim();
  if (!token) return null;
  return new TelegramBotApi({
    token,
    username: config.username ?? undefined,
    baseUrl: config.baseUrl,
    fetch: config.fetch,
  });
}

/** NotificationProvider adapter: `recipient` is the chat id, `body` is HTML. */
export class TelegramNotificationProvider implements NotificationProvider {
  readonly name = "telegram";
  constructor(private readonly bot: TelegramBotApi) {}

  async send(message: NotificationMessage): Promise<NotificationResult> {
    if (message.channel !== "TELEGRAM") {
      throw new Error(`TelegramNotificationProvider cannot send ${message.channel}`);
    }
    if (!message.recipient) throw new Error("Telegram message has no chat id");
    await this.bot.sendMessage(message.recipient, message.body);
    return { delivered: true };
  }
}

// --- Uzbek (Latin) message templates ----------------------------------------

const UZ_MONTHS = [
  "yanvar",
  "fevral",
  "mart",
  "aprel",
  "may",
  "iyun",
  "iyul",
  "avgust",
  "sentabr",
  "oktabr",
  "noyabr",
  "dekabr",
];

export const DEFAULT_NOTIFICATION_TIMEZONE = "Asia/Tashkent";

/** "18-dekabr 2026, 14:30" in the given IANA timezone (default Asia/Tashkent). */
export function formatUzDateTime(date: Date, timeZone = DEFAULT_NOTIFICATION_TIMEZONE): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
  } catch {
    return formatUzDateTime(date, DEFAULT_NOTIFICATION_TIMEZONE);
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const month = UZ_MONTHS[Number(get("month")) - 1] ?? get("month");
  return `${Number(get("day"))}-${month} ${get("year")}, ${get("hour")}:${get("minute")}`;
}

export type AppointmentEventKind = "created" | "rescheduled" | "canceled";

export interface AppointmentMessageInput {
  kind: AppointmentEventKind;
  title: string;
  startsAt: Date;
  previousStartsAt?: Date | null;
  customerName?: string | null;
  customerPhone?: string | null;
  /** "AI agent" vs a dashboard user. */
  byAgent?: boolean;
  timeZone?: string;
  link?: string | null;
}

const APPOINTMENT_HEADLINE: Record<AppointmentEventKind, string> = {
  created: "📅 <b>Yangi uchrashuv band qilindi</b>",
  rescheduled: "🔁 <b>Uchrashuv vaqti o‘zgartirildi</b>",
  canceled: "❌ <b>Uchrashuv bekor qilindi</b>",
};

function line(label: string, value: string | null | undefined): string | null {
  if (!value) return null;
  return `${label}: ${escapeTelegramHtml(value)}`;
}

function linkLine(link: string | null | undefined, label: string): string | null {
  return link ? `<a href="${escapeAttr(link)}">${escapeTelegramHtml(label)}</a>` : null;
}

export function formatAppointmentTelegramMessage(input: AppointmentMessageInput): string {
  const tz = input.timeZone ?? DEFAULT_NOTIFICATION_TIMEZONE;
  const rows = [
    APPOINTMENT_HEADLINE[input.kind],
    "",
    line("👤 Mijoz", input.customerName ?? null),
    line("📞 Telefon", input.customerPhone ?? null),
    line("🩺 Xizmat", input.title),
    input.kind === "rescheduled" && input.previousStartsAt
      ? `🕒 Vaqt: <s>${escapeTelegramHtml(formatUzDateTime(input.previousStartsAt, tz))}</s> → ${escapeTelegramHtml(formatUzDateTime(input.startsAt, tz))}`
      : line("🕒 Vaqt", formatUzDateTime(input.startsAt, tz)),
    input.byAgent ? "🤖 AI agent tomonidan, qo‘ng‘iroq paytida" : null,
    linkLine(input.link, "Boshqaruv panelida ochish"),
  ];
  return rows.filter((r): r is string => r !== null).join("\n");
}

export interface TransferMessageInput {
  callerPhone?: string | null;
  customerName?: string | null;
  target?: string | null;
  reason?: string | null;
  link?: string | null;
}

export function formatTransferTelegramMessage(input: TransferMessageInput): string {
  const rows = [
    "☎️ <b>Qo‘ng‘iroq operatorga yo‘naltirildi</b>",
    "",
    line("👤 Mijoz", input.customerName ?? null),
    line("📞 Telefon", input.callerPhone ?? null),
    line("➡️ Kimga", input.target ?? null),
    line("📝 Sabab", input.reason ?? null),
    linkLine(input.link, "Qo‘ng‘iroqni ko‘rish"),
  ];
  return rows.filter((r): r is string => r !== null).join("\n");
}

const SENTIMENT_UZ: Record<string, string> = {
  POSITIVE: "ijobiy 🙂",
  NEUTRAL: "neytral 😐",
  NEGATIVE: "salbiy 😠",
};

export interface CallAlertMessageInput {
  callerPhone?: string | null;
  customerName?: string | null;
  summary?: string | null;
  sentiment?: string | null;
  qualityScore?: number | null;
  followUpNeeded?: boolean;
  followUpNote?: string | null;
  link?: string | null;
}

export function formatCallAlertTelegramMessage(input: CallAlertMessageInput): string {
  const rows = [
    "⚠️ <b>Qo‘ng‘iroq e’tibor talab qiladi</b>",
    "",
    line("👤 Mijoz", input.customerName ?? null),
    line("📞 Telefon", input.callerPhone ?? null),
    input.sentiment ? line("💬 Kayfiyat", SENTIMENT_UZ[input.sentiment] ?? input.sentiment) : null,
    typeof input.qualityScore === "number" ? `⭐ Sifat bahosi: ${input.qualityScore}/100` : null,
    line("📝 Xulosa", input.summary ?? null),
    input.followUpNeeded
      ? `📌 Qayta bog‘lanish kerak${input.followUpNote ? `: ${escapeTelegramHtml(input.followUpNote)}` : ""}`
      : null,
    linkLine(input.link, "Qo‘ng‘iroqni ko‘rish"),
  ];
  return rows.filter((r): r is string => r !== null).join("\n");
}

export function formatTelegramConnectedMessage(orgName: string): string {
  return [
    "✅ <b>SpeechAI ulandi</b>",
    "",
    `Bu chat endi <b>${escapeTelegramHtml(orgName)}</b> uchun bildirishnomalarni oladi: uchrashuvlar, operatorga yo‘naltirilgan qo‘ng‘iroqlar va e’tibor talab qiladigan qo‘ng‘iroqlar.`,
  ].join("\n");
}

export function formatTelegramTestMessage(orgName: string): string {
  return `🔔 <b>Sinov xabari</b>\n\n${escapeTelegramHtml(orgName)} uchun Telegram bildirishnomalari ishlayapti.`;
}
