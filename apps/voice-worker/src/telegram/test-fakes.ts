/** Test doubles for the Telegram receptionist (imported only by *.test.ts). */
import { vi } from "vitest";
import type {
  BookAppointmentToolRequest,
  BookAppointmentToolResponse,
  CallEventReport,
  CallUpdateReport,
  OpenTelegramConversationRequest,
  OpenTelegramConversationResponse,
  ShareTelegramContactRequest,
  TelegramBotRuntime,
  TranscriptTurnReport,
  UsageReport,
  VoiceAgentConfig,
} from "@ovozai/contracts";
import type {
  LlmCompletionOptions,
  LlmMessage,
  LlmProvider,
  LlmStreamChunk,
  TelegramBotApi,
  TelegramReplyMarkup,
} from "@ovozai/integrations";
import type { TelegramInternalClient, VoiceInternalClient } from "../internal-client";

export const AGENT: VoiceAgentConfig = {
  agentId: "agent-1",
  name: "Reception",
  defaultLanguage: "UZ",
  languages: ["UZ", "RU", "EN"],
  systemPrompt: "You are the receptionist of Luxe Klinika.",
  greeting: "Assalomu alaykum! Luxe Klinika. Qanday yordam bera olaman?",
  consentAnnouncement: "This call is recorded.",
  voiceId: null,
  transferNumber: "+998712000000",
  config: null,
};

/** An LLM that replays scripted responses and snapshots what it saw. */
export class ScriptedLlm implements LlmProvider {
  readonly name = "scripted";
  readonly seen: LlmMessage[][] = [];
  private call = 0;
  constructor(private readonly responses: LlmStreamChunk[][]) {}
  async *complete(options: LlmCompletionOptions): AsyncIterable<LlmStreamChunk> {
    this.seen.push(structuredClone(options.messages));
    const response = this.responses[this.call] ?? [{ textDelta: "Yaxshi.", done: false }];
    this.call += 1;
    for (const chunk of response) yield chunk;
    yield { done: true };
  }
}

export function text(value: string): LlmStreamChunk[] {
  return [{ textDelta: value, done: false }];
}

export function tool(name: string, args: Record<string, unknown>): LlmStreamChunk[] {
  return [
    {
      toolCall: { index: 0, id: `call_${name}`, name, argumentsDelta: JSON.stringify(args) },
      done: false,
    },
  ];
}

export interface SentMessage {
  chatId: string | number;
  text: string;
  replyMarkup?: TelegramReplyMarkup;
}

