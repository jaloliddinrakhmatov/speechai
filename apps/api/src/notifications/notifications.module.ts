import { Module } from "@nestjs/common";
import { NotificationsController } from "./notifications.controller";
import { NotificationsService } from "./notifications.service";
import { notificationProvider } from "./notification.provider";
import { TelegramService } from "./telegram.service";
import { telegramBotProvider } from "./telegram.provider";

@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, notificationProvider, TelegramService, telegramBotProvider],
  exports: [NotificationsService, TelegramService],
})
export class NotificationsModule {}
