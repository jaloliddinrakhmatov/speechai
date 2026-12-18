import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TelegramApiError, type TelegramBotApi } from "@ovozai/integrations";
import { PrismaService } from "../prisma/prisma.service";
import { TELEGRAM_BOT_FACTORY, type TelegramBotFactory } from "./telegram-bot-factory";
import { nextUpdateOffset } from "./telegram-helpers";
import { TelegramIngestService } from "./telegram-ingest.service";
import { TelegramTokenCrypto } from "./telegram-token-crypto";

/** Seconds a getUpdates long poll is held open by Telegram. */
const LONG_POLL_SECONDS = 25;
const MAX_BACKOFF_MS = 60_000;

interface PollerBot {
  id: string;
  organizationId: string;
  tokenCiphertext: string;
  lastUpdateId: bigint | null;
}

interface RunningLoop {
  abort: AbortController;
  done: Promise<void>;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Long-polling transport for customer bots when the API has no public URL
 * (local dev). One loop per enabled POLLING bot: getUpdates(offset, timeout=25)
 * → hand the batch off → advance `offset` to max(update_id)+1 (which
 * acknowledges the batch on Telegram's side) and persist it as `lastUpdateId`,
 * so a restart resumes without re-processing. A failed hand-off does NOT advance
 * the offset (the batch is re-fetched; the BullMQ job id dedupes it).
 *
 * Only ONE API instance may poll a given bot (Telegram answers a concurrent
 * getUpdates with 409). Production should set PUBLIC_API_URL (webhook mode).
 */
@Injectable()
export class TelegramPollerService implements OnModuleDestroy {
  private readonly logger = new Logger(TelegramPollerService.name);
  private readonly loops = new Map<string, RunningLoop>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: TelegramTokenCrypto,
    private readonly ingest: TelegramIngestService,
    @Inject(TELEGRAM_BOT_FACTORY) private readonly factory: TelegramBotFactory,
    private readonly config: ConfigService,
  ) {}

  /** Polling is used only without a public URL, and never under NODE_ENV=test. */
  get enabled(): boolean {
    return (
      !this.config.get<string>("PUBLIC_API_URL") &&
      this.config.get<string>("TELEGRAM_BOTS_POLLING") !== "off" &&
      this.config.get<string>("NODE_ENV") !== "test"
    );
  }

  isRunning(botId: string): boolean {
    return this.loops.has(botId);
  }

  start(bot: PollerBot): void {
    if (!this.enabled || this.loops.has(bot.id)) return;
    let api: TelegramBotApi;
    try {
      api = this.factory(this.crypto.decrypt(bot.tokenCiphertext, bot.organizationId));
    } catch (error) {
      this.logger.warn(`Telegram bot ${bot.id}: cannot start polling (${String(error)})`);
      return;
    }
    const abort = new AbortController();
    const initialOffset = bot.lastUpdateId === null ? undefined : Number(bot.lastUpdateId) + 1;
    const done = this.loop(bot, api, initialOffset, abort.signal)
      .catch((error) => this.logger.error(`Telegram poller ${bot.id} crashed: ${String(error)}`))
      .finally(() => {
        if (this.loops.get(bot.id)?.abort === abort) this.loops.delete(bot.id);
      });
    this.loops.set(bot.id, { abort, done });
    this.logger.log(`Telegram bot ${bot.id}: long-polling started`);
  }

  async stop(botId: string): Promise<void> {
    const running = this.loops.get(botId);
    if (!running) return;
    running.abort.abort();
    this.loops.delete(botId);
    await running.done;
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.loops.keys()].map((id) => this.stop(id)));
  }

  private async loop(
    bot: PollerBot,
    api: TelegramBotApi,
    initialOffset: number | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    let offset = initialOffset;
    let backoff = 1_000;
    let errored = false;
    while (!signal.aborted) {
      try {
        const updates = await api.getUpdates({
          offset,
          timeout: LONG_POLL_SECONDS,
          allowedUpdates: ["message"],
          signal,
        });
        if (signal.aborted) break;
        if (updates.length > 0) {
          await this.ingest.ingest(bot, updates);
          const next = nextUpdateOffset(updates, offset);
          if (next !== undefined && next !== offset) {
            offset = next;
            await this.prisma.base.telegramBot.updateMany({
              where: { id: bot.id, organizationId: bot.organizationId },
              data: { lastUpdateId: BigInt(next - 1) },
            });
          }
        }
        if (errored) {
          errored = false;
          await this.setError(bot, null);
        }
        backoff = 1_000;
      } catch (error) {
        if (signal.aborted) break;
        errored = true;
        if (
          error instanceof TelegramApiError &&
          (error.errorCode === 401 || error.errorCode === 404)
        ) {
          await this.setError(
            bot,
            "Telegram rejected the bot token (revoked?). Reconnect the bot.",
          );
          this.logger.warn(`Telegram bot ${bot.id}: token rejected — polling stopped`);
          return;
        }
        const message =
          error instanceof TelegramApiError && error.errorCode === 409
            ? "Another process is polling this bot or a webhook is set (409)."
            : `Polling failed: ${error instanceof Error ? error.message : String(error)}`;
        await this.setError(bot, message.slice(0, 500));
        await abortableSleep(backoff, signal);
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      }
    }
  }

  private async setError(bot: PollerBot, lastError: string | null): Promise<void> {
    await this.prisma.base.telegramBot
      .updateMany({
        where: { id: bot.id, organizationId: bot.organizationId },
        data: { lastError },
      })
      .catch(() => undefined);
  }
}
