import {
  API_ROUTES,
  notificationDtoSchema,
  paginated,
  telegramLinkResponseSchema,
  telegramStatusDtoSchema,
  telegramTestResponseSchema,
  telegramVerifyResponseSchema,
  type NotificationDto,
  type NotificationStatus,
  type TelegramLinkResponse,
  type TelegramStatusDto,
  type TelegramTestResponse,
  type TelegramVerifyResponse,
  type UpdateTelegramSettingsRequest,
} from "@ovozai/contracts";
import { apiFetch } from "./api-client";
import type { PaginatedResult } from "./auth-api";

const notificationListSchema = paginated(notificationDtoSchema);

/** Filters accepted by {@link listNotifications}; mirror `notificationListQuerySchema`. */
export interface ListNotificationsParams {
  limit?: number;
  cursor?: string;
  event?: string;
  status?: NotificationStatus;
}

/** `GET /notifications` — the active org's notification log, newest first (VIEWER+). */
export async function listNotifications(
  params?: ListNotificationsParams,
): Promise<PaginatedResult<NotificationDto>> {
  const search = new URLSearchParams();
  if (params?.limit !== undefined) search.set("limit", String(params.limit));
  if (params?.cursor) search.set("cursor", params.cursor);
  if (params?.event) search.set("event", params.event);
  if (params?.status) search.set("status", params.status);
  const query = search.toString();
  const path = query ? `${API_ROUTES.notifications.root}?${query}` : API_ROUTES.notifications.root;
  const data = await apiFetch(path);
  return notificationListSchema.parse(data);
}

/** `GET /notifications/telegram` — the org's Telegram connection + toggles (VIEWER+). */
export async function getTelegramStatus(): Promise<TelegramStatusDto> {
  return telegramStatusDtoSchema.parse(await apiFetch(API_ROUTES.notifications.telegram));
}

/** `POST /notifications/telegram/link` — one-time code + deep links (ADMIN+). */
export async function createTelegramLink(): Promise<TelegramLinkResponse> {
  const data = await apiFetch(API_ROUTES.notifications.telegramLink, { method: "POST" });
  return telegramLinkResponseSchema.parse(data);
}

/** `POST /notifications/telegram/verify` — look for the /start code and link the chat (ADMIN+). */
export async function verifyTelegramLink(): Promise<TelegramVerifyResponse> {
  const data = await apiFetch(API_ROUTES.notifications.telegramVerify, { method: "POST" });
  return telegramVerifyResponseSchema.parse(data);
}

/** `PATCH /notifications/telegram` — per-event toggles (ADMIN+). */
export async function updateTelegramSettings(
  body: UpdateTelegramSettingsRequest,
): Promise<TelegramStatusDto> {
  const data = await apiFetch(API_ROUTES.notifications.telegram, { method: "PATCH", body });
  return telegramStatusDtoSchema.parse(data);
}

/** `POST /notifications/telegram/test` — send a test message (ADMIN+). */
export async function sendTelegramTest(): Promise<TelegramTestResponse> {
  const data = await apiFetch(API_ROUTES.notifications.telegramTest, { method: "POST" });
  return telegramTestResponseSchema.parse(data);
}

/** `DELETE /notifications/telegram` — disconnect the chat (ADMIN+). */
export async function disconnectTelegram(): Promise<void> {
  await apiFetch(API_ROUTES.notifications.telegram, { method: "DELETE" });
}
