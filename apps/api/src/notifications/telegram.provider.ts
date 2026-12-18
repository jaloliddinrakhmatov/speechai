import type { Provider } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createTelegramBot, type TelegramBotApi } from "@ovozai/integrations";

/** DI token for the platform Telegram bot (`TelegramBotApi | null` when unconfigured). */
export const TELEGRAM_BOT = Symbol("TELEGRAM_BOT");

export const telegramBotProvider: Provider = {
  provide: TELEGRAM_BOT,
  inject: [ConfigService],
  useFactory: (config: ConfigService): TelegramBotApi | null =>
    createTelegramBot({
      token: config.get<string>("TELEGRAM_BOT_TOKEN"),
      username: config.get<string>("TELEGRAM_BOT_USERNAME"),
      baseUrl: config.get<string>("TELEGRAM_API_BASE_URL"),
    }),
};
