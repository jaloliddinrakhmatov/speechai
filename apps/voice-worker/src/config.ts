/**
 * Voice-worker configuration — a pure, side-effect-free env reader (safe to call
 * from tests). Only `src/main.ts` has side effects.
 */
import { config as loadEnv } from "dotenv";

export interface VoiceWorkerConfig {
  /** Base URL of the control-plane API (for the internal channel). */
  apiBaseUrl: string;
  /** Internal-channel service token + HMAC secret (must match the API). */
  serviceToken: string;
  hmacSecret: string;
  /** LiveKit server URL + API credentials — for the live media (SIP) transport. */
  livekitUrl: string;
  livekitApiKey?: string;
  livekitApiSecret?: string;
  /** Dev: a room to join + agent to run on startup, to test one live call. */
  livekitDevRoom?: string;
  livekitDevAgentId?: string;
  /** Provider selection for STT/LLM/TTS. "local" needs no keys. */
  voiceProvider: "local" | "openai";
  /** Per-modality overrides (default to voiceProvider). Lets a deployment run a
   *  real OpenAI-compatible LLM (e.g. Groq) with local/browser STT + TTS. */
  sttProvider?: AudioProviderKind;
  llmProvider?: "local" | "openai" | "anthropic";
  /** Claude effort when llmProvider is "anthropic" (VOICE_LLM_EFFORT; default low). */
  llmEffort?: "low" | "medium" | "high";
  ttsProvider?: AudioProviderKind;
  providerApiKey?: string;
  providerBaseUrl?: string;
  /** Per-modality credentials (default to providerApiKey/providerBaseUrl), so a
   *  separate TTS/STT provider (e.g. NeuronAI) can run alongside the LLM (Groq). */
  sttApiKey?: string;
  sttBaseUrl?: string;
  llmApiKey?: string;
  llmBaseUrl?: string;
  ttsApiKey?: string;
  ttsBaseUrl?: string;
  sttModel?: string;
  llmModel?: string;
  ttsModel?: string;
  /** TTS voice id where voice ≠ model (ElevenLabs: VOICE_TTS_VOICE_ID). */
  ttsVoiceId?: string;
  maxConcurrentSessions: number;
  /** Public-demo cost guards (undefined/0 = off; turns default to 30). */
  maxSessionsPerDay?: number;
  maxTurnsPerCall?: number;
  /** Port for the browser "Test Agent" WebSocket gateway. */
  wsPort: number;
  logLevel: string;
  /** Telegram AI receptionist (consumes the API's `telegram-update` queue). */
  telegram: TelegramReceptionistConfig;
}

export interface TelegramReceptionistConfig {
  /** On when REDIS_URL is set, unless TELEGRAM_RECEPTIONIST=off. */
  enabled: boolean;
  redisUrl?: string;
  /** Bot API base URL (TELEGRAM_API_BASE_URL; self-hosted server / fake in tests). */
  botApiBaseUrl?: string;
  /** A chat conversation ends (→ analysis) after this many idle minutes. */
  idleMinutes: number;
  concurrency: number;
}

/** Default Telegram conversation idle window (minutes). */
export const DEFAULT_TELEGRAM_IDLE_MINUTES = 30;

export function loadTelegramReceptionistConfig(): TelegramReceptionistConfig {
  const redisUrl = process.env.REDIS_URL?.trim() || undefined;
  const idle = Number(process.env.TELEGRAM_IDLE_TIMEOUT_MIN);
  const concurrency = Number(process.env.TELEGRAM_CONCURRENCY);
  return {
    enabled: Boolean(redisUrl) && process.env.TELEGRAM_RECEPTIONIST !== "off",
    redisUrl,
    botApiBaseUrl: process.env.TELEGRAM_API_BASE_URL?.trim() || undefined,
    idleMinutes:
      Number.isFinite(idle) && idle >= 1
        ? Math.min(Math.floor(idle), 1440)
        : DEFAULT_TELEGRAM_IDLE_MINUTES,
    concurrency: Number.isFinite(concurrency) && concurrency >= 1 ? Math.floor(concurrency) : 8,
  };
}

/** Load env from cwd then the monorepo root (dotenv does not override). */
export function loadVoiceWorkerEnv(): void {
  loadEnv();
  loadEnv({ path: "../../.env" });
}

const DEV_SERVICE_TOKEN = "dev-insecure-service-token-change-me";
const DEV_HMAC_SECRET = "dev-insecure-hmac-secret-change-me-0123456789";

/** Default caller-turn cap per call (bounds STT/LLM/TTS cost); 0 disables it. */
export const DEFAULT_MAX_TURNS_PER_CALL = 30;

/**
 * Throws when NODE_ENV=production and the internal-channel secrets are missing
 * or still the dev-insecure defaults (mirrors apps/api/src/config/env.ts). The
 * HMAC secret also signs browser test tickets, so a default would let anyone
 * mint tickets.
 */
export function assertProductionSecrets(serviceToken: string, hmacSecret: string): void {
  if (process.env.NODE_ENV !== "production") return;
  if (serviceToken.startsWith("dev-insecure") || hmacSecret.startsWith("dev-insecure")) {
    throw new Error(
      "INTERNAL_SERVICE_TOKEN and INTERNAL_HMAC_SECRET must be set to strong values in production",
    );
  }
}

