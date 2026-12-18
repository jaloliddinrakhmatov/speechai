import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadVoiceWorkerConfig } from "./config";

const MANAGED = [
  "LIVEKIT_URL",
  "VOICE_WORKER_MAX_SESSIONS",
  "LOG_LEVEL",
  "VOICE_API_URL",
  "APP_API_URL",
  "VOICE_PROVIDER",
  "VOICE_PROVIDER_API_KEY",
  "VOICE_MAX_TURNS_PER_CALL",
  "INTERNAL_SERVICE_TOKEN",
  "INTERNAL_HMAC_SECRET",
  "VOICE_STT_PROVIDER",
  "VOICE_TTS_PROVIDER",
  "VOICE_STT_API_KEY",
  "VOICE_TTS_API_KEY",
  "ELEVENLABS_API_KEY",
];

describe("loadVoiceWorkerConfig", () => {
  let savedEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    savedEnv = process.env;
    process.env = { ...savedEnv };
    for (const key of MANAGED) delete process.env[key];
  });

  afterEach(() => {
    process.env = savedEnv;
  });

  it("returns defaults when env vars are unset", () => {
    const config = loadVoiceWorkerConfig();

    expect(config.livekitUrl).toBe("");
    expect(config.maxConcurrentSessions).toBe(10);
    expect(config.logLevel).toBe("info");
    expect(config.apiBaseUrl).toBe("http://localhost:3001");
    expect(config.voiceProvider).toBe("local");
  });

  it("reads values from the environment when present", () => {
    process.env.LIVEKIT_URL = "ws://localhost:7880";
    process.env.VOICE_WORKER_MAX_SESSIONS = "25";
    process.env.LOG_LEVEL = "debug";
    process.env.VOICE_API_URL = "http://api.internal:3001";
    process.env.VOICE_PROVIDER = "openai";

    const config = loadVoiceWorkerConfig();

    expect(config.livekitUrl).toBe("ws://localhost:7880");
    expect(config.maxConcurrentSessions).toBe(25);
    expect(config.logLevel).toBe("debug");
    expect(config.apiBaseUrl).toBe("http://api.internal:3001");
    expect(config.voiceProvider).toBe("openai");
  });

  it("caps caller turns at 30 by default; an explicit 0 disables the cap", () => {
    expect(loadVoiceWorkerConfig().maxTurnsPerCall).toBe(30);
    process.env.VOICE_MAX_TURNS_PER_CALL = "0";
    expect(loadVoiceWorkerConfig().maxTurnsPerCall).toBe(0);
  });

  it("refuses dev-insecure secrets in production", () => {
    process.env.NODE_ENV = "production";
    expect(() => loadVoiceWorkerConfig()).toThrow(/production/);
    process.env.INTERNAL_SERVICE_TOKEN = "a-strong-service-token-value-0123456789";
    process.env.INTERNAL_HMAC_SECRET = "a-strong-hmac-secret-value-0123456789abcdef";
    expect(() => loadVoiceWorkerConfig()).not.toThrow();
  });

  it("shares ELEVENLABS_API_KEY across modalities set to elevenlabs", () => {
    process.env.ELEVENLABS_API_KEY = "sk_shared";
    process.env.VOICE_STT_PROVIDER = "elevenlabs";
    process.env.VOICE_TTS_PROVIDER = "neuronai";
    process.env.VOICE_TTS_API_KEY = "nai_own";

    const config = loadVoiceWorkerConfig();

    expect(config.sttProvider).toBe("elevenlabs");
    expect(config.sttApiKey).toBe("sk_shared");
    expect(config.ttsApiKey).toBe("nai_own");

    process.env.VOICE_STT_API_KEY = "sk_specific";
    expect(loadVoiceWorkerConfig().sttApiKey).toBe("sk_specific");
    process.env.ELEVENLABS_API_KEY = "";
    delete process.env.VOICE_STT_API_KEY;
    expect(loadVoiceWorkerConfig().sttApiKey).toBeUndefined();
  });
});
