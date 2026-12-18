import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TelegramApiError, type TelegramBotApi, type TelegramUpdate } from "@ovozai/integrations";
import type {
  ConnectTelegramBotRequest,
  TelegramBotDto,
  TelegramBotMode,
  UpdateTelegramBotRequest,
} from "@ovozai/contracts";
import type { TelegramBot } from "@ovozai/database";
import { AuditService } from "../audit/audit.service";
import { Problems } from "../common/problem.exception";
import type { UserPrincipal } from "../common/principal.types";
import { PrismaService } from "../prisma/prisma.service";
import { TELEGRAM_BOT_FACTORY, type TelegramBotFactory } from "./telegram-bot-factory";
import {
  botIdFromToken,
  generateWebhookSecret,
  hashWebhookSecret,
  telegramWebhookUrl,
  verifyWebhookSecret,
} from "./telegram-helpers";
import { TelegramIngestService } from "./telegram-ingest.service";
import { TelegramPollerService } from "./telegram-poller.service";
import { TelegramTokenCrypto } from "./telegram-token-crypto";

type BotWithAgent = TelegramBot & { agent: { name: string; deletedAt: Date | null } | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toDto(bot: BotWithAgent): TelegramBotDto {
  return {
    id: bot.id,
    organizationId: bot.organizationId,
    agentId: bot.agentId ?? null,
    agentName: bot.agent && !bot.agent.deletedAt ? bot.agent.name : null,
    telegramBotId: bot.telegramBotId,
    username: bot.username,
    displayName: bot.displayName ?? null,
    enabled: bot.enabled,
    mode: bot.mode,
    greeting: bot.greeting ?? null,
    voiceReplies: bot.voiceReplies,
    lastMessageAt: bot.lastMessageAt?.toISOString() ?? null,
    lastError: bot.lastError ?? null,
    createdAt: bot.createdAt.toISOString(),
    updatedAt: bot.updatedAt.toISOString(),
  };
}

function telegramMessage(error: unknown): string {
  if (error instanceof TelegramApiError) return error.description;
  return error instanceof Error ? error.message : String(error);
}

/**
 * The Telegram AI receptionist's control plane: an org connects its OWN bot
 * (BotFather token), binds it to an agent, and the API wires the inbound
 * transport — a webhook when PUBLIC_API_URL is set, else long-polling — and
 * hands every update to the voice-worker via the `telegram-update` queue.
 *
 * Dashboard routes use the tenant-scoped client; the webhook and the boot-time
 * reconcile run outside any request, so they use the base client.
 */
@Injectable()
export class TelegramBotsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TelegramBotsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly crypto: TelegramTokenCrypto,
    private readonly ingestService: TelegramIngestService,
    private readonly poller: TelegramPollerService,
    @Inject(TELEGRAM_BOT_FACTORY) private readonly factory: TelegramBotFactory,
  ) {}

  /** Webhook when the API is publicly reachable, else long-polling. */
  get desiredMode(): TelegramBotMode {
    return this.publicApiUrl ? "WEBHOOK" : "POLLING";
  }

  private get publicApiUrl(): string | undefined {
    return this.config.get<string>("PUBLIC_API_URL")?.trim() || undefined;
  }

  async list(): Promise<TelegramBotDto[]> {
    const bots = await this.prisma.tenant.telegramBot.findMany({
      orderBy: { createdAt: "asc" },
      include: { agent: { select: { name: true, deletedAt: true } } },
    });
    return bots.map(toDto);
  }

  async connect(
    principal: UserPrincipal,
    organizationId: string,
    dto: ConnectTelegramBotRequest,
  ): Promise<TelegramBotDto> {
    if (!this.crypto.configured) {
      throw Problems.unprocessable(
        "Telegram bots are not configured on the server (set SECRETS_ENCRYPTION_KEY).",
      );
    }
    const token = dto.token.trim();
    // The shared platform bot (owner notifications) must never be hijacked as a
    // customer receptionist — it has its own getUpdates consumer.
    const platformToken = this.config.get<string>("TELEGRAM_BOT_TOKEN")?.trim();
    const platformBotId = botIdFromToken(platformToken);
    if (platformToken && (token === platformToken || botIdFromToken(token) === platformBotId)) {
      throw Problems.unprocessable(
        "This is SpeechAI's notification bot. Create your own bot with @BotFather and paste its token.",
      );
    }
    await this.requireAgent(dto.agentId);

    const api = this.factory(token);
    let me: Awaited<ReturnType<TelegramBotApi["getMe"]>>;
    try {
      me = await api.getMe();
    } catch (error) {
      if (
        error instanceof TelegramApiError &&
        (error.errorCode === 401 || error.errorCode === 404)
      ) {
        throw Problems.unprocessable(
          "Telegram rejected this token. Copy it again from @BotFather.",
        );
      }
      throw Problems.unprocessable(
        `Could not reach Telegram to verify the token: ${telegramMessage(error)}`,
      );
    }
    const telegramBotId = String(me.id);
    if (!me.is_bot || !me.username || telegramBotId !== botIdFromToken(token)) {
      throw Problems.unprocessable("This token does not belong to a Telegram bot.");
    }
    if (platformBotId && telegramBotId === platformBotId) {
      throw Problems.unprocessable(
        "This is SpeechAI's notification bot. Create your own bot with @BotFather and paste its token.",
      );
    }
    const existing = await this.prisma.base.telegramBot.findFirst({ where: { telegramBotId } });
    if (existing) {
      throw Problems.conflict(
        existing.organizationId === organizationId
          ? `@${me.username} is already connected.`
          : `@${me.username} is connected to another organization. Disconnect it there first.`,
      );
    }

    const mode = this.desiredMode;
    const created = await this.prisma.tenant.telegramBot.create({
      data: {
        organizationId,
        agentId: dto.agentId,
        telegramBotId,
        username: me.username,
        displayName: me.first_name ?? null,
        tokenCiphertext: this.crypto.encrypt(token, organizationId),
        greeting: dto.greeting?.trim() || null,
        voiceReplies: dto.voiceReplies ?? false,
        mode,
        enabled: true,
      },
    });
    try {
      await this.activate(created, api, mode, { dropPending: false });
    } catch (error) {
      await this.prisma.tenant.telegramBot.deleteMany({ where: { id: created.id } });
      throw Problems.unprocessable(
        `Telegram refused the ${mode.toLowerCase()} setup: ${telegramMessage(error)}`,
      );
    }
    await this.audit.record({
      organizationId,
      actorId: principal.userId,
      action: "telegram_bot.connected",
      targetType: "TelegramBot",
      targetId: created.id,
      metadata: { username: me.username, mode, agentId: dto.agentId },
    });
    return this.get(created.id);
  }

  async update(
    principal: UserPrincipal,
    organizationId: string,
    id: string,
    dto: UpdateTelegramBotRequest,
  ): Promise<TelegramBotDto> {
    const bot = await this.find(id);
    if (dto.agentId) await this.requireAgent(dto.agentId);
    const data: Partial<Pick<TelegramBot, "agentId" | "enabled" | "greeting" | "voiceReplies">> =
      {};
    if (dto.agentId !== undefined) data.agentId = dto.agentId;
    if (dto.voiceReplies !== undefined) data.voiceReplies = dto.voiceReplies;
    if (dto.greeting !== undefined) data.greeting = dto.greeting?.trim() || null;
    if (dto.enabled !== undefined) data.enabled = dto.enabled;
    await this.prisma.tenant.telegramBot.updateMany({ where: { id }, data });

    if (dto.enabled !== undefined && dto.enabled !== bot.enabled) {
      if (dto.enabled) {
        // Re-enable: (re)wire the transport and skip messages that piled up while
        // the bot was off — answering hours-old messages would confuse customers.
        const api = this.factory(this.crypto.decrypt(bot.tokenCiphertext, organizationId));
        const mode = this.desiredMode;
        try {
          await this.activate({ ...bot, enabled: true }, api, mode, { dropPending: true });
        } catch (error) {
          await this.prisma.tenant.telegramBot.updateMany({
            where: { id },
            data: { enabled: false, lastError: telegramMessage(error).slice(0, 500) },
          });
          throw Problems.unprocessable(
            `Telegram refused to re-enable the bot: ${telegramMessage(error)}`,
          );
        }
      } else {
        // Disable: stop polling. A webhook stays set; its updates are acknowledged and dropped.
        await this.poller.stop(id);
      }
    }
    await this.audit.record({
      organizationId,
      actorId: principal.userId,
      action: "telegram_bot.updated",
      targetType: "TelegramBot",
      targetId: id,
      metadata: { fields: Object.keys(data) },
    });
    return this.get(id);
  }

  async disconnect(principal: UserPrincipal, organizationId: string, id: string): Promise<void> {
    const bot = await this.find(id);
    await this.poller.stop(id);
    try {
      const api = this.factory(this.crypto.decrypt(bot.tokenCiphertext, organizationId));
      await api.deleteWebhook();
    } catch (error) {
      // Best-effort: the row goes regardless (a revoked token can't be cleaned up).
      this.logger.warn(
        `Telegram bot ${id}: deleteWebhook on disconnect failed (${telegramMessage(error)})`,
      );
    }
    await this.prisma.tenant.telegramBot.deleteMany({ where: { id } });
    await this.audit.record({
      organizationId,
      actorId: principal.userId,
      action: "telegram_bot.disconnected",
      targetType: "TelegramBot",
      targetId: id,
      metadata: { username: bot.username },
    });
  }

  /**
   * Public webhook. Verifies `X-Telegram-Bot-Api-Secret-Token` in constant time,
   * then hands the update off and returns immediately (the conversation runs in
   * the voice-worker). A disabled bot's updates are acknowledged and dropped; a
   * queue outage answers 503 so Telegram redelivers.
   */
  async handleWebhook(
    botId: string,
    secretHeader: string | string[] | undefined,
    body: unknown,
  ): Promise<void> {
    if (!UUID.test(botId)) throw Problems.unauthorized();
    const bot = await this.prisma.base.telegramBot.findFirst({ where: { id: botId } });
    if (!bot || !verifyWebhookSecret(secretHeader, bot.webhookSecretHash)) {
      throw Problems.unauthorized();
    }
    if (!bot.enabled || bot.mode !== "WEBHOOK") return;
    const update = body as TelegramUpdate | null;
    if (!update || typeof update !== "object" || !Number.isSafeInteger(update.update_id)) return;
    try {
      await this.ingestService.ingest(bot, [update]);
    } catch (error) {
      this.logger.warn(`Telegram bot ${bot.id}: hand-off failed (${String(error)})`);
      throw new ServiceUnavailableException("Update hand-off unavailable; retry later.");
    }
  }

  /** At boot: bring every enabled bot onto the configured mode and start pollers. */
  onApplicationBootstrap(): void {
    if (this.config.get<string>("NODE_ENV") === "test") return;
    void this.reconcile().catch((error) =>
      this.logger.debug(`Telegram bot reconcile skipped: ${String(error)}`),
    );
  }

  async reconcile(): Promise<void> {
    const bots = await this.prisma.base.telegramBot.findMany({ where: { enabled: true } });
    const mode = this.desiredMode;
    for (const bot of bots) {
      try {
        if (bot.mode !== mode) {
          const api = this.factory(this.crypto.decrypt(bot.tokenCiphertext, bot.organizationId));
          await this.activate(bot, api, mode, { dropPending: false });
          this.logger.log(`Telegram bot ${bot.id}: switched to ${mode}`);
        } else if (mode === "POLLING") {
          this.poller.start(bot);
        }
      } catch (error) {
        await this.prisma.base.telegramBot
          .updateMany({
            where: { id: bot.id, organizationId: bot.organizationId },
            data: { lastError: `Startup: ${telegramMessage(error)}`.slice(0, 500) },
          })
          .catch(() => undefined);
      }
    }
  }

  /**
   * Wire exactly one inbound transport. WEBHOOK: a fresh random `secret_token`
   * (only its SHA-256 is stored) + setWebhook. POLLING: deleteWebhook (getUpdates
   * is refused while a webhook is set) + start the poll loop.
   */
  private async activate(
    bot: TelegramBot,
    api: TelegramBotApi,
    mode: TelegramBotMode,
    options: { dropPending: boolean },
  ): Promise<void> {
    if (mode === "WEBHOOK") {
      await this.poller.stop(bot.id);
      const secret = generateWebhookSecret();
      await api.setWebhook({
        url: telegramWebhookUrl(this.publicApiUrl as string, bot.id),
        secretToken: secret,
        allowedUpdates: ["message"],
        dropPendingUpdates: options.dropPending,
      });
      await this.prisma.base.telegramBot.updateMany({
        where: { id: bot.id, organizationId: bot.organizationId },
        data: { mode, webhookSecretHash: hashWebhookSecret(secret), lastError: null },
      });
      return;
    }
    await api.deleteWebhook({ dropPendingUpdates: options.dropPending });
    const updated = { ...bot, mode, webhookSecretHash: null, lastError: null };
    if (options.dropPending) updated.lastUpdateId = null;
    await this.prisma.base.telegramBot.updateMany({
      where: { id: bot.id, organizationId: bot.organizationId },
      data: {
        mode,
        webhookSecretHash: null,
        lastError: null,
        ...(options.dropPending ? { lastUpdateId: null } : {}),
      },
    });
    await this.poller.stop(bot.id);
    this.poller.start(updated);
  }

  private async requireAgent(agentId: string): Promise<void> {
    const agent = await this.prisma.tenant.agent.findFirst({
      where: { id: agentId },
      select: { id: true },
    });
    if (!agent) throw Problems.unprocessable("Agent not found in this organization.");
  }

  private async find(id: string): Promise<TelegramBot> {
    const bot = UUID.test(id)
      ? await this.prisma.tenant.telegramBot.findFirst({ where: { id } })
      : null;
    if (!bot) throw Problems.notFound("Telegram bot not found.");
    return bot;
  }

  private async get(id: string): Promise<TelegramBotDto> {
    const bot = await this.prisma.tenant.telegramBot.findFirst({
      where: { id },
      include: { agent: { select: { name: true, deletedAt: true } } },
    });
    if (!bot) throw Problems.notFound("Telegram bot not found.");
    return toDto(bot);
  }
}
