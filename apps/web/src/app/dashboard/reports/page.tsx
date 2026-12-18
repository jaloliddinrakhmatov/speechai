"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  REPORTS_MAX_RANGE_DAYS,
  type ReportKpi,
  type ReportsOverviewQuery,
  type ReportsOverviewResponse,
} from "@ovozai/contracts";
import { Alert, Button } from "@ovozai/ui";
import { getReportsOverview } from "@/lib/reports-api";
import { describeError } from "@/lib/form";
import { formatDateTime } from "@/lib/datetime";
import {
  daysBetweenKeys,
  describeDelta,
  formatKpiValue,
  shiftKey,
  todayKey,
  type KpiDirection,
  type KpiKind,
} from "@/lib/report-format";
import { EmptyState, PageHeader, SectionCard } from "@/components/dashboard/primitives";
import { ChartIcon } from "@/components/dashboard/sidebar";
import {
  CallsBookingsChart,
  DistributionBars,
  Heatmap,
  Legend,
  QualityChart,
  SentimentChart,
  VIZ,
} from "@/components/reports/charts";
import {
  INTENT_LABEL,
  OutcomeBadge,
  QualityScore,
  SentimentBadge,
} from "@/components/call-analysis-badges";

const DEFAULT_TZ = "Asia/Tashkent";

type Preset = "7d" | "30d" | "90d" | "custom";
const PRESET_DAYS: Record<Exclude<Preset, "custom">, number> = { "7d": 7, "30d": 30, "90d": 90 };

const OUTCOME_LABEL: Record<string, string> = {
  BOOKED: "Booked",
  RESCHEDULED: "Rescheduled",
  CANCELED: "Canceled",
  ANSWERED: "Answered",
  TRANSFERRED: "Transferred",
  UNRESOLVED: "Unresolved",
  ABANDONED: "Abandoned",
};
const SENTIMENT_LABEL: Record<string, string> = {
  POSITIVE: "Positive",
  NEUTRAL: "Neutral",
  NEGATIVE: "Negative",
};
const LANGUAGE_LABEL: Record<string, string> = { UZ: "O‘zbekcha", RU: "Русский", EN: "English" };
const CHANNEL_LABEL: Record<string, string> = {
  VOICE: "Voice",
  PHONE: "Phone",
  WEB: "Web",
  TELEGRAM: "Telegram",
};

interface KpiSpec {
  key: keyof ReportsOverviewResponse["kpis"];
  label: string;
  kind: KpiKind;
  better: KpiDirection;
}

const KPIS: KpiSpec[] = [
  { key: "totalCalls", label: "Total calls", kind: "count", better: "up" },
  { key: "answerRate", label: "Answered", kind: "rate", better: "up" },
  { key: "avgDurationSec", label: "Avg duration", kind: "duration", better: "neutral" },
  { key: "bookings", label: "Bookings", kind: "count", better: "up" },
  { key: "bookingConversion", label: "Booking conversion", kind: "rate", better: "up" },
  { key: "transfers", label: "Transfers to staff", kind: "count", better: "neutral" },
  { key: "avgQualityScore", label: "Avg quality score", kind: "score", better: "up" },
  { key: "negativeSentimentShare", label: "Negative sentiment", kind: "rate", better: "down" },
  { key: "followUpsNeeded", label: "Follow-ups needed", kind: "count", better: "down" },
];

function presetQuery(preset: Exclude<Preset, "custom">, timezone: string): ReportsOverviewQuery {
  const to = todayKey(timezone);
  return { from: shiftKey(to, 1 - PRESET_DAYS[preset]), to };
}

/* ------------------------------------------------------------------------- */

