import type { AudioChunk, TelegramBotApi, TelegramReplyMarkup } from "@ovozai/integrations";
import { int16ToWav } from "../audio";
import type { AudioTransport, CallerTurn, PlaybackResult } from "../transport";
import { CONTACT_KEYBOARD, REMOVE_KEYBOARD, TEXTS } from "./messages";

/** One customer message handed to the conversation. */
export interface ChatTurn {
  text: string;
  /** Language hint ("uz" | "ru" | "en") — from STT, else the chat's current language. */
  language?: string;
  /** The customer sent a voice note (a voice reply may follow when enabled). */
  viaVoice: boolean;
}

/** What became of a pushed message: answered, or dropped because the
 *  conversation closed first (the caller re-sends it to a new conversation). */
export type TurnOutcome = "replied" | "dropped";

interface QueuedTurn extends ChatTurn {
  done: (outcome: TurnOutcome) => void;
}

export interface TelegramChatTransportOptions {
  api: TelegramBotApi;
  chatId: number | string;
  /** Close the conversation after this long without a customer message. */
  idleMs: number;
  /** Whether a voice note may be sent back (the bot's toggle, read live). */
  voiceRepliesEnabled: () => boolean;
  /** A voice reply of `chars` characters was sent (TTS usage). */
  onVoiceReply?: (chars: number) => void;
  /** Interval of the repeated "typing…" indicator (Telegram shows it ≤ 5 s). */
  typingIntervalMs?: number;
  logger?: (message: string) => void;
}

const EMPTY_AUDIO: AsyncIterable<AudioChunk> = {
  [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true as const, value: undefined }) }),
};

/**
 * Adapts a Telegram chat to CallSession's `AudioTransport`:
 * - `nextCallerTurn` yields queued customer messages as pre-transcribed text
 *   turns (CallSession skips STT), or `null` after the idle window → the
 *   session ends normally (Call COMPLETED, analysis enqueued).
 * - `playAgentAudio` sends the agent's reply text (captured from the session's
 *   `onTranscript`) and, for a voice turn with voice replies on, the TTS audio as
 *   a voice note; otherwise synthesis is aborted before it starts (no TTS cost —
 *   providers are lazy async generators).
 * - A typing indicator runs while the agent is thinking.
 */
export class TelegramChatTransport implements AudioTransport {
  private readonly queue: QueuedTurn[] = [];
  private waiter: ((turn: QueuedTurn | null) => void) | null = null;
  private current: QueuedTurn | null = null;
  private pendingReply: string | null = null;
  private pendingMarkup: TelegramReplyMarkup | null = null;
  private typingTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private closed = false;
  /** Set as soon as the conversation stops taking messages (idle fired / closing). */
  private ending = false;
  private reason: string | undefined;
  private replied = false;

  constructor(private readonly options: TelegramChatTransportOptions) {}

  get isClosed(): boolean {
    return this.closed || this.ending;
  }

  /**
   * Queue a customer message. Resolves "replied" once the agent's reply to it has
   * been sent, or "dropped" if the conversation closed before handling it.
   */
  push(turn: ChatTurn): Promise<TurnOutcome> {
    if (this.isClosed) return Promise.resolve("dropped");
    return new Promise<TurnOutcome>((resolve) => {
      const queued: QueuedTurn = { ...turn, done: resolve };
      if (this.waiter) {
        const waiter = this.waiter;
        this.waiter = null;
        this.clearIdle();
        waiter(queued);
      } else {
        this.queue.push(queued);
      }
    });
  }

  /** Captured from CallSession.onTranscript (AGENT turns) just before playback. */
  setReplyText(text: string): void {
    this.pendingReply = text;
  }

  /** Show the "share phone number" button with the next message. */
  requestContact(): void {
    this.pendingMarkup = CONTACT_KEYBOARD;
  }

  /** Remove the reply keyboard with the next message. */
  removeKeyboard(): void {
    this.pendingMarkup = REMOVE_KEYBOARD;
  }

  async nextCallerTurn(): Promise<CallerTurn | null> {
    this.finishCurrent();
    if (this.closed) return null;
    const next =
      this.queue.shift() ??
      (await new Promise<QueuedTurn | null>((resolve) => {
        this.waiter = resolve;
        this.idleTimer = setTimeout(() => {
          this.waiter = null;
          this.ending = true;
          this.reason = "idle_timeout";
          resolve(null);
        }, this.options.idleMs);
      }));
    if (!next) return null;
    this.current = next;
    this.replied = false;
    this.startTyping();
    return { audio: EMPTY_AUDIO, text: next.text, language: next.language };
  }

