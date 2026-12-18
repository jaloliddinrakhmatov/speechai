import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigService } from "@nestjs/config";
import { TelegramApiError, type TelegramBotApi } from "@ovozai/integrations";
import type { AuditService } from "../audit/audit.service";
import type { UserPrincipal } from "../common/principal.types";
import type { PrismaService } from "../prisma/prisma.service";
import { TelegramBotsService } from "./telegram-bots.service";
import { hashWebhookSecret } from "./telegram-helpers";
import type { TelegramIngestService } from "./telegram-ingest.service";
import type { TelegramPollerService } from "./telegram-poller.service";
import { TelegramTokenCrypto } from "./telegram-token-crypto";

const ORG = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const principal = { userId: "user-1", organizationId: ORG } as UserPrincipal;
const TOKEN = "777000111:AAExampleCustomerBotToken_abcdefghijklmnop";
const PLATFORM_TOKEN = "555000999:AAPlatformNotificationBotToken_abcdefghij";

type Row = Record<string, unknown> & { id: string };

function makeDb() {
  const rows: Row[] = [];
  const matches = (row: Row, where: Record<string, unknown> = {}) =>
    Object.entries(where).every(([k, v]) => row[k] === v);
  const telegramBot = {
    rows,
    findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const row = rows.find((r) => matches(r, where));
      return row ? { ...row, agent: { name: "Reception", deletedAt: null } } : null;
    }),
    findMany: vi.fn(async () =>
      rows.map((r) => ({ ...r, agent: { name: "Reception", deletedAt: null } })),
    ),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const now = new Date();
      const row: Row = {
        id: `33333333-3333-4333-8333-33333333333${rows.length}`,
        lastUpdateId: null,
        lastMessageAt: null,
        lastError: null,
        webhookSecretHash: null,
        createdAt: now,
        updatedAt: now,
        ...data,
      };
      rows.push(row);
      return row;
    }),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const hit = rows.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      },
    ),
    deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) if (matches(rows[i]!, where)) rows.splice(i, 1);
      return { count: before - rows.length };
    }),
  };
  const agent = {
    findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
      where.id === AGENT ? { id: AGENT } : null,
    ),
  };
  const client = { telegramBot, agent };
  return { prisma: { tenant: client, base: client } as unknown as PrismaService, telegramBot };
}

