import { Module } from "@nestjs/common";
import { BillingModule } from "../billing/billing.module";
import { InternalModule } from "../internal/internal.module";
import { InternalAuthGuard } from "../internal/internal-auth.guard";
import { telegramBotFactoryProvider } from "./telegram-bot-factory";
import { TelegramBotsController } from "./telegram-bots.controller";
import { TelegramBotsService } from "./telegram-bots.service";
import { TelegramConversationsService } from "./telegram-conversations.service";
import { TelegramIngestService } from "./telegram-ingest.service";
import { TelegramInternalController } from "./telegram-internal.controller";
import { TelegramPollerService } from "./telegram-poller.service";
import { TelegramTokenCrypto } from "./telegram-token-crypto";
import { TelegramUpdateQueue } from "./telegram-update.queue";

/** Telegram AI receptionist: org-owned bots answered by an agent (see docs/TELEGRAM.md). */
@Module({
  imports: [InternalModule, BillingModule],
  controllers: [TelegramBotsController, TelegramInternalController],
  providers: [
    TelegramBotsService,
    TelegramConversationsService,
    TelegramIngestService,
    TelegramPollerService,
    TelegramTokenCrypto,
    TelegramUpdateQueue,
    InternalAuthGuard,
    telegramBotFactoryProvider,
  ],
})
export class TelegramBotsModule {}
