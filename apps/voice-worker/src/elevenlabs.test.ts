import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ElevenLabsSttProvider,
  ElevenLabsTtsProvider,
  createVoiceProviders,
  normalizeElevenLabsLanguage,
  parseElevenLabsVoices,
  type AudioChunk,
} from "@ovozai/integrations";

import { parseAudioProvider } from "./config";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function drain<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

async function* chunks(...items: AudioChunk[]): AsyncIterable<AudioChunk> {
  for (const item of items) yield item;
}

describe("ElevenLabsTtsProvider", () => {
  it("posts text + model + language to the voice endpoint and yields WAV", async () => {
    const wav = new Uint8Array([82, 73, 70, 70]);
    const fetchMock = vi.fn().mockResolvedValue(new Response(wav, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const tts = new ElevenLabsTtsProvider({ apiKey: "k", voiceId: "voice123" });
    const out = await drain(
      tts.synthesize("Salom, qanday yordam bera olaman?", { voiceId: "default", language: "uz" }),
    );

    expect(out).toEqual([{ data: wav, sampleRate: 24000, encoding: "wav" }]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://api.elevenlabs.io/v1/text-to-speech/voice123?output_format=wav_24000",
    );
    expect(init.headers["xi-api-key"]).toBe("k");
    expect(JSON.parse(init.body)).toEqual({
      text: "Salom, qanday yordam bera olaman?",
      model_id: "eleven_v4_turbo",
      language_code: "uz",
    });
  });

  it("prefers a per-agent voice and a configured model", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const tts = new ElevenLabsTtsProvider({
      apiKey: "k",
      voiceId: "fallback",
      model: "eleven_v3_conversational",
      baseUrl: "https://api.eu.residency.elevenlabs.io/v1/",
    });
    await drain(tts.synthesize("Hi", { voiceId: "AgentVoice0123456789", language: "en" }));

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://api.eu.residency.elevenlabs.io/v1/text-to-speech/AgentVoice0123456789?output_format=wav_24000",
    );
    expect(JSON.parse(init.body).model_id).toBe("eleven_v3_conversational");
  });

  it("skips the request for empty text and surfaces API errors", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("quota_exceeded", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const tts = new ElevenLabsTtsProvider({ apiKey: "k", voiceId: "v" });

    expect(await drain(tts.synthesize("   ", { voiceId: "default", language: "uz" }))).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(
      drain(tts.synthesize("Salom", { voiceId: "default", language: "uz" })),
    ).rejects.toThrow("ElevenLabs TTS 401: quota_exceeded");
  });

  it("retries without language_code when the model rejects the language, then stops sending it", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            detail: {
              status: "unsupported_language",
              message: "Model does not support language_code 'uz'.",
            },
          }),
          { status: 400 },
        ),
      )
      .mockImplementation(async () => new Response(new Uint8Array([7])));
    vi.stubGlobal("fetch", fetchMock);
    const tts = new ElevenLabsTtsProvider({ apiKey: "k", voiceId: "v", model: "eleven_v3" });

    const first = await drain(tts.synthesize("Salom", { voiceId: "default", language: "uz" }));
    await drain(tts.synthesize("Rahmat", { voiceId: "default", language: "uz" }));
    await drain(tts.synthesize("Hello", { voiceId: "default", language: "en" }));

    expect(first).toHaveLength(1);
    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(bodies.map((b) => b.language_code)).toEqual(["uz", undefined, undefined, "en"]);
  });

  it("does not retry other 400 errors", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("voice_not_found", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    const tts = new ElevenLabsTtsProvider({ apiKey: "k", voiceId: "v" });
    await expect(
      drain(tts.synthesize("Salom", { voiceId: "default", language: "uz" })),
    ).rejects.toThrow("ElevenLabs TTS 400: voice_not_found");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires a voice id", () => {
    expect(() => new ElevenLabsTtsProvider({ apiKey: "k", voiceId: "" })).toThrow(
      /VOICE_TTS_VOICE_ID/,
    );
  });
});

describe("ElevenLabs per-language voices", () => {
  it("parses a single id or a language map", () => {
    expect(parseElevenLabsVoices("abc")).toEqual({ "*": "abc" });
    expect(parseElevenLabsVoices(" uz:U1 , EN:E1 ,")).toEqual({ uz: "U1", en: "E1" });
    expect(parseElevenLabsVoices("uz:U1,*:D1")).toEqual({ uz: "U1", "*": "D1" });
  });

  it("picks the voice by the turn's language, falling back to default then first", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(new Uint8Array([1])));
    vi.stubGlobal("fetch", fetchMock);
    const tts = new ElevenLabsTtsProvider({ apiKey: "k", voiceId: "uz:UZVOICE,en:ENVOICE" });

    await drain(tts.synthesize("Salom", { voiceId: "default", language: "uz" }));
    await drain(tts.synthesize("Hello", { voiceId: "default", language: "en" }));
    await drain(tts.synthesize("Привет", { voiceId: "default", language: "ru" }));

    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls[0]).toContain("/text-to-speech/UZVOICE?");
    expect(urls[1]).toContain("/text-to-speech/ENVOICE?");
    expect(urls[2]).toContain("/text-to-speech/UZVOICE?"); // no ru/default → first listed
    expect(new ElevenLabsTtsProvider({ apiKey: "k", voiceId: "uz:U,*:D" }).voiceFor("ru")).toBe(
      "D",
    );

    // Another provider's voice name on the agent (NeuronAI "kamron") is ignored.
    await drain(tts.synthesize("Salom", { voiceId: "kamron", language: "uz" }));
    expect(String(fetchMock.mock.calls[3]![0])).toContain("/text-to-speech/UZVOICE?");
  });

  it("rejects a value with no usable id", () => {
    expect(() => new ElevenLabsTtsProvider({ apiKey: "k", voiceId: " , uz: " })).toThrow(
      /VOICE_TTS_VOICE_ID/,
    );
  });
});

