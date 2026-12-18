import { Badge, type BadgeVariant } from "@ovozai/ui";
import type { CallIntent, CallOutcome, CallSentiment } from "@ovozai/contracts";

const OUTCOME: Record<CallOutcome, { label: string; variant: BadgeVariant }> = {
  BOOKED: { label: "Booked", variant: "success" },
  RESCHEDULED: { label: "Rescheduled", variant: "default" },
  CANCELED: { label: "Canceled", variant: "outline" },
  ANSWERED: { label: "Answered", variant: "secondary" },
  TRANSFERRED: { label: "Transferred", variant: "default" },
  UNRESOLVED: { label: "Unresolved", variant: "destructive" },
  ABANDONED: { label: "Abandoned", variant: "outline" },
};

const SENTIMENT: Record<CallSentiment, { label: string; dot: string }> = {
  POSITIVE: { label: "Positive", dot: "bg-emerald-400" },
  NEUTRAL: { label: "Neutral", dot: "bg-white/40" },
  NEGATIVE: { label: "Negative", dot: "bg-rose-400" },
};

export const INTENT_LABEL: Record<CallIntent, string> = {
  BOOKING: "Booking",
  PRICE_INQUIRY: "Price inquiry",
  INFO: "Information",
  RESCHEDULE: "Reschedule",
  CANCEL: "Cancel",
  COMPLAINT: "Complaint",
  OTHER: "Other",
};

export function OutcomeBadge({ outcome }: { outcome: CallOutcome }) {
  const o = OUTCOME[outcome];
  return (
    <Badge variant={o.variant} title={`AI outcome: ${o.label}`}>
      {o.label}
    </Badge>
  );
}

export function SentimentBadge({ sentiment }: { sentiment: CallSentiment }) {
  const s = SENTIMENT[sentiment];
  return (
    <Badge variant="outline" className="gap-1.5" title={`Caller sentiment: ${s.label}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} aria-hidden />
      {s.label}
    </Badge>
  );
}

/** 0–100 AI quality score as a small tinted pill. */
export function QualityScore({ score }: { score: number }) {
  const tone =
    score >= 80
      ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
      : score >= 50
        ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
        : "border-rose-400/30 bg-rose-400/10 text-rose-300";
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums ${tone}`}
      title="AI quality score (0–100)"
    >
      {score}
      <span className="ml-0.5 text-[10px] opacity-60">/100</span>
    </span>
  );
}
