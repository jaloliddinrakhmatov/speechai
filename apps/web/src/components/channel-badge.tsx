import type { CallDto } from "@ovozai/contracts";

/** Telegram badge for AI-receptionist chats (`channel = TELEGRAM`); nothing for voice calls. */
export function ChannelBadge({ channel }: { channel: CallDto["channel"] }) {
  if (channel !== "TELEGRAM") return null;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-xs font-medium text-sky-300"
      title="Conversation with your Telegram bot"
    >
      <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden>
        <path d="M21.9 4.6 18.7 19.7c-.2 1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.3-5 9.2-8.3c.4-.4-.1-.6-.6-.2L6.2 13.4l-4.9-1.5c-1-.3-1.1-1 .2-1.5L20.6 3c.9-.3 1.6.2 1.3 1.6Z" />
      </svg>
      Telegram
    </span>
  );
}

/** "from → to" for calls; the customer's phone (or "Telegram customer") for chats. */
export function callTitle(call: Pick<CallDto, "channel" | "fromE164" | "toE164">): string {
  if (call.channel === "TELEGRAM") return `${call.fromE164 ?? "Telegram customer"} · chat`;
  return `${call.fromE164 ?? "Unknown"} → ${call.toE164 ?? "Unknown"}`;
}
