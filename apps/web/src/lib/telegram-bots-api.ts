import {
  TELEGRAM_BOT_ROUTES,
  connectTelegramBotRequestSchema,
  telegramBotDtoSchema,
  updateTelegramBotRequestSchema,
  type ConnectTelegramBotRequest,
  type TelegramBotDto,
  type UpdateTelegramBotRequest,
} from "@ovozai/contracts";
import { z } from "zod";
import { apiFetch } from "./api-client";

const botListSchema = z.array(telegramBotDtoSchema);

/** `GET /telegram-bots` — the org's own Telegram bots (AI receptionist). */
export async function listTelegramBots(): Promise<TelegramBotDto[]> {
  return botListSchema.parse(await apiFetch(TELEGRAM_BOT_ROUTES.root));
}

/** `POST /telegram-bots` — validate a BotFather token and connect it to an agent (ADMIN+). */
export async function connectTelegramBot(
  input: ConnectTelegramBotRequest,
): Promise<TelegramBotDto> {
  const body = connectTelegramBotRequestSchema.parse(input);
  return telegramBotDtoSchema.parse(
    await apiFetch(TELEGRAM_BOT_ROUTES.root, { method: "POST", body }),
  );
}

/** `PATCH /telegram-bots/:id` — agent, enable/disable, greeting, voice replies (ADMIN+). */
export async function updateTelegramBot(
  id: string,
  input: UpdateTelegramBotRequest,
): Promise<TelegramBotDto> {
  const body = updateTelegramBotRequestSchema.parse(input);
  return telegramBotDtoSchema.parse(
    await apiFetch(TELEGRAM_BOT_ROUTES.byId(id), { method: "PATCH", body }),
  );
}

/** `DELETE /telegram-bots/:id` — disconnect (removes the webhook and the stored token). */
export async function disconnectTelegramBot(id: string): Promise<void> {
  await apiFetch(TELEGRAM_BOT_ROUTES.byId(id), { method: "DELETE" });
}
