import type {
  Language,
  OpenTelegramConversationResponse,
  TelegramBotRuntime,
  TelegramUpdateJob,
} from "@ovozai/contracts";
import {
  TelegramBotApi,
  type SttProvider,
  type TelegramMessage,
  type TelegramUpdate,
  type VoiceProviders,
} from "@ovozai/integrations";
import { CallSession, detectLanguage } from "../call-session";
import { isQuotaExceededError, quotaExceededMessage } from "../quota";
import {
  InternalApiError,
  type TelegramInternalClient,
  type VoiceInternalClient,
} from "../internal-client";
import {
  CONTACT_KEYBOARD,
  CONTACT_REQUIRED_TOOL_RESULT,
  MAX_VOICE_BYTES,
  MAX_VOICE_SECONDS,
  RecentUpdates,
  TELEGRAM_CHAT_DIRECTIVE,
  TEXTS,
  chatEndText,
  chatTurnFailureText,
  classifyMessage,
  receptionistMessage,
  transferUnavailableInChat,
  wantsContactButton,
  type InboundMessage,
} from "./messages";
import { TelegramChatTransport } from "./telegram-transport";

/** Tools that need the customer's verified phone (identity for their appointments). */
const PHONE_GATED_TOOLS = new Set([
  "book_appointment",
  "reschedule_appointment",
  "cancel_appointment",
]);
const RUNTIME_TTL_MS = 60_000;
/** Upper bound on one customer message's processing (reply sent) before the job is released. */
const TURN_TIMEOUT_MS = 120_000;

export interface TelegramManagerDeps {
  internal: VoiceInternalClient & TelegramInternalClient;
  providers: VoiceProviders;
  llmModel?: string;
  /** Idle window after which a conversation ends (TELEGRAM_IDLE_TIMEOUT_MIN). */
  idleMinutes: number;
  maxTurnsPerConversation?: number;
  /** Bot API base URL (TELEGRAM_API_BASE_URL; a fake server in e2e tests). */
  botApiBaseUrl?: string;
  /** Override the Bot API client construction (tests). */
  botFactory?: (token: string) => TelegramBotApi;
  logger?: (message: string) => void;
}

interface Conversation {
  callId: string;
  organizationId: string;
  agentTransferNumber: string | null;
  agentLanguages: Language[];
  transport: TelegramChatTransport;
  session: CallSession;
  /** The customer's verified phone is on file (a contact was shared). */
  phoneKnown: boolean;
  telegramUserId: string;
  /** Latest customer language ("uz" | "ru" | "en"), used as a hint for later turns. */
  language: string;
  done: Promise<void>;
}

interface Target {
  runtime: TelegramBotRuntime;
  chatKey: string;
  message: TelegramMessage;
  inbound: InboundMessage;
}

