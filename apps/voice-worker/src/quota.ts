import { ERROR_CODES, QUOTA_EXCEEDED_SPOKEN_MESSAGE, type Language } from "@ovozai/contracts";
import type { TtsProvider } from "@ovozai/integrations";
import { InternalApiError } from "./internal-client";
import type { AudioTransport } from "./transport";

/**
 * The org's monthly call-minute quota is used up: the API refused to start the
 * call / conversation with 402 problem+json `quota_exceeded`.
 */
export function isQuotaExceededError(error: unknown): error is InternalApiError {
  return (
    error instanceof InternalApiError &&
    error.status === 402 &&
    (error.code === undefined || error.code === ERROR_CODES.quotaExceeded)
  );
}

/** The polite "we can't take your call right now" line in the caller's language. */
export function quotaExceededMessage(language: Language | null | undefined): string {
  return QUOTA_EXCEEDED_SPOKEN_MESSAGE[language ?? "UZ"];
}

/**
 * Best guess at a caller's language before they have said anything (the agent
 * config is unknown when the call is refused): Uzbek numbers / unknown → UZ
 * (the platform default), +7 (Russia/Kazakhstan) → RU, other countries → EN.
 */
export function languageFromPhone(e164: string | null | undefined): Language {
  const digits = (e164 ?? "").replace(/\D/g, "");
  if (!digits || digits.startsWith("998")) return "UZ";
  if (digits.startsWith("7")) return "RU";
  return "EN";
}

const TTS_CODE: Record<Language, "uz" | "ru" | "en"> = { UZ: "uz", RU: "ru", EN: "en" };

/**
 * Speak the quota message over a voice transport (browser gateway / LiveKit)
 * before hanging up. Best-effort: a TTS failure must not turn a polite refusal
 * into a crash, so it falls back to the transport's text path when it has one.
 */
export async function playQuotaExceeded(
  transport: AudioTransport & { speakTextFallback?(text: string): void },
  tts: TtsProvider,
  language: Language,
  logger?: (message: string) => void,
): Promise<string> {
  const text = quotaExceededMessage(language);
  const controller = new AbortController();
  try {
    await transport.playAgentAudio(
      tts.synthesize(text, { voiceId: "default", language: TTS_CODE[language] }, controller.signal),
      controller,
    );
  } catch (error) {
    logger?.(
      `quota message playback failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    transport.speakTextFallback?.(text);
  }
  return text;
}
