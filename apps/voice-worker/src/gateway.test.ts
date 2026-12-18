import { createHmac, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createVoiceProviders } from "@ovozai/integrations";
import type {
  InternalCreateCallResponse,
  VoiceAgentConfig,
  VoiceServerMessage,
} from "@ovozai/contracts";
import { UsedTicketStore, startVoiceGateway, verifyTestTicket } from "./gateway";
import { WebSocketTransport } from "./websocket-transport";
import type { VoiceInternalClient } from "./internal-client";

const SECRET = "unit-test-hmac-secret";

function signTicket(payload: Record<string, unknown>, withJti = true): string {
  const full = withJti ? { jti: randomUUID(), ...payload } : payload;
  const b64 = Buffer.from(JSON.stringify(full)).toString("base64url");
  const sig = createHmac("sha256", SECRET).update(b64).digest("hex");
  return `${b64}.${sig}`;
}

const AGENT: VoiceAgentConfig = {
  agentId: "agent-1",
  systemPrompt: "You are a helpful receptionist.",
  greeting: "Hello, how can I help?",
  defaultLanguage: "EN",
  languages: ["EN", "UZ", "RU"],
  voiceId: "default",
} as VoiceAgentConfig;

/** In-memory internal client capturing what the session reports. */
function mockInternal() {
  const state = { turns: [] as { role: string; text: string }[], finalStatus: "" as string };
  const client: VoiceInternalClient = {
    createCall: async (): Promise<InternalCreateCallResponse> =>
      ({ callId: "call-1", organizationId: "org-1", agent: AGENT }) as InternalCreateCallResponse,
    appendEvent: async () => ({ id: "e" }),
    appendTranscriptTurn: async (_callId, req) => {
      state.turns.push({ role: req.role, text: req.text });
      return { id: "t" };
    },
    updateCall: async (_callId, req) => {
      if (req.status) state.finalStatus = req.status;
      return {};
    },
    reportUsage: async () => ({ id: "u" }),
    knowledgeRetrieval: async () =>
      ({ results: [{ content: "We are open 9:00–18:00, Monday to Saturday." }] }) as never,
    bookAppointment: async () =>
      ({ booked: true, appointmentId: "a", startsAt: new Date().toISOString() }) as never,
    checkAvailability: async () =>
      ({ available: true, suggestions: [], suggestionsText: [] }) as never,
    rescheduleAppointment: async () => ({ rescheduled: true }) as never,
    cancelAppointment: async () => ({ canceled: true }) as never,
    transferCall: async () => ({ status: "TRANSFERRED" }) as never,
    recordWer: async () => ({ id: "w" }),
  };
  return { client, state };
}

describe("verifyTestTicket", () => {
  it("accepts a valid, unexpired ticket", () => {
    const ticket = signTicket({ agentId: "a", organizationId: "o", exp: 9999999999 });
    expect(verifyTestTicket(ticket, SECRET)).toMatchObject({ agentId: "a", organizationId: "o" });
  });
  it("rejects a tampered signature", () => {
    const ticket = signTicket({ agentId: "a", organizationId: "o", exp: 9999999999 });
    expect(verifyTestTicket(ticket.slice(0, -1) + "0", SECRET)).toBeNull();
  });
  it("rejects a wrong secret", () => {
    const ticket = signTicket({ agentId: "a", organizationId: "o", exp: 9999999999 });
    expect(verifyTestTicket(ticket, "other-secret")).toBeNull();
  });
  it("rejects an expired ticket", () => {
    const ticket = signTicket({ agentId: "a", organizationId: "o", exp: 100 });
    expect(verifyTestTicket(ticket, SECRET, 200)).toBeNull();
  });
  it("rejects malformed input", () => {
    expect(verifyTestTicket("not-a-ticket", SECRET)).toBeNull();
  });
  it("rejects a ticket without a jti (tickets must be single-use)", () => {
    const ticket = signTicket({ agentId: "a", organizationId: "o", exp: 9999999999 }, false);
    expect(verifyTestTicket(ticket, SECRET)).toBeNull();
  });
});

describe("UsedTicketStore", () => {
  it("accepts a jti once, then rejects the replay", () => {
    const store = new UsedTicketStore();
    expect(store.consume("jti-aaaaaaaa", 200, 100)).toBe(true);
    expect(store.consume("jti-aaaaaaaa", 200, 150)).toBe(false);
  });
  it("forgets expired entries", () => {
    const store = new UsedTicketStore();
    store.consume("jti-old-aaaa", 100, 50);
    store.consume("jti-new-bbbb", 500, 200);
    expect(store.size).toBe(1);
  });
});

/** Minimal stand-in for a `ws` socket (OPEN, records sent frames). */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: VoiceServerMessage[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as VoiceServerMessage);
  }
  close(): void {
    this.readyState = 3;
  }
  incoming(message: unknown): void {
    this.emit("message", JSON.stringify(message));
  }
}

function makeTransport(options: ConstructorParameters<typeof WebSocketTransport>[1]) {
  const socket = new FakeSocket();
  const transport = new WebSocketTransport(socket as unknown as WebSocket, options);
  return { socket, transport };
}