function KpiTile({ spec, kpi, loading }: { spec: KpiSpec; kpi?: ReportKpi; loading: boolean }) {
  const delta = kpi ? describeDelta(kpi, spec.kind, spec.better) : null;
  const tone =
    delta?.tone === "good"
      ? "text-emerald-300"
      : delta?.tone === "bad"
        ? "text-rose-300"
        : "text-white/45";
  const arrow = delta?.trend === "up" ? "▲" : delta?.trend === "down" ? "▼" : "";
  return (
    <div className="surface p-4">
      <p className="text-[12.5px] text-white/50">{spec.label}</p>
      {loading || !kpi ? (
        <div className="skeleton mt-2 h-7 w-16" />
      ) : (
        <p className="mt-1 font-display text-[26px] font-semibold leading-none tracking-tight text-white tabular-nums">
          {formatKpiValue(kpi.value, spec.kind)}
        </p>
      )}
      {delta && !loading ? (
        <p className={`mt-2 text-xs ${tone}`}>
          {arrow ? <span aria-hidden>{arrow} </span> : null}
          {delta.label}
          {delta.trend !== "none" ? (
            <span className="text-white/35"> vs previous period</span>
          ) : null}
          <span className="sr-only">
            {delta.tone === "good" ? " (improved)" : delta.tone === "bad" ? " (worse)" : ""}
          </span>
        </p>
      ) : null}
    </div>
  );
}

