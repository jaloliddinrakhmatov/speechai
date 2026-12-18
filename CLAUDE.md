# CLAUDE.md

Guidance for Claude Code (claude.com/claude-code) working in the **SpeechAI** monorepo.

## What this is

SpeechAI is a multi-tenant, AI-powered Voice Receptionist SaaS for businesses in Uzbekistan:
AI voice agents answer phone calls in Uzbek/Russian/English, answer from a knowledge base,
book appointments, and transfer to humans. Architecture: a NestJS **modular monolith**
(`apps/api`) + a separately deployable **real-time voice worker** (`apps/voice-worker`) +
a **BullMQ jobs worker** (`apps/jobs-worker`) + a **Next.js** frontend (`apps/web`).

Current stage: **Phase 7 complete** (hardening & compliance; also Phases 1–6) — **all roadmap
phases are delivered.** Phase 7 shipped the codeable/verifiable controls (RLS, retention +
right-to-erasure, observability) and documented the infra/policy boundaries (in-country residency,
at-scale load, external pentest, SOC2 evidence) in `docs/COMPLIANCE.md`. Scope and sequencing live
in `docs/ROADMAP.md`. Full design is in `docs/` (ARCHITECTURE, DATABASE, API, VOICE_PIPELINE,
SECURITY, COMPLIANCE).

> Phases 4–5 note: the voice loop is verified via a **simulated (text-driven) call**. The parts
> that need external infra are built behind interfaces but **not exercised here**: the live
> **LiveKit** audio hop (`apps/voice-worker/src/livekit-transport.ts`), a real **SIP trunk** /
> UZ number provisioning, real **S3** (local-fs `StorageProvider` is the default), and additional
> live STT/LLM/TTS provider keys.

## Toolchain & commands

- **Package manager: pnpm 12 via Corepack.** If `pnpm` is missing: `corepack enable`
  (or into a user dir: `corepack enable --install-directory "$HOME/.local/bin" pnpm`).
- Node ≥ 20.9 (dev on 24). Versions are centralized in the **catalog** in
  `pnpm-workspace.yaml`; packages reference deps as `"catalog:"` / `"workspace:*"`.
  Add/upgrade a shared version in the catalog, not in individual package.json files.
- **Docker is optional.** `pnpm docker:up` is the convenient path, but PostgreSQL + Redis can
  come from anywhere. Docker-free local dev (macOS/Homebrew): `brew services start postgresql@17`,
  `brew install redis && brew services start redis`, then create the role/db to match
  `DATABASE_URL` (`CREATE ROLE ovozai LOGIN PASSWORD 'ovozai' SUPERUSER; CREATE DATABASE ovozai
  OWNER ovozai;`). The build/typecheck/lint/test pipeline and the API boot need no DB at all.

```bash
pnpm install                 # if it stops on build scripts: pnpm approve-builds --all
pnpm dev                     # all apps in watch mode (turbo)
pnpm build                   # build everything
pnpm typecheck               # tsc --noEmit everywhere
pnpm lint                    # eslint (flat config) everywhere
pnpm test                    # vitest unit tests
pnpm --filter @ovozai/api test:e2e   # boots the app, hits health over HTTP
pnpm docker:up               # PostgreSQL + Redis (requires Docker)
pnpm db:generate             # regenerate the Prisma client (git-ignored)
pnpm db:migrate:deploy       # apply migrations to a running DB
```

## Layout

- `apps/` — `web` (Next 16), `api` (Nest 12), `voice-worker`, `jobs-worker`.
- `packages/` — `database` (Prisma), `contracts` (zod schemas/types), `ui` (React components),
  `config` (tsconfig/eslint/prettier presets), `integrations` (STT/LLM/TTS interfaces).
- Package scope is `@ovozai/*`. Shared code: put cross-app types/validation in
  `@ovozai/contracts`, DB access types in `@ovozai/database`, UI in `@ovozai/ui`.

