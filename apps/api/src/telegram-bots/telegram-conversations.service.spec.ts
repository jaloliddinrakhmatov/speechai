import { describe, expect, it, vi } from "vitest";
import type { PlanLimitsService } from "../billing/plan-limits.service";
import { Problems } from "../common/problem.exception";
import type { AuditService } from "../audit/audit.service";
import type { InternalService } from "../internal/internal.service";
import type { PrismaService } from "../prisma/prisma.service";
import { TelegramConversationsService } from "./telegram-conversations.service";
import type { TelegramTokenCrypto } from "./telegram-token-crypto";

const ORG = "org-1";
const PLACEHOLDER = "+000000000000";

function setup(
  options: { existingByPhone?: Record<string, unknown> | null; callStatus?: string } = {},
) {
  const current = {
    id: "cust-tg",
    organizationId: ORG,
    phoneE164: PLACEHOLDER,
    name: "Ali",
    telegramUserId: "5001",
    telegramUsername: "ali",
  };
  const call = {
    id: "call-1",
    organizationId: ORG,
    customerId: current.id,
    status: options.callStatus ?? "IN_PROGRESS",
  };
  const updates: Array<{ model: string; where: unknown; data: Record<string, unknown> }> = [];
  const track = (model: string) =>
    vi.fn(async ({ where, data }: { where: unknown; data: Record<string, unknown> }) => {
      updates.push({ model, where, data });
      return { count: 1 };
    });
  const tx = {
    customer: {
      findFirst: vi.fn(async () => options.existingByPhone ?? null),
      updateMany: track("customer"),
    },
    call: { updateMany: track("call") },
    appointment: { updateMany: track("appointment") },
  };
  const base = {
    call: { findFirst: vi.fn(async () => call) },
    customer: { findFirst: vi.fn(async () => current) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const audit = { record: vi.fn() } as unknown as AuditService;
  const service = new TelegramConversationsService(
    { base } as unknown as PrismaService,
    audit,
    {} as TelegramTokenCrypto,
    {} as InternalService,
  );
  return { service, updates };
}

describe("TelegramConversationsService.shareContact", () => {
  it("refuses a contact for a different Telegram user than the conversation's customer", async () => {
    const { service } = setup();
    await expect(
      service.shareContact("call-1", { phone: "998901234567", telegramUserId: "9999" }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("stores the verified phone on the Telegram customer and the call", async () => {
    const { service, updates } = setup();
    const result = await service.shareContact("call-1", {
      phone: "998901234567",
      telegramUserId: "5001",
    });
    expect(result).toEqual({
      customerId: "cust-tg",
      phoneE164: "+998901234567",
      linkedExisting: false,
    });
    expect(updates).toContainEqual(
      expect.objectContaining({ model: "customer", data: { phoneE164: "+998901234567" } }),
    );
    expect(updates).toContainEqual(
      expect.objectContaining({ model: "call", data: { fromE164: "+998901234567" } }),
    );
  });

  it("links to an existing customer with that phone (merging the Telegram placeholder)", async () => {
    const { service, updates } = setup({
      existingByPhone: {
        id: "cust-old",
        phoneE164: "+998901234567",
        name: "Ali V.",
        telegramUserId: null,
      },
    });
    const result = await service.shareContact("call-1", {
      phone: "+998901234567",
      telegramUserId: "5001",
    });
    expect(result.linkedExisting).toBe(true);
    expect(result.customerId).toBe("cust-old");
    expect(updates).toContainEqual(
      expect.objectContaining({ model: "appointment", data: { customerId: "cust-old" } }),
    );
    expect(updates).toContainEqual(
      expect.objectContaining({
        model: "customer",
        data: expect.objectContaining({ telegramUserId: "5001" }),
      }),
    );
  });

  it("does not hijack a customer already linked to another Telegram account", async () => {
    const { service } = setup({
      existingByPhone: { id: "cust-old", phoneE164: "+998901234567", telegramUserId: "7777" },
    });
    const result = await service.shareContact("call-1", {
      phone: "998901234567",
      telegramUserId: "5001",
    });
    expect(result).toMatchObject({ customerId: "cust-tg", linkedExisting: false });
  });

  it("rejects an invalid phone and an ended conversation", async () => {
    await expect(
      setup().service.shareContact("call-1", { phone: "12345", telegramUserId: "5001" }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      setup({ callStatus: "COMPLETED" }).service.shareContact("call-1", {
        phone: "998901234567",
        telegramUserId: "5001",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe("TelegramConversationsService.open (free-tier quota)", () => {
  const AGENT_ROW = {
    id: "agent-1",
    organizationId: ORG,
    name: "Reception",
    defaultLanguage: "UZ",
    languages: ["UZ"],
    systemPrompt: "x",
    greeting: "Salom",
    voiceId: null,
    transferNumber: null,
    config: null,
    deletedAt: null,
  };

  function setupOpen(openCall: { id: string; startedAt: Date } | null, lastTurnAt: Date | null) {
    const created: unknown[] = [];
    const tx = {
      $executeRaw: vi.fn(async () => 0),
      customer: {
        findFirst: vi.fn(async () => ({
          id: "cust-tg",
          phoneE164: PLACEHOLDER,
          name: "Ali",
          telegramUsername: "ali",
        })),
        updateMany: vi.fn(),
        create: vi.fn(),
      },
      call: {
        findFirst: vi.fn(async () => openCall),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          created.push(data);
          return { id: "call-new", startedAt: new Date(), ...data };
        }),
      },
      transcriptTurn: {
        findFirst: vi.fn(async () => (lastTurnAt ? { createdAt: lastTurnAt } : null)),
      },
    };
    const base = {
      telegramBot: {
        findFirst: vi.fn(async () => ({
          id: "bot-1",
          organizationId: ORG,
          enabled: true,
          agentId: "agent-1",
          greeting: null,
        })),
      },
      agent: { findFirst: vi.fn(async () => AGENT_ROW) },
      transcriptTurn: { findMany: vi.fn(async () => []) },
      $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const planLimits = {
      assertWithinCallQuota: vi.fn(async () => {
        throw Problems.quotaExceeded("Monthly minutes used up.");
      }),
    };
    const service = new TelegramConversationsService(
      { base } as unknown as PrismaService,
      { record: vi.fn() } as unknown as AuditService,
      {} as TelegramTokenCrypto,
      {} as InternalService,
      planLimits as unknown as PlanLimitsService,
    );
    const request = {
      botId: "bot-1",
      chatId: "5001",
      user: { id: "5001", username: "ali" },
      idleMinutes: 30,
    };
    return { service, planLimits, created, request };
  }

  it("refuses a NEW conversation with 402 quota_exceeded and creates no Call", async () => {
    const { service, created, request } = setupOpen(null, null);
    await expect(service.open(request)).rejects.toMatchObject({
      status: 402,
      code: "quota_exceeded",
    });
    expect(created).toHaveLength(0);
  });

  it("lets a conversation already in progress continue (resume skips the quota check)", async () => {
    const startedAt = new Date(Date.now() - 60_000);
    const { service, planLimits, request } = setupOpen({ id: "call-open", startedAt }, new Date());
    const opened = await service.open(request);
    expect(opened).toMatchObject({ callId: "call-open", resumed: true });
    expect(planLimits.assertWithinCallQuota).not.toHaveBeenCalled();
  });
});
