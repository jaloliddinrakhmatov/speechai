# SpeechAI — Voice Testing (Browser "Test Agent")

> **Status:** real-voice phase · **Last updated:** 2026-10-22
>
> How to have a real, two-way conversation with an SpeechAI agent **in the browser**,
> through the live pipeline (STT → LLM → TTS), and how to verify it. This is the
> **browser Test-Agent** path; real phone (SIP) calling is [`SIP_INTEGRATION.md`](./SIP_INTEGRATION.md),
> and provider/accuracy work is [`MULTILINGUAL_EVALUATION.md`](./MULTILINGUAL_EVALUATION.md).

## What works today vs. what needs a provider key

| Piece | State |
| --- | --- |
| Browser → voice-worker **WebSocket gateway** | ✅ real, wired, tested |
| **Ticketed auth** (API-issued, HMAC-signed, short-lived, **single-use** via `jti`) | ✅ |
| **Abuse limits** (2 MB frames, ~1.5 MB mic clip, 1000-char text, 3 queued turns, 60 s idle timeout, 30 turns/call default) | ✅ |
| Real **CallSession** (greeting, tools, transcript, lifecycle, barge-in) | ✅ |
| **Type-to-talk** conversation through the real loop | ✅ works now |
| **Real LLM** (Groq *or* NeuronAI, Uzbek) | ✅ with an API key (§5) |
| **Microphone speech-to-text** (browser Web Speech, Chrome) | ✅ free, in-browser |
| **Native Uzbek voice** (NeuronAI TTS, streamed to the browser) | ✅ with a NeuronAI key (§5) |
| **ElevenLabs voice + Scribe STT** (`eleven_v4_turbo` TTS accepts Uzbek) | ✅ wired + unit-tested; Uzbek TTS live-verified on `eleven_v4_turbo`; needs an ElevenLabs key (§5) |
| **Free spoken replies** (browser Web Speech TTS) | ✅ fallback when no TTS provider |
| Call record + transcript in the dashboard | ✅ |

The default providers are a **deterministic dev-bridge, not real speech**
(`packages/integrations/src/providers-local.ts`). Type-to-talk exercises the entire
pipeline end-to-end without keys; wiring a real STT/TTS provider turns the mic path
into a real spoken conversation.

## 1. Start the stack

Postgres + Redis must be running (Homebrew or Docker). Then:

```bash
pnpm dev            # web (3000) + api (3001) + jobs-worker + voice-worker
```

The voice-worker now starts the **Test-Agent gateway** on `ws://localhost:8787`
by default (set `VOICE_WS_PORT` to change it; the API advertises it to the browser
via `VOICE_WS_PUBLIC_URL`).

> If `pnpm dev` ever races on first boot (a shared library's type files briefly lag
> its code and the API compiles in the gap → "Failed to fetch" on the web), run the
> built output instead: `pnpm build` then, in separate shells,
> `node apps/api/dist/main.js`, `node apps/voice-worker/dist/main.js`,
> `pnpm --filter @ovozai/web dev`.

## 2. Open the dashboard & pick an agent

1. Open <http://localhost:3000>, register, and create an organization.
2. Go to **Agents**, create one (name + primary language), or use an existing agent.
   For knowledge-grounded answers, attach a **Knowledge** base with a document.

## 3. Test a real browser conversation

1. On **Agents**, click **Test** next to the agent (→ `/dashboard/agents/<id>/test`).
2. Click **Start test call**. The status badge goes **Live**, a call record is
   created (linked under the transcript), and the agent's **greeting** appears.
3. **Speak**: click **🎤 Speak** (grant mic), say something in the selected
   language; the browser transcribes it and sends it. Keep **Speak responses** on
   to hear the agent reply aloud. (Chrome recommended; quality varies by language.)
4. Or **type-to-talk**: pick a language, type what the caller would say, **Send**.
   The agent reasons (with a real LLM + tools) and responds; both sides appear as
   **live captions**. Try an Uzbek question, a booking request
   ("Ertaga soat 15:00 ga yozilmoqchiman"), or "Rahmat, xayr" to end.
5. **Interrupt (barge-in)** stops the agent mid-response; **Hang up** ends the call.
6. Open **Calls** — the session is there with its full transcript.

## 4. Verify it yourself (no browser)

The repo ships automated proof:

- **Unit/integration:** `pnpm --filter @ovozai/voice-worker test` includes a test
  that drives the gateway end-to-end over a real WebSocket (ticket → greeting →
  knowledge answer → COMPLETED) and rejects tampered/expired tickets.
- **Live:** with the stack up, the gateway path is exercised against the real API
  (ticket issue → WS session → `Call` persisted COMPLETED with a transcript).

## 5. Real speech for free (Groq LLM + browser Web Speech)

A **real** conversation with **no paid keys** is wired today:

- **LLM → Groq** (free, no credit card): a real model answers (verified live).
- **STT + TTS → the browser's free Web Speech API** (Chrome): the mic transcribes
  and the agent's replies are spoken aloud — no server audio keys needed.

Setup (one free key):

