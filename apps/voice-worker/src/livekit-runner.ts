import type { LlmProvider, SttProvider, StorageProvider, TtsProvider } from "@ovozai/integrations";
import { CallSession } from "./call-session";
import { LiveKitTransport, type InboundFrame, type MediaIO } from "./livekit-transport";
import type { VoiceInternalClient } from "./internal-client";
import { isQuotaExceededError, languageFromPhone, playQuotaExceeded } from "./quota";
import type { AudioTransport } from "./transport";

/** 16 kHz mono is ideal for ASR; 48 kHz mono is LiveKit's native playback rate. */
const STT_RATE = 16000;
const OUT_RATE = 48000;

export interface LiveKitCallOptions {
  url: string;
  apiKey: string;
  apiSecret: string;
  /** The room the SIP/media call lives in. */
  roomName: string;
  identity?: string;
  /** Route by agent id (dev dispatch) or dialed number (SIP inbound). */
  agentId?: string;
  toE164?: string;
  fromE164?: string;
  internal: VoiceInternalClient;
  providers: { stt: SttProvider; llm: LlmProvider; tts: TtsProvider };
  storage?: StorageProvider;
  llmModel?: string;
  logger?: (message: string) => void;
}

/**
 * Join a LiveKit room, bridge its audio to a {@link CallSession}, and run one
 * call to completion. The SDK is imported dynamically so the worker builds and
 * runs without the native `@livekit/rtc-node` dependency installed; this path is
 * only reached when LiveKit is configured. Validate the SDK calls against your
 * installed version before production (see docs/SIP_INTEGRATION.md).
 */
export async function runLiveKitCall(opts: LiveKitCallOptions): Promise<void> {
  const log = opts.logger ?? (() => {});
  const rtc = await import("@livekit/rtc-node");
  const { AccessToken } = await import("livekit-server-sdk");
  const {
    Room,
    RoomEvent,
    AudioStream,
    AudioSource,
    LocalAudioTrack,
    AudioFrame,
    TrackPublishOptions,
  } = rtc;

  // Mint a join token for the agent participant. The identity MUST be unique per
  // run: LiveKit kicks the older participant when a new one joins with the same
  // identity, so a stale/duplicate worker would otherwise disconnect this call
  // (inbound stream breaks → premature caller_hangup).
  const identity = opts.identity ?? `ovozai-agent-${Date.now().toString(36)}`;
  const at = new AccessToken(opts.apiKey, opts.apiSecret, { identity, ttl: 3600 });
  at.addGrant({ roomJoin: true, room: opts.roomName, canPublish: true, canSubscribe: true });
  const token = await at.toJwt();

  const room = new Room();
  let disconnected = false;
  let resolveTrack: ((track: unknown) => void) | null = null;
  const callerTrack = new Promise<unknown>((resolve) => {
    resolveTrack = resolve;
  });

  room.on(RoomEvent.TrackSubscribed, (...args: unknown[]) => {
    // (track, publication, participant) — take the first subscribed audio track as the caller.
    if (resolveTrack) {
      log("livekit: caller track subscribed");
      resolveTrack(args[0]);
      resolveTrack = null;
    }
  });
  room.on(RoomEvent.Disconnected, () => {
    log("livekit: disconnected from room");
    disconnected = true;
  });

  await room.connect(opts.url, token, { autoSubscribe: true, dynacast: false });
  log(`livekit: connected to room ${opts.roomName}`);

  // Outbound: publish an audio source the agent speaks through.
  const source = new AudioSource(OUT_RATE, 1);
  const localTrack = LocalAudioTrack.createAudioTrack("agent-voice", source);
  await room.localParticipant?.publishTrack(localTrack, new TrackPublishOptions());

  const track = await callerTrack;

  const inbound = (async function* (): AsyncIterable<InboundFrame> {
    const stream = new AudioStream(track, STT_RATE, 1);
    for await (const frame of stream) {
      if (disconnected) break;
      yield { data: frame.data, sampleRate: frame.sampleRate ?? STT_RATE };
    }
  })();

  const io: MediaIO = {
    inbound,
    outboundSampleRate: OUT_RATE,
    capture: async (frame) => {
      await source.captureFrame(new AudioFrame(frame, OUT_RATE, 1, frame.length));
    },
    close: async () => {
      await room.disconnect().catch(() => undefined);
    },
  };

  const transport = new LiveKitTransport(io, { sttSampleRate: STT_RATE });
  const created = await createCallOrRefuse(opts, transport);
  if (!created) {
    await room.disconnect().catch(() => undefined);
    return;
  }

  const session = new CallSession({
    callId: created.callId,
    organizationId: created.organizationId,
    agent: created.agent,
    providers: opts.providers,
    internal: opts.internal,
    transport,
    storage: opts.storage,
    llmModel: opts.llmModel,
    logger: opts.logger,
  });

  try {
    await session.run();
  } finally {
    await room.disconnect().catch(() => undefined);
    log(`livekit: call ${created.callId} ended`);
  }
}

/**
 * Create the Call; when the org's monthly minute quota is used up (402
 * `quota_exceeded`), speak the polite refusal to the caller and return null so
 * the runner hangs up instead of failing silently.
 */
export async function createCallOrRefuse(
  opts: Pick<
    LiveKitCallOptions,
    "agentId" | "toE164" | "fromE164" | "internal" | "providers" | "logger"
  >,
  transport: AudioTransport,
): Promise<Awaited<ReturnType<VoiceInternalClient["createCall"]>> | null> {
  try {
    return await opts.internal.createCall({
      agentId: opts.agentId,
      toE164: opts.toE164,
      fromE164: opts.fromE164,
      direction: "INBOUND",
    });
  } catch (error) {
    if (!isQuotaExceededError(error)) throw error;
    opts.logger?.("livekit: call refused — call-minute quota exceeded");
    await playQuotaExceeded(
      transport,
      opts.providers.tts,
      languageFromPhone(opts.fromE164),
      opts.logger,
    );
    return null;
  }
}
