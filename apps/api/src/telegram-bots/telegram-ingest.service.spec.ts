import type { TelegramUpdate } from "@ovozai/integrations";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service";
import { TelegramIngestService } from "./telegram-ingest.service";
import type { TelegramUpdateQueue } from "./telegram-update.queue";

const bot = { id: "bot-1", organizationId: "org-1" };
const update = (id: number) =>
  ({ update_id: id, message: { message_id: id, text: "salom" } }) as unknown as TelegramUpdate;

function makeService() {
  const enqueue = vi.fn().mockResolvedValue(undefined);
  const prisma = {
    base: { telegramBot: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } },
  } as unknown as PrismaService;
  const service = new TelegramIngestService(prisma, { enqueue } as unknown as TelegramUpdateQueue);
  return { service, enqueue };
}

describe("TelegramIngestService voice wake-up", () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response("ok"));

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.VOICE_WAKE_URL;
  });

  it("pings VOICE_WAKE_URL once per burst of enqueued messages", async () => {
    process.env.VOICE_WAKE_URL = "https://voice.example/";
    const { service, enqueue } = makeService();

    await service.ingest(bot, [update(1), update(2)]);
    await service.ingest(bot, [update(3)]);

    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://voice.example/");
  });

  it("sends nothing when unset or when nothing was enqueued", async () => {
    const { service } = makeService();
    await service.ingest(bot, [update(1)]);
    process.env.VOICE_WAKE_URL = "https://voice.example/";
    await service.ingest(bot, [{ update_id: 2 }]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
