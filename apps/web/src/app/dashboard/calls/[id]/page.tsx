"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  roleSatisfies,
  toUzScript,
  type AppointmentDto,
  type CallAnalysisDto,
  type CallDto,
  type CallEventDto,
  type RecordingUrlResponse,
  type TranscriptDto,
  type TranscriptRole,
  type Language,
  type UzScript,
} from "@ovozai/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@ovozai/ui";
import { useAuth } from "@/lib/auth-context";
import { useUzScript } from "@/lib/uz-script";
import {
  getCall,
  getCallRecording,
  getCallTranscript,
  listCallEvents,
  rerunCallAnalysis,
} from "@/lib/calls-api";
import { listAppointments } from "@/lib/appointments-api";
import { describeError } from "@/lib/form";
import { formatDateTime, formatDuration } from "@/lib/datetime";
import { CallStatusBadge } from "@/components/call-status-badge";
import { ChannelBadge, callTitle } from "@/components/channel-badge";
import {
  INTENT_LABEL,
  OutcomeBadge,
  QualityScore,
  SentimentBadge,
} from "@/components/call-analysis-badges";

const ROLE_LABEL: Record<TranscriptRole, string> = {
  CALLER: "Caller",
  AGENT: "Agent",
  SYSTEM: "System",
  TOOL: "Tool",
};

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

function formatCost(costCents: number | null): string {
  if (costCents === null) return "—";
  return `$${(costCents / 100).toFixed(2)}`;
}

function CallMetadata({ call }: { call: CallDto }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Details</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <MetaRow label="Status">
            <CallStatusBadge status={call.status} />
          </MetaRow>
          <MetaRow label="Direction">{call.direction}</MetaRow>
          <MetaRow label="Channel">{call.channel === "TELEGRAM" ? "Telegram" : "Voice"}</MetaRow>
          <MetaRow label="Language">{call.language}</MetaRow>
          <MetaRow label="From">{call.fromE164 ?? "—"}</MetaRow>
          <MetaRow label="To">{call.toE164 ?? "—"}</MetaRow>
          <MetaRow label="Duration">{formatDuration(call.durationSec)}</MetaRow>
          <MetaRow label="Started">{formatDateTime(call.startedAt)}</MetaRow>
          <MetaRow label="Answered">{formatDateTime(call.answeredAt)}</MetaRow>
          <MetaRow label="Ended">{formatDateTime(call.endedAt)}</MetaRow>
          <MetaRow label="Ended reason">{call.endedReason ?? "—"}</MetaRow>
          <MetaRow label="Cost">{formatCost(call.costCents)}</MetaRow>
          <MetaRow label="Agent">
            {call.agentId ? (
              <Link
                href={`/dashboard/agents/${call.agentId}`}
                className="underline underline-offset-2"
              >
                View agent
              </Link>
            ) : (
              "—"
            )}
          </MetaRow>
          <MetaRow label="Customer">
            {call.customerId ? (
              <Link
                href={`/dashboard/customers/${call.customerId}`}
                className="underline underline-offset-2"
              >
                View customer
              </Link>
            ) : (
              "—"
            )}
          </MetaRow>
          <MetaRow label="External ref">{call.externalRef ?? "—"}</MetaRow>
        </dl>
      </CardContent>
    </Card>
  );
}