function langCode(language: Language): string {
  return language === "RU" ? "ru" : language === "EN" ? "en" : "uz";
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Runs Telegram AI-receptionist conversations inside the voice-worker. One live
 * `CallSession` per (bot, chat) — the SAME engine as phone calls (tools, KB,
 * booking rules, language detection) — fed by a `TelegramChatTransport`.
 * Messages of one chat are processed strictly in order.
 *
 * Restart behavior: sessions are in memory. After a restart the next message
 * calls `openTelegramConversation`, which RESUMES the chat's open Call if it was
 * active within the idle window (its transcript is replayed into the LLM
 * context), else closes it (idle_timeout → analysis) and starts a new one. The
 * periodic `sweep()` closes conversations whose customer never wrote again.
 */
export class TelegramConversationManager {
  private readonly conversations = new Map<string, Conversation>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly runtimes = new Map<string, { runtime: TelegramBotRuntime; at: number }>();
  private readonly apis = new Map<string, TelegramBotApi>();
  private readonly recent = new RecentUpdates();

  constructor(private readonly deps: TelegramManagerDeps) {}

  get activeConversations(): number {
    return this.conversations.size;
  }

  /** Handle one queued update. Resolves when its reply has been sent. */
  async handleUpdate(job: TelegramUpdateJob): Promise<void> {
    const update = job.update as unknown as TelegramUpdate;
    const message = receptionistMessage(update);
    if (!message) return;
    const dedupKey = `${job.botId}:${update.update_id}`;
    if (this.recent.has(dedupKey)) return;

    const runtime = await this.runtime(job.botId);
    if (!runtime || !runtime.enabled || !runtime.agentId) return;
    const chatKey = `${job.botId}:${message.chat.id}`;
    await this.serialize(chatKey, () => this.process(runtime, chatKey, message));
    this.recent.remember(dedupKey);
  }

  /** Close conversations a previous worker left open (customer never wrote again). */
  async sweep(): Promise<number> {
    const { closed } = await this.deps.internal.sweepTelegramConversations(this.deps.idleMinutes);
    return closed;
  }

  private async process(
    runtime: TelegramBotRuntime,
    chatKey: string,
    message: TelegramMessage,
  ): Promise<void> {
    const api = this.api(runtime);
    const chatId = message.chat.id;
    const inbound = classifyMessage(message);

    if (inbound.kind === "unsupported") {
      await api.sendText(chatId, TEXTS.unsupported);
      return;
    }
    if (inbound.kind === "contact" && !inbound.own) {
      await api.sendText(chatId, TEXTS.contactNotOwn, { replyMarkup: CONTACT_KEYBOARD });
      return;
    }

    const target = { runtime, chatKey, message, inbound };
    try {
      await this.dispatch(api, target, chatId);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      // The org's monthly quota is used up: no conversation can start. Tell the
      // customer politely (in their language) instead of staying silent.
      await api.sendText(chatId, quotaExceededMessage(customerLanguage(message, inbound)));
    }
  }

  private async dispatch(api: TelegramBotApi, target: Target, chatId: number): Promise<void> {
    const { inbound } = target;
    switch (inbound.kind) {
      case "start":
        // A new conversation opened by /start is greeted by CallSession; a /start
        // mid-conversation is ignored (the chat simply continues).
        await this.conversationFor(target);
        return;
      case "text":
        await this.deliver(target, { text: inbound.text, viaVoice: false });
        return;
      case "voice":
        await this.handleVoice(api, target, chatId, inbound);
        return;
      case "contact":
        await this.handleContact(target, inbound.phone);
        return;
    }
  }

  /** The chat's live conversation, or a new/resumed one (after a closed one has fully ended). */
  private async conversationFor(target: Target): Promise<Conversation> {
    const existing = this.conversations.get(target.chatKey);
    if (existing && !existing.transport.isClosed) return existing;
    if (existing) {
      // Ending (idle/end_call): let it finish so its Call is COMPLETED first.
      await existing.done.catch(() => undefined);
      if (this.conversations.get(target.chatKey) === existing)
        this.conversations.delete(target.chatKey);
    }
    return this.open(target.runtime, target.chatKey, target.message, target.inbound);
  }

  /** Hand a message to the conversation and wait (bounded) for its reply. If the
   *  conversation closed before handling it, re-send it to a fresh one (once). */
  private async deliver(
    target: Target,
    turn: { text: string; language?: string; viaVoice: boolean },
  ): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const conversation = await this.conversationFor(target);
      const outcome = await withTimeout(
        conversation.transport.push({ ...turn, language: turn.language ?? conversation.language }),
        TURN_TIMEOUT_MS,
      );
      if (outcome !== "dropped") return;
      await conversation.done.catch(() => undefined);
    }
  }

  private async open(
    runtime: TelegramBotRuntime,
    chatKey: string,
    message: TelegramMessage,
    inbound: InboundMessage,
  ): Promise<Conversation> {
    const from = message.from!;
    const opened: OpenTelegramConversationResponse =
      await this.deps.internal.openTelegramConversation({
        botId: runtime.botId,
        chatId: String(message.chat.id),
        user: {
          id: String(from.id),
          username: from.username,
          firstName: from.first_name,
          lastName: from.last_name,
          languageCode: from.language_code,
        },
        idleMinutes: this.deps.idleMinutes,
      });
    const api = this.api(runtime);
    const lastLanguage =
      [...opened.history].reverse().find((t) => t.role === "CALLER" && t.language)?.language ??
      opened.agent.defaultLanguage;

    const transport = new TelegramChatTransport({
      api,
      chatId: message.chat.id,
      idleMs: this.deps.idleMinutes * 60_000,
      voiceRepliesEnabled: () =>
        this.runtimes.get(runtime.botId)?.runtime.voiceReplies ?? runtime.voiceReplies,
      onVoiceReply: (chars) =>
        void this.deps.internal
          .reportUsage(opened.callId, { metric: "TTS_CHARS", quantity: chars })
          .catch((e) => this.warn(e)),
      logger: this.deps.logger,
    });

    // Built before the session so the tool gate can read live state.
    const conversation = {
      callId: opened.callId,
      organizationId: opened.organizationId,
      agentTransferNumber: opened.agent.transferNumber,
      agentLanguages: opened.agent.languages,
      transport,
      phoneKnown: opened.phoneKnown,
      telegramUserId: String(from.id),
      language: langCode(lastLanguage),
    } as Conversation;

    const session = new CallSession({
      callId: opened.callId,
      organizationId: opened.organizationId,
      agent: opened.agent,
      providers: this.deps.providers,
      internal: this.deps.internal,
      transport,
      llmModel: this.deps.llmModel,
      maxCallerTurns: this.deps.maxTurnsPerConversation,
      onTranscript: (turn) => {
        if (turn.role === "AGENT") transport.setReplyText(turn.text);
        if (turn.role === "CALLER") conversation.language = langCode(turn.language);
        if (
          (turn.role === "AGENT" || turn.role === "CALLER") &&
          wantsContactButton(turn.role, turn.text, conversation.phoneKnown)
        ) {
          transport.requestContact();
        }
      },
      chat: {
        directive: TELEGRAM_CHAT_DIRECTIVE,
        // Greet only a brand-new conversation the customer opened with /start.
        skipGreeting: opened.resumed || inbound.kind !== "start",
        history: opened.history.map((t) => ({ role: t.role, text: t.text })),
        startedAtMs: opened.startedAtMs,
        endText: chatEndText,
        turnFailureText: chatTurnFailureText,
        gateTool: async (name) => {
          if (PHONE_GATED_TOOLS.has(name) && !conversation.phoneKnown) {
            transport.requestContact();
            return CONTACT_REQUIRED_TOOL_RESULT;
          }
          if (name === "transfer_call")
            return transferUnavailableInChat(conversation.agentTransferNumber);
          return undefined;
        },
      },
      logger: this.deps.logger,
    });
    conversation.session = session;
    conversation.done = session.run().finally(() => {
      if (this.conversations.get(chatKey) === conversation) this.conversations.delete(chatKey);
    });
    this.conversations.set(chatKey, conversation);
    return conversation;
  }

  private async handleVoice(
    api: TelegramBotApi,
    target: Target,
    chatId: number,
    voice: Extract<InboundMessage, { kind: "voice" }>,
  ): Promise<void> {
    const conversation = await this.conversationFor(target);
    if (voice.duration > MAX_VOICE_SECONDS || (voice.fileSize ?? 0) > MAX_VOICE_BYTES) {
      await api.sendText(chatId, TEXTS.voiceTooLong);
      return;
    }
    await api.sendChatAction(chatId, "typing").catch(() => undefined);
    const { text, language } = await transcribeVoiceNote({
      api,
      stt: this.deps.providers.stt,
      fileId: voice.fileId,
      languages: [conversation.language, ...conversation.agentLanguages.map(langCode)],
    });
    // Metered like call audio: the note's length in seconds.
    await this.deps.internal
      .reportUsage(conversation.callId, {
        metric: "STT_SECONDS",
        quantity: Math.max(1, voice.duration),
      })
      .catch((e) => this.warn(e));
    if (!text) {
      await api.sendText(chatId, TEXTS.voiceNotUnderstood);
      return;
    }
    await this.deliver(target, { text, language, viaVoice: true });
  }

  /** A verified own contact: store the phone on the customer, then let the agent continue. */
  private async handleContact(target: Target, phone: string): Promise<void> {
    const conversation = await this.conversationFor(target);
    const shared = await this.deps.internal.shareTelegramContact(conversation.callId, {
      phone,
      telegramUserId: String(target.message.from!.id),
    });
    conversation.phoneKnown = true;
    conversation.transport.removeKeyboard();
    await this.deliver(target, {
      text: `[Shared phone number: ${shared.phoneE164}]`,
      viaVoice: false,
    });
  }

  /** Bot runtime (decrypted token, toggles), cached briefly. Null when the bot is gone. */
  private async runtime(botId: string): Promise<TelegramBotRuntime | null> {
    const cached = this.runtimes.get(botId);
    if (cached && Date.now() - cached.at < RUNTIME_TTL_MS) return cached.runtime;
    try {
      const runtime = await this.deps.internal.telegramBotRuntime(botId);
      this.runtimes.set(botId, { runtime, at: Date.now() });
      return runtime;
    } catch (error) {
      if (error instanceof InternalApiError && error.status === 404) {
        this.runtimes.delete(botId);
        return null;
      }
      throw error;
    }
  }

  private api(runtime: TelegramBotRuntime): TelegramBotApi {
    let api = this.apis.get(runtime.token);
    if (!api) {
      api =
        this.deps.botFactory?.(runtime.token) ??
        new TelegramBotApi({ token: runtime.token, baseUrl: this.deps.botApiBaseUrl });
      this.apis.set(runtime.token, api);
    }
    return api;
  }

  /** Run `fn` after every earlier task of the same chat (strict per-chat ordering). */
  private serialize(key: string, fn: () => Promise<void>): Promise<void> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    this.chains.set(key, tail);
    void tail.then(() => {
      if (this.chains.get(key) === tail) this.chains.delete(key);
    });
    return next;
  }

  private warn(error: unknown): void {
    this.deps.logger?.(`[telegram] ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Voice note → text: getFile → download the OGG/Opus file → the configured STT
 * provider (ElevenLabs Scribe / NeuronAI / Whisper accept `audio/ogg`). Returns
 * an empty text when nothing was recognized.
 */
export async function transcribeVoiceNote(params: {
  api: TelegramBotApi;
  stt: SttProvider;
  fileId: string;
  languages: string[];
}): Promise<{ text: string; language: string | undefined }> {
  const file = await params.api.getFile(params.fileId);
  if (!file.file_path) return { text: "", language: undefined };
  const data = await params.api.downloadFile(file.file_path, MAX_VOICE_BYTES);
  const languages = [...new Set(params.languages.filter(Boolean))];
  let text = "";
  let language: string | undefined;
  const audio = (async function* () {
    yield { data, sampleRate: 48_000, encoding: "ogg" as const };
  })();
  for await (const result of params.stt.transcribe(audio, { languages })) {
    if (result.isFinal) {
      text = result.transcript;
      language = result.detectedLanguage;
    }
  }
  return { text: text.trim(), language };
}

/** The customer's language before any conversation exists: what they wrote, else their Telegram UI language. */
export function customerLanguage(message: TelegramMessage, inbound: InboundMessage): Language {
  const fromText = inbound.kind === "text" ? detectLanguage(inbound.text) : undefined;
  if (fromText) return fromText;
  const code = message.from?.language_code?.slice(0, 2).toLowerCase();
  if (code === "ru") return "RU";
  if (code === "en") return "EN";
  return "UZ";
}
