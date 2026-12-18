import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Query } from "@nestjs/common";
import {
  notificationListQuerySchema,
  updateTelegramSettingsRequestSchema,
  type NotificationListQuery,
  type TelegramLinkResponse,
  type TelegramStatusDto,
  type TelegramTestResponse,
  type TelegramVerifyResponse,
  type UpdateTelegramSettingsRequest,
} from "@ovozai/contracts";
import { CurrentPrincipal } from "../common/current-principal.decorator";
import type { UserPrincipal } from "../common/principal.types";
import { Roles } from "../common/roles.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { NotificationsService } from "./notifications.service";
import { TelegramService } from "./telegram.service";

@Controller("notifications")
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly telegram: TelegramService,
  ) {}

  @Get()
  @Roles("VIEWER")
  list(@Query(new ZodValidationPipe(notificationListQuerySchema)) query: NotificationListQuery) {
    return this.notifications.list(query);
  }

  // --- Telegram (per-org chat for the shared platform bot) ------------------

  @Get("telegram")
  @Roles("VIEWER")
  telegramStatus(@CurrentPrincipal() principal: UserPrincipal): Promise<TelegramStatusDto> {
    return this.telegram.status(principal.organizationId as string);
  }

  /** Issue a one-time code + `t.me/<bot>?start=<code>` deep link (15 min). */
  @Post("telegram/link")
  @Roles("ADMIN")
  telegramLink(@CurrentPrincipal() principal: UserPrincipal): Promise<TelegramLinkResponse> {
    return this.telegram.createLink(principal, principal.organizationId as string);
  }

  /** After pressing Start: poll getUpdates for the code and store the chat. */
  @Post("telegram/verify")
  @HttpCode(200)
  @Roles("ADMIN")
  telegramVerify(@CurrentPrincipal() principal: UserPrincipal): Promise<TelegramVerifyResponse> {
    return this.telegram.verify(principal.organizationId as string);
  }

  @Patch("telegram")
  @Roles("ADMIN")
  telegramSettings(
    @CurrentPrincipal() principal: UserPrincipal,
    @Body(new ZodValidationPipe(updateTelegramSettingsRequestSchema))
    body: UpdateTelegramSettingsRequest,
  ): Promise<TelegramStatusDto> {
    return this.telegram.updateSettings(principal.organizationId as string, body);
  }

  @Post("telegram/test")
  @HttpCode(200)
  @Roles("ADMIN")
  telegramTest(@CurrentPrincipal() principal: UserPrincipal): Promise<TelegramTestResponse> {
    return this.telegram.sendTest(principal.organizationId as string);
  }

  @Delete("telegram")
  @HttpCode(204)
  @Roles("ADMIN")
  telegramDisconnect(@CurrentPrincipal() principal: UserPrincipal): Promise<void> {
    return this.telegram.disconnect(principal, principal.organizationId as string);
  }
}