function PeriodPicker({
  preset,
  timezone,
  onPreset,
  onCustom,
}: {
  preset: Preset;
  timezone: string;
  onPreset: (p: Exclude<Preset, "custom">) => void;
  onCustom: (q: ReportsOverviewQuery) => void;
}) {
  const today = todayKey(timezone);
  const [showCustom, setShowCustom] = useState(preset === "custom");
  const [from, setFrom] = useState(shiftKey(today, -29));
  const [to, setTo] = useState(today);
  const [error, setError] = useState<string | null>(null);

  const apply = () => {
    const days = daysBetweenKeys(from, to);
    if (!from || !to || days < 1) {
      setError("Start date must be on or before the end date.");
      return;
    }
    if (days > REPORTS_MAX_RANGE_DAYS) {
      setError(`Pick at most ${REPORTS_MAX_RANGE_DAYS} days.`);
      return;
    }
    setError(null);
    onCustom({ from, to });
  };

  const btn = (active: boolean) =>
    `rounded-full px-3.5 py-1.5 text-sm transition-colors ${
      active ? "bg-white text-black" : "text-white/65 hover:bg-white/[0.06] hover:text-white"
    }`;

  return (
    <div className="flex flex-col items-end gap-2">
      <div
        role="group"
        aria-label="Report period"
        className="flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.03] p-1"
      >
        {(["7d", "30d", "90d"] as const).map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={preset === p}
            className={btn(preset === p)}
            onClick={() => {
              setShowCustom(false);
              onPreset(p);
            }}
          >
            {p}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={preset === "custom"}
          aria-expanded={showCustom}
          className={btn(preset === "custom")}
          onClick={() => setShowCustom((v) => !v)}
        >
          Custom
        </button>
      </div>
      {showCustom ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <label className="flex flex-col text-xs text-white/50">
            From
            <input
              type="date"
              value={from}
              max={today}
              onChange={(e) => setFrom(e.target.value)}
              className="mt-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1.5 text-sm text-white [color-scheme:dark]"
            />
          </label>
          <label className="flex flex-col text-xs text-white/50">
            To
            <input
              type="date"
              value={to}
              max={today}
              onChange={(e) => setTo(e.target.value)}
              className="mt-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1.5 text-sm text-white [color-scheme:dark]"
            />
          </label>
          <Button type="submit" size="sm">
            Apply
          </Button>
          {error ? (
            <p role="alert" className="w-full text-right text-xs text-rose-300">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}

function DataTable({ data }: { data: ReportsOverviewResponse }) {
  return (
    <details className="px-3 pb-3 text-xs text-white/60">
      <summary className="cursor-pointer select-none py-1 text-white/50 hover:text-white/80">
        Show data table
      </summary>
      <div className="mt-2 max-h-72 overflow-auto">
        <table className="w-full text-left tabular-nums">
          <thead className="text-white/45">
            <tr>
              <th className="py-1 pr-3 font-medium">Date</th>
              <th className="py-1 pr-3 font-medium">Calls</th>
              <th className="py-1 pr-3 font-medium">Bookings</th>
              <th className="py-1 pr-3 font-medium">Avg quality</th>
              <th className="py-1 pr-3 font-medium">Pos / Neu / Neg</th>
            </tr>
          </thead>
          <tbody>
            {data.series.map((p) => (
              <tr key={p.date} className="border-t border-white/[0.05]">
                <td className="py-1 pr-3">{p.date}</td>
                <td className="py-1 pr-3">{p.calls}</td>
                <td className="py-1 pr-3">{p.bookings}</td>
                <td className="py-1 pr-3">{p.avgQuality ?? "—"}</td>
                <td className="py-1 pr-3">
                  {p.positive} / {p.neutral} / {p.negative}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function ChartBody({ loading, children }: { loading: boolean; children: ReactNode }) {
  return loading ? (
    <div className="skeleton mx-3 mb-3 h-44" role="status" aria-label="Loading" />
  ) : (
    <>{children}</>
  );
}

/* ------------------------------------------------------------------------- */

export default function ReportsPage() {
  const [preset, setPreset] = useState<Preset>("30d");
  const [query, setQuery] = useState<ReportsOverviewQuery>({});
  const [data, setData] = useState<ReportsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const timezone = data?.range.timezone ?? DEFAULT_TZ;

  const load = useCallback(async (q: ReportsOverviewQuery, signal: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const result = await getReportsOverview(q, signal);
      if (!signal.aborted) setData(result);
    } catch (err) {
      if (!signal.aborted) setError(describeError(err).message);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(query, controller.signal);
    return () => controller.abort();
  }, [load, query]);

  const totalCalls = data?.kpis.totalCalls.value ?? 0;
  const empty = !loading && data !== null && totalCalls === 0;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Analytics"
        title="Reports"
        description={
          data
            ? `${data.range.days} day${data.range.days === 1 ? "" : "s"} · times in ${data.range.timezone} · compared with the previous ${data.range.days} days`
            : "How your AI receptionist is performing."
        }
        actions={
          <PeriodPicker
            preset={preset}
            timezone={timezone}
            onPreset={(p) => {
              setPreset(p);
              setQuery(p === "30d" ? {} : presetQuery(p, timezone));
            }}
            onCustom={(q) => {
              setPreset("custom");
              setQuery(q);
            }}
          />
        }
      />

      {error ? (
        <Alert variant="destructive">
          {error}{" "}
          <button type="button" className="underline" onClick={() => setQuery((q) => ({ ...q }))}>
            Retry
          </button>
        </Alert>
      ) : null}

      <section
        aria-label="Key metrics"
        className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5"
      >
        {KPIS.map((spec) => (
          <KpiTile key={spec.key} spec={spec} kpi={data?.kpis[spec.key]} loading={loading} />
        ))}
      </section>

      {empty ? (
        <div className="surface">
          <EmptyState
            icon={<ChartIcon />}
            title="No calls in this period"
            description="Reports fill in as your agents take calls. Try a longer period, or place a test call from an agent's Test page."
            action={
              <Link href="/dashboard/agents" className="text-sm text-indigo-300 underline">
                Go to agents
              </Link>
            }
          />
        </div>
      ) : (
        <>
          <div className="grid gap-4 xl:grid-cols-2">
            <SectionCard
              title="Calls & bookings"
              description="Calls per day, and appointments booked on them"
              action={
                <Legend
                  items={[
                    { label: "Calls", color: VIZ.calls },
                    { label: "Bookings", color: VIZ.bookings },
                  ]}
                />
              }
            >
              <ChartBody loading={loading}>
                {data ? (
                  <>
                    <CallsBookingsChart series={data.series} />
                    <DataTable data={data} />
                  </>
                ) : null}
              </ChartBody>
            </SectionCard>
            <SectionCard
              title="Quality score"
              description="Average AI quality score (0–100) of analysed calls"
            >
              <ChartBody loading={loading}>
                {data ? <QualityChart series={data.series} /> : null}
              </ChartBody>
            </SectionCard>
            <SectionCard
              title="Caller sentiment"
              description="Analysed calls per day by sentiment"
              action={
                <Legend
                  items={[
                    { label: "Positive", color: VIZ.positive },
                    { label: "Neutral", color: VIZ.neutral },
                    { label: "Negative", color: VIZ.negative },
                  ]}
                />
              }
            >
              <ChartBody loading={loading}>
                {data ? <SentimentChart series={data.series} /> : null}
              </ChartBody>
            </SectionCard>
            <SectionCard
              title="When calls come in"
              description={`Call volume by weekday and hour (${timezone})`}
            >
              <ChartBody loading={loading}>
                {data ? <Heatmap grid={data.heatmap} timezone={timezone} /> : null}
              </ChartBody>
            </SectionCard>
          </div>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <SectionCard title="Outcomes" description="How analysed calls ended">
              <ChartBody loading={loading}>
                {data ? (
                  <DistributionBars buckets={data.distributions.outcome} labels={OUTCOME_LABEL} />
                ) : null}
              </ChartBody>
            </SectionCard>
            <SectionCard title="Intents" description="What callers wanted">
              <ChartBody loading={loading}>
                {data ? (
                  <DistributionBars buckets={data.distributions.intent} labels={INTENT_LABEL} />
                ) : null}
              </ChartBody>
            </SectionCard>
            <SectionCard title="Sentiment" description="Caller mood across analysed calls">
              <ChartBody loading={loading}>
                {data ? (
                  <DistributionBars
                    buckets={data.distributions.sentiment}
                    labels={SENTIMENT_LABEL}
                  />
                ) : null}
              </ChartBody>
            </SectionCard>
            <SectionCard
              title={data?.distributions.channel ? "Languages & channels" : "Languages"}
              description="Calls by language"
            >
              <ChartBody loading={loading}>
                {data ? (
                  <>
                    <DistributionBars
                      buckets={data.distributions.language}
                      labels={LANGUAGE_LABEL}
                    />
                    {data.distributions.channel ? (
                      <>
                        <p className="px-3 pt-3 text-xs text-white/45">By channel</p>
                        <DistributionBars
                          buckets={data.distributions.channel}
                          labels={CHANNEL_LABEL}
                        />
                      </>
                    ) : null}
                  </>
                ) : null}
              </ChartBody>
            </SectionCard>
          </div>

          <SectionCard
            title="Follow-ups needed"
            description="Most recent calls the AI flagged for a human to call back"
          >
            <ChartBody loading={loading}>
              {data && data.followUps.length === 0 ? (
                <p className="px-3 py-6 text-center text-xs text-white/45">
                  Nothing to follow up on in this period.
                </p>
              ) : data ? (
                <div className="overflow-x-auto px-3 pb-3">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <thead className="text-xs text-white/45">
                      <tr>
                        <th className="py-2 pr-3 font-medium">When</th>
                        <th className="py-2 pr-3 font-medium">Caller</th>
                        <th className="py-2 pr-3 font-medium">Next step</th>
                        <th className="py-2 pr-3 font-medium">Intent</th>
                        <th className="py-2 pr-3 font-medium">Outcome</th>
                        <th className="py-2 pr-3 font-medium">Sentiment</th>
                        <th className="py-2 pr-3 font-medium">Quality</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.followUps.map((f) => (
                        <tr key={f.callId} className="border-t border-white/[0.06] align-top">
                          <td className="py-2.5 pr-3 whitespace-nowrap">
                            <Link
                              href={`/dashboard/calls/${f.callId}`}
                              className="text-indigo-300 underline-offset-2 hover:underline"
                            >
                              {formatDateTime(f.startedAt)}
                            </Link>
                          </td>
                          <td className="py-2.5 pr-3">
                            <span className="text-white/85">{f.customerName ?? "Unknown"}</span>
                            {f.fromE164 ? (
                              <span className="block text-xs text-white/40">{f.fromE164}</span>
                            ) : null}
                          </td>
                          <td className="py-2.5 pr-3 text-white/70">{f.followUpNote ?? "—"}</td>
                          <td className="py-2.5 pr-3 text-white/70">
                            {f.intent
                              ? (INTENT_LABEL[f.intent as keyof typeof INTENT_LABEL] ?? f.intent)
                              : "—"}
                          </td>
                          <td className="py-2.5 pr-3">
                            {f.outcome && f.outcome in OUTCOME_LABEL ? (
                              <OutcomeBadge
                                outcome={f.outcome as Parameters<typeof OutcomeBadge>[0]["outcome"]}
                              />
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="py-2.5 pr-3">
                            {f.sentiment && f.sentiment in SENTIMENT_LABEL ? (
                              <SentimentBadge
                                sentiment={
                                  f.sentiment as Parameters<typeof SentimentBadge>[0]["sentiment"]
                                }
                              />
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="py-2.5 pr-3">
                            {typeof f.qualityScore === "number" ? (
                              <QualityScore score={f.qualityScore} />
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </ChartBody>
          </SectionCard>
        </>
      )}
    </div>
  );
}
