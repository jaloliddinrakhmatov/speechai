import { once } from "node:events";
import { createHmac, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { QUOTA_EXCEEDED_SPOKEN_MESSAGE, type VoiceServerMessage } from "@ovozai/contracts";
import { createVoiceProviders } from "@ovozai/integrations";
import { startVoiceGateway } from "./gateway";
import { InternalApiError, type VoiceInternalClient } from "./internal-client";
import { createCallOrRefuse } from "./livekit-runner";
import { isQuotaExceededError, languageFromPhone, playQuotaExceeded } from "./quota";
import { SimulatedTransport } from "./transport";

const quotaError = () =>
  new InternalApiError("internal POST /internal/v1/calls -> 402", 402, "quota_exceeded");

function refusingInternal(error: Error = quotaError()): VoiceInternalClient {
  return {
    createCall: async () => {
      throw error;
    },
  } as unknown as VoiceInternalClient;
}

describe("quota helpers", () => {
  it("recognizes only a 402 quota_exceeded from the internal channel", () => {
    expect(isQuotaExceededError(quotaError())).toBe(true);
    expect(isQuotaExceededError(new InternalApiError("x", 402))).toBe(true);
    expect(isQuotaExceededError(new InternalApiError("x", 402, "payment_required"))).toBe(false);
    expect(isQuotaExceededError(new InternalApiError("x", 404, "not_found"))).toBe(false);
    expect(isQuotaExceededError(new Error("402"))).toBe(false);
  });

  it("guesses the caller's language from the number", () => {
    expect(languageFromPhone("+998901234567")).toBe("UZ");
    expect(languageFromPhone(undefined)).toBe("UZ");
    expect(languageFromPhone("+79161234567")).toBe("RU");
    expect(languageFromPhone("+14155550100")).toBe("EN");
  });

  it("speaks the message through the transport's TTS", async () => {
    const transport = new SimulatedTransport([]);
    const text = await playQuotaExceeded(transport, createVoiceProviders().tts, "RU");
    expect(text).toBe(QUOTA_EXCEEDED_SPOKEN_MESSAGE.RU);
    expect(transport.spokenText).toEqual([QUOTA_EXCEEDED_SPOKEN_MESSAGE.RU]);
  });
});

describe("LiveKit: createCall refused by quota", () => {
  it("plays the polite message in the caller's language and returns null (hang up)", async () => {
    const transport = new SimulatedTransport([]);
    const created = await createCallOrRefuse(
      {
        agentId: "agent-1",
        fromE164: "+79161234567",
        internal: refusingInternal(),
        providers: createVoiceProviders(),
      },
      transport,
    );
    expect(created).toBeNull();
    expect(transport.spokenText).toEqual([QUOTA_EXCEEDED_SPOKEN_MESSAGE.RU]);
  });

  it("still throws other createCall failures", async () => {
    await expect(
      createCallOrRefuse(
        {
          internal: refusingInternal(new InternalApiError("boom", 500)),
          providers: createVoiceProviders(),
        },
        new SimulatedTransport([]),
      ),
    ).rejects.toThrow("boom");
  });
});

describe("browser gateway: createCall refused by quota", () => {
  it("captions + speaks the quota message instead of 'session failed', then ends", async () => {
    const secret = "quota-test-secret";
    const wss = startVoiceGateway({
      port: 0,
      hmacSecret: secret,
      internal: refusingInternal(),
      providers: createVoiceProviders({ provider: "local" }),
      maxSessions: 2,
    });
    await once(wss, "listening");
    const port = (wss.address() as AddressInfo).port;
    const b64 = Buffer.from(
      JSON.stringify({
        jti: randomUUID(),
        agentId: "agent-1",
        organizationId: "org-1",
        exp: 9999999999,
      }),
    ).toString("base64url");
    const ticket = `${b64}.${createHmac("sha256", secret).update(b64).digest("hex")}`;

    const ws = new WebSocket(`ws://127.0.0.1:${port}/?ticket=${ticket}`);
    const messages: VoiceServerMessage[] = [];
    ws.on("message", (raw) => messages.push(JSON.parse(String(raw)) as VoiceServerMessage));
    await once(ws, "close");
    wss.close();

    expect(messages).toContainEqual({
      type: "caption",
      role: "AGENT",
      text: QUOTA_EXCEEDED_SPOKEN_MESSAGE.UZ,
      language: "uz",
    });
    expect(messages).toContainEqual({
      type: "agent_audio_text",
      text: QUOTA_EXCEEDED_SPOKEN_MESSAGE.UZ,
    });
    expect(messages.some((m) => m.type === "error")).toBe(false);
    expect(messages.at(-1)).toEqual({ type: "state", state: "ended" });
  });
});
