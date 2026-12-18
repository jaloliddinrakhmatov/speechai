import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import {
  connectTelegramBotRequestSchema,
  updateTelegramBotRequestSchema,
  type ConnectTelegramBotRequest,
  type TelegramBotDto,
  type UpdateTelegramBotRequest,
} from "@ovozai/contracts";
import { CurrentPrincipal } from "../common/current-principal.decorator";
import type { UserPrincipal } from "../common/principal.types";
import { Public } from "../common/public.decorator";
import { Roles } from "../common/roles.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { TelegramBotsService } from "./telegram-bots.service";

/** The org's own Telegram bots (AI receptionist) + the Bot API webhook. */
@Controller("telegram-bots")
export class TelegramBotsController {
  constructor(private readonly bots: TelegramBotsService) {}

  @Get()
  @Roles("VIEWER")
  list(): Promise<TelegramBotDto[]> {
    return this.bots.list();
  }

  /** Validate a BotFather token (getMe), store it encrypted, wire webhook/polling. */
  @Post()
  @Roles("ADMIN")
  connect(
    @CurrentPrincipal() principal: UserPrincipal,
    @Body(new ZodValidationPipe(connectTelegramBotRequestSchema)) body: ConnectTelegramBotRequest,
  ): Promise<TelegramBotDto> {
    return this.bots.connect(principal, principal.organizationId as string, body);
  }

  @Patch(":id")
  @Roles("ADMIN")
  update(
    @CurrentPrincipal() principal: UserPrincipal,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(updateTelegramBotRequestSchema)) body: UpdateTelegramBotRequest,
  ): Promise<TelegramBotDto> {
    return this.bots.update(principal, principal.organizationId as string, id, body);
  }

  @Delete(":id")
  @Roles("ADMIN")
  @HttpCode(204)
  disconnect(@CurrentPrincipal() principal: UserPrincipal, @Param("id") id: string): Promise<void> {
    return this.bots.disconnect(principal, principal.organizationId as string, id);
  }

  /**
   * Telegram → API webhook. Public (no JWT) — authenticated by the per-bot
   * `X-Telegram-Bot-Api-Secret-Token`. Answers 200 as soon as the update is
   * queued; the reply is produced asynchronously by the voice-worker.
   */
  @Public()
  @Post(":id/webhook")
  @HttpCode(200)
  async webhook(
    @Param("id") id: string,
    @Headers("x-telegram-bot-api-secret-token") secret: string | undefined,
    @Body() body: unknown,
  ): Promise<{ ok: true }> {
    await this.bots.handleWebhook(id, secret, body);
    return { ok: true };
  }
}
