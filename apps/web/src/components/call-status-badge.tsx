import { Badge, type BadgeVariant } from "@ovozai/ui";
import type { CallStatus } from "@ovozai/contracts";

const STATUS_VARIANT: Record<CallStatus, BadgeVariant> = {
  QUEUED: "secondary",
  RINGING: "secondary",
  IN_PROGRESS: "default",
  COMPLETED: "success",
  FAILED: "destructive",
  NO_ANSWER: "outline",
  BUSY: "outline",
  CANCELED: "outline",
  TRANSFERRED: "default",
};

const STATUS_LABEL: Record<CallStatus, string> = {
  QUEUED: "Queued",
  RINGING: "Ringing",
  IN_PROGRESS: "In progress",
  COMPLETED: "Completed",
  FAILED: "Failed",
  NO_ANSWER: "No answer",
  BUSY: "Busy",
  CANCELED: "Canceled",
  TRANSFERRED: "Transferred",
};

/** Render a call lifecycle status as a consistently-styled pill. */
export function CallStatusBadge({ status }: { status: CallStatus }) {
  return (
    <Badge variant={STATUS_VARIANT[status]} className="gap-1.5" title={status}>
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" aria-hidden />
      {STATUS_LABEL[status]}
    </Badge>
  );
}
