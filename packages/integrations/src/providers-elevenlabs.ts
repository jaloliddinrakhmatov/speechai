import type { AudioChunk } from "./types";
import type { TtsOptions, TtsProvider } from "./tts";
import { sttUploadFormat, type SttOptions, type SttProvider, type SttResult } from "./stt";

/**
 * ElevenLabs text-to-speech + speech-to-text (api.elevenlabs.io). NOT
 * OpenAI-compatible: auth is the `xi-api-key` header.
 *
 * - TTS: `POST /v1/text-to-speech/{voice_id}?output_format=wav_24000` with
 *   `{ text, model_id, language_code }` → WAV bytes. Default model
 *   `eleven_v4_turbo` (real-time, ~100 ms) — verified against the live API to
 *   accept `language_code: "uz"`; `eleven_v3` / `eleven_v3_conversational` reject
 *   it (400 unsupported_language) despite the docs listing Uzbek. If a model
 *   rejects the language, the request is retried once without `language_code`.
 * - STT: `POST /v1/speech-to-text` (multipart `file` + `model_id` + optional
 *   `language_code`) → `{ text, language_code, language_probability, words }`.
 *
 * Both are billed per use (characters / audio seconds).
 */
const DEFAULT_BASE = "https://api.elevenlabs.io";
export const ELEVENLABS_DEFAULT_TTS_MODEL = "eleven_v4_turbo";
export const ELEVENLABS_DEFAULT_STT_MODEL = "scribe_v2";
/** WAV at 24 kHz: playable by the browser as-is; 44.1 kHz PCM/WAV needs a Pro tier. */
const TTS_OUTPUT_FORMAT = "wav_24000";
const TTS_SAMPLE_RATE = 24_000;
/** ElevenLabs voice ids are 20 alphanumeric characters (e.g. 21m00Tcm4TlvDq8ikWAM). */
const ELEVENLABS_VOICE_ID = /^[A-Za-z0-9]{20}$/;

/** ElevenLabs may report ISO 639-3 codes; the platform uses ISO 639-1. */
const ISO3_TO_ISO1: Record<string, string> = { uzb: "uz", rus: "ru", eng: "en" };

export function normalizeElevenLabsLanguage(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const lower = code.toLowerCase();
  return ISO3_TO_ISO1[lower] ?? lower;
}

function apiBase(baseUrl: string | undefined): string {
  return (baseUrl ?? DEFAULT_BASE).replace(/\/$/, "").replace(/\/v1$/, "");
}

async function collect(text: AsyncIterable<string> | string): Promise<string> {
  if (typeof text === "string") return text;
  let full = "";
  for await (const part of text) full += part;
  return full;
}

/**
 * Parse `VOICE_TTS_VOICE_ID`: either one voice id for every language, or a
 * per-language map `uz:<id>,en:<id>` (an entry without a language — or `*:` —
 * is the default for languages not listed).
 */
export function parseElevenLabsVoices(value: string): Record<string, string> {
  const voices: Record<string, string> = {};
  for (const entry of value.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    const language = colon > 0 ? trimmed.slice(0, colon).trim().toLowerCase() : "*";
    const id = (colon > 0 ? trimmed.slice(colon + 1) : trimmed).trim();
    if (id) voices[language] = id;
  }
  return voices;
}

export interface ElevenLabsTtsConfig {
  apiKey: string;
  /** Voice id, or a per-language map `uz:<id>,en:<id>` (see parseElevenLabsVoices).
   *  Required: ElevenLabs has no default voice. */
  voiceId: string;
  /** TTS model id; defaults to `eleven_v3` (supports Uzbek). */
  model?: string;
  baseUrl?: string;
}

export class ElevenLabsTtsProvider implements TtsProvider {
  readonly name = "elevenlabs-tts";
  private readonly voices: Record<string, string>;
  /** Language codes the configured model rejected; sent without a code afterwards. */
  private readonly languageUnsupported = new Set<string>();
  constructor(private readonly config: ElevenLabsTtsConfig) {
    this.voices = parseElevenLabsVoices(config.voiceId ?? "");
    if (Object.keys(this.voices).length === 0) {
      throw new Error("ElevenLabs TTS requires a voice id (VOICE_TTS_VOICE_ID)");
    }
  }

