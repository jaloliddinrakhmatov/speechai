# Telegram AI receptionist

A business connects **its own** Telegram bot to SpeechAI. The bot's agent answers customers 24/7 —
text and voice messages — from the knowledge base, and books / reschedules / cancels appointments
with the same tools and rules as phone calls. Every chat shows up in **Calls** with a Telegram badge
(transcript, post-call analysis, reports).

This is separate from the platform **notification** bot (`TELEGRAM_BOT_TOKEN`, Dashboard →
Notifications), which only sends alerts to the business. That token cannot be connected here.

## For the business owner

1. In Telegram open **@BotFather**, send `/newbot`, choose a name and a username ending in `bot`.
2. Copy the token BotFather gives you (looks like `123456789:AA…`).
3. In SpeechAI open **Dashboard → Integrations → Telegram bot**, paste the token, choose the agent
   that should answer, optionally set a `/start` greeting and **Voice replies**, then **Connect bot**.
4. Open `t.me/<your_bot>` and write to it. The chat appears under **Calls** (Telegram badge).

Toggles per bot: agent, enabled/paused, voice replies, greeting. **Disconnect** removes the bot's
webhook and its stored token; past conversations stay in Calls. If the bot shows **Error** (e.g. the
token was revoked in BotFather), disconnect and connect it again with a fresh token.

What customers experience (bot texts are Uzbek Latin; the agent answers in the customer's language):

- Text questions are answered from the knowledge base; voice notes (≤ 2 min) are transcribed first.
- To book, reschedule or cancel, the bot asks the customer to share **their own** phone number with
  the "📱 Telefon raqamni yuborish" button. A contact belonging to someone else is refused. If that
  phone already belongs to a customer (e.g. they called before), the chat is linked to them so their
  existing appointments can be changed.
- "Talk to a human" → the bot gives the agent's transfer number (no live transfer in a chat).
- A chat is one conversation until it has been quiet for `TELEGRAM_IDLE_TIMEOUT_MIN` (default 30)
  minutes; then it is closed and analysed like a finished call. The next message starts a new one.
- When the organization's free-tier monthly minutes are used up, new conversations get the polite
  "please try later" message (`QUOTA_EXCEEDED_SPOKEN_MESSAGE`) in the customer's language.

## For the operator (deployment)

| Service | Variables |
| --- | --- |
| api | `SECRETS_ENCRYPTION_KEY` (**required in production**, `openssl rand -hex 32`; rotating it makes stored tokens unreadable → reconnect bots), `PUBLIC_API_URL` (public https base URL → webhook mode), optional `TELEGRAM_BOTS_POLLING=off`, `REDIS_URL` |
| voice-worker | `REDIS_URL` (same Redis as the api), optional `TELEGRAM_IDLE_TIMEOUT_MIN`, `TELEGRAM_CONCURRENCY`, `TELEGRAM_RECEPTIONIST=off` |
| jobs-worker | nothing new (it analyses the closed conversations as usual) |

How updates flow:

1. **Ingress (api).** With `PUBLIC_API_URL` set, connecting a bot calls `setWebhook` to
   `<PUBLIC_API_URL>/api/v1/telegram-bots/<id>/webhook` with a random `secret_token` (only its
   SHA-256 is stored). Telegram must reach that URL over https. Without `PUBLIC_API_URL` (local dev)
   the api long-polls each bot (`getUpdates`, offset persisted). A bot is in exactly one mode; the api
   switches existing bots at boot when `PUBLIC_API_URL` changes. Run polling on **one** api instance
   only (`TELEGRAM_BOTS_POLLING=off` on the others); a sleeping free instance cannot poll, so use a
   webhook in hosted deployments.
2. Both paths enqueue the update on the BullMQ queue `telegram-update` (job id
   `tg-<botId>-<update_id>`, so redelivered updates are dropped) and answer Telegram immediately.
3. **Conversation (voice-worker).** The worker runs the same `CallSession` as phone calls in chat
   mode. Voice notes are downloaded (`getFile`) and sent to the configured STT provider as OGG/Opus.
   Usage is metered: LLM tokens, STT seconds (voice-note length), TTS characters (voice replies).
   Chats do not count as call minutes.
4. **Restarts.** Conversations are not lost: the next message resumes the chat's open Call (the last
   40 turns are replayed into the model), and a sweep every 5 minutes closes conversations whose
   worker died, so analysis still runs.

Voice replies (when enabled, only for voice-note turns; the text reply is always sent first): the
worker does not transcode (no ffmpeg). An OGG/Opus-producing TTS is sent as a real Telegram voice
note (`sendVoice`); WAV-producing TTS (ElevenLabs, NeuronAI) is sent as an audio file
(`sendAudio`, `reply.wav`).

## Local testing

Run api + voice-worker + jobs-worker with Redis. Leave `PUBLIC_API_URL` unset (polling). To test
without Telegram, point `TELEGRAM_API_BASE_URL` (api **and** voice-worker) at a fake Bot API server
that implements `getMe`, `deleteWebhook`, `getUpdates`, `sendMessage`, `sendChatAction`, `getFile`
and `/file/bot<token>/<path>`.