/** Latin / Кирилл switch for Uzbek text (transcript + AI summary). */
function ScriptToggle({ script, onChange }: { script: UzScript; onChange: (s: UzScript) => void }) {
  const option = (value: UzScript, label: string) => (
    <button
      type="button"
      aria-pressed={script === value}
      onClick={() => onChange(value)}
      className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
        script === value ? "bg-white text-black" : "text-white/60 hover:text-white"
      }`}
    >
      {label}
    </button>
  );
  return (
    <div
      role="group"
      aria-label="Uzbek script"
      title="Show Uzbek text in Latin or Cyrillic script"
      className="inline-flex items-center gap-0.5 rounded-full border border-white/10 bg-white/[0.03] p-0.5"
    >
      {option("latin", "Latin")}
      {option("cyrillic", "Кирилл")}
    </div>
  );
}

/** Poll the call while its analysis is pending (the jobs-worker runs it async). */
const ANALYSIS_POLL_MS = 4_000;
const ANALYSIS_POLL_MAX = 20;

function AnalysisPanel({
  callId,
  initial,
  canRerun,
  language,
  script,
  scriptToggle,
}: {
  callId: string;
  initial: CallAnalysisDto | null;
  canRerun: boolean;
  /** The call's language: the summary is written in it. */
  language: Language;
  script: UzScript;
  scriptToggle: ReactNode;
}) {
  const [analysis, setAnalysis] = useState<CallAnalysisDto | null>(initial);
  const [rerunning, setRerunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [polls, setPolls] = useState(0);

  const pending = analysis?.status === "PENDING";

  useEffect(() => {
    if (!pending || polls >= ANALYSIS_POLL_MAX) return;
    const timer = setTimeout(() => {
      void getCall(callId)
        .then((call) => setAnalysis(call.analysis ?? null))
        .catch(() => undefined)
        .finally(() => setPolls((n) => n + 1));
    }, ANALYSIS_POLL_MS);
    return () => clearTimeout(timer);
  }, [callId, pending, polls]);

  const onRerun = async () => {
    setError(null);
    setRerunning(true);
    try {
      const res = await rerunCallAnalysis(callId);
      setAnalysis(res.analysis);
      setPolls(0);
    } catch (err) {
      setError(describeError(err).message);
    } finally {
      setRerunning(false);
    }
  };

  const rerunButton = canRerun ? (
    <Button
      variant="outline"
      size="sm"
      disabled={rerunning || pending}
      onClick={() => void onRerun()}
    >
      {rerunning ? "Queuing…" : analysis ? "Re-run analysis" : "Analyse call"}
    </Button>
  ) : null;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>AI analysis</CardTitle>
            <CardDescription>
              Summary, intent, outcome and quality — generated after the call ends.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {language === "UZ" && analysis?.status === "DONE" ? scriptToggle : null}
            {rerunButton}
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {!analysis ? (
          <p className="text-sm text-muted-foreground">
            No analysis yet. It runs automatically when a call ends.
          </p>
        ) : analysis.status === "PENDING" ? (
          <div className="flex items-center gap-3" role="status">
            <div className="skeleton h-4 w-4 rounded-full" />
            <p className="text-sm text-muted-foreground">
              {polls >= ANALYSIS_POLL_MAX
                ? "Still analysing — refresh the page in a moment."
                : "Analysing the conversation…"}
            </p>
          </div>
        ) : analysis.status === "FAILED" ? (
          <Alert variant="destructive">
            Analysis failed{analysis.error ? `: ${analysis.error}` : "."}
          </Alert>
        ) : (
          <>
            {analysis.summary ? (
              <p className="rounded-xl border border-border bg-white/[0.02] px-4 py-3 text-sm leading-relaxed">
                {toUzScript(analysis.summary, language, script)}
              </p>
            ) : null}
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <MetaRow label="Outcome">
                {analysis.outcome ? <OutcomeBadge outcome={analysis.outcome} /> : "—"}
              </MetaRow>
              <MetaRow label="Intent">
                {analysis.intent ? INTENT_LABEL[analysis.intent] : "—"}
              </MetaRow>
              <MetaRow label="Sentiment">
                {analysis.sentiment ? <SentimentBadge sentiment={analysis.sentiment} /> : "—"}
              </MetaRow>
              <MetaRow label="Quality">
                {typeof analysis.qualityScore === "number" ? (
                  <QualityScore score={analysis.qualityScore} />
                ) : (
                  "—"
                )}
              </MetaRow>
              <MetaRow label="Customer">
                {analysis.customerName ? toUzScript(analysis.customerName, language, script) : "—"}
              </MetaRow>
              <MetaRow label="Follow-up">
                {analysis.followUpNeeded ? (
                  <span className="text-amber-300">
                    Needed
                    {analysis.followUpNote
                      ? ` — ${toUzScript(analysis.followUpNote, language, script)}`
                      : ""}
                  </span>
                ) : (
                  "Not needed"
                )}
              </MetaRow>
              <MetaRow label="Model">
                <span className="font-mono text-xs">{analysis.model ?? "—"}</span>
              </MetaRow>
              <MetaRow label="Analysed">{formatDateTime(analysis.analyzedAt)}</MetaRow>
            </dl>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function TranscriptPanel({
  callId,
  callLanguage,
  script,
  scriptToggle,
}: {
  callId: string;
  callLanguage: Language;
  script: UzScript;
  scriptToggle: ReactNode;
}) {
  const [transcript, setTranscript] = useState<TranscriptDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await getCallTranscript(callId);
        if (!cancelled) setTranscript(result);
      } catch (err) {
        if (!cancelled) setError(describeError(err).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [callId]);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Transcript</CardTitle>
            <CardDescription>What was said on the call, in order.</CardDescription>
          </div>
          {callLanguage === "UZ" || transcript?.turns.some((t) => t.language === "UZ")
            ? scriptToggle
            : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading transcript…</p>
        ) : transcript === null ? (
          <p className="text-sm text-muted-foreground">No transcript available for this call.</p>
        ) : transcript.turns.length === 0 ? (
          <p className="text-sm text-muted-foreground">The transcript has no turns yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {transcript.turns.map((turn) => (
              <li
                key={turn.id}
                className="flex flex-col gap-1 rounded-xl border border-border bg-white/[0.015] px-4 py-3 transition-colors hover:bg-white/[0.035]"
              >
                <div className="flex items-center gap-2">
                  <Badge variant="outline">{ROLE_LABEL[turn.role]}</Badge>
                  <span className="text-xs text-muted-foreground">
                    {formatDuration(turn.startMs / 1000)}
                  </span>
                </div>
                <p className="whitespace-pre-wrap text-sm">
                  {toUzScript(turn.text, turn.language ?? callLanguage, script)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function AppointmentsPanel({ callId }: { callId: string }) {
  const [appointments, setAppointments] = useState<AppointmentDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await listAppointments({ callId });
        if (!cancelled) setAppointments(result.data);
      } catch (err) {
        if (!cancelled) setError(describeError(err).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [callId]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Appointments booked on this call</CardTitle>
        <CardDescription>What the AI scheduled while handling this call.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : appointments.length === 0 ? (
          <p className="text-sm text-muted-foreground">No appointments were booked on this call.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {appointments.map((appointment) => (
              <li
                key={appointment.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-white/[0.015] px-4 py-3 transition-colors hover:bg-white/[0.035]"
              >
                <div className="flex flex-col">
                  <span className="text-sm font-medium">{appointment.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatDateTime(appointment.startsAt)}
                  </span>
                </div>
                <Badge variant="outline">{appointment.status}</Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function EventsPanel({ callId }: { callId: string }) {
  const [events, setEvents] = useState<CallEventDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor?: string) => {
      setError(null);
      try {
        const result = await listCallEvents(callId, cursor ? { cursor } : undefined);
        setEvents((prev) => (cursor ? [...prev, ...result.data] : result.data));
        setNextCursor(result.pageInfo.hasNextPage ? result.pageInfo.nextCursor : null);
      } catch (err) {
        setError(describeError(err).message);
      } finally {
        setLoading(false);
      }
    },
    [callId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Lifecycle events</CardTitle>
        <CardDescription>Every state change recorded for this call, in order.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {loading && events.length === 0 ? (
          <p className="text-sm text-muted-foreground">Loading events…</p>
        ) : events.length === 0 ? (
          <p className="text-sm text-muted-foreground">No events recorded.</p>
        ) : (
          <ol className="flex flex-col gap-2">
            {events.map((event) => (
              <li
                key={event.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-white/[0.015] px-4 py-3 transition-colors hover:bg-white/[0.035]"
              >
                <span className="text-sm font-medium">{event.type}</span>
                <span className="text-xs text-muted-foreground">
                  {formatDateTime(event.occurredAt)}
                </span>
              </li>
            ))}
          </ol>
        )}
        {nextCursor ? (
          <div>
            <Button variant="outline" size="sm" onClick={() => void load(nextCursor)}>
              Load more
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function RecordingPanel({ callId, canAccess }: { callId: string; canAccess: boolean }) {
  const [recording, setRecording] = useState<RecordingUrlResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onLoad = async () => {
    setError(null);
    setLoading(true);
    try {
      setRecording(await getCallRecording(callId));
    } catch (err) {
      setError(describeError(err).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Recording</CardTitle>
        <CardDescription>Call audio is available to administrators.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!canAccess ? (
          <p className="text-sm text-muted-foreground">
            You need the ADMIN role or higher to access recordings.
          </p>
        ) : (
          <>
            {error ? <Alert variant="destructive">{error}</Alert> : null}
            {recording === null ? (
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={loading}
                  onClick={() => void onLoad()}
                >
                  {loading ? "Loading…" : "Load recording"}
                </Button>
              </div>
            ) : recording.url === null ? (
              <p className="text-sm text-muted-foreground">Recording not available.</p>
            ) : (
              <a
                href={recording.url}
                target="_blank"
                rel="noreferrer"
                className="text-sm underline underline-offset-2"
              >
                Open recording
                {recording.expiresAt ? ` (expires ${formatDateTime(recording.expiresAt)})` : ""}
              </a>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function CallDetailPage() {
  const params = useParams<{ id: string }>();
  const callId = params.id;
  const { activeRole, user } = useAuth();
  const [script, setScript] = useUzScript(user?.id);
  const canAccessRecording = activeRole ? roleSatisfies(activeRole, "ADMIN") : false;
  const canRerunAnalysis = activeRole ? roleSatisfies(activeRole, "MEMBER") : false;

  const [call, setCall] = useState<CallDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await getCall(callId);
        if (!cancelled) setCall(result);
      } catch (err) {
        if (!cancelled) setLoadError(describeError(err).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [callId]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link href="/dashboard/calls" className="text-sm text-muted-foreground underline">
          ← Back to calls
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-white">
            {call ? callTitle(call) : "Call"}
          </h1>
          {call ? <ChannelBadge channel={call.channel} /> : null}
          {call ? <CallStatusBadge status={call.status} /> : null}
        </div>
      </div>

      {loadError ? <Alert variant="destructive">{loadError}</Alert> : null}
      {loading ? <p className="text-sm text-muted-foreground">Loading call…</p> : null}

      {call ? (
        <>
          <CallMetadata call={call} />
          <AnalysisPanel
            callId={callId}
            initial={call.analysis ?? null}
            canRerun={canRerunAnalysis}
            language={call.language}
            script={script}
            scriptToggle={<ScriptToggle script={script} onChange={setScript} />}
          />
          <TranscriptPanel
            callId={callId}
            callLanguage={call.language}
            script={script}
            scriptToggle={<ScriptToggle script={script} onChange={setScript} />}
          />
          <AppointmentsPanel callId={callId} />
          <EventsPanel callId={callId} />
          <RecordingPanel callId={callId} canAccess={canAccessRecording} />
        </>
      ) : null}
    </div>
  );
}
