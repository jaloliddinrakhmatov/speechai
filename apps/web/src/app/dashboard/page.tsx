"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  createOrganizationRequestSchema,
  type AgentDto,
  type AppointmentDto,
  type CallDto,
} from "@ovozai/contracts";
import { Alert, Button } from "@ovozai/ui";
import { useAuth } from "@/lib/auth-context";
import { describeError, zodFieldErrors, type FieldErrors } from "@/lib/form";
import { FormField } from "@/components/form-field";
import { CallStatusBadge } from "@/components/call-status-badge";
import { listCalls } from "@/lib/calls-api";
import { listAppointments } from "@/lib/appointments-api";
import { listAgents } from "@/lib/agents-api";
import { listKnowledgeBases } from "@/lib/knowledge-api";
import { listPhoneNumbers } from "@/lib/phone-numbers-api";
import {
  ActionLink,
  EmptyState,
  PageHeader,
  SectionCard,
  SkeletonRows,
  StatCard,
} from "@/components/dashboard/primitives";
import {
  ArrowRightIcon,
  BookIcon,
  BotIcon,
  CalendarIcon,
  CheckIcon,
  HashIcon,
  PhoneIcon,
  SparkIcon,
} from "@/components/dashboard/sidebar";

const DAY_MS = 86_400_000;
const LANGUAGE_LABEL: Record<string, string> = { UZ: "O‘zbekcha", RU: "Русский", EN: "English" };

/* ------------------------------------------------------------------------- */
/* Data                                                                      */
/* ------------------------------------------------------------------------- */

interface OverviewData {
  calls: CallDto[];
  upcoming: AppointmentDto[];
  agents: AgentDto[];
  knowledgeBases: number;
  phoneNumbers: number;
}

