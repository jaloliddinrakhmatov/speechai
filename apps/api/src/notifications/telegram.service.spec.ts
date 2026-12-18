import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigService } from "@nestjs/config";
import type { TelegramBotApi, TelegramUpdate } from "@ovozai/integrations";
import type { AuditService } from "../audit/audit.service";
import type { UserPrincipal } from "../common/principal.types";
import type { PrismaService } from "../prisma/prisma.service";
import { NotificationsService } from "./notifications.service";
import { TelegramService, hashLinkCode } from "./telegram.service";

const ORG = "org-1";
const OTHER_ORG = "org-2";
const principal = { userId: "user-1", organizationId: ORG } as UserPrincipal;

/** Tiny in-memory TelegramConnection table behind the base-client surface used. */
function makeDb() {
  type Row = Record<string, unknown> & { id: string; organizationId: string };
  const rows: Row[] = [];
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => row[k] === v);
  const telegramConnection = {
    rows,
    findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.find((r) => matches(r, where)) ?? null;
    }),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: `tc-${rows.length + 1}`,
        chatId: null,
        chatType: null,
        chatTitle: null,
        chatUsername: null,
        linkCodeHash: null,
        linkCodeExpiresAt: null,
        notifyAppointments: true,
        notifyTransfers: true,
        notifyCallAlerts: true,
        connectedAt: null,
        ...data,
      } as unknown as Row;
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
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(rows[i] as Row, where)) rows.splice(i, 1);
      }
      return { count: before - rows.length };
    }),
  };
  const base = {
    telegramConnection,
    organization: { findUnique: vi.fn().mockResolvedValue({ name: "Luxe Klinika" }) },
    notification: {
      create: vi.fn().mockResolvedValue({ id: "n-1" }),
      update: vi.fn().mockResolvedValue({}),
    },
    appointment: { findFirst: vi.fn() },
    call: { findFirst: vi.fn() },
    agent: { findFirst: vi.fn().mockResolvedValue(null) },
  };
  return { prisma: { base } as unknown as PrismaService, base };
}

function makeBot(pages: TelegramUpdate[][]) {
  const queue = [...pages];
  return {
    username: "SpeechAIBot",
    getUpdates: vi.fn(
      async (_params?: { offset?: number; limit?: number }): Promise<TelegramUpdate[]> =>
        queue.shift() ?? [],
    ),
    sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
  };
}

const config = {
  get: (key: string) =>
    ({ APP_WEB_URL: "https://app.speechai.uz/", TELEGRAM_LINK_TTL_SECONDS: 900 })[key],
} as unknown as ConfigService;
const audit = { record: vi.fn() } as unknown as AuditService;

function startUpdate(id: number, text: string, chat: Record<string, unknown>): TelegramUpdate {
  return {
    update_id: id,
    message: { message_id: id, date: 0, chat: chat as never, text },
  };
}

