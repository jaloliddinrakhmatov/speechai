import { createHmac } from "node:crypto";
import {
  HEADERS,
  INTERNAL_ROUTES,
  TELEGRAM_INTERNAL_ROUTES,
  type BookAppointmentToolRequest,
  type BookAppointmentToolResponse,
  type CallEventReport,
  type CallUpdateReport,
  type CancelAppointmentToolRequest,
  type CancelAppointmentToolResponse,
  type CheckAvailabilityToolRequest,
  type CheckAvailabilityToolResponse,
  type InternalCreateCallRequest,
  type InternalCreateCallResponse,
  type KnowledgeRetrievalToolRequest,
  type KnowledgeRetrievalToolResponse,
  type OpenTelegramConversationRequest,
  type OpenTelegramConversationResponse,
  type RecordWerRequest,
  type RescheduleAppointmentToolRequest,
  type RescheduleAppointmentToolResponse,
  type ShareTelegramContactRequest,
  type ShareTelegramContactResponse,
  type TelegramBotRuntime,
  type TranscriptTurnReport,
  type TransferCallToolRequest,
  type TransferCallToolResponse,
  type UsageReport,
} from "@ovozai/contracts";

/** The internal-channel operations the call session depends on (mockable in tests). */
export interface VoiceInternalClient {
  createCall(req: InternalCreateCallRequest): Promise<InternalCreateCallResponse>;
  appendEvent(callId: string, req: CallEventReport): Promise<{ id: string }>;
  appendTranscriptTurn(callId: string, req: TranscriptTurnReport): Promise<{ id: string }>;
  updateCall(callId: string, req: CallUpdateReport): Promise<unknown>;
  reportUsage(callId: string, req: UsageReport): Promise<{ id: string }>;
  knowledgeRetrieval(
    callId: string,
    req: KnowledgeRetrievalToolRequest,
  ): Promise<KnowledgeRetrievalToolResponse>;
  bookAppointment(
    callId: string,
    req: BookAppointmentToolRequest,
  ): Promise<BookAppointmentToolResponse>;
  checkAvailability(
    callId: string,
    req: CheckAvailabilityToolRequest,
  ): Promise<CheckAvailabilityToolResponse>;
  rescheduleAppointment(
    callId: string,
    req: RescheduleAppointmentToolRequest,
  ): Promise<RescheduleAppointmentToolResponse>;
  cancelAppointment(
    callId: string,
    req: CancelAppointmentToolRequest,
  ): Promise<CancelAppointmentToolResponse>;
  transferCall(callId: string, req: TransferCallToolRequest): Promise<TransferCallToolResponse>;
  recordWer(callId: string, req: RecordWerRequest): Promise<{ id: string }>;
}

/** Internal-channel operations of the Telegram AI receptionist (mockable in tests). */
export interface TelegramInternalClient {
  telegramBotRuntime(botId: string): Promise<TelegramBotRuntime>;
  openTelegramConversation(
    req: OpenTelegramConversationRequest,
  ): Promise<OpenTelegramConversationResponse>;
  shareTelegramContact(
    callId: string,
    req: ShareTelegramContactRequest,
  ): Promise<ShareTelegramContactResponse>;
  sweepTelegramConversations(idleMinutes: number): Promise<{ closed: number }>;
}

/**
 * Error from the internal channel, carrying the HTTP status (e.g. 404 bot gone)
 * and the problem+json `code` when the API sent one (e.g. `quota_exceeded`).
 */
export class InternalApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "InternalApiError";
  }
}

function problemCode(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : undefined;
  } catch {
    return undefined;
  }
}

export interface InternalClientConfig {
  baseUrl: string;
  serviceToken: string;
  hmacSecret: string;
}

/**
 * HTTP client for the API's internal voice channel. Each request is signed with
 * the service token + an HMAC over `"<t>.<raw-body>"` (matching InternalAuthGuard).
 */
export class InternalApiClient implements VoiceInternalClient, TelegramInternalClient {
  constructor(private readonly config: InternalClientConfig) {}

