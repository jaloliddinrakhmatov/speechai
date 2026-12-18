import { afterEach, describe, expect, it, vi } from "vitest";
import { ElevenLabsSttProvider, sttUploadFormat, type AudioChunk } from "@ovozai/integrations";

describe("STT upload container for Telegram voice notes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps encodings to upload containers", () => {
    expect(sttUploadFormat("ogg")).toEqual({ type: "audio/ogg", filename: "audio.ogg" });
    expect(sttUploadFormat("opus")).toEqual({ type: "audio/webm", filename: "audio.webm" });
    expect(sttUploadFormat("wav")).toEqual({ type: "audio/wav", filename: "audio.wav" });
  });

  it("ElevenLabs Scribe receives an OGG/Opus voice note as audio/ogg", async () => {
    const fetchMock = vi.fn(async (_url: string, init: { body: FormData }) => {
      const file = init.body.get("file") as File;
      expect(file.type).toBe("audio/ogg");
      expect(file.name).toBe("audio.ogg");
      return new Response(JSON.stringify({ text: "salom", language_code: "uzb" }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const stt = new ElevenLabsSttProvider({ apiKey: "test" });
    const audio = (async function* (): AsyncIterable<AudioChunk> {
      yield { data: new Uint8Array([79, 103, 103, 83]), sampleRate: 48_000, encoding: "ogg" };
    })();
    const results = [];
    for await (const r of stt.transcribe(audio, { languages: ["uz"] })) results.push(r);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results[0]).toMatchObject({ transcript: "salom", detectedLanguage: "uz" });
  });
});