describe("TelegramService link/verify", () => {
  beforeEach(() => vi.clearAllMocks());

  it("issues a one-time code, stores only its hash, and returns deep links", async () => {
    const { prisma, base } = makeDb();
    const service = new TelegramService(
      prisma,
      audit,
      config,
      makeBot([]) as unknown as TelegramBotApi,
    );
    const link = await service.createLink(principal, ORG);

    expect(link.code).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
    expect(link.deepLink).toBe(`https://t.me/SpeechAIBot?start=${link.code}`);
    expect(link.groupDeepLink).toBe(`https://t.me/SpeechAIBot?startgroup=${link.code}`);
    const row = base.telegramConnection.rows[0];
    expect(row?.linkCodeHash).toBe(hashLinkCode(link.code));
    expect(JSON.stringify(row)).not.toContain(link.code);
    expect(new Date(link.expiresAt).getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
  });

  it("links the chat from /start <code>, confirms, and acknowledges updates via offset", async () => {
    const { prisma, base } = makeDb();
    const bot = makeBot([]);
    const service = new TelegramService(prisma, audit, config, bot as unknown as TelegramBotApi);
    const { code } = await service.createLink(principal, ORG);
    bot.getUpdates.mockResolvedValueOnce([
      startUpdate(10, "hello", { id: 1, type: "private" }),
      startUpdate(11, `/start@SpeechAIBot ${code}`, {
        id: -100123,
        type: "supergroup",
        title: "Klinika adminlari",
      }),
    ]);

    const result = await service.verify(ORG);

    expect(result.connected).toBe(true);
    expect(result.reason).toBeNull();
    expect(result.status.chat).toMatchObject({ type: "supergroup", title: "Klinika adminlari" });
    const row = base.telegramConnection.rows[0];
    expect(row).toMatchObject({ chatId: "-100123", linkCodeHash: null, linkCodeExpiresAt: null });
    // Confirmation went to the linked chat, in Uzbek, and was logged as TELEGRAM.
    expect(bot.sendMessage).toHaveBeenCalledWith(
      "-100123",
      expect.stringContaining("SpeechAI ulandi"),
    );
    expect(base.notification.create.mock.calls[0]?.[0].data).toMatchObject({
      channel: "TELEGRAM",
      event: "telegram.connected",
      organizationId: ORG,
    });
    // Second getUpdates call carries offset = last update_id + 1 (acknowledges 10 & 11).
    expect(bot.getUpdates.mock.calls[1]?.[0]).toMatchObject({ offset: 12 });
  });

  it("also links another org whose code appears in the shared update stream", async () => {
    const { prisma, base } = makeDb();
    const bot = makeBot([]);
    const service = new TelegramService(prisma, audit, config, bot as unknown as TelegramBotApi);
    const mine = await service.createLink(principal, ORG);
    const theirs = await service.createLink({ ...principal, organizationId: OTHER_ORG }, OTHER_ORG);
    bot.getUpdates.mockResolvedValueOnce([
      startUpdate(5, `/start ${theirs.code}`, { id: 777, type: "private", first_name: "Ali" }),
    ]);

    const result = await service.verify(ORG);
    expect(result).toMatchObject({ connected: false, reason: "not_found" });
    const other = base.telegramConnection.rows.find((r) => r.organizationId === OTHER_ORG);
    expect(other).toMatchObject({ chatId: "777", chatTitle: "Ali" });
    const own = base.telegramConnection.rows.find((r) => r.organizationId === ORG);
    expect(own?.linkCodeHash).toBe(hashLinkCode(mine.code));
  });

  it("refuses an expired code", async () => {
    const { prisma, base } = makeDb();
    const bot = makeBot([]);
    const service = new TelegramService(prisma, audit, config, bot as unknown as TelegramBotApi);
    const { code } = await service.createLink(principal, ORG);
    (base.telegramConnection.rows[0] as Record<string, unknown>).linkCodeExpiresAt = new Date(
      Date.now() - 1000,
    );
    bot.getUpdates.mockResolvedValueOnce([
      startUpdate(1, `/start ${code}`, { id: 9, type: "private" }),
    ]);

    const result = await service.verify(ORG);
    expect(result).toMatchObject({ connected: false, reason: "expired" });
    expect(base.telegramConnection.rows[0]?.chatId).toBeNull();
    expect(bot.sendMessage).not.toHaveBeenCalled();
  });

  it("reports no_pending_link and 409s when Telegram is not configured", async () => {
    const { prisma } = makeDb();
    const service = new TelegramService(
      prisma,
      audit,
      config,
      makeBot([]) as unknown as TelegramBotApi,
    );
    expect(await service.verify(ORG)).toMatchObject({
      connected: false,
      reason: "no_pending_link",
    });

    const unconfigured = new TelegramService(prisma, audit, config, null);
    expect((await unconfigured.status(ORG)).configured).toBe(false);
    await expect(unconfigured.createLink(principal, ORG)).rejects.toMatchObject({ status: 409 });
  });

  it("updates toggles and disconnects", async () => {
    const { prisma, base } = makeDb();
    const service = new TelegramService(
      prisma,
      audit,
      config,
      makeBot([]) as unknown as TelegramBotApi,
    );
    const status = await service.updateSettings(ORG, { notifyTransfers: false });
    expect(status.settings).toEqual({
      notifyAppointments: true,
      notifyTransfers: false,
      notifyCallAlerts: true,
    });
    await service.disconnect(principal, ORG);
    expect(base.telegramConnection.rows).toHaveLength(0);
  });
});

describe("TelegramService.notifyEvent", () => {
  beforeEach(() => vi.clearAllMocks());

  async function connected(toggles: Record<string, boolean> = {}) {
    const { prisma, base } = makeDb();
    const bot = makeBot([]);
    await base.telegramConnection.create({
      data: { organizationId: ORG, chatId: "-100", chatType: "group", ...toggles },
    });
    return {
      service: new TelegramService(prisma, audit, config, bot as unknown as TelegramBotApi),
      base,
      bot,
    };
  }

  it("sends a booked-appointment message (Asia/Tashkent time, dashboard link)", async () => {
    const { service, base, bot } = await connected();
    base.appointment.findFirst.mockResolvedValue({
      id: "a1",
      title: "Konsultatsiya",
      startsAt: new Date("2026-12-20T06:00:00Z"),
      agentId: null,
      callId: "call-9",
      customer: { name: "Aziz", phoneE164: "+998901112233" },
    });
    await service.notifyEvent(ORG, "appointment.created", { appointmentId: "a1", source: "agent" });

    const html = bot.sendMessage.mock.calls[0]?.[1] as string;
    expect(bot.sendMessage.mock.calls[0]?.[0]).toBe("-100");
    expect(html).toContain("Yangi uchrashuv band qilindi");
    expect(html).toContain("Aziz");
    expect(html).toContain("+998901112233");
    expect(html).toContain("20-dekabr 2026, 11:00");
    expect(html).toContain("https://app.speechai.uz/dashboard/calls/call-9");
    expect(base.notification.update.mock.calls[0]?.[0].data.status).toBe("SENT");
  });

  it("sends a transfer message and respects the per-event toggle", async () => {
    const { service, base, bot } = await connected();
    base.call.findFirst.mockResolvedValue({
      id: "call-1",
      fromE164: "+998907654321",
      transferredTo: "+998712000000",
      customer: { name: null },
    });
    await service.notifyEvent(ORG, "call.transferred", {
      callId: "call-1",
      target: "+998712000000",
    });
    expect(bot.sendMessage.mock.calls[0]?.[1]).toContain("operatorga yo‘naltirildi");

    const off = await connected({ notifyTransfers: false });
    await off.service.notifyEvent(ORG, "call.transferred", { callId: "call-1" });
    expect(off.bot.sendMessage).not.toHaveBeenCalled();
  });

  it("ignores unrelated events and never throws", async () => {
    const { service, base, bot } = await connected();
    await service.notifyEvent(ORG, "webhook.whatever", {});
    base.appointment.findFirst.mockRejectedValue(new Error("db down"));
    await expect(
      service.notifyEvent(ORG, "appointment.canceled", { appointmentId: "a1" }),
    ).resolves.toBeUndefined();
    expect(bot.sendMessage).not.toHaveBeenCalled();
  });
});

describe("NotificationsService.dispatch → Telegram", () => {
  it("records the in-app notification and fans out to Telegram with the metadata", async () => {
    const base = {
      notification: {
        create: vi.fn().mockResolvedValue({ id: "n1" }),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    const provider = { name: "mock", send: vi.fn().mockResolvedValue({ delivered: true }) };
    const telegram = { notifyEvent: vi.fn().mockResolvedValue(undefined) };
    const service = new NotificationsService(
      { base } as unknown as PrismaService,
      provider,
      telegram as unknown as TelegramService,
    );
    await service.dispatch(ORG, {
      event: "appointment.rescheduled",
      body: "moved",
      metadata: { appointmentId: "a1", previousStartsAt: "2026-12-18T05:00:00.000Z" },
    });
    expect(base.notification.create.mock.calls[0]?.[0].data).toMatchObject({ channel: "IN_APP" });
    expect(telegram.notifyEvent).toHaveBeenCalledWith(ORG, "appointment.rescheduled", {
      appointmentId: "a1",
      previousStartsAt: "2026-12-18T05:00:00.000Z",
    });
  });
});
