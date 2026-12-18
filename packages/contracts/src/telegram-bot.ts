import { z } from "zod";
import { API_BASE_PATH, INTERNAL_BASE_PATH } from "./constants";
import { languageSchema } from "./agent";
import { voiceAgentConfigSchema } from "./voice";

/**
 * Telegram AI receptionist — an organization connects ITS OWN Telegram bot
 * (token from @BotFather) and an AI agent answers customers there 24/7, with the
 * same knowledge base + booking tools as phone calls. Not to be confused with
 * the shared platform bot that sends owner notifications (`notification.ts`).
 */

export const telegramBotModeSchema = z.enum(["WEBHOOK", "POLLING"]);
export type TelegramBotMode = z.infer<typeof telegramBotModeSchema>;

/** BotFather token shape: `<numeric bot id>:<secret>`. */
export const telegramBotTokenSchema = z
  .string()
  .trim()
  .regex(/^\d{3,20}:[A-Za-z0-9_-]{30,80}$/, "This does not look like a BotFather token.");

/** A connected bot as shown in the dashboard (the token is never returned). */
export const telegramBotDtoSchema = z.object({
  id: z.uuid(),
  organizationId: z.uuid(),
  agentId: z.uuid().nullable(),
  agentName: z.string().nullable(),
  telegramBotId: z.string(),
  username: z.string(),
  displayName: z.string().nullable(),
  enabled: z.boolean(),
  mode: telegramBotModeSchema,
  greeting: z.string().nullable(),
  voiceReplies: z.boolean(),
  lastMessageAt: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TelegramBotDto = z.infer<typeof telegramBotDtoSchema>;

export const connectTelegramBotRequestSchema = z.object({
  token: telegramBotTokenSchema,
  agentId: z.uuid(),
  greeting: z.string().trim().max(1000).optional(),
  voiceReplies: z.boolean().optional(),
});
export type ConnectTelegramBotRequest = z.infer<typeof connectTelegramBotRequestSchema>;

export const updateTelegramBotRequestSchema = z
  .object({
    agentId: z.uuid().optional(),
    enabled: z.boolean().optional(),
    /** Empty string / null clears the override (the agent's greeting is used). */
    greeting: z.string().trim().max(1000).nullable().optional(),
    voiceReplies: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to update.");
export type UpdateTelegramBotRequest = z.infer<typeof updateTelegramBotRequestSchema>;

export const TELEGRAM_BOT_ROUTES = {
  root: `${API_BASE_PATH}/telegram-bots`,
  byId: (id: string): string => `${API_BASE_PATH}/telegram-bots/${id}`,
  /** Public, unauthenticated Bot API webhook (verified by `secret_token`). */
  webhook: (id: string): string => `${API_BASE_PATH}/telegram-bots/${id}/webhook`,
} as const;

// --- Inbound hand-off (API → BullMQ → voice-worker) --------------------------

/** BullMQ queue carrying raw Telegram updates from the API to the voice-worker. */
export const TELEGRAM_UPDATE_QUEUE = "telegram-update" as const;
export const TELEGRAM_UPDATE_JOB_NAME = "telegram-update" as const;

/** One raw Bot API `Update`, tagged with the bot it arrived on. The job id is
 *  `tg-<botId>-<update_id>`, so a redelivered update is deduplicated by BullMQ. */
export const telegramUpdateJobSchema = z.object({
  botId: z.uuid(),
  organizationId: z.uuid(),
  update: z.record(z.string(), z.unknown()),
});
export type TelegramUpdateJob = z.infer<typeof telegramUpdateJobSchema>;

export function telegramUpdateJobId(botId: string, updateId: number): string {
  return `tg-${botId}-${updateId}`;
}

// --- Internal channel (voice-worker → API) -----------------------------------

export const TELEGRAM_INTERNAL_ROUTES = {
  botRuntime: (botId: string): string => `${INTERNAL_BASE_PATH}/telegram/bots/${botId}/runtime`,
  openConversation: `${INTERNAL_BASE_PATH}/telegram/conversations`,
  shareContact: (callId: string): string =>
    `${INTERNAL_BASE_PATH}/telegram/conversations/${callId}/contact`,
  sweep: `${INTERNAL_BASE_PATH}/telegram/sweep`,
} as const;

/** What the voice-worker needs to run a bot (includes the decrypted token). */
export const telegramBotRuntimeSchema = z.object({
  botId: z.uuid(),
  organizationId: z.uuid(),
  agentId: z.uuid().nullable(),
  username: z.string(),
  token: z.string(),
  enabled: z.boolean(),
  greeting: z.string().nullable(),
  voiceReplies: z.boolean(),
});
export type TelegramBotRuntime = z.infer<typeof telegramBotRuntimeSchema>;

export const telegramUserSchema = z.object({
  id: z.coerce.string().min(1).max(32),
  username: z.string().max(64).optional(),
  firstName: z.string().max(128).optional(),
  lastName: z.string().max(128).optional(),
  languageCode: z.string().max(16).optional(),
});
export type TelegramUser = z.infer<typeof telegramUserSchema>;

/** Idle window shared by open + sweep (the voice-worker's TELEGRAM_IDLE_TIMEOUT_MIN). */
const idleMinutesSchema = z
  .number()
  .int()
  .min(1)
  .max(24 * 60);

export const openTelegramConversationRequestSchema = z.object({
  botId: z.uuid(),
  chatId: z.coerce.string().min(1).max(32),
  user: telegramUserSchema,
  idleMinutes: idleMinutesSchema,
});
export type OpenTelegramConversationRequest = z.infer<typeof openTelegramConversationRequestSchema>;

export const openTelegramConversationResponseSchema = z.object({
  callId: z.uuid(),
  organizationId: z.uuid(),
  agent: voiceAgentConfigSchema,
  /** True when an open conversation (≤ idle window) was resumed after a worker restart. */
  resumed: z.boolean(),
  /** Epoch ms the conversation (Call) started. */
  startedAtMs: z.number(),
  /** Prior turns, oldest first (only when resumed). */
  history: z.array(
    z.object({
      role: z.enum(["CALLER", "AGENT"]),
      text: z.string(),
      language: languageSchema.nullable(),
    }),
  ),
  customerId: z.uuid(),
  /** Whether the customer's real phone is known (a verified contact was shared). */
  phoneKnown: z.boolean(),
});
export type OpenTelegramConversationResponse = z.infer<
  typeof openTelegramConversationResponseSchema
>;

export const shareTelegramContactRequestSchema = z.object({
  /** Phone from a Telegram `contact` whose user_id matched the sender. */
  phone: z.string().trim().min(5).max(32),
  telegramUserId: z.coerce.string().min(1).max(32),
});
export type ShareTelegramContactRequest = z.infer<typeof shareTelegramContactRequestSchema>;

export const shareTelegramContactResponseSchema = z.object({
  customerId: z.uuid(),
  phoneE164: z.string(),
  /** True when the phone matched an existing customer (e.g. an earlier caller). */
  linkedExisting: z.boolean(),
});
export type ShareTelegramContactResponse = z.infer<typeof shareTelegramContactResponseSchema>;

export const sweepTelegramConversationsRequestSchema = z.object({
  idleMinutes: idleMinutesSchema,
});
export type SweepTelegramConversationsRequest = z.infer<
  typeof sweepTelegramConversationsRequestSchema
>;