/** A fake Bot API recording what the bot sent. */
export function fakeBotApi(files: Record<string, Uint8Array> = {}) {
  const sent: SentMessage[] = [];
  const audio: Array<{ method: string; filename: string; mimeType: string; bytes: number }> = [];
  const actions: string[] = [];
  const api = {
    sendText: vi.fn(
      async (
        chatId: string | number,
        value: string,
        options: { replyMarkup?: TelegramReplyMarkup } = {},
      ) => {
        sent.push({ chatId, text: value, replyMarkup: options.replyMarkup });
        return { message_id: sent.length, date: 0, chat: { id: Number(chatId), type: "private" } };
      },
    ),
    sendChatAction: vi.fn(async (_chatId: string | number, action: string) => {
      actions.push(action);
      return true;
    }),
    getFile: vi.fn(async (fileId: string) => ({
      file_id: fileId,
      file_path: `voice/${fileId}.oga`,
    })),
    downloadFile: vi.fn(async (path: string) => {
      const id = path.replace(/^voice\//, "").replace(/\.oga$/, "");
      const bytes = files[id];
      if (!bytes) throw new Error("no such file");
      return bytes;
    }),
    sendAudioFile: vi.fn(
      async (
        method: string,
        _chatId: string | number,
        file: { data: Uint8Array; filename: string; mimeType: string },
      ) => {
        audio.push({
          method,
          filename: file.filename,
          mimeType: file.mimeType,
          bytes: file.data.byteLength,
        });
        return { message_id: 99, date: 0, chat: { id: 1, type: "private" } };
      },
    ),
  };
  return { api: api as unknown as TelegramBotApi, mock: api, sent, audio, actions };
}

/** In-memory internal channel for the voice-worker side. */
export class FakeInternal implements VoiceInternalClient, TelegramInternalClient {
  turns: Array<{ role: string; text: string; startMs: number }> = [];
  events: string[] = [];
  updates: CallUpdateReport[] = [];
  usages: UsageReport[] = [];
  booked: BookAppointmentToolRequest[] = [];
  opens: OpenTelegramConversationRequest[] = [];
  contacts: ShareTelegramContactRequest[] = [];
  phoneKnown = false;
  runtime: TelegramBotRuntime = {
    botId: "bot-1",
    organizationId: "org-1",
    agentId: "agent-1",
    username: "luxe_bot",
    token: "777:token",
    enabled: true,
    greeting: null,
    voiceReplies: false,
  };
  resume: Partial<OpenTelegramConversationResponse> | null = null;
  private callSeq = 0;

  async telegramBotRuntime(): Promise<TelegramBotRuntime> {
    return this.runtime;
  }
  async openTelegramConversation(
    req: OpenTelegramConversationRequest,
  ): Promise<OpenTelegramConversationResponse> {
    this.opens.push(req);
    this.callSeq += 1;
    return {
      callId: `call-${this.callSeq}`,
      organizationId: "org-1",
      agent: AGENT,
      resumed: false,
      startedAtMs: Date.now(),
      history: [],
      customerId: "cust-1",
      phoneKnown: this.phoneKnown,
      ...(this.resume ?? {}),
    };
  }
  async shareTelegramContact(_callId: string, req: ShareTelegramContactRequest) {
    this.contacts.push(req);
    return {
      customerId: "cust-1",
      phoneE164: `+${req.phone.replace(/\D/g, "")}`,
      linkedExisting: false,
    };
  }
  async sweepTelegramConversations(): Promise<{ closed: number }> {
    return { closed: 0 };
  }
  createCall(): never {
    throw new Error("not used");
  }
  async appendEvent(_id: string, req: CallEventReport) {
    this.events.push(req.type);
    return { id: "e" };
  }
  async appendTranscriptTurn(_id: string, req: TranscriptTurnReport) {
    this.turns.push({ role: req.role, text: req.text, startMs: req.startMs });
    return { id: "t" };
  }
  async updateCall(_id: string, req: CallUpdateReport) {
    this.updates.push(req);
    return {};
  }
  async reportUsage(_id: string, req: UsageReport) {
    this.usages.push(req);
    return { id: "u" };
  }
  async knowledgeRetrieval() {
    return {
      results: [
        {
          chunkId: "c",
          documentId: "d",
          documentTitle: "FAQ",
          ordinal: 0,
          content: "Ish vaqti 9:00–18:00.",
          score: 0.9,
        },
      ],
    };
  }
  async bookAppointment(
    _id: string,
    req: BookAppointmentToolRequest,
  ): Promise<BookAppointmentToolResponse> {
    this.booked.push(req);
    return {
      booked: true,
      appointmentId: "appt-1",
      customerId: "cust-1",
      status: "PENDING",
      startsAt: req.startsAt,
      endsAt: req.startsAt,
      startsAtText: "19-dekabr, 10:00",
    };
  }
  async checkAvailability() {
    return {
      available: true,
      requestedStartsAt: "",
      requestedStartsAtText: "19-dekabr, 10:00",
      suggestions: [],
      suggestionsText: [],
    };
  }
  async rescheduleAppointment() {
    return { rescheduled: false as const, reason: "not_found" as const };
  }
  async cancelAppointment() {
    return { canceled: false as const, reason: "not_found" as const };
  }
  async transferCall() {
    return { status: "transferred" as const, target: "", mode: "cold" as const };
  }
  async recordWer() {
    return { id: "w" };
  }
}

/** A private-chat message update. */
export function messageUpdate(updateId: number, message: Record<string, unknown>, fromId = 5001) {
  return {
    botId: "bot-1",
    organizationId: "org-1",
    update: {
      update_id: updateId,
      message: {
        message_id: updateId,
        date: 0,
        chat: { id: fromId, type: "private" },
        from: {
          id: fromId,
          is_bot: false,
          first_name: "Ali",
          username: "ali",
          language_code: "uz",
        },
        ...message,
      },
    },
  };
}
