import { z } from "zod";
import { paginationQuerySchema } from "./pagination";

export const notificationChannelSchema = z.enum(["EMAIL", "SMS", "IN_APP", "TELEGRAM"]);
export type NotificationChannel = z.infer<typeof notificationChannelSchema>;

export const notificationStatusSchema = z.enum(["PENDING", "SENT", "FAILED"]);
export type NotificationStatus = z.infer<typeof notificationStatusSchema>;

export const notificationDtoSchema = z.object({
  id: z.uuid(),
  channel: notificationChannelSchema,
  status: notificationStatusSchema,
  event: z.string(),
  recipient: z.string().nullable(),
  subject: z.string().nullable(),
  body: z.string(),
  sentAt: z.string().nullable(),
  createdAt: z.string(),
});
export type NotificationDto = z.infer<typeof notificationDtoSchema>;

export const notificationListQuerySchema = paginationQuerySchema.extend({
  event: z.string().min(1).max(100).optional(),
  status: notificationStatusSchema.optional(),
});
export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;

// --- Telegram (one platform bot; each org links one chat) -------------------

/** Per-org event toggles for Telegram messages. */
export const telegramSettingsSchema = z.object({
  /** Appointment booked / rescheduled / cancelled (dashboard + AI agent). */
  notifyAppointments: z.boolean(),
  /** A call was transferred to a human. */
  notifyTransfers: z.boolean(),
  /** Post-call AI alert: negative sentiment, quality < 50, or follow-up needed. */
  notifyCallAlerts: z.boolean(),
});
export type TelegramSettings = z.infer<typeof telegramSettingsSchema>;

export const updateTelegramSettingsRequestSchema = telegramSettingsSchema.partial().strict();
export type UpdateTelegramSettingsRequest = z.infer<typeof updateTelegramSettingsRequestSchema>;

export const telegramStatusDtoSchema = z.object({
  /** False when the platform has no TELEGRAM_BOT_TOKEN / TELEGRAM_BOT_USERNAME. */
  configured: z.boolean(),
  botUsername: z.string().nullable(),
  connected: z.boolean(),
  chat: z
    .object({
      type: z.string().nullable(),
      title: z.string().nullable(),
      username: z.string().nullable(),
      connectedAt: z.string().nullable(),
    })
    .nullable(),
  /** A pending, not-yet-verified link code's expiry, if any. */
  pendingLinkExpiresAt: z.string().nullable(),
  settings: telegramSettingsSchema,
});
export type TelegramStatusDto = z.infer<typeof telegramStatusDtoSchema>;

export const telegramLinkResponseSchema = z.object({
  /** One-time code; shown only once (only its hash is stored). */
  code: z.string(),
  /** Open in Telegram and press Start (private chat with the bot). */
  deepLink: z.string(),
  /** Adds the bot to a group and sends the same /start code there. */
  groupDeepLink: z.string(),
  expiresAt: z.string(),
});
export type TelegramLinkResponse = z.infer<typeof telegramLinkResponseSchema>;

export const telegramVerifyResponseSchema = z.object({
  connected: z.boolean(),
  /** Why it isn't connected yet: no matching /start seen, or the code expired. */
  reason: z.enum(["not_found", "expired", "no_pending_link"]).nullable(),
  status: telegramStatusDtoSchema,
});
export type TelegramVerifyResponse = z.infer<typeof telegramVerifyResponseSchema>;

export const telegramTestResponseSchema = z.object({ delivered: z.boolean() });
export type TelegramTestResponse = z.infer<typeof telegramTestResponseSchema>;