## Conventions

- Strict TypeScript. ESLint flat config + Prettier come from `@ovozai/config`; a package's
  `eslint.config.mjs` imports `@ovozai/config/eslint` (or `/eslint/react` for React) and its
  tsconfig extends `@ovozai/config/tsconfig/{base,library,nestjs,nextjs}.json`.
- Libraries (`contracts`, `ui`, `integrations`) build with **tsup** (ESM+CJS+d.ts).
- The API is CommonJS and builds with `nest build`. Tests use **Vitest**; the API's vitest
  config uses `unplugin-swc` so decorator metadata is emitted.
- Never hardcode secrets. `.env` is git-ignored; `.env.example` is committed. New env vars go
  in `.env.example` with a `[PHASE 1]` marker when needed now.

## Non-obvious gotchas (read before touching these areas)

- **Versions are deliberate.** TypeScript is pinned to **5.9** because `typescript-eslint`
  caps at `<6.1` (TS 7 breaks linting). Prisma is pinned to **7.10** because npm `latest`
  is an `8.0.0` release candidate. Don't "upgrade to latest" without checking peers.
- **Prisma 7 uses the driver-adapter model.** The datasource block has **no `url`**;
  CLI connection config is in `packages/database/prisma.config.ts` (which loads `.env`
  itself), and the client is constructed with `new PrismaClient({ adapter: new PrismaPg(...) })`
  (see `apps/api/src/prisma/prisma.service.ts`). The generated client lives in
  `packages/database/src/generated/` (git-ignored) — run `pnpm db:generate` after changing the
  schema. Create a migration offline with
  `prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script -o <file>`.
- **`@prisma/client-runtime-utils` is a direct dep of `@ovozai/database`** on purpose — pnpm's
  strict linking otherwise can't resolve it from the custom generated-client path at runtime.
- **pnpm gates build scripts.** Approve with `pnpm approve-builds --all`; the allowlist is the
  `allowBuilds:` map in `pnpm-workspace.yaml` (not `onlyBuiltDependencies`, not `.npmrc`).
- **tsconfig path options** (`rootDir`, `outDir`) must NOT live in the shared presets — they
  resolve relative to the preset's own location. Set them in the consuming app's tsconfig
  (e.g. `apps/api/tsconfig.build.json`).
- **The API boots without PostgreSQL/Redis.** Connections are lazy; liveness is always `200`
  and readiness reports dependencies as `down` (`503`). Keep it that way.
- **NestJS DI needs value imports** of injected classes (for decorator metadata), so
  `@typescript-eslint/consistent-type-imports` is turned off in `apps/api/eslint.config.mjs`.
  Don't convert injected constructor params to `import type`.
- **`PrismaService` exposes two clients (Phase 2).** `prisma.tenant` auto-scopes tenant-bound
  models to the active org via the Prisma extension (`src/tenancy/`), keyed off an
  `AsyncLocalStorage` context set per request by `TenantInterceptor` from the authenticated
  principal. `prisma.base` is unscoped — use it only for global models (User, Organization,
  Membership, Session, AuditLog) and bootstrap ops that precede a tenant context (login,
  invite-accept-by-token, API-key verification). On a tenant-scoped model the extension
  **forbids** `findUnique`/`update`/`delete`/`upsert` (their `where` can't carry the tenant
  filter) — use `findFirst`/`updateMany`/`deleteMany` instead. The scoped set is in
  `tenant.extension.ts` and grows as later phases add tenant tables.
- **Auth model (Phase 2).** Short-lived access JWT (HS256, `JWT_ACCESS_SECRET`) + opaque
  rotating refresh token `<sessionId>.<secret>` backed by the `Session` row (reuse of a rotated
  token revokes the session). Passwords use **argon2id**. Global guards live in `AuthModule`
  (`APP_GUARD`): `JwtAuthGuard` (skip with `@Public()`), then `RolesGuard` (`@Roles(minRole)`,
  deny-by-default, hierarchy-aware). Errors are RFC 9457 problem+json via `ProblemDetailsFilter`;
  validate input with `new ZodValidationPipe(schema)` against `@ovozai/contracts`. Redis-backed
  rate-limit + session denylist are best-effort (fail open) so the API still boots without Redis.
