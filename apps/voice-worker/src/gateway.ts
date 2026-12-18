import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { StorageProvider, VoiceProviders } from "@ovozai/integrations";
import { CallSession } from "./call-session";
import { WebSocketTransport } from "./websocket-transport";
import type { VoiceInternalClient } from "./internal-client";
import {
  isQuotaExceededError,
  languageFromPhone,
  playQuotaExceeded,
  quotaExceededMessage,
} from "./quota";

export interface TestTicketPayload {
  agentId: string;
  organizationId: string;
  exp: number;
  /** Unique ticket id — each ticket opens at most one session. */
  jti: string;
}

/** Max inbound WebSocket frame (a base64 mic clip fits well under this). */
export const GATEWAY_MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

/**
 * Remembers consumed ticket ids until they expire, making test tickets
 * single-use (a leaked/replayed ticket can't open a second session). In-memory
 * is sufficient: tickets live ~2 minutes and one worker verifies them.
 */
export class UsedTicketStore {
  private readonly used = new Map<string, number>();

  /** Returns true the first time a jti is seen (and records it), else false. */
  consume(jti: string, exp: number, now = Math.floor(Date.now() / 1000)): boolean {
    for (const [id, expiry] of this.used) {
      if (expiry < now) this.used.delete(id);
    }
    if (this.used.has(jti)) return false;
    this.used.set(jti, exp);
    return true;
  }

  get size(): number {
    return this.used.size;
  }
}

/**
 * Verify an API-issued test-session ticket (`<base64url(payload)>.<hmacHex>`).
 * Pure + exported for unit testing. Returns the payload, or null if the signature
 * is invalid/tampered or the ticket has expired. Constant-time signature compare.
 */
export function verifyTestTicket(
  ticket: string,
  secret: string,
  now = Math.floor(Date.now() / 1000),
): TestTicketPayload | null {
  const dot = ticket.lastIndexOf(".");
  if (dot <= 0) return null;
  const payloadB64 = ticket.slice(0, dot);
  const signature = ticket.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(payloadB64).digest("hex");
  if (signature.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  let payload: TestTicketPayload;
  try {
    payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as TestTicketPayload;
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  if (!payload.agentId || !payload.organizationId || typeof payload.exp !== "number") return null;
  if (typeof payload.jti !== "string" || payload.jti.length < 8) return null;
  if (payload.exp < now) return null;
  return payload;
}

export interface VoiceGatewayDeps {
  port: number;
  hmacSecret: string;
  internal: VoiceInternalClient;
  providers: VoiceProviders;
  storage?: StorageProvider;
  /** LLM model id passed to the session (e.g. a Groq model). */
  llmModel?: string;
  /** True when a real TTS provider supplies audio to play in the browser. */
  serverAudio?: boolean;
  /** True when a real STT provider is configured (browser streams mic audio). */
  sttServer?: boolean;
  maxSessions: number;
  /** Public-demo cost guard: max sessions accepted per calendar day (0 = off). */
  maxSessionsPerDay?: number;
  /** Public-demo cost guard: max caller turns per session (0 = off). */
  maxTurnsPerCall?: number;
  /** End a session after this much caller inactivity (default 60 s). */
  idleTimeoutMs?: number;
  logger?: (message: string) => void;
}

/**
 * Start the browser "Test Agent" WebSocket gateway. Each connection presents a
 * ticket (`?ticket=`); on success the gateway creates a Call via the internal
 * channel and runs a real CallSession bound to a WebSocketTransport.
 */
export function startVoiceGateway(deps: VoiceGatewayDeps): WebSocketServer {
  let active = 0;
  let dayKey = new Date().toISOString().slice(0, 10);
  let dayCount = 0;
  const usedTickets = new UsedTicketStore();

  // A real HTTP server so PaaS health checks (GET /) get a 200; the WS gateway
  // attaches to it for the upgrade handshake (a bare WebSocketServer answers
  // plain HTTP with 426, which fails health checks on Render/Railway/etc.).
  const httpServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", service: "voice-worker", active }));
  });
  const wss = new WebSocketServer({ server: httpServer, maxPayload: GATEWAY_MAX_PAYLOAD_BYTES });

  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    const ticket = new URL(req.url ?? "", "http://localhost").searchParams.get("ticket") ?? "";
    const payload = verifyTestTicket(ticket, deps.hmacSecret);
    if (!payload) {
      ws.send(JSON.stringify({ type: "error", message: "invalid or expired ticket" }));
      ws.close();
      return;
    }
    if (active >= deps.maxSessions) {
      ws.send(JSON.stringify({ type: "error", message: "gateway at capacity" }));
      ws.close();
      return;
    }
    // Public-demo daily cost cap (resets each calendar day).
    const today = new Date().toISOString().slice(0, 10);
    if (today !== dayKey) {
      dayKey = today;
      dayCount = 0;
    }
    if (deps.maxSessionsPerDay && dayCount >= deps.maxSessionsPerDay) {
      ws.send(
        JSON.stringify({
          type: "error",
          message: "daily demo limit reached — please try again tomorrow",
        }),
      );
      ws.close();
      return;
    }
    // Single-use: consumed only once the session is actually admitted.
    if (!usedTickets.consume(payload.jti, payload.exp)) {
      ws.send(JSON.stringify({ type: "error", message: "ticket already used" }));
      ws.close();
      return;
    }
    active += 1;
    dayCount += 1;
    void runSession(ws, payload, deps).finally(() => {
      active -= 1;
    });
  });

  wss.on("error", (error) => deps.logger?.(`voice gateway error: ${error.message}`));
  httpServer.on("error", (error) => deps.logger?.(`voice gateway http error: ${error.message}`));
  wss.on("close", () => httpServer.close());
  httpServer.listen(deps.port, () => deps.logger?.(`voice gateway listening on :${deps.port}`));
  return wss;
}