function useOverviewData(orgId: string) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    const now = Date.now();
    // Every request starts at once — no waterfall. Each one is best-effort so
    // a single failing endpoint doesn't blank the whole overview.
    void Promise.allSettled([
      listCalls({ from: new Date(now - 14 * DAY_MS).toISOString(), limit: 100 }),
      // The API lists newest-first; a bounded window + client sort yields the
      // *soonest* upcoming appointments rather than the furthest ones.
      listAppointments({
        from: new Date(now).toISOString(),
        to: new Date(now + 60 * DAY_MS).toISOString(),
        limit: 100,
      }),
      listAgents({ limit: 100 }),
      listKnowledgeBases({ limit: 100 }),
      listPhoneNumbers({ limit: 100 }),
    ]).then(([calls, appts, agents, kbs, numbers]) => {
      if (cancelled) return;
      const failed = [calls, appts, agents, kbs, numbers].every((r) => r.status === "rejected");
      if (failed) setError("Couldn’t load your workspace data. Please retry in a moment.");
      setData({
        calls: calls.status === "fulfilled" ? calls.value.data : [],
        upcoming:
          appts.status === "fulfilled"
            ? [...appts.value.data]
                .filter((a) => a.status === "PENDING" || a.status === "CONFIRMED")
                .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
            : [],
        agents: agents.status === "fulfilled" ? agents.value.data : [],
        knowledgeBases: kbs.status === "fulfilled" ? kbs.value.data.length : 0,
        phoneNumbers: numbers.status === "fulfilled" ? numbers.value.data.length : 0,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  return { data, error };
}

/** Calls per day for the last `days` days (oldest → newest). */
function dailySeries(calls: CallDto[], days: number): number[] {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const first = start.getTime() - (days - 1) * DAY_MS;
  const buckets = new Array<number>(days).fill(0);
  for (const call of calls) {
    const idx = Math.floor((Date.parse(call.startedAt) - first) / DAY_MS);
    if (idx >= 0 && idx < days) buckets[idx] = (buckets[idx] ?? 0) + 1;
  }
  return buckets;
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function formatDuration(sec: number | null): string {
  if (sec === null) return "—";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s.toString().padStart(2, "0")}s` : `${s}s`;
}

function relativeTime(iso: string): string {
  const diff = Date.parse(iso) - Date.now();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), "minute");
  if (abs < DAY_MS) return rtf.format(Math.round(diff / 3_600_000), "hour");
  return rtf.format(Math.round(diff / DAY_MS), "day");
}

/* ------------------------------------------------------------------------- */
/* Page                                                                      */
/* ------------------------------------------------------------------------- */

export default function DashboardOverviewPage() {
  const { user, activeOrganization, memberships } = useAuth();
  const firstName = (user?.name ?? "").trim().split(/\s+/)[0] || user?.email?.split("@")[0] || "";

  if (!activeOrganization) {
    return (
      <div className="flex flex-col gap-8">
        <PageHeader
          eyebrow="Welcome to SpeechAI"
          title={<span className="text-gradient">Let’s set up your workspace</span>}
          description="Create an organization to start building your AI receptionist — you’ll be its owner."
        />
        {memberships.length === 0 ? <CreateOrganization /> : null}
      </div>
    );
  }

  return (
    <Overview
      orgId={activeOrganization.id}
      orgName={activeOrganization.name}
      firstName={firstName}
    />
  );
}

function Overview({
  orgId,
  orgName,
  firstName,
}: {
  orgId: string;
  orgName: string;
  firstName: string;
}) {
  const { data, error } = useOverviewData(orgId);
  const loading = data === null;

  const stats = useMemo(() => {
    if (!data) return null;
    const series = dailySeries(data.calls, 14);
    const last7 = series.slice(7).reduce((a, b) => a + b, 0);
    const prev7 = series.slice(0, 7).reduce((a, b) => a + b, 0);
    const handled = data.calls.filter(
      (c) => c.status === "COMPLETED" || c.status === "TRANSFERRED",
    );
    const answerRate = data.calls.length
      ? Math.round((handled.length / data.calls.length) * 100)
      : null;
    // Post-call AI analysis: average quality + booking conversion of analysed calls.
    const scored = data.calls.filter((c) => typeof c.qualityScore === "number");
    const avgQuality = scored.length
      ? Math.round(scored.reduce((sum, c) => sum + (c.qualityScore ?? 0), 0) / scored.length)
      : null;
    const analysed = data.calls.filter((c) => c.outcome && c.outcome !== "ABANDONED");
    const bookingRate = analysed.length
      ? Math.round((analysed.filter((c) => c.outcome === "BOOKED").length / analysed.length) * 100)
      : null;
    const nextWeek = data.upcoming.filter(
      (a) => Date.parse(a.startsAt) < Date.now() + 7 * DAY_MS,
    ).length;
    return {
      series,
      last7,
      delta: last7 - prev7,
      answerRate,
      avgQuality,
      bookingRate,
      nextWeek,
      activeAgents: data.agents.filter((a) => a.status === "ACTIVE").length,
    };
  }, [data]);

  const primaryAgent = data?.agents.find((a) => a.status === "ACTIVE") ?? data?.agents[0];

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        eyebrow={new Date().toLocaleDateString(undefined, {
          weekday: "long",
          day: "numeric",
          month: "long",
        })}
        title={
          <>
            {greeting()}
            {firstName ? (
              <>
                , <span className="text-gradient">{firstName}</span>
              </>
            ) : null}
          </>
        }
        description={`Here’s what your AI receptionist has been doing at ${orgName}.`}
        actions={
          <>
            <ActionLink href="/dashboard/knowledge">
              <BookIcon /> Add knowledge
            </ActionLink>
            <ActionLink
              primary
              href={
                primaryAgent ? `/dashboard/agents/${primaryAgent.id}/test` : "/dashboard/agents"
              }
            >
              <SparkIcon /> {primaryAgent ? "Talk to your agent" : "Create an agent"}
            </ActionLink>
          </>
        }
      />

      {error ? <Alert variant="destructive">{error}</Alert> : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Calls · last 7 days"
          value={stats?.last7 ?? 0}
          hint={
            stats
              ? stats.delta === 0
                ? "Same as the week before"
                : `${stats.delta > 0 ? "▲" : "▼"} ${Math.abs(stats.delta)} vs. previous 7 days`
              : undefined
          }
          icon={<PhoneIcon />}
          tone="indigo"
          series={stats?.series}
          loading={loading}
          href="/dashboard/calls"
        />
        <StatCard
          label="Handled by AI"
          value={stats?.answerRate === null || !stats ? "—" : `${stats.answerRate}%`}
          hint={
            stats && stats.avgQuality !== null
              ? `AI quality ${stats.avgQuality}/100 · ${stats.bookingRate ?? 0}% booked · 14 days`
              : "Completed or transferred · 14 days"
          }
          icon={<CheckIcon />}
          tone="emerald"
          loading={loading}
        />
        <StatCard
          label="Upcoming · next 7 days"
          value={stats?.nextWeek ?? 0}
          hint={data ? `${data.upcoming.length} booked in the next 60 days` : undefined}
          icon={<CalendarIcon />}
          tone="fuchsia"
          loading={loading}
          href="/dashboard/appointments"
        />
        <StatCard
          label="Active agents"
          value={stats ? `${stats.activeAgents}/${data?.agents.length ?? 0}` : 0}
          hint={
            data
              ? `${data.knowledgeBases} knowledge base${data.knowledgeBases === 1 ? "" : "s"}`
              : undefined
          }
          icon={<BotIcon />}
          tone="amber"
          loading={loading}
          href="/dashboard/agents"
        />
      </div>

      {data ? <SetupChecklist data={data} /> : null}

      <div className="grid gap-4 lg:grid-cols-5">
        <SectionCard
          className="lg:col-span-3"
          title="Recent calls"
          description="The latest conversations your agents handled"
          action={<SeeAll href="/dashboard/calls" />}
        >
          {loading ? (
            <SkeletonRows rows={5} />
          ) : data.calls.length === 0 ? (
            <EmptyState
              icon={<PhoneIcon />}
              title="No calls yet"
              description="Run a test call in the browser — it shows up here with a full transcript."
              action={
                <ActionLink
                  href={
                    primaryAgent ? `/dashboard/agents/${primaryAgent.id}/test` : "/dashboard/agents"
                  }
                >
                  Start a test call
                </ActionLink>
              }
            />
          ) : (
            <ul className="flex flex-col">
              {data.calls.slice(0, 6).map((call) => (
                <li key={call.id}>
                  <Link
                    href={`/dashboard/calls/${call.id}`}
                    className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-white/[0.04]"
                  >
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-500/10 text-indigo-300">
                      <PhoneIcon />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium text-white">
                        {call.fromE164 ??
                          (call.direction === "INBOUND" ? "Browser test call" : "Outbound call")}
                      </span>
                      <span className="block truncate text-xs text-white/45">
                        {relativeTime(call.startedAt)} ·{" "}
                        {LANGUAGE_LABEL[call.language] ?? call.language} ·{" "}
                        {formatDuration(call.durationSec)}
                      </span>
                    </span>
                    <CallStatusBadge status={call.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard
          className="lg:col-span-2"
          title="Upcoming appointments"
          description="Soonest first"
          action={<SeeAll href="/dashboard/appointments" />}
        >
          {loading ? (
            <SkeletonRows rows={4} />
          ) : data.upcoming.length === 0 ? (
            <EmptyState
              icon={<CalendarIcon />}
              title="Nothing booked yet"
              description="When a caller books by phone, the appointment lands here automatically."
            />
          ) : (
            <ul className="flex flex-col">
              {data.upcoming.slice(0, 5).map((appt) => {
                const start = new Date(appt.startsAt);
                return (
                  <li key={appt.id} className="flex items-center gap-3 rounded-xl px-3 py-2.5">
                    <span className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] leading-none">
                      <span className="text-[9px] font-semibold uppercase tracking-wider text-fuchsia-300">
                        {start.toLocaleDateString(undefined, { month: "short" })}
                      </span>
                      <span className="mt-0.5 text-[15px] font-semibold text-white">
                        {start.getDate()}
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium text-white">
                        {appt.title}
                      </span>
                      <span className="block truncate text-xs text-white/45">
                        {start.toLocaleTimeString(undefined, {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}{" "}
                        · {relativeTime(appt.startsAt)}
                        {appt.callId ? " · booked by AI" : ""}
                      </span>
                    </span>
                    {appt.callId ? (
                      <span className="rounded-full bg-fuchsia-500/10 px-2 py-0.5 text-[10px] font-semibold text-fuchsia-300">
                        AI
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </SectionCard>
      </div>
    </div>
  );
}

function SeeAll({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs text-white/50 transition-colors hover:bg-white/[0.06] hover:text-white"
    >
      View all <ArrowRightIcon />
    </Link>
  );
}

/* ------------------------------------------------------------------------- */
/* Setup checklist (shown until the workspace is fully set up)               */
/* ------------------------------------------------------------------------- */

function SetupChecklist({ data }: { data: OverviewData }) {
  const steps = [
    {
      done: data.agents.length > 0,
      title: "Create your AI receptionist",
      body: "Name it, pick a language and write a greeting.",
      href: "/dashboard/agents",
      icon: <BotIcon />,
    },
    {
      done: data.knowledgeBases > 0,
      title: "Teach it about your business",
      body: "Prices, hours, services — it answers from this.",
      href: "/dashboard/knowledge",
      icon: <BookIcon />,
    },
    {
      done: data.calls.length > 0,
      title: "Have a test conversation",
      body: "Talk to it in your browser in Uzbek, Russian or English.",
      href: data.agents[0] ? `/dashboard/agents/${data.agents[0].id}/test` : "/dashboard/agents",
      icon: <SparkIcon />,
    },
    {
      done: data.phoneNumbers > 0,
      title: "Connect a phone number",
      body: "Route real calls to your agent.",
      href: "/dashboard/phone-numbers",
      icon: <HashIcon />,
    },
  ];
  const completed = steps.filter((s) => s.done).length;
  if (completed === steps.length) return null;
  const pct = Math.round((completed / steps.length) * 100);

  return (
    <section className="surface ring-brand overflow-hidden p-5 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[15px] font-semibold text-white">Get your receptionist live</h2>
          <p className="mt-0.5 text-xs text-white/45">
            {completed} of {steps.length} steps done — finish setup to start answering real calls.
          </p>
        </div>
        <div className="flex items-center gap-3 sm:w-56">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[var(--lp-accent)] to-[var(--lp-accent-2)] transition-[width] duration-700"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="text-xs font-medium tabular-nums text-white/60">{pct}%</span>
        </div>
      </div>
      <ol className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {steps.map((step, i) => (
          <li key={step.title}>
            <Link
              href={step.href}
              className={`group flex h-full flex-col rounded-xl border p-4 transition-colors ${
                step.done
                  ? "border-emerald-400/15 bg-emerald-400/[0.04]"
                  : "border-white/[0.08] bg-white/[0.02] hover:border-white/15 hover:bg-white/[0.05]"
              }`}
            >
              <span className="flex items-center justify-between">
                <span
                  className={`grid h-8 w-8 place-items-center rounded-lg ${
                    step.done
                      ? "bg-emerald-400/15 text-emerald-300"
                      : "bg-white/[0.06] text-white/60"
                  }`}
                >
                  {step.done ? <CheckIcon /> : step.icon}
                </span>
                <span className="text-[11px] font-medium text-white/30">Step {i + 1}</span>
              </span>
              <span
                className={`mt-3 text-[13.5px] font-medium ${step.done ? "text-white/50 line-through decoration-white/20" : "text-white"}`}
              >
                {step.title}
              </span>
              <span className="mt-1 text-xs leading-relaxed text-white/45">{step.body}</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ------------------------------------------------------------------------- */
/* First-run: create an organization                                         */
/* ------------------------------------------------------------------------- */

function CreateOrganization() {
  const { createOrganization } = useAuth();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const parsed = createOrganizationRequestSchema.safeParse({
      name,
      ...(slug.trim() ? { slug: slug.trim() } : {}),
    });
    if (!parsed.success) {
      setFieldErrors(zodFieldErrors(parsed.error));
      return;
    }

    setSubmitting(true);
    try {
      await createOrganization(parsed.data);
    } catch (error) {
      const described = describeError(error);
      setFormError(described.message);
      setFieldErrors(described.fieldErrors);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="surface ring-brand max-w-lg p-6">
      <h2 className="text-[15px] font-semibold text-white">Create your organization</h2>
      <p className="mt-1 text-sm text-white/50">
        Usually your business name — you can change it later.
      </p>
      <form className="mt-5 flex flex-col gap-4" onSubmit={onSubmit} noValidate>
        {formError ? <Alert variant="destructive">{formError}</Alert> : null}
        <FormField
          label="Organization name"
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={fieldErrors.name}
          required
        />
        <FormField
          label="Slug"
          name="slug"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          error={fieldErrors.slug}
          placeholder="Optional — derived from the name"
        />
        <Button type="submit" disabled={submitting} className="rounded-full">
          {submitting ? "Creating…" : "Create organization"}
        </Button>
      </form>
    </section>
  );
}