function makeApi(
  overrides: Partial<
    Record<"getMe" | "setWebhook" | "deleteWebhook", ReturnType<typeof vi.fn>>
  > = {},
) {
  return {
    getMe: vi
      .fn()
      .mockResolvedValue({ id: 777000111, is_bot: true, first_name: "Luxe", username: "luxe_bot" }),
    setWebhook: vi.fn().mockResolvedValue(true),
    deleteWebhook: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

function setup(env: Record<string, string | undefined> = {}, api = makeApi()) {
  const config = {
    get: (key: string) =>
      ({
        NODE_ENV: "test",
        TELEGRAM_BOT_TOKEN: PLATFORM_TOKEN,
        SECRETS_ENCRYPTION_KEY: "k".repeat(40),
        ...env,
      })[key],
  } as unknown as ConfigService;
  const db = makeDb();
  const audit = { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService;
  const ingest = { ingest: vi.fn().mockResolvedValue({ enqueued: 1 }) };
  const poller = { start: vi.fn(), stop: vi.fn().mockResolvedValue(undefined) };
  const crypto = new TelegramTokenCrypto(config);
  const factory = vi.fn(() => api as unknown as TelegramBotApi);
  const service = new TelegramBotsService(
    db.prisma,
    audit,
    config,
    crypto,
    ingest as unknown as TelegramIngestService,
    poller as unknown as TelegramPollerService,
    factory,
  );
  return { service, db, api, ingest, poller, crypto, factory };
}

describe("TelegramBotsService.connect", () => {
  it("polling mode (no PUBLIC_API_URL): validates via getMe, encrypts the token, deletes any webhook, starts polling", async () => {
    const { service, db, api, poller, crypto } = setup();
    const dto = await service.connect(principal, ORG, { token: TOKEN, agentId: AGENT });

    expect(api.getMe).toHaveBeenCalled();
    expect(api.deleteWebhook).toHaveBeenCalled();
    expect(api.setWebhook).not.toHaveBeenCalled();
    expect(poller.start).toHaveBeenCalledTimes(1);
    expect(dto).toMatchObject({
      username: "luxe_bot",
      mode: "POLLING",
      enabled: true,
      agentId: AGENT,
    });
    expect(dto).not.toHaveProperty("tokenCiphertext");
    const row = db.telegramBot.rows[0]!;
    expect(row.tokenCiphertext).not.toContain(TOKEN);
    expect(crypto.decrypt(row.tokenCiphertext as string, ORG)).toBe(TOKEN);
  });

  it("webhook mode: setWebhook with a random secret_token; only its hash is stored", async () => {
    const { service, db, api, poller } = setup({ PUBLIC_API_URL: "https://api.example.com" });
    await service.connect(principal, ORG, { token: TOKEN, agentId: AGENT });
    const call = api.setWebhook.mock.calls[0]![0] as { url: string; secretToken: string };
    const row = db.telegramBot.rows[0]!;
    expect(call.url).toBe(`https://api.example.com/api/v1/telegram-bots/${row.id}/webhook`);
    expect(row.mode).toBe("WEBHOOK");
    expect(row.webhookSecretHash).toBe(hashWebhookSecret(call.secretToken));
    expect(poller.start).not.toHaveBeenCalled();
  });

  it("rejects the platform notification bot token", async () => {
    const { service, api } = setup();
    await expect(
      service.connect(principal, ORG, { token: PLATFORM_TOKEN, agentId: AGENT }),
    ).rejects.toMatchObject({
      status: 422,
    });
    expect(api.getMe).not.toHaveBeenCalled();
  });

  it("rejects a token Telegram refuses", async () => {
    const api = makeApi({
      getMe: vi.fn().mockRejectedValue(new TelegramApiError("getMe", 401, "Unauthorized")),
    });
    const { service, db } = setup({}, api);
    await expect(
      service.connect(principal, ORG, { token: TOKEN, agentId: AGENT }),
    ).rejects.toMatchObject({
      status: 422,
    });
    expect(db.telegramBot.rows).toHaveLength(0);
  });

  it("rejects an unknown agent and a bot that is already connected", async () => {
    const { service } = setup();
    await expect(
      service.connect(principal, ORG, {
        token: TOKEN,
        agentId: "99999999-9999-4999-8999-999999999999",
      }),
    ).rejects.toMatchObject({ status: 422 });
    await service.connect(principal, ORG, { token: TOKEN, agentId: AGENT });
    await expect(
      service.connect(principal, ORG, { token: TOKEN, agentId: AGENT }),
    ).rejects.toMatchObject({
      status: 409,
    });
  });

  it("rolls back the row when Telegram refuses the webhook", async () => {
    const api = makeApi({
      setWebhook: vi.fn().mockRejectedValue(new TelegramApiError("setWebhook", 400, "bad url")),
    });
    const { service, db } = setup({ PUBLIC_API_URL: "https://api.example.com" }, api);
    await expect(
      service.connect(principal, ORG, { token: TOKEN, agentId: AGENT }),
    ).rejects.toMatchObject({
      status: 422,
    });
    expect(db.telegramBot.rows).toHaveLength(0);
  });

  it("refuses to store tokens in production without SECRETS_ENCRYPTION_KEY", async () => {
    const { service } = setup({ NODE_ENV: "production", SECRETS_ENCRYPTION_KEY: undefined });
    await expect(
      service.connect(principal, ORG, { token: TOKEN, agentId: AGENT }),
    ).rejects.toMatchObject({
      status: 422,
    });
  });
});

describe("TelegramBotsService.update / disconnect", () => {
  let ctx: ReturnType<typeof setup>;
  let botId: string;
  beforeEach(async () => {
    ctx = setup();
    botId = (await ctx.service.connect(principal, ORG, { token: TOKEN, agentId: AGENT })).id;
    ctx.poller.start.mockClear();
  });

  it("disable stops polling; re-enable skips the backlog and restarts it", async () => {
    await ctx.service.update(principal, ORG, botId, { enabled: false });
    expect(ctx.poller.stop).toHaveBeenCalledWith(botId);
    await ctx.service.update(principal, ORG, botId, { enabled: true });
    expect(ctx.api.deleteWebhook).toHaveBeenLastCalledWith({ dropPendingUpdates: true });
    expect(ctx.poller.start).toHaveBeenCalledTimes(1);
  });

  it("clears the greeting override with an empty value", async () => {
    await ctx.service.update(principal, ORG, botId, { greeting: "Salom!" });
    expect(ctx.db.telegramBot.rows[0]!.greeting).toBe("Salom!");
    await ctx.service.update(principal, ORG, botId, { greeting: "" });
    expect(ctx.db.telegramBot.rows[0]!.greeting).toBeNull();
  });

  it("disconnect stops polling, removes the webhook and deletes the row", async () => {
    await ctx.service.disconnect(principal, ORG, botId);
    expect(ctx.poller.stop).toHaveBeenCalledWith(botId);
    expect(ctx.api.deleteWebhook).toHaveBeenCalled();
    expect(ctx.db.telegramBot.rows).toHaveLength(0);
    await expect(ctx.service.disconnect(principal, ORG, botId)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("TelegramBotsService.handleWebhook", () => {
  async function webhookBot() {
    const ctx = setup({ PUBLIC_API_URL: "https://api.example.com" });
    await ctx.service.connect(principal, ORG, { token: TOKEN, agentId: AGENT });
    const secret = (ctx.api.setWebhook.mock.calls[0]![0] as { secretToken: string }).secretToken;
    return { ...ctx, secret, botId: ctx.db.telegramBot.rows[0]!.id };
  }
  const update = {
    update_id: 42,
    message: { message_id: 1, date: 0, chat: { id: 5, type: "private" } },
  };

  it("401 on a missing or wrong secret token; nothing is queued", async () => {
    const { service, ingest, botId, secret } = await webhookBot();
    await expect(service.handleWebhook(botId, undefined, update)).rejects.toMatchObject({
      status: 401,
    });
    await expect(service.handleWebhook(botId, `${secret}x`, update)).rejects.toMatchObject({
      status: 401,
    });
    await expect(service.handleWebhook("not-a-uuid", secret, update)).rejects.toMatchObject({
      status: 401,
    });
    expect(ingest.ingest).not.toHaveBeenCalled();
  });

  it("hands a verified update off; drops it while the bot is disabled", async () => {
    const { service, ingest, botId, secret, db } = await webhookBot();
    await service.handleWebhook(botId, secret, update);
    expect(ingest.ingest).toHaveBeenCalledWith(expect.objectContaining({ id: botId }), [update]);
    db.telegramBot.rows[0]!.enabled = false;
    await service.handleWebhook(botId, secret, update);
    expect(ingest.ingest).toHaveBeenCalledTimes(1);
  });

  it("answers 503 when the hand-off queue is down (Telegram redelivers)", async () => {
    const { service, ingest, botId, secret } = await webhookBot();
    ingest.ingest.mockRejectedValueOnce(new Error("redis down"));
    await expect(service.handleWebhook(botId, secret, update)).rejects.toMatchObject({
      status: 503,
    });
  });
});