const AUDIO_PROVIDERS = ["local", "openai", "neuronai", "elevenlabs"] as const;
export type AudioProviderKind = (typeof AUDIO_PROVIDERS)[number];

/** Parse a VOICE_STT/TTS_PROVIDER value; unknown/empty → undefined (use the default). */
/** VOICE_LLM_EFFORT → a Claude effort valid with thinking disabled (low/medium/high). */
export function parseLlmEffort(value: string | undefined): "low" | "medium" | "high" | undefined {
  const v = value?.trim().toLowerCase();
  return v === "low" || v === "medium" || v === "high" ? v : undefined;
}

export function parseAudioProvider(value: string | undefined): AudioProviderKind | undefined {
  return AUDIO_PROVIDERS.find((kind) => kind === value);
}

/** One shared ELEVENLABS_API_KEY serves every modality set to `elevenlabs`
 *  (a per-modality VOICE_STT/TTS_API_KEY still wins). Empty → undefined. */
function elevenLabsKey(provider: AudioProviderKind | undefined): string | undefined {
  return provider === "elevenlabs" ? process.env.ELEVENLABS_API_KEY || undefined : undefined;
}

export function loadVoiceWorkerConfig(): VoiceWorkerConfig {
  const serviceToken = process.env.INTERNAL_SERVICE_TOKEN || DEV_SERVICE_TOKEN;
  const hmacSecret = process.env.INTERNAL_HMAC_SECRET || DEV_HMAC_SECRET;
  assertProductionSecrets(serviceToken, hmacSecret);
  const sttProvider = parseAudioProvider(process.env.VOICE_STT_PROVIDER);
  const ttsProvider = parseAudioProvider(process.env.VOICE_TTS_PROVIDER);
  return {
    apiBaseUrl: process.env.VOICE_API_URL ?? process.env.APP_API_URL ?? "http://localhost:3001",
    serviceToken,
    hmacSecret,
    livekitUrl: process.env.LIVEKIT_URL ?? "",
    livekitApiKey: process.env.LIVEKIT_API_KEY,
    livekitApiSecret: process.env.LIVEKIT_API_SECRET,
    livekitDevRoom: process.env.LIVEKIT_DEV_ROOM,
    livekitDevAgentId: process.env.LIVEKIT_DEV_AGENT_ID,
    voiceProvider: process.env.VOICE_PROVIDER === "openai" ? "openai" : "local",
    sttProvider,
    llmProvider:
      process.env.VOICE_LLM_PROVIDER === "anthropic"
        ? "anthropic"
        : process.env.VOICE_LLM_PROVIDER === "openai"
          ? "openai"
          : process.env.VOICE_LLM_PROVIDER === "local"
            ? "local"
            : undefined,
    llmEffort: parseLlmEffort(process.env.VOICE_LLM_EFFORT),
    ttsProvider,
    providerApiKey: process.env.VOICE_PROVIDER_API_KEY,
    providerBaseUrl: process.env.VOICE_PROVIDER_BASE_URL || undefined,
    sttApiKey: process.env.VOICE_STT_API_KEY || elevenLabsKey(sttProvider),
    sttBaseUrl: process.env.VOICE_STT_BASE_URL || undefined,
    // Claude falls back to the shared ANTHROPIC_API_KEY (also used for call analysis).
    llmApiKey:
      process.env.VOICE_LLM_API_KEY ||
      (process.env.VOICE_LLM_PROVIDER === "anthropic"
        ? process.env.ANTHROPIC_API_KEY || undefined
        : undefined),
    llmBaseUrl: process.env.VOICE_LLM_BASE_URL || undefined,
    ttsApiKey: process.env.VOICE_TTS_API_KEY || elevenLabsKey(ttsProvider),
    ttsBaseUrl: process.env.VOICE_TTS_BASE_URL || undefined,
    sttModel: process.env.VOICE_STT_MODEL,
    llmModel: process.env.VOICE_LLM_MODEL,
    ttsModel: process.env.VOICE_TTS_MODEL,
    ttsVoiceId: process.env.VOICE_TTS_VOICE_ID,
    maxConcurrentSessions: Number(process.env.VOICE_WORKER_MAX_SESSIONS ?? 10),
    maxSessionsPerDay: process.env.VOICE_MAX_SESSIONS_PER_DAY
      ? Number(process.env.VOICE_MAX_SESSIONS_PER_DAY)
      : undefined,
    // Unset → DEFAULT_MAX_TURNS_PER_CALL; an explicit "0" disables the cap.
    maxTurnsPerCall: process.env.VOICE_MAX_TURNS_PER_CALL
      ? Number(process.env.VOICE_MAX_TURNS_PER_CALL)
      : DEFAULT_MAX_TURNS_PER_CALL,
    wsPort: Number(process.env.PORT ?? process.env.VOICE_WS_PORT ?? 8787),
    logLevel: process.env.LOG_LEVEL ?? "info",
    telegram: loadTelegramReceptionistConfig(),
  };
}