describe("ElevenLabsSttProvider", () => {
  it("uploads browser opus as webm with model + language and normalizes the detected language", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        text: " Ertaga soat uchga yozilmoqchiman ",
        language_code: "uzb",
        language_probability: 0.97,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const stt = new ElevenLabsSttProvider({ apiKey: "k" });
    const out = await drain(
      stt.transcribe(
        chunks(
          { data: new Uint8Array([1, 2]), sampleRate: 48000, encoding: "opus" },
          { data: new Uint8Array([3]), sampleRate: 48000, encoding: "opus" },
        ),
        { languages: ["uz"] },
      ),
    );

    expect(out).toEqual([
      {
        transcript: "Ertaga soat uchga yozilmoqchiman",
        isFinal: true,
        confidence: 1,
        detectedLanguage: "uz",
      },
    ]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    expect(init.headers["xi-api-key"]).toBe("k");
    const form = init.body as FormData;
    expect(form.get("model_id")).toBe("scribe_v2");
    expect(form.get("language_code")).toBe("uz");
    const file = form.get("file") as File;
    expect(file.name).toBe("audio.webm");
    expect(file.type).toBe("audio/webm");
    expect(file.size).toBe(3);
  });

  it("yields nothing for silence or an empty transcript", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ text: "  ", language_code: "uz" }));
    vi.stubGlobal("fetch", fetchMock);
    const stt = new ElevenLabsSttProvider({ apiKey: "k", model: "scribe_v3" });

    expect(await drain(stt.transcribe(chunks(), { languages: [] }))).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await drain(
        stt.transcribe(chunks({ data: new Uint8Array([1]), sampleRate: 16000, encoding: "wav" }), {
          languages: [],
        }),
      ),
    ).toEqual([]);
    const form = fetchMock.mock.calls[0]![1].body as FormData;
    expect(form.get("model_id")).toBe("scribe_v3");
    expect(form.get("language_code")).toBeNull();
    expect((form.get("file") as File).name).toBe("audio.wav");
  });

  it("surfaces API errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("bad audio", { status: 422 })));
    const stt = new ElevenLabsSttProvider({ apiKey: "k" });
    await expect(
      drain(
        stt.transcribe(chunks({ data: new Uint8Array([1]), sampleRate: 16000, encoding: "wav" }), {
          languages: ["uz"],
        }),
      ),
    ).rejects.toThrow("ElevenLabs STT 422: bad audio");
  });
});

describe("ElevenLabs wiring", () => {
  it("normalizes ISO 639-3 codes", () => {
    expect(normalizeElevenLabsLanguage("uzb")).toBe("uz");
    expect(normalizeElevenLabsLanguage("RUS")).toBe("ru");
    expect(normalizeElevenLabsLanguage("en")).toBe("en");
    expect(normalizeElevenLabsLanguage(undefined)).toBeUndefined();
  });

  it("createVoiceProviders builds ElevenLabs STT/TTS next to another LLM", () => {
    const providers = createVoiceProviders({
      sttProvider: "elevenlabs",
      ttsProvider: "elevenlabs",
      llmProvider: "local",
      sttApiKey: "k",
      ttsApiKey: "k",
      ttsVoiceId: "voice123",
    });
    expect(providers.stt.name).toBe("elevenlabs-stt");
    expect(providers.tts.name).toBe("elevenlabs-tts");
  });

  it("fails fast without a key or a voice", () => {
    expect(() => createVoiceProviders({ ttsProvider: "elevenlabs", ttsVoiceId: "v" })).toThrow(
      /API key/,
    );
    expect(() => createVoiceProviders({ ttsProvider: "elevenlabs", ttsApiKey: "k" })).toThrow(
      /VOICE_TTS_VOICE_ID/,
    );
  });

  it("parses the provider env values", () => {
    expect(parseAudioProvider("elevenlabs")).toBe("elevenlabs");
    expect(parseAudioProvider("neuronai")).toBe("neuronai");
    expect(parseAudioProvider("bogus")).toBeUndefined();
    expect(parseAudioProvider(undefined)).toBeUndefined();
  });
});
