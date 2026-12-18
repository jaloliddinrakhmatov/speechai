import { textToAudio, type AudioChunk } from "@ovozai/integrations";
import type { VoiceClientMessage, VoiceServerMessage } from "@ovozai/contracts";
import type { WebSocket } from "ws";
import type { AudioTransport, CallerTurn, PlaybackResult } from "./transport";

/**
 * Live media transport over a browser WebSocket (the "Test Agent" path). It
 * implements the same `AudioTransport` contract as the simulated/LiveKit
 * transports, so the orchestrator (`CallSession`) is unchanged.
 *
 * Current protocol (dev-bridge verifiable): the browser sends `caller_text` turns
 * (type-to-talk) which are wrapped as dev-bridge audio for the STT provider; the
 * worker streams back captions + the agent's spoken text. Real microphone audio
 * frames become meaningful once a real streaming STT provider is configured
 * (docs/MULTILINGUAL_EVALUATION.md) — the message contract already reserves the
 * audio/barge-in paths.
 */
export interface WebSocketTransportOptions {
  /** When true, the agent's synthesized audio (e.g. NeuronAI WAV) is forwarded
   *  to the browser to play; otherwise the browser speaks the text itself. */
  serverAudio?: boolean;
  /** End the session after this long without caller activity (0 = never). */
  idleTimeoutMs?: number;
  /** Max decoded bytes of one `caller_audio` utterance. */
  maxAudioBytes?: number;
  /** Max characters of one `caller_text` turn. */
  maxTextChars?: number;
  /** Max caller turns buffered while the agent is still thinking/speaking. */
  maxQueuedTurns?: number;
}

/** Abuse/cost limits for the public browser path (overridable for tests). */
export const WS_TRANSPORT_DEFAULTS = {
  idleTimeoutMs: 60_000,
  maxAudioBytes: 1_500_000,
  maxTextChars: 1_000,
  maxQueuedTurns: 3,
} as const;

export class WebSocketTransport implements AudioTransport {
  private readonly queue: CallerTurn[] = [];
  private waiter: ((turn: CallerTurn | null) => void) | null = null;
  private closed = false;
  private bargeRequested = false;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly serverAudio: boolean;
  private readonly limits: Required<Omit<WebSocketTransportOptions, "serverAudio">>;

  constructor(
    private readonly ws: WebSocket,
    options: WebSocketTransportOptions | boolean = {},
  ) {
    const opts = typeof options === "boolean" ? { serverAudio: options } : options;
    this.serverAudio = opts.serverAudio ?? false;
    this.limits = {
      idleTimeoutMs: opts.idleTimeoutMs ?? WS_TRANSPORT_DEFAULTS.idleTimeoutMs,
      maxAudioBytes: opts.maxAudioBytes ?? WS_TRANSPORT_DEFAULTS.maxAudioBytes,
      maxTextChars: opts.maxTextChars ?? WS_TRANSPORT_DEFAULTS.maxTextChars,
      maxQueuedTurns: opts.maxQueuedTurns ?? WS_TRANSPORT_DEFAULTS.maxQueuedTurns,
    };
    ws.on("message", (raw: unknown) => this.onMessage(raw));
    ws.on("close", () => this.finish());
    ws.on("error", () => this.finish());
    this.touch();
  }

  /** (Re)start the idle timer — called on caller activity and after the agent
   *  finishes speaking, so only genuine caller silence counts. */
  private touch(): void {
    if (this.closed || this.limits.idleTimeoutMs <= 0) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.send({ type: "error", message: "session ended after inactivity" });
      this.finish();
    }, this.limits.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  private reject(message: string): void {
    this.send({ type: "error", message });
  }