async function runSession(
  ws: WebSocket,
  payload: TestTicketPayload,
  deps: VoiceGatewayDeps,
): Promise<void> {
  const serverAudio = deps.serverAudio ?? false;
  const sttServer = deps.sttServer ?? false;
  const transport = new WebSocketTransport(ws, { serverAudio, idleTimeoutMs: deps.idleTimeoutMs });
  try {
    transport.send({ type: "state", state: "connecting" });
    transport.send({ type: "config", serverAudio, sttServer });
    const fromE164 = "+998000000000";
    let created: Awaited<ReturnType<typeof deps.internal.createCall>>;
    try {
      created = await deps.internal.createCall({
        agentId: payload.agentId,
        direction: "INBOUND",
        fromE164,
        toE164: "+998000000001",
      });
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      // Monthly minutes used up: say so politely instead of a generic failure.
      deps.logger?.("gateway session refused: call-minute quota exceeded");
      const language = languageFromPhone(fromE164);
      transport.send({
        type: "caption",
        role: "AGENT",
        text: quotaExceededMessage(language),
        language: language.toLowerCase(),
      });
      await playQuotaExceeded(transport, deps.providers.tts, language, deps.logger);
      return;
    }
    transport.send({ type: "call", callId: created.callId });
    transport.send({ type: "state", state: "in_call" });

    const session = new CallSession({
      callId: created.callId,
      organizationId: created.organizationId,
      agent: created.agent,
      providers: deps.providers,
      internal: deps.internal,
      transport,
      storage: deps.storage,
      llmModel: deps.llmModel,
      maxCallerTurns: deps.maxTurnsPerCall,
      onTranscript: (turn) =>
        transport.send({
          type: "caption",
          role: turn.role === "CALLER" ? "CALLER" : "AGENT",
          text: turn.text,
          language: turn.language.toLowerCase(),
        }),
      logger: deps.logger,
    });
    await session.run();
  } catch (error) {
    deps.logger?.(
      `gateway session failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    transport.send({ type: "error", message: "session failed" });
  } finally {
    await transport.close();
  }
}
