import { Body, Controller, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import {
  openTelegramConversationRequestSchema,
  shareTelegramContactRequestSchema,
  sweepTelegramConversationsRequestSchema,
  type OpenTelegramConversationRequest,
  type OpenTelegramConversationResponse,
  type ShareTelegramContactRequest,
  type ShareTelegramContactResponse,
  type SweepTelegramConversationsRequest,
  type TelegramBotRuntime,
} from "@ovozai/contracts";
import { Public } from "../common/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { InternalAuthGuard } from "../internal/internal-auth.guard";
import { TelegramConversationsService } from "./telegram-conversations.service";

/**
 * Internal voice-worker → API channel for Telegram conversations. Mounted at
 * /internal/v1/telegram (every route is in the setGlobalPrefix exclude list in
 * main.ts). Service token + HMAC via InternalAuthGuard.
 */
@Public()
@UseGuards(InternalAuthGuard)
@Controller("internal/v1/telegram")
export class TelegramInternalController {
  constructor(private readonly conversations: TelegramConversationsService) {}

  @Post("bots/:id/runtime")
  @HttpCode(200)
  runtime(@Param("id") id: string): Promise<TelegramBotRuntime> {
    return this.conversations.runtime(id);
  }

  @Post("conversations")
  @HttpCode(200)
  open(
    @Body(new ZodValidationPipe(openTelegramConversationRequestSchema))
    body: OpenTelegramConversationRequest,
  ): Promise<OpenTelegramConversationResponse> {
    return this.conversations.open(body);
  }

  @Post("conversations/:id/contact")
  @HttpCode(200)
  contact(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(shareTelegramContactRequestSchema))
    body: ShareTelegramContactRequest,
  ): Promise<ShareTelegramContactResponse> {
    return this.conversations.shareContact(id, body);
  }

  @Post("sweep")
  @HttpCode(200)
  sweep(
    @Body(new ZodValidationPipe(sweepTelegramConversationsRequestSchema))
    body: SweepTelegramConversationsRequest,
  ): Promise<{ closed: number }> {
    return this.conversations.sweep(body.idleMinutes);
  }
}