- **Knowledge-base embeddings (Phase 3).** Stored as `Float[]` with app-side **exact cosine**
  retrieval (see `KnowledgeService.query`), not pgvector — pgvector/HNSW is the Phase-7 scale
  upgrade. The embedding provider is pluggable (`@ovozai/integrations` `createEmbeddingProvider`);
  the default is a **local deterministic lexical embedder** (no API key). The **API and the
  jobs-worker must share the `EMBEDDING_*` env** so query and chunk vectors use the same model
  (retrieval filters chunks by `embeddingModel`). Document ingestion is async: the API creates
  the doc `PENDING` and enqueues a BullMQ job; **`apps/jobs-worker` must be running** for it to
  become `READY` (it chunks → embeds → stores chunks; retries with backoff; terminal `FAILED`).
- **Tenant-scoped models now include** Agent, AgentVersion, KnowledgeBase, KnowledgeDocument,
  KnowledgeChunk, Customer, Appointment, Call, CallEvent, Transcript, TranscriptTurn, UsageRecord,
  CallAnalysis, TelegramConnection (see `tenant.extension.ts`). Same rule: on these, use `findFirst`/`updateMany`/`deleteMany` via
  `prisma.tenant`, never `findUnique`/`update`/`delete`. Workers and the internal channel run
  outside any request, so they use the **unscoped base client with an explicit `organizationId`**.
- **Voice MVP (Phase 4).** `apps/voice-worker` runs the STT→LLM→TTS loop (`CallSession`) behind
  an `AudioTransport` interface: `SimulatedTransport` (text-driven, used for tests/the dev call)
  and `livekit-transport.ts` (the live media hop — NOT wired; needs a server + `@livekit/rtc-node`).
  Providers come from `@ovozai/integrations` `createVoiceProviders` (local default; OpenAI-compatible
  real adapters). The worker reports to the **internal channel** `/internal/v1/...` (excluded from
  the `api/v1` prefix in `main.ts`), authenticated by `InternalAuthGuard` with a service token +
  HMAC over the **raw body** (so `NestFactory.create(AppModule, { rawBody: true })` is required).
  `INTERNAL_SERVICE_TOKEN`/`INTERNAL_HMAC_SECRET` must match between api and worker. The public
  `calls` module is read-only; all call/transcript/usage writes go through `/internal/v1`. Run a
  demo: start the API, then `VOICE_DEV_CALL_AGENT_ID=<agentId>` on the voice-worker.
- **Telephony (Phase 5).** Inbound routing resolves `toE164` → `PhoneNumber` → `Agent` in the
  internal `createCall`. `transfer_call` sets the Call to `TRANSFERRED`. **Recordings** go through
  `@ovozai/integrations` `createStorageProvider` (local-fs default under a shared temp dir, so the
  worker writes and the API builds the URL — keep `STORAGE_*` identical between them; real S3 is a
  documented boundary), gated on `recordingConsent` (set when the agent has a `config.consentAnnouncement`).
  **Webhooks**: `WebhooksService.dispatch()` (base client) creates `WebhookDelivery` rows + enqueues
  the `webhook` BullMQ queue; the jobs-worker signs HMAC-SHA256 over `"<t>.<body>"` with the endpoint
  `secret` (stored recoverable, not hashed). **WER**: recorded via the internal channel (server
  computes `computeWer`), read via `/wer/summary`. **Multi-provider STT fallback**: `createFallbackStt`.