describe("WebSocketTransport limits", () => {
  it("rejects an over-long caller_text", async () => {
    const { socket, transport } = makeTransport({ maxTextChars: 10, idleTimeoutMs: 0 });
    socket.incoming({ type: "caller_text", text: "x".repeat(11) });
    expect(socket.sent.some((m) => m.type === "error" && /too long/.test(m.message))).toBe(true);
    socket.incoming({ type: "caller_text", text: "ok" });
    expect((await transport.nextCallerTurn())?.text).toBe("ok");
  });

  it("rejects an oversized caller_audio clip", () => {
    const { socket } = makeTransport({ maxAudioBytes: 16, idleTimeoutMs: 0 });
    socket.incoming({
      type: "caller_audio",
      mime: "audio/webm",
      dataBase64: Buffer.alloc(64).toString("base64"),
    });
    expect(socket.sent.some((m) => m.type === "error" && /too large/.test(m.message))).toBe(true);
  });

  it("caps the queue of pending caller turns", async () => {
    const { socket, transport } = makeTransport({ maxQueuedTurns: 2, idleTimeoutMs: 0 });
    for (const text of ["a", "b", "c"]) socket.incoming({ type: "caller_text", text });
    expect(socket.sent.filter((m) => m.type === "error")).toHaveLength(1);
    expect((await transport.nextCallerTurn())?.text).toBe("a");
    expect((await transport.nextCallerTurn())?.text).toBe("b");
  });

  it("ends the session after caller inactivity", async () => {
    const { socket, transport } = makeTransport({ idleTimeoutMs: 20 });
    expect(await transport.nextCallerTurn()).toBeNull();
    expect(socket.sent.some((m) => m.type === "error" && /inactivity/.test(m.message))).toBe(true);
  });
});

describe("voice gateway (browser Test-Agent path, end-to-end over a real WebSocket)", () => {
  it("runs a real CallSession: greeting, knowledge answer, and clean end", async () => {
    const { client, state } = mockInternal();
    const wss = startVoiceGateway({
      port: 0,
      hmacSecret: SECRET,
      internal: client,
      providers: createVoiceProviders({ provider: "local" }),
      maxSessions: 4,
    });
    await once(wss, "listening");
    const port = (wss.address() as AddressInfo).port;

    const ticket = signTicket({ agentId: "agent-1", organizationId: "org-1", exp: 9999999999 });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?ticket=${ticket}`);
    const messages: VoiceServerMessage[] = [];
    ws.on("message", (raw) => messages.push(JSON.parse(String(raw)) as VoiceServerMessage));

    await once(ws, "open");
    ws.send(
      JSON.stringify({ type: "caller_text", text: "What are your opening hours?", language: "en" }),
    );
    ws.send(JSON.stringify({ type: "caller_text", text: "Thanks, goodbye", language: "en" }));
    await once(ws, "close");
    wss.close();

    const captions = messages.filter((m) => m.type === "caption") as Extract<
      VoiceServerMessage,
      { type: "caption" }
    >[];
    const agentText = captions
      .filter((c) => c.role === "AGENT")
      .map((c) => c.text)
      .join(" | ");

    // Lifecycle messages reached the browser.
    expect(messages.some((m) => m.type === "call")).toBe(true);
    expect(messages.some((m) => m.type === "state" && m.state === "in_call")).toBe(true);
    // Greeting + a knowledge-grounded answer were spoken.
    expect(agentText).toContain("Hello, how can I help?");
    expect(agentText).toContain("9:00–18:00");
    // Caller turns were echoed as captions and reported to the control plane.
    expect(captions.some((c) => c.role === "CALLER" && c.text.includes("opening hours"))).toBe(
      true,
    );
    expect(state.turns.some((t) => t.role === "CALLER")).toBe(true);
    // The call was closed as COMPLETED via the internal channel.
    expect(state.finalStatus).toBe("COMPLETED");
  });

  it("rejects a replayed (already used) ticket", async () => {
    const { client } = mockInternal();
    const wss = startVoiceGateway({
      port: 0,
      hmacSecret: SECRET,
      internal: client,
      providers: createVoiceProviders({ provider: "local" }),
      maxSessions: 4,
    });
    await once(wss, "listening");
    const port = (wss.address() as AddressInfo).port;
    const ticket = signTicket({ agentId: "agent-1", organizationId: "org-1", exp: 9999999999 });

    const first = new WebSocket(`ws://127.0.0.1:${port}/?ticket=${ticket}`);
    await once(first, "open");
    const replay = new WebSocket(`ws://127.0.0.1:${port}/?ticket=${ticket}`);
    const messages: VoiceServerMessage[] = [];
    replay.on("message", (raw) => messages.push(JSON.parse(String(raw)) as VoiceServerMessage));
    await once(replay, "close");
    first.send(JSON.stringify({ type: "hangup" }));
    await once(first, "close");
    wss.close();

    expect(messages.some((m) => m.type === "error" && /already used/.test(m.message))).toBe(true);
  });

  it("rejects a connection with an invalid ticket", async () => {
    const { client } = mockInternal();
    const wss = startVoiceGateway({
      port: 0,
      hmacSecret: SECRET,
      internal: client,
      providers: createVoiceProviders({ provider: "local" }),
      maxSessions: 4,
    });
    await once(wss, "listening");
    const port = (wss.address() as AddressInfo).port;

    const ws = new WebSocket(`ws://127.0.0.1:${port}/?ticket=bogus`);
    const messages: VoiceServerMessage[] = [];
    ws.on("message", (raw) => messages.push(JSON.parse(String(raw)) as VoiceServerMessage));
    await once(ws, "close");
    wss.close();

    expect(messages.some((m) => m.type === "error" && /ticket/i.test(m.message))).toBe(true);
  });
});
