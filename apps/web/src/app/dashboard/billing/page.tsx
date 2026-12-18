"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  createSubscriptionRequestSchema,
  roleSatisfies,
  type CallMinutesQuota,
  type PlanDto,
  type SubscriptionDto,
  type UsageSummaryResponse,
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
import {
  createSubscription,
  getCallMinutesQuota,
  getSubscription,
  getUsage,
  listPlans,
} from "@/lib/billing-api";
import { describeError } from "@/lib/form";
import { formatDateTime } from "@/lib/datetime";
import { formatMoney } from "@/lib/money";
import { SelectField } from "@/components/select-field";
import { SubscriptionStatusBadge } from "@/components/subscription-status-badge";

const integerFormatter = new Intl.NumberFormat("en-US");

function formatLimitValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function PlanLimits({ limits }: { limits: PlanDto["limits"] }) {
  const entries = limits ? Object.entries(limits) : [];
  if (entries.length === 0) {
    return <span className="text-xs text-muted-foreground">No usage limits</span>;
  }
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {entries.map(([key, value]) => (
        <li key={key}>
          <span className="font-medium text-foreground">{key}</span>: {formatLimitValue(value)}
        </li>
      ))}
    </ul>
  );
}

function ChangePlanForm({
  plans,
  current,
  onChanged,
}: {
  plans: PlanDto[];
  current: SubscriptionDto | null;
  onChanged: () => void;
}) {
  const activePlans = plans.filter((plan) => plan.active);
  const [planCode, setPlanCode] = useState<string>(
    () => current?.planCode ?? activePlans[0]?.code ?? "",
  );
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const isChange = current !== null;

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setSuccess(null);

    const parsed = createSubscriptionRequestSchema.safeParse({ planCode });
    if (!parsed.success) {
      setFormError("Select a plan first.");
      return;
    }

    setSubmitting(true);
    try {
      const updated = await createSubscription(parsed.data);
      setSuccess(`This organization is now on the ${updated.planCode} plan.`);
      onChanged();
    } catch (err) {
      setFormError(describeError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{isChange ? "Change plan" : "Subscribe to a plan"}</CardTitle>
        <CardDescription>
          {isChange
            ? "Move this organization to a different plan."
            : "Choose a plan to activate billing for this organization."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form className="flex flex-col gap-4 sm:max-w-sm" onSubmit={onSubmit} noValidate>
          <SelectField
            label="Plan"
            name="planCode"
            value={planCode}
            onChange={(e) => setPlanCode(e.target.value)}
          >
            {activePlans.length === 0 ? <option value="">No plans available</option> : null}
            {activePlans.map((plan) => (
              <option key={plan.id} value={plan.code}>
                {plan.name} — {formatMoney(plan.priceCents, plan.currency)}
              </option>
            ))}
          </SelectField>
          <div>
            <Button type="submit" disabled={submitting || activePlans.length === 0}>
              {submitting ? "Saving…" : isChange ? "Change plan" : "Subscribe"}
            </Button>
          </div>
        </form>

        {formError ? <Alert variant="destructive">{formError}</Alert> : null}
        {success ? <Alert variant="success">{success}</Alert> : null}
      </CardContent>
    </Card>
  );
}

function UsageCard({ usage, loading }: { usage: UsageSummaryResponse | null; loading: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Usage</CardTitle>
        <CardDescription>
          {usage ? `Billing period ${usage.periodKey}` : "Current billing period"}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {loading && !usage ? (
          <p className="text-sm text-muted-foreground">Loading usage…</p>
        ) : !usage || usage.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No usage recorded for this period yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Metric</th>
                  <th className="px-3 py-2 font-medium">Period</th>
                  <th className="px-3 py-2 text-right font-medium">Quantity</th>
                  <th className="px-3 py-2 text-right font-medium">Raw count</th>
                </tr>
              </thead>
              <tbody>
                {usage.items.map((item) => (
                  <tr key={item.metric} className="border-b border-border last:border-0">
                    <td className="px-3 py-2 font-medium">{item.metric}</td>
                    <td className="px-3 py-2">{item.periodKey}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {integerFormatter.format(item.quantity)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {integerFormatter.format(item.rawCount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const minutesFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** Used / quota meter for the monthly call-minute cap, with the reset date and an upgrade CTA. */
function QuotaCard({ quota, canUpgrade }: { quota: CallMinutesQuota; canUpgrade: boolean }) {
  const resets = new Intl.DateTimeFormat("en-GB", {
    timeZone: quota.timezone,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(quota.resetsAt));
  const limit = quota.limitMinutes;
  const pct =
    limit && limit > 0
      ? Math.min(100, (quota.usedMinutes / limit) * 100)
      : quota.exceeded
        ? 100
        : 0;
  const near = !quota.exceeded && pct >= 80;
  const barColor = quota.exceeded ? "bg-rose-400" : near ? "bg-amber-400" : "bg-indigo-400";

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Call minutes this month</CardTitle>
            <CardDescription>
              {limit === null
                ? `Your ${quota.planCode} plan has no monthly minute cap.`
                : `Resets on ${resets} (${quota.timezone}).`}
            </CardDescription>
          </div>
          {quota.exceeded ? <Badge variant="destructive">Limit reached</Badge> : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm">
          <span className="font-display text-2xl font-semibold tabular-nums text-white">
            {minutesFormatter.format(quota.usedMinutes)}
          </span>
          <span className="text-muted-foreground">
            {limit === null ? " minutes used" : ` / ${minutesFormatter.format(limit)} minutes used`}
          </span>
        </p>
        {limit !== null ? (
          <div
            role="meter"
            aria-label="Call minutes used this month"
            aria-valuemin={0}
            aria-valuemax={limit}
            aria-valuenow={Math.min(quota.usedMinutes, limit)}
            className="h-2.5 overflow-hidden rounded-full bg-white/[0.06]"
          >
            <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
          </div>
        ) : null}
        {quota.exceeded ? (
          <Alert variant="destructive">
            New calls and test sessions are paused until {resets}. Upgrade to resume now.
          </Alert>
        ) : near ? (
          <p className="text-sm text-amber-300">
            {minutesFormatter.format(quota.remainingMinutes ?? 0)} minutes left this month.
          </p>
        ) : null}
        {limit !== null ? (
          canUpgrade ? (
            <div>
              <a
                href="#change-plan"
                className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-black transition-transform hover:-translate-y-px"
              >
                Upgrade plan →
              </a>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              Ask an organization owner to upgrade the plan.
            </p>
          )
        ) : null}
      </CardContent>
    </Card>
  );
}

export default function BillingPage() {
  const { activeRole } = useAuth();
  const isAdmin = activeRole ? roleSatisfies(activeRole, "ADMIN") : false;
  const isOwner = activeRole ? roleSatisfies(activeRole, "OWNER") : false;

  const [plans, setPlans] = useState<PlanDto[]>([]);
  const [subscription, setSubscription] = useState<SubscriptionDto | null>(null);
  const [usage, setUsage] = useState<UsageSummaryResponse | null>(null);
  const [quota, setQuota] = useState<CallMinutesQuota | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      // Plans are visible to any member; the subscription and usage are
      // ADMIN-only, so skip those calls for VIEWER/MEMBER to avoid 403s.
      const [planList, sub, usageSummary, quotaStatus] = await Promise.all([
        listPlans(),
        isAdmin ? getSubscription() : Promise.resolve(null),
        isAdmin ? getUsage() : Promise.resolve(null),
        // The meter is informative only; don't fail the page if it errors.
        getCallMinutesQuota().catch(() => null),
      ]);
      setPlans(planList);
      setQuota(quotaStatus);
      setSubscription(sub);
      setUsage(usageSummary);
    } catch (err) {
      setLoadError(describeError(err).message);
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  const reload = useCallback(() => {
    void load();
  }, [load]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-white">
          Billing &amp; usage
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Review available plans, this organization&rsquo;s subscription, and current usage.
        </p>
      </div>

      {loadError ? <Alert variant="destructive">{loadError}</Alert> : null}

      {quota ? <QuotaCard quota={quota} canUpgrade={isOwner} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>Available plans</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {loading && plans.length === 0 ? (
            <p className="text-sm text-muted-foreground">Loading plans…</p>
          ) : plans.length === 0 ? (
            <p className="text-sm text-muted-foreground">No plans are available right now.</p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {plans.map((plan) => {
                const isCurrent = subscription?.planCode === plan.code;
                return (
                  <li
                    key={plan.id}
                    className="flex flex-col gap-2 rounded-xl border border-border bg-white/[0.015] px-4 py-3 transition-colors hover:bg-white/[0.035]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{plan.name}</span>
                      {isCurrent ? <Badge variant="success">Current</Badge> : null}
                    </div>
                    <span className="text-sm text-muted-foreground">
                      {formatMoney(plan.priceCents, plan.currency)}
                    </span>
                    <PlanLimits limits={plan.limits} />
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {isAdmin ? (
        <Card>
          <CardHeader>
            <CardTitle>Current subscription</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {loading && !subscription ? (
              <p className="text-sm text-muted-foreground">Loading subscription…</p>
            ) : subscription ? (
              <div className="flex flex-col gap-2 text-sm">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{subscription.planCode}</span>
                  <SubscriptionStatusBadge status={subscription.status} />
                </div>
                <span className="text-muted-foreground">
                  Current period: {formatDateTime(subscription.currentPeriodStart)} –{" "}
                  {formatDateTime(subscription.currentPeriodEnd)}
                </span>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No active subscription.</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {isOwner && !loading ? (
        <div id="change-plan" className="scroll-mt-24">
          <ChangePlanForm plans={plans} current={subscription} onChanged={reload} />
        </div>
      ) : null}

      {isAdmin ? <UsageCard usage={usage} loading={loading} /> : null}
    </div>
  );
}