- **Billing & integrations (Phase 6).** `Plan` is global (seeded by `prisma/seed.ts`); everything
  else is tenant-scoped. **Subscriptions** go through a `PaymentProvider` (`@ovozai/integrations`
  `createPaymentProvider`; mock default, Stripe documented) and are **upserted via the base client**
  (the tenant extension forbids `upsert`). **Plan limits**: `PlanLimitsService.assertCanCreateAgent`
  (BillingModule, exported) gates agent creation; falls back to the `free` plan when no subscription.
  **Usage rollups**: `POST /billing/usage/rollup` enqueues the `usage-rollup` BullMQ queue; the
  jobs-worker aggregates `UsageRecord` → `UsageRollup` (upsert, idempotent, `rawCount` for
  reconciliation). **Calendar sync + notifications + webhooks** are best-effort side effects of
  appointment creation (both the `/appointments` path and the agent `book_appointment` tool), via
  `IntegrationsService.syncAppointmentToCalendar` / `NotificationsService.dispatch` /
  `WebhooksService.dispatch` — all use the base client with an explicit org so they work in and out
  of request context. Business providers (`createPaymentProvider`/`createCalendarProvider`/
  `createNotificationProvider`) default to mock; real adapters are documented boundaries.
- **Hardening & compliance (Phase 7).** **RLS** is defense-in-depth *behind* the Phase-2 tenant
  extension (still the primary guard). The migration `..._phase7_rls` enables RLS + a
  `tenant_isolation` policy (keyed on the GUC `app.current_org`) on all 22 tenant tables; the
  enforced role `ovozai_app` is created **out of band** by `infrastructure/rls/create-app-role.sql`
  (a superuser op — NOT in the Prisma migration, which can't/shouldn't `CREATE ROLE`). The dev app
  still connects as the owner (bypasses RLS); set `DATABASE_APP_URL` to the `ovozai_app` connection
  to activate the enforced path. `PrismaService` gains `enforced` + `runWithOrgScope(org, fn)`
  (wraps a tx in `set_config('app.current_org', …, true)`) and `rlsEnforced`. Verify RLS directly:
  `SET ROLE ovozai_app; SET app.current_org='…'; SELECT …` (foreign org → 0 rows). **Retention +
  erasure** live in `apps/api/src/compliance/` (per-org `recording/transcriptRetentionDays` on
  Organization; `POST /compliance/erasure` is synchronous + audited; `POST /compliance/retention/
  sweep` enqueues the `retention` BullMQ queue → `apps/jobs-worker` purges via `StorageProvider`
  (now has `delete`) + Prisma). **Observability**: `GET /api/v1/metrics` (Prometheus, no
  prom-client dep) via `MetricsModule` + a global `HttpMetricsInterceptor`; `LOG_FORMAT=json` swaps
  in `StructuredLogger` (per-request `requestId` via an `AsyncLocalStorage` set in the request-id
  middleware; every line PII-redacted via `common/redaction.ts`). Infra/policy items (residency
  placement, at-scale load, pentest, SOC2) are documented boundaries in `docs/COMPLIANCE.md`.