  send(message: VoiceServerMessage): void {
    if (this.ws.readyState === this.ws.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private onMessage(raw: unknown): void {
    if (this.closed) return;
    let message: VoiceClientMessage;
    try {
      message = JSON.parse(String(raw)) as VoiceClientMessage;
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    this.touch();
    switch (message.type) {
      case "caller_text": {
        const text = (message.text ?? "").toString().trim();
        if (!text) return;
        if (text.length > this.limits.maxTextChars) {
          this.reject(`message too long (max ${this.limits.maxTextChars} characters)`);
          return;
        }
        // Caption is emitted from the session's transcript callback (so it is
        // provider-agnostic). Pass the text through directly (skip server STT),
        // still providing dev-bridge audio for providers that expect a stream.
        this.enqueue({ audio: this.oneUtterance(text), language: message.language, text });
        return;
      }
      case "caller_audio": {
        // A recorded mic utterance for server-side STT: hand the raw bytes to
        // the session as an audio turn (no text → the STT provider transcribes).
        const base64 = (message.dataBase64 ?? "").toString();
        if (!base64) return;
        // Check the encoded size before decoding (base64 is ~4/3 of the bytes).
        if (Math.floor((base64.length * 3) / 4) > this.limits.maxAudioBytes + 2) {
          this.reject("audio clip too large");
          return;
        }
        const bytes = new Uint8Array(Buffer.from(base64, "base64"));
        if (bytes.length === 0) return;
        if (bytes.length > this.limits.maxAudioBytes) {
          this.reject("audio clip too large");
          return;
        }
        this.enqueue({ audio: this.oneAudioChunk(bytes), language: message.language });
        return;
      }
      case "barge_in":
        this.bargeRequested = true;
        return;
      case "hangup":
        this.finish();
        return;
      default:
        return;
    }
  }

  private enqueue(turn: CallerTurn): void {
    if (this.waiter) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve(turn);
      return;
    }
    if (this.queue.length >= this.limits.maxQueuedTurns) {
      this.reject("too many messages — please wait for the agent to reply");
      return;
    }
    this.queue.push(turn);
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (this.waiter) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve(null);
    }
  }

  private async *oneUtterance(text: string): AsyncIterable<AudioChunk> {
    yield textToAudio(text);
  }

  /** A single real-audio chunk (browser mic is opus-in-webm at 48 kHz). */
  private async *oneAudioChunk(bytes: Uint8Array): AsyncIterable<AudioChunk> {
    yield { data: bytes, sampleRate: 48_000, encoding: "opus" };
  }

  async nextCallerTurn(): Promise<CallerTurn | null> {
    const queued = this.queue.shift();
    if (queued) return queued;
    if (this.closed) return null;
    return new Promise<CallerTurn | null>((resolve) => {
      this.waiter = resolve;
    });
  }

  async playAgentAudio(
    audio: AsyncIterable<AudioChunk>,
    controller: AbortController,
  ): Promise<PlaybackResult> {
    this.bargeRequested = false;
    try {
      return await this.deliverAgentAudio(audio, controller);
    } finally {
      // The caller's silence clock starts once the agent has finished talking.
      this.touch();
    }
  }

  private async deliverAgentAudio(
    audio: AsyncIterable<AudioChunk>,
    controller: AbortController,
  ): Promise<PlaybackResult> {
    const chunks: Uint8Array[] = [];
    let bargedIn = false;
    for await (const chunk of audio) {
      if (this.bargeRequested) {
        controller.abort();
        bargedIn = true;
        break;
      }
      chunks.push(chunk.data);
    }
    if (bargedIn || chunks.length === 0) return { bargedIn };

    if (this.serverAudio) {
      // Real synthesized audio (e.g. NeuronAI WAV) → play in the browser.
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      this.send({
        type: "agent_audio",
        mime: "audio/wav",
        dataBase64: Buffer.from(merged).toString("base64"),
      });
    } else {
      // Dev-bridge: the "audio" carries the spoken text; the browser speaks it.
      const text = chunks
        .map((c) => new TextDecoder().decode(c))
        .join("")
        .trim();
      if (text) this.send({ type: "agent_audio_text", text });
    }
    return { bargedIn };
  }

  speakTextFallback(text: string): void {
    if (text.trim()) this.send({ type: "agent_audio_text", text });
  }

  async close(): Promise<void> {
    this.finish();
    this.send({ type: "state", state: "ended" });
    try {
      this.ws.close();
    } catch {
      /* already closing */
    }
  }
}