  private async send<T>(method: "POST" | "PATCH", path: string, body: unknown): Promise<T> {
    const raw = JSON.stringify(body ?? {});
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", this.config.hmacSecret).update(`${t}.${raw}`).digest("hex");
    const response = await fetch(`${this.config.baseUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        [HEADERS.serviceToken]: this.config.serviceToken,
        [HEADERS.signature]: `t=${t},v1=${v1}`,
      },
      body: raw,
    });
    if (!response.ok) {
      const text = await response.text();
      throw new InternalApiError(
        `internal ${method} ${path} -> ${response.status}: ${text}`,
        response.status,
        problemCode(text),
      );
    }
    return (await response.json()) as T;
  }

  createCall(req: InternalCreateCallRequest): Promise<InternalCreateCallResponse> {
    return this.send("POST", INTERNAL_ROUTES.createCall, req);
  }
  appendEvent(callId: string, req: CallEventReport): Promise<{ id: string }> {
    return this.send("POST", INTERNAL_ROUTES.events(callId), req);
  }
  appendTranscriptTurn(callId: string, req: TranscriptTurnReport): Promise<{ id: string }> {
    return this.send("POST", INTERNAL_ROUTES.transcript(callId), req);
  }
  updateCall(callId: string, req: CallUpdateReport): Promise<unknown> {
    return this.send("PATCH", INTERNAL_ROUTES.update(callId), req);
  }
  reportUsage(callId: string, req: UsageReport): Promise<{ id: string }> {
    return this.send("POST", INTERNAL_ROUTES.usage(callId), req);
  }
  knowledgeRetrieval(
    callId: string,
    req: KnowledgeRetrievalToolRequest,
  ): Promise<KnowledgeRetrievalToolResponse> {
    return this.send("POST", INTERNAL_ROUTES.toolKnowledgeRetrieval(callId), req);
  }
  bookAppointment(
    callId: string,
    req: BookAppointmentToolRequest,
  ): Promise<BookAppointmentToolResponse> {
    return this.send("POST", INTERNAL_ROUTES.toolBookAppointment(callId), req);
  }
  checkAvailability(
    callId: string,
    req: CheckAvailabilityToolRequest,
  ): Promise<CheckAvailabilityToolResponse> {
    return this.send("POST", INTERNAL_ROUTES.toolCheckAvailability(callId), req);
  }
  rescheduleAppointment(
    callId: string,
    req: RescheduleAppointmentToolRequest,
  ): Promise<RescheduleAppointmentToolResponse> {
    return this.send("POST", INTERNAL_ROUTES.toolRescheduleAppointment(callId), req);
  }
  cancelAppointment(
    callId: string,
    req: CancelAppointmentToolRequest,
  ): Promise<CancelAppointmentToolResponse> {
    return this.send("POST", INTERNAL_ROUTES.toolCancelAppointment(callId), req);
  }
  transferCall(callId: string, req: TransferCallToolRequest): Promise<TransferCallToolResponse> {
    return this.send("POST", INTERNAL_ROUTES.toolTransfer(callId), req);
  }
  recordWer(callId: string, req: RecordWerRequest): Promise<{ id: string }> {
    return this.send("POST", INTERNAL_ROUTES.recordWer(callId), req);
  }
  telegramBotRuntime(botId: string): Promise<TelegramBotRuntime> {
    return this.send("POST", TELEGRAM_INTERNAL_ROUTES.botRuntime(botId), {});
  }
  openTelegramConversation(
    req: OpenTelegramConversationRequest,
  ): Promise<OpenTelegramConversationResponse> {
    return this.send("POST", TELEGRAM_INTERNAL_ROUTES.openConversation, req);
  }
  shareTelegramContact(
    callId: string,
    req: ShareTelegramContactRequest,
  ): Promise<ShareTelegramContactResponse> {
    return this.send("POST", TELEGRAM_INTERNAL_ROUTES.shareContact(callId), req);
  }
  sweepTelegramConversations(idleMinutes: number): Promise<{ closed: number }> {
    return this.send("POST", TELEGRAM_INTERNAL_ROUTES.sweep, { idleMinutes });
  }
}