- **Real-voice / browser Test Agent (post-Phase-7).** The voice-worker now runs a **WebSocket
  gateway** (`apps/voice-worker/src/gateway.ts` + `websocket-transport.ts`, default port 8787) so a
  browser can hold a live conversation through the real `CallSession` (STT→LLM→TTS). Auth: the API
  issues a short-lived HMAC-signed ticket (`POST /agents/:id/test-session`, signed with
  `INTERNAL_HMAC_SECRET`); the worker verifies it (`verifyTestTicket`) — no auth stack in the
  worker. The dashboard **Agents → Test** page (`/dashboard/agents/[id]/test`) does type-to-talk +
  live captions + barge-in. A caller turn may carry pre-transcribed `text` (type-to-talk or
  browser STT) → `CallSession` skips server STT; or a recorded mic utterance (`caller_audio`,
  base64) → the server STT provider transcribes it. The gateway advertises `sttServer` (true when
  `VOICE_STT_PROVIDER=openai`) in its `config` message; the Test page then records the mic
  (MediaRecorder → webm/opus) instead of using browser Web Speech. **Free real STT via Groq
  Whisper** (same key as the LLM): `VOICE_STT_PROVIDER=openai` + `VOICE_STT_BASE_URL=
  https://api.groq.com/openai/v1` + `VOICE_STT_MODEL=whisper-large-v3`. **Free real path (wired +
  live-verified):** **Claude as the agent LLM** (`VOICE_LLM_PROVIDER=anthropic`, `VOICE_LLM_MODEL=claude-haiku-5-5`,
  key = `ANTHROPIC_API_KEY`; `providers-anthropic.ts`: streaming + tools, thinking disabled + effort low, no
  temperature/prefill — both 400 on Haiku 5.5; top-level `cache_control`) is now the default in local `.env`;
  Groq's free tier (~7k input tokens/min) caused 429s in chats (the OpenAI-compatible provider now retries
  429/5xx, and a Telegram chat survives a failed turn instead of ending). Previously: real **LLM via Groq** (`VOICE_LLM_PROVIDER=openai` +
  `VOICE_PROVIDER_BASE_URL=api.groq.com/openai/v1` + `VOICE_LLM_MODEL=qwen/qwen3.8-27b`; Groq
  `gpt-oss-*` return empty content — use Qwen) + the browser's **Web Speech API** for free STT/TTS
  (the Test page `🎤 Speak` + speaks replies). `CallSession` detects the caller's language per turn
  (`detectLanguage`) and drives TTS in it, so it follows mid-call Uzbek/Russian/English switches.
  `createVoiceProviders` now takes **per-modality** providers (`VOICE_STT/LLM/TTS_PROVIDER` +
  models), plus **per-modality credentials** (`VOICE_STT/LLM/TTS_API_KEY` + `_BASE_URL`), so STT/LLM/TTS
  mix freely (e.g. Groq LLM + NeuronAI TTS); the session strips `<think>…</think>` from reasoning
  models. **NeuronAI native Uzbek voice is wired**: `providers-neuronai.ts` (`VOICE_TTS_PROVIDER=neuronai`,
  `POST /tts/synthesize` → WAV, voice `kamron`), the worker streams the WAV and the gateway sends it as
  `agent_audio` (flag `serverAudio`) for the browser to play instead of its own TTS; captions come from
  the session's `onTranscript`. **ElevenLabs** is wired the same way (`providers-elevenlabs.ts`,
  `VOICE_STT/TTS_PROVIDER=elevenlabs`; TTS needs `VOICE_TTS_VOICE_ID`, model defaults to `eleven_v4_turbo` —
  live-verified to accept `language_code: uz` (`eleven_v3*` reject it with 400; the provider then retries without it); STT is Scribe `scribe_v2`); unit-tested. NeuronAI's LLM is OpenAI-compatible too (`gemma-4-26b-a4b`). LiveKit
  (SIP/telephony) stays the separate, unwired boundary. How-to: `docs/VOICE_TESTING.md`.
