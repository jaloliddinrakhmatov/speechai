import type { AudioChunk, LanguageCode, ProviderConfig } from "./types";

/** A single transcription hypothesis from a speech-to-text provider. */
export interface SttResult {
  /** The (partial or final) transcript text. */
  transcript: string;
  /** True once the provider has finalized this segment. */
  isFinal: boolean;
  /** Overall confidence 0..1, when the provider reports it. */
  confidence?: number;
  /** Detected language, useful for Uzbek/Russian code-switching. */
  detectedLanguage?: LanguageCode;
}

export interface SttOptions extends ProviderConfig {
  /** Candidate languages; order expresses preference. */
  languages: LanguageCode[];
  /** Domain vocabulary / phrase boosting for proper nouns, menu items, etc. */
  vocabulary?: string[];
}

/**
 * Streaming speech-to-text provider. Implementations consume audio chunks and
 * yield partial then final results. Multiple providers can be raced or chained
 * for fallback — critical for low-resource Uzbek ASR (see docs/VOICE_PIPELINE.md).
 */
export interface SttProvider {
  readonly name: string;
  transcribe(audio: AsyncIterable<AudioChunk>, options: SttOptions): AsyncIterable<SttResult>;
}

/**
 * The upload container + filename a batch STT API should receive for a captured
 * encoding: browser-mic Opus is WebM, Telegram voice notes are OGG/Opus, and the
 * dev/PSTN path is WAV (raw pcm16 is wrapped as WAV upstream).
 */
export function sttUploadFormat(encoding: AudioChunk["encoding"]): {
  type: string;
  filename: string;
} {
  if (encoding === "opus") return { type: "audio/webm", filename: "audio.webm" };
  if (encoding === "ogg") return { type: "audio/ogg", filename: "audio.ogg" };
  return { type: "audio/wav", filename: "audio.wav" };
}