1. Get a free Groq key — [console.groq.com/keys](https://console.groq.com/keys) (email, ~30s, no card).
2. In `.env` (the voice-worker reads it):
   ```
   VOICE_LLM_PROVIDER=openai
   VOICE_PROVIDER_BASE_URL=https://api.groq.com/openai/v1
   VOICE_PROVIDER_API_KEY=gsk_...
   VOICE_LLM_MODEL=qwen/qwen3.8-27b
   ```
   (Use **`qwen/qwen3.8-27b`** — good Uzbek; Groq's `gpt-oss-*` return empty content.)
3. Restart the voice-worker. On the Test page, click **🎤 Speak** (grant mic) or type,
   and keep **Speak responses** on to hear replies.

### Native Uzbek voice via NeuronAI (recommended for Uzbek)

The browser's free TTS mangles Uzbek. **NeuronAI** provides a natural Uzbek voice
(and an OpenAI-compatible LLM) on one key. Wired end-to-end: the worker synthesizes
WAV and streams it to the browser to play (replacing the browser voice).

1. Sign up at **my.neuronai.uz → API keys**, create a key (`nai_…`). You get free
   starter credits (TTS ≈ 0.3 credits/char).
2. In `.env`:
   ```
   # LLM (NeuronAI, OpenAI-compatible) — or keep Groq for better tool-calling
   VOICE_LLM_PROVIDER=openai
   VOICE_LLM_BASE_URL=https://my.neuronai.uz/api/v1
   VOICE_LLM_API_KEY=nai_...
   VOICE_LLM_MODEL=gemma-4-26b-a4b
   # Native Uzbek TTS
   VOICE_TTS_PROVIDER=neuronai
   VOICE_TTS_BASE_URL=https://my.neuronai.uz/api/v1
   VOICE_TTS_API_KEY=nai_...
   VOICE_TTS_MODEL=kamron      # uz: kamron, madina, saodat, kamola, muhriddin
   ```
3. Restart the voice-worker. The Test page shows **🔊 Native voice** and plays
   NeuronAI's audio; the browser's own TTS is disabled.

> Tool-calling (booking/knowledge) is more reliable on Groq's `qwen` than NeuronAI's
> `gemma` — a common setup is **Groq LLM + NeuronAI TTS** (per-modality keys).
> For STT quality, add a server STT provider later. See
> [`MULTILINGUAL_EVALUATION.md`](./MULTILINGUAL_EVALUATION.md).

### ElevenLabs voice + speech-to-text (alternative to NeuronAI)

`VOICE_STT_PROVIDER=elevenlabs` / `VOICE_TTS_PROVIDER=elevenlabs` use ElevenLabs
(`packages/integrations/src/providers-elevenlabs.ts`). Mix freely with the other
providers, e.g. NeuronAI STT + ElevenLabs TTS, or ElevenLabs for both + Groq LLM.

```
# TTS: WAV 24 kHz, streamed to the browser like NeuronAI's audio
ELEVENLABS_API_KEY=sk_...           # elevenlabs.io → Developers → API keys; one key
                                    # for STT + TTS (VOICE_STT/TTS_API_KEY override it)
VOICE_TTS_PROVIDER=elevenlabs
VOICE_TTS_VOICE_ID=uz:<id>,en:<id>  # required: one voice id, or one per language
                                    # (unlisted language → `*:<id>` default, else the first)
VOICE_TTS_MODEL=eleven_v4_turbo     # default (real-time). Live-verified to accept
                                    # language_code "uz" (as does eleven_v4); eleven_v3 /
                                    # eleven_v3_conversational return 400 unsupported_language
                                    # (the worker then retries without language_code)
# STT: Scribe (browser mic webm/opus or wav)
VOICE_STT_PROVIDER=elevenlabs
VOICE_STT_MODEL=scribe_v2           # default
# Optional data-residency host, e.g. https://api.eu.residency.elevenlabs.io
# VOICE_TTS_BASE_URL= / VOICE_STT_BASE_URL=
```

Unlike NeuronAI, `VOICE_TTS_MODEL` is the **model** and the voice is a separate
`VOICE_TTS_VOICE_ID`. The worker sends the caller's language as `language_code`
each turn, and maps Scribe's ISO 639-3 codes (`uzb`) back to `uz`. ElevenLabs bills
TTS per character and STT per audio second; there is no fallback on errors other
than the existing one (a TTS failure falls back to the browser voice).

## 6. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| "Failed to fetch" creating the test session | API (3001) not up — see §1 dev-watch note. |
| "WebSocket connection error" | voice-worker gateway not running, or `VOICE_WS_PUBLIC_URL` / `VOICE_WS_PORT` mismatch. |
| "invalid or expired ticket" | Ticket older than `VOICE_TEST_SESSION_TTL_SECONDS` (default 120s) — click Start again; or `INTERNAL_HMAC_SECRET` differs between api and voice-worker. |
| "ticket already used" | Tickets are single-use — each Start must mint a new one (`POST /agents/:id/test-session`). |
| "session ended after inactivity" | No caller input for 60 s after the agent finished speaking. Start again. |
| Agent gives a generic answer | No knowledge base attached to the agent, or ingestion hasn't finished (jobs-worker running?). |
| Mic button does nothing | Browser denied permission; live STT also needs a real provider (§5). |