  /** The voice for a turn's language: its own entry, else the default, else the first listed. */
  voiceFor(language: string): string {
    return (
      this.voices[language.toLowerCase()] ?? this.voices["*"] ?? Object.values(this.voices)[0]!
    );
  }

  async *synthesize(
    text: AsyncIterable<string> | string,
    options: TtsOptions,
    signal?: AbortSignal,
  ): AsyncIterable<AudioChunk> {
    const full = (await collect(text)).trim();
    if (!full) return;
    // A per-agent voice override wins — but only when it is an ElevenLabs id, so
    // an agent still carrying another provider's voice name (e.g. NeuronAI
    // "kamron") falls back to the configured per-language voice.
    const voiceId =
      options.voiceId && ELEVENLABS_VOICE_ID.test(options.voiceId)
        ? options.voiceId
        : this.voiceFor(options.language);
    const url = `${apiBase(this.config.baseUrl)}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${TTS_OUTPUT_FORMAT}`;

    const model = this.config.model ?? ELEVENLABS_DEFAULT_TTS_MODEL;
    const request = (languageCode: string | undefined) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "xi-api-key": this.config.apiKey },
        body: JSON.stringify({ text: full, model_id: model, language_code: languageCode }),
        signal,
      });

    const sendLanguage = !this.languageUnsupported.has(options.language);
    let response = await request(sendLanguage ? options.language : undefined);
    if (sendLanguage && response.status === 400) {
      const detail = await response.text();
      if (!detail.includes("unsupported_language")) {
        throw new Error(`ElevenLabs TTS 400: ${detail.slice(0, 200)}`);
      }
      // The model can't take this language code: let it infer the language
      // from the text instead, and stop sending this code for later turns.
      this.languageUnsupported.add(options.language);
      response = await request(undefined);
    }
    if (!response.ok) {
      throw new Error(
        `ElevenLabs TTS ${response.status}: ${(await response.text()).slice(0, 200)}`,
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    yield { data: bytes, sampleRate: TTS_SAMPLE_RATE, encoding: "wav" };
  }
}

export interface ElevenLabsSttConfig {
  apiKey: string;
  /** STT model id; defaults to `scribe_v2`. */
  model?: string;
  baseUrl?: string;
}

/**
 * ElevenLabs Scribe speech-to-text. Accepts the dev/PSTN `wav` and the browser
 * mic's opus-in-webm (raw pcm16 is wrapped as wav upstream).
 */
export class ElevenLabsSttProvider implements SttProvider {
  readonly name = "elevenlabs-stt";
  constructor(private readonly config: ElevenLabsSttConfig) {}

  async *transcribe(
    audio: AsyncIterable<AudioChunk>,
    options: SttOptions,
  ): AsyncIterable<SttResult> {
    const parts: Uint8Array[] = [];
    let encoding: AudioChunk["encoding"] = "wav";
    for await (const chunk of audio) {
      parts.push(chunk.data);
      encoding = chunk.encoding;
    }
    if (parts.length === 0) return;

    const { type, filename } = sttUploadFormat(encoding);
    const form = new FormData();
    form.set("file", new Blob(parts, { type }), filename);
    form.set("model_id", this.config.model ?? ELEVENLABS_DEFAULT_STT_MODEL);
    const language = options.languages[0];
    if (language) form.set("language_code", language);

    const response = await fetch(`${apiBase(this.config.baseUrl)}/v1/speech-to-text`, {
      method: "POST",
      headers: { "xi-api-key": this.config.apiKey },
      body: form,
    });
    if (!response.ok) {
      throw new Error(
        `ElevenLabs STT ${response.status}: ${(await response.text()).slice(0, 200)}`,
      );
    }
    const json = (await response.json()) as { text?: string; language_code?: string };
    const text = (json.text ?? "").trim();
    if (!text) return;
    yield {
      transcript: text,
      isFinal: true,
      confidence: 1,
      detectedLanguage: normalizeElevenLabsLanguage(json.language_code) ?? language,
    };
  }
}
