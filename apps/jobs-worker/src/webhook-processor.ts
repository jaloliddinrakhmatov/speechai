import { createHmac } from "node:crypto";
import type { WebhookJob } from "@ovozai/contracts";
import type { PrismaClient } from "@ovozai/database";
import { UnsafeWebhookTargetError, assertSafeWebhookTarget, type HostLookup } from "./ssrf-guard";

export interface WebhookProcessorDeps {
  prisma: PrismaClient;
  /** Allow private/loopback targets (local dev only; WEBHOOK_ALLOW_PRIVATE_HOSTS=true). */
  allowPrivateHosts?: boolean;
  /** DNS resolver override (tests). */
  lookup?: HostLookup;
}

export interface WebhookProcessResult {
  status: "succeeded" | "failed" | "skipped";
  responseStatus?: number;
  /** Why a delivery failed terminally (also stored as `lastError`). */
  reason?: string;
}

/**
 * Deliver one outbound webhook: sign the payload HMAC-SHA256 over `"<t>.<body>"`
 * with the endpoint secret (docs/API.md §13), POST it, and record the attempt.
 * Throws on failure so BullMQ retries with backoff; the terminal attempt stays
 * FAILED. Scoped by explicit organizationId (worker uses the base client).
 */
export async function processWebhookJob(
  deps: WebhookProcessorDeps,
  job: WebhookJob,
): Promise<WebhookProcessResult> {
  const { prisma } = deps;

  const delivery = await prisma.webhookDelivery.findFirst({
    where: { id: job.deliveryId, organizationId: job.organizationId },
  });
  if (!delivery) {
    return { status: "skipped" };
  }
  const endpoint = await prisma.webhookEndpoint.findFirst({
    where: { id: delivery.endpointId },
  });
  if (!endpoint || endpoint.status !== "ACTIVE" || endpoint.deletedAt) {
    const reason = "endpoint missing or disabled";
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "FAILED",
        attempts: delivery.attempts + 1,
        lastAttemptAt: new Date(),
        lastError: reason,
      },
    });
    return { status: "failed", reason };
  }

  // SSRF guard: refuse targets that resolve to private/loopback/metadata
  // addresses. Terminal — mark FAILED with the reason and don't retry.
  try {
    await assertSafeWebhookTarget(endpoint.url, {
      allowPrivateHosts: deps.allowPrivateHosts,
      lookup: deps.lookup,
    });
  } catch (error) {
    if (!(error instanceof UnsafeWebhookTargetError)) throw error; // DNS hiccup → retry
    const reason = `blocked: ${error.message}`;
    console.warn(`[jobs-worker] webhook delivery ${delivery.id} ${reason}`);
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "FAILED",
        attempts: delivery.attempts + 1,
        lastAttemptAt: new Date(),
        lastError: reason,
      },
    });
    return { status: "failed", reason };
  }

  const body = JSON.stringify({
    id: delivery.id,
    type: delivery.event,
    createdAt: delivery.createdAt.toISOString(),
    data: delivery.payload,
  });
  const t = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", endpoint.secret).update(`${t}.${body}`).digest("hex");

  let responseStatus: number | undefined;
  let ok: boolean;
  let lastError: string | null = null;
  try {
    const response = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "SpeechAI-Signature": `t=${t},v1=${signature}`,
        "SpeechAI-Event": delivery.event,
      },
      body,
      // Never follow redirects: a 3xx could bounce the request to an internal
      // address after the SSRF check. A redirect counts as a failed delivery.
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    responseStatus = response.status;
    ok = response.ok;
    if (!ok) {
      lastError =
        response.status >= 300 && response.status < 400
          ? `redirect (${response.status}) not followed`
          : `HTTP ${response.status}`;
    }
  } catch (error) {
    ok = false;
    lastError = `network error: ${error instanceof Error ? error.message : String(error)}`;
  }

  await prisma.webhookDelivery.update({
    where: { id: delivery.id },
    data: {
      status: ok ? "SUCCEEDED" : "FAILED",
      attempts: delivery.attempts + 1,
      responseStatus: responseStatus ?? null,
      lastAttemptAt: new Date(),
      lastError,
    },
  });

  if (!ok) {
    throw new Error(
      `webhook delivery ${delivery.id} failed (status ${responseStatus ?? "network"})`,
    );
  }
  return { status: "succeeded", responseStatus };
}
