import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@ovozai/database";
import { processWebhookJob } from "./webhook-processor";
import { assertSafeWebhookTarget, isPrivateAddress, UnsafeWebhookTargetError } from "./ssrf-guard";

/** Resolves every host to a public address (no real DNS in unit tests). */
const publicLookup = async () => [{ address: "93.184.216.34" }];

const JOB = { deliveryId: "d1", organizationId: "org-1" };

function mockPrisma(delivery: unknown, endpoint: unknown) {
  const deliveryUpdate = vi.fn().mockResolvedValue({});
  const prisma = {
    webhookDelivery: {
      findFirst: vi.fn().mockResolvedValue(delivery),
      update: deliveryUpdate,
    },
    webhookEndpoint: { findFirst: vi.fn().mockResolvedValue(endpoint) },
  } as unknown as PrismaClient;
  return { prisma, deliveryUpdate };
}

const DELIVERY = {
  id: "d1",
  endpointId: "e1",
  event: "call.completed",
  payload: { callId: "c1" },
  attempts: 0,
  createdAt: new Date(),
};
const ENDPOINT = {
  id: "e1",
  url: "https://hook.example.uz/x",
  secret: "whsec_test",
  status: "ACTIVE",
  deletedAt: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("processWebhookJob", () => {
  it("signs and delivers, marking the attempt SUCCEEDED", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);
    const { prisma, deliveryUpdate } = mockPrisma(DELIVERY, ENDPOINT);

    const result = await processWebhookJob({ prisma, lookup: publicLookup }, JOB);

    expect(result.status).toBe("succeeded");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0]![1].headers as Record<string, string>;
    expect(headers["SpeechAI-Signature"]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(headers["SpeechAI-Event"]).toBe("call.completed");
    expect(deliveryUpdate.mock.calls[0]![0].data.status).toBe("SUCCEEDED");
  });

  it("marks FAILED and throws (for retry) on a non-2xx response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    const { prisma, deliveryUpdate } = mockPrisma(DELIVERY, ENDPOINT);

    await expect(processWebhookJob({ prisma, lookup: publicLookup }, JOB)).rejects.toThrow();
    expect(deliveryUpdate.mock.calls[0]![0].data.status).toBe("FAILED");
  });

  it("fails without throwing when the endpoint is gone", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { prisma } = mockPrisma(DELIVERY, null);
    const result = await processWebhookJob({ prisma, lookup: publicLookup }, JOB);
    expect(result.status).toBe("failed");
  });

  it("refuses a target that resolves to a private address, without fetching or retrying", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { prisma, deliveryUpdate } = mockPrisma(DELIVERY, ENDPOINT);

    const result = await processWebhookJob(
      { prisma, lookup: async () => [{ address: "169.254.169.254" }] },
      JOB,
    );

    expect(result.status).toBe("failed");
    expect(result.reason).toMatch(/non-public/);
    expect(fetchMock).not.toHaveBeenCalled();
    const data = deliveryUpdate.mock.calls[0]![0].data;
    expect(data.status).toBe("FAILED");
    expect(data.lastError).toMatch(/blocked/);
  });

  it("does not follow redirects and records them as failures", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 302 });
    vi.stubGlobal("fetch", fetchMock);
    const { prisma, deliveryUpdate } = mockPrisma(DELIVERY, ENDPOINT);

    await expect(processWebhookJob({ prisma, lookup: publicLookup }, JOB)).rejects.toThrow();
    expect(fetchMock.mock.calls[0]![1].redirect).toBe("manual");
    expect(deliveryUpdate.mock.calls[0]![0].data.lastError).toMatch(/redirect/);
  });

  it("allows private hosts only when explicitly enabled", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    const { prisma } = mockPrisma(DELIVERY, { ...ENDPOINT, url: "http://localhost:4000/hook" });
    const result = await processWebhookJob({ prisma, allowPrivateHosts: true }, JOB);
    expect(result.status).toBe("succeeded");
  });
});

describe("ssrf guard", () => {
  it("classifies private and public addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00:ec2::254",
      "fe80::1",
      "::ffff:127.0.0.1",
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it("rejects literal private IPs, bracketed IPv6 and non-http schemes", async () => {
    for (const url of [
      "http://127.0.0.1/x",
      "https://[::1]/x",
      "https://10.0.0.5/x",
      "ftp://example.com/x",
    ]) {
      await expect(
        assertSafeWebhookTarget(url, { lookup: publicLookup }),
        url,
      ).rejects.toBeInstanceOf(UnsafeWebhookTargetError);
    }
  });

  it("rejects a hostname if ANY resolved address is private", async () => {
    const lookup = async () => [{ address: "93.184.216.34" }, { address: "10.0.0.1" }];
    await expect(
      assertSafeWebhookTarget("https://mixed.example.com", { lookup }),
    ).rejects.toBeInstanceOf(UnsafeWebhookTargetError);
    await expect(
      assertSafeWebhookTarget("https://ok.example.com", { lookup: publicLookup }),
    ).resolves.toBeUndefined();
  });
});