  async playAgentAudio(
    audio: AsyncIterable<AudioChunk>,
    controller: AbortController,
  ): Promise<PlaybackResult> {
    this.stopTyping();
    const text = this.pendingReply?.trim();
    this.pendingReply = null;
    const wantVoice = Boolean(this.current?.viaVoice && this.options.voiceRepliesEnabled());
    const markup = this.takeMarkup();
    try {
      if (text) {
        await this.options.api.sendText(
          this.options.chatId,
          text,
          markup ? { replyMarkup: markup } : {},
        );
        this.replied = true;
      }
    } catch (error) {
      this.warn(`sendMessage failed: ${String(error)}`);
    }
    if (wantVoice && text) {
      // Let synthesis run (a TTS failure is handled by CallSession → speakTextFallback).
      await this.sendVoice(audio, text);
    } else {
      controller.abort();
    }
    // A greeting (no current turn) or the reply to the current message is out.
    if (this.current) this.finishCurrent();
    return { bargedIn: false };
  }

  /** TTS failed: the text was already sent, so there is nothing else to do. */
  speakTextFallback(): void {
    /* the reply text has already been delivered */
  }

  endReason(): string | undefined {
    return this.reason;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.ending = true;
    this.stopTyping();
    this.clearIdle();
    const unanswered = this.current && !this.replied ? this.current : null;
    this.finishCurrent();
    for (const turn of this.queue.splice(0)) turn.done("dropped");
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter(null);
    }
    if (unanswered) {
      // The session failed mid-turn (e.g. the LLM is down): don't leave the customer hanging.
      await this.options.api.sendText(this.options.chatId, TEXTS.failure).catch(() => undefined);
    }
  }

  private async sendVoice(audio: AsyncIterable<AudioChunk>, text: string): Promise<void> {
    const parts: Uint8Array[] = [];
    let encoding: AudioChunk["encoding"] | undefined;
    let sampleRate = 24_000;
    for await (const chunk of audio) {
      parts.push(chunk.data);
      encoding = chunk.encoding;
      sampleRate = chunk.sampleRate;
    }
    if (!encoding || parts.length === 0) return;
    const data = concat(parts);
    let file: {
      method: "sendVoice" | "sendAudio";
      filename: string;
      mimeType: string;
      data: Uint8Array;
    };
    if (encoding === "ogg" || encoding === "opus") {
      // OGG/Opus renders as a native voice note (OpenAI-compatible TTS "opus").
      file = { method: "sendVoice", filename: "reply.ogg", mimeType: "audio/ogg", data };
    } else if (encoding === "wav") {
      // No transcoder (ffmpeg) by design: WAV goes as an audio file, which
      // Telegram clients play inline but don't show as a voice bubble.
      file = { method: "sendAudio", filename: "reply.wav", mimeType: "audio/wav", data };
    } else if (encoding === "pcm16") {
      const pcm = new Int16Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 2));
      file = {
        method: "sendAudio",
        filename: "reply.wav",
        mimeType: "audio/wav",
        data: int16ToWav(pcm, sampleRate),
      };
    } else {
      return;
    }
    try {
      await this.options.api
        .sendChatAction(this.options.chatId, "upload_voice")
        .catch(() => undefined);
      await this.options.api.sendAudioFile(file.method, this.options.chatId, file);
      this.options.onVoiceReply?.(text.length);
    } catch (error) {
      this.warn(`${file.method} failed: ${String(error)}`);
    }
  }

  private takeMarkup(): TelegramReplyMarkup | null {
    const markup = this.pendingMarkup;
    this.pendingMarkup = null;
    return markup;
  }

  private finishCurrent(): void {
    this.stopTyping();
    const current = this.current;
    this.current = null;
    current?.done("replied");
  }

  private startTyping(): void {
    this.stopTyping();
    const tick = () =>
      void this.options.api.sendChatAction(this.options.chatId, "typing").catch(() => undefined);
    tick();
    this.typingTimer = setInterval(tick, this.options.typingIntervalMs ?? 4_500);
  }

  private stopTyping(): void {
    if (this.typingTimer) clearInterval(this.typingTimer);
    this.typingTimer = null;
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private warn(message: string): void {
    this.options.logger?.(`[telegram ${this.options.chatId}] ${message}`);
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}