- **Booking robustness + concision (post-Phase-7).** The agent's appointment tools enforce a
  per-agent **booking policy** read from `agent.config.booking` — `{ timezone, slotMinutes,
  capacity, leadMinutes, hours: { mon: [["09:00","18:00"]], … } }` — parsed defensively in
  `apps/api/src/appointments/availability.ts` (pure, unit-tested; defaults Asia/Tashkent, 30-min
  slots, capacity 1, always-open). `InternalService.bookAppointment` now rejects past/out-of-hours
  slots and **never books past capacity (no double-booking)**; on a clash it returns `booked:false`
  with the nearest open alternatives (ISO + caller-language/timezone text). New internal tool routes
  `check-availability`, `reschedule-appointment`, `cancel-appointment` (reschedule/cancel default to
  the caller's soonest upcoming appointment) — **each new internal route MUST be added to the
  `setGlobalPrefix` exclude list in `apps/api/src/main.ts`**, or it inherits the `api/v1` prefix and
  the voice-worker's `/internal/v1/...` call 404s. The voice-worker exposes all four as LLM tools
  (`call-session.ts` `TOOL_SCHEMAS`). `CallSession` also appends a `STYLE_DIRECTIVE` to the system
  prompt and caps `maxTokens` so replies stay 1–2 sentences (snappier + cheaper TTS). Live-verified:
  `scratchpad/phase-voice/booking-smoke.mjs` (25 checks via the real internal channel + Postgres).
- **Post-call AI analysis (post-Phase-7).** `CallAnalysis` (tenant-scoped, 1:1 with Call, cascades)
  is created `PENDING` by `CallAnalysisService.trigger` when the internal `updateCall` reports a
  terminal status, and enqueued on the `call-analysis` BullMQ queue (`jobId = callId`, 5 s delay;
  `POST /calls/:id/analysis` re-runs with `force`). `apps/jobs-worker` (`call-analysis-processor.ts`)
  must be running; it skips DONE unless forced, marks calls with no caller speech `ABANDONED`
  without an LLM, and treats server records as ground truth for the outcome — the internal booking
  tools now append `appointment.booked|rescheduled|canceled` CallEvents (plus `call.transferred`
  and `appointments.callId`). Analyzer: `CALL_ANALYSIS_PROVIDER=anthropic|local` (default anthropic
  iff `ANTHROPIC_API_KEY`), `CALL_ANALYSIS_MODEL` (default `claude-opus-5-5`). The Anthropic adapter
  uses the official `@anthropic-ai/sdk` (`client.beta.messages.create`, structured outputs via
  `betaZodOutputFormat(callAnalysisResultSchema)`, `output_config.effort: "low"`, NO `thinking`
  field / prefill / forced `tool_choice` — all 400 on Opus 5.5; server-side refusal fallback
  `fallbacks: "default"` + beta `server-side-fallback-2026-07-01`); `stop_reason` refusal/max_tokens,
  schema-invalid output and 4xx are terminal (`CallAnalysisRejectedError` → FAILED, no retry),
  429/5xx rethrow for BullMQ backoff. The retention sweep and erasure delete analyses with transcripts.
- **Telegram notifications (post-Phase-7).** One platform bot (`TELEGRAM_BOT_TOKEN` +
  `TELEGRAM_BOT_USERNAME`; unset → "not configured", nothing sent). Per-org `TelegramConnection`
  (tenant-scoped, unique per org; stores only the SHA-256 of the one-time link code). Linking is
  webhook-free: `POST /notifications/telegram/link` → `t.me/<bot>?start=<code>`; `…/verify` polls
  `getUpdates`, links EVERY org whose pending code appears (the update stream is shared by all orgs),
  then acknowledges with `offset = max update_id + 1` — getUpdates 409s if a webhook is set on the
  bot. `NotificationsService.dispatch` fans out to `TelegramService.notifyEvent` for
  `appointment.created|rescheduled|canceled` and `call.transferred` (toggles per org); the
  jobs-worker sends `call.alert` after analysis (NEGATIVE / quality < 50 / follow-up). Both log a
  `Notification` row with `channel: TELEGRAM`. Bot client + Uzbek templates live in
  `@ovozai/integrations` `telegram.ts` (always `escapeTelegramHtml` dynamic values).
- **Reports, free-tier quota, public stats, Uzbek Cyrillic (post-Phase-7).** `GET /reports/overview`
  (`apps/api/src/reports/`) aggregates in SQL via `$queryRaw` — raw SQL bypasses the tenant extension,
  so every query filters `organization_id` explicitly and runs inside `runWithOrgScope`; local-time
  bucketing is `(started_at AT TIME ZONE 'UTC') AT TIME ZONE <tz>` (columns are UTC `timestamp(3)`;
  pass instants as ISO strings cast `::timestamptz`, never rely on the session TimeZone). There is no
  org timezone column: `common/org-timezone.ts` `resolveOrgTimezone` = first agent's
  `config.booking.timezone`, else Asia/Tashkent. The `channel` distribution is probed at runtime
  (`information_schema`), so reports work with or without `calls.channel`. **Quota**: a plan opts
  into a HARD monthly cap with `Plan.limits.callMinutesQuota` (seeded free = 60; paid plans have none
  → unlimited; `includedMinutes` is NOT a cap). `PlanLimitsService.assertWithinCallQuota` sums
  `CALL_MINUTES` UsageRecords in the org-local month and throws `402 quota_exceeded`; it gates
  `POST /agents/:id/test-session` and internal `createCall` (injected `@Optional()` so positional
  unit-test construction still works). Minutes are only reported at call end, so one in-progress call
  can overshoot. Voice channels should speak `QUOTA_EXCEEDED_SPOKEN_MESSAGE[lang]` (contracts) on that
  402. `GET /public/stats` is `@Public()`, aggregate-only (base client), in-memory cached 10 min,
  per-IP rate-limited; the landing page fetches it server-side (ISR 10 min) and only renders the strip
  above `PUBLIC_STATS_MIN_CALLS`. `uzLatinToCyrillic` / `toUzScript` live in `@ovozai/contracts`
  (`uz-script.ts`); the call-detail Latin/Кирилл toggle only converts `UZ` turns/summaries and is
  persisted per user in localStorage.
- **Telegram AI receptionist (post-Phase-7).** Distinct from the platform *notification* bot: each
  org connects its OWN bots (`TelegramBot`, tenant-scoped + RLS; token AES-256-GCM via
  `common/secret-box.ts` keyed by `SECRETS_ENCRYPTION_KEY`, AAD = org; the platform
  `TELEGRAM_BOT_TOKEN` is rejected). Ingress is the **API** (`apps/api/src/telegram-bots/`): webhook
  when `PUBLIC_API_URL` is set (public `POST /api/v1/telegram-bots/:id/webhook`, header
  `X-Telegram-Bot-Api-Secret-Token` checked in constant time against a stored SHA-256), else a
  per-bot long-poller (offset persisted as `lastUpdateId`; off under `NODE_ENV=test` /
  `TELEGRAM_BOTS_POLLING=off`). Both only enqueue BullMQ `telegram-update` (jobId
  `tg-<botId>-<update_id>` = dedup); the **voice-worker** consumes it (needs `REDIS_URL`) and runs the
  real `CallSession` in **chat mode** (`deps.chat`: no consent/CALL_MINUTES, real-time offsets,
  `gateTool`) over `TelegramChatTransport`. One chat = one `Call` (`channel = TELEGRAM`,
  `externalRef = tg:<botId>:<chatId>`), ended after `TELEGRAM_IDLE_TIMEOUT_MIN` through the normal
  `PATCH /internal/v1/calls/:id` (→ analysis). Restart-safe: `/internal/v1/telegram/conversations`
  resumes an open Call (replays ≤40 turns) or closes a stale one; a 5-min sweep closes orphans.
  Booking tools are gated until the customer shares their OWN contact (`contact.user_id ===
  from.id`). New conversations obey the free-tier quota (402 → the worker replies
  `QUOTA_EXCEEDED_SPOKEN_MESSAGE`; the browser gateway and LiveKit speak it too). Owner guide:
  `docs/TELEGRAM.md`.

## Verifying a change

Run `pnpm build && pnpm typecheck && pnpm lint && pnpm test`. For runtime checks of the API,
`pnpm --filter @ovozai/api test:e2e` boots the app without needing a database. Live DB/Redis
features need `pnpm docker:up` (Docker must be installed).
