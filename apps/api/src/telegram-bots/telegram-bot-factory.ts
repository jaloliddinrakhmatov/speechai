import type { Provider } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TelegramBotApi } from "@ovozai/integrations";

/** Builds a Bot API client for one customer bot token (mockable in tests). */
export type TelegramBotFactory = (token: string) => TelegramBotApi;

export const TELEGRAM_BOT_FACTORY = Symbol("TELEGRAM_BOT_FACTORY");

export const telegramBotFactoryProvider: Provider = {
  provide: TELEGRAM_BOT_FACTORY,
  inject: [ConfigService],
  useFactory: (config: ConfigService): TelegramBotFactory => {
    // Same Bot API server as the platform bot (override for a self-hosted
    // server, or a fake one in end-to-end tests).
    const baseUrl = config.get<string>("TELEGRAM_API_BASE_URL") || undefined;
    return (token: string) => new TelegramBotApi({ token, baseUrl });
  },
};
