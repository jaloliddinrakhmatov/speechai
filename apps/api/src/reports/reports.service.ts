import { Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@ovozai/database";
import {
  REPORTS_FOLLOW_UP_LIMIT,
  type ReportBucket,
  type ReportsOverviewQuery,
  type ReportsOverviewResponse,
} from "@ovozai/contracts";
import { Problems } from "../common/problem.exception";
import { resolveOrgTimezone } from "../common/org-timezone";
import { PrismaService } from "../prisma/prisma.service";
import {
  buildHeatmap,
  buildKpi,
  fillSeries,
  ratio,
  resolveReportRange,
  sortBuckets,
  type HeatmapRow,
  type ReportRange,
  type SeriesRow,
} from "./report-math";

interface KpiRow {
  cur: boolean;
  total: number;
  answered: number;
  avg_duration: number | null;
  bookings: number;
  booked_calls: number;
  transfers: number;
  avg_quality: number | null;
  with_sentiment: number;
  negative: number;
  follow_ups: number;
}

interface DimRow {
  dim: string;
  key: string | null;
  n: number;
}

const EMPTY_KPI_ROW: Omit<KpiRow, "cur"> = {
  total: 0,
  answered: 0,
  avg_duration: null,
  bookings: 0,
  booked_calls: 0,
  transfers: 0,
  avg_quality: null,
  with_sentiment: 0,
  negative: 0,
  follow_ups: 0,
};

/** How long the "does calls.channel exist?" probe result is trusted. */
const CHANNEL_PROBE_TTL_MS = 5 * 60_000;

/**
 * Analytics for the Reports page. All aggregation happens in PostgreSQL
 * (parameterised `$queryRaw`, a handful of grouped queries, no N+1). Raw SQL
 * bypasses the Prisma tenant extension, so EVERY query filters
 * `organization_id` explicitly, and the batch runs inside `runWithOrgScope`
 * so RLS backs it up when `DATABASE_APP_URL` is configured. Local-time
 * bucketing (days, weekday×hour) uses the org's timezone in SQL:
 * `(started_at AT TIME ZONE 'UTC') AT TIME ZONE <tz>` (columns are UTC
 * `timestamp(3)`).
 */
@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);
  private channelProbe: { at: number; exists: boolean } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async overview(
    organizationId: string,
    query: ReportsOverviewQuery,
  ): Promise<ReportsOverviewResponse> {
    const timezone = await resolveOrgTimezone(this.prisma.base, organizationId);
    const resolved = resolveReportRange(query, new Date(), timezone);
    if (!resolved.ok) {
      throw Problems.validation([{ path: "from", message: resolved.error }], resolved.error);
    }
    const range = resolved.range;
    const hasChannel = await this.hasChannelColumn();

    return this.prisma.runWithOrgScope(organizationId, async (tx) => {
      const kpiRows = await this.kpiRows(tx, organizationId, range);
      const seriesRows = await this.seriesRows(tx, organizationId, range, timezone);
      const dimRows = await this.dimensionRows(tx, organizationId, range);
      const channelRows = hasChannel ? await this.channelRows(tx, organizationId, range) : null;
      const heatRows = await this.heatmapRows(tx, organizationId, range, timezone);
      const followUps = await this.followUps(tx, organizationId, range);

      const cur = { ...EMPTY_KPI_ROW, ...kpiRows.find((r) => r.cur) };
      const prev = { ...EMPTY_KPI_ROW, ...kpiRows.find((r) => !r.cur) };
      const num = (v: number | null): number | null => (v === null ? null : Number(v));
      const round1 = (v: number | null): number | null =>
        v === null ? null : Math.round(v * 10) / 10;

      const byDim = (dim: string): ReportBucket[] =>
        sortBuckets(dimRows.filter((r) => r.dim === dim));

      return {
        range: {
          from: range.from.toISOString(),
          to: range.to.toISOString(),
          timezone,
          days: range.dayKeys.length,
        },
        previousRange: { from: range.prevFrom.toISOString(), to: range.prevTo.toISOString() },
        kpis: {
          totalCalls: buildKpi(cur.total, prev.total),
          answerRate: buildKpi(ratio(cur.answered, cur.total), ratio(prev.answered, prev.total)),
          avgDurationSec: buildKpi(round1(num(cur.avg_duration)), round1(num(prev.avg_duration))),
          bookings: buildKpi(cur.bookings, prev.bookings),
          bookingConversion: buildKpi(
            ratio(cur.booked_calls, cur.total),
            ratio(prev.booked_calls, prev.total),
          ),
          transfers: buildKpi(cur.transfers, prev.transfers),
          avgQualityScore: buildKpi(round1(num(cur.avg_quality)), round1(num(prev.avg_quality))),
          negativeSentimentShare: buildKpi(
            ratio(cur.negative, cur.with_sentiment),
            ratio(prev.negative, prev.with_sentiment),
          ),
          followUpsNeeded: buildKpi(cur.follow_ups, prev.follow_ups),
        },
        series: fillSeries(range.dayKeys, seriesRows),
        distributions: {
          outcome: byDim("outcome"),
          intent: byDim("intent"),
          sentiment: byDim("sentiment"),
          language: byDim("language"),
          channel: channelRows ? sortBuckets(channelRows) : null,
        },
        heatmap: buildHeatmap(heatRows),
        followUps,
      };
    });
  }

  /** Current + previous period KPIs in one pass over [prevFrom, to). */
  private kpiRows(tx: Prisma.TransactionClient, org: string, r: ReportRange): Promise<KpiRow[]> {
    return tx.$queryRaw<KpiRow[]>`
      WITH c AS (
        SELECT c.id, c.status, c.answered_at, c.duration_sec, c.transferred_to,
               c.started_at >= (${r.from.toISOString()}::timestamptz AT TIME ZONE 'UTC') AS cur
        FROM calls c
        WHERE c.organization_id = ${org}
          AND c.started_at >= (${r.prevFrom.toISOString()}::timestamptz AT TIME ZONE 'UTC')
          AND c.started_at < (${r.to.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      )
      SELECT c.cur,
             count(*)::int AS total,
             count(*) FILTER (WHERE c.answered_at IS NOT NULL
                              OR c.status IN ('IN_PROGRESS', 'COMPLETED', 'TRANSFERRED'))::int AS answered,
             avg(c.duration_sec)::float8 AS avg_duration,
             coalesce(sum(ap.n), 0)::int AS bookings,
             count(*) FILTER (WHERE ap.n > 0)::int AS booked_calls,
             count(*) FILTER (WHERE c.status = 'TRANSFERRED' OR c.transferred_to IS NOT NULL)::int AS transfers,
             avg(ca.quality_score)::float8 AS avg_quality,
             count(ca.sentiment)::int AS with_sentiment,
             count(*) FILTER (WHERE ca.sentiment = 'NEGATIVE')::int AS negative,
             count(*) FILTER (WHERE ca.follow_up_needed)::int AS follow_ups
      FROM c
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS n FROM appointments a
        WHERE a.call_id = c.id AND a.organization_id = ${org}
      ) ap ON true
      LEFT JOIN call_analyses ca
        ON ca.call_id = c.id AND ca.organization_id = ${org} AND ca.status = 'DONE'
      GROUP BY c.cur`;
  }

  private seriesRows(
    tx: Prisma.TransactionClient,
    org: string,
    r: ReportRange,
    tz: string,
  ): Promise<SeriesRow[]> {
    return tx.$queryRaw<SeriesRow[]>`
      SELECT to_char((c.started_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day,
             count(*)::int AS calls,
             coalesce(sum(ap.n), 0)::int AS bookings,
             avg(ca.quality_score)::float8 AS avg_quality,
             count(*) FILTER (WHERE ca.sentiment = 'POSITIVE')::int AS positive,
             count(*) FILTER (WHERE ca.sentiment = 'NEUTRAL')::int AS neutral,
             count(*) FILTER (WHERE ca.sentiment = 'NEGATIVE')::int AS negative
      FROM calls c
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS n FROM appointments a
        WHERE a.call_id = c.id AND a.organization_id = ${org}
      ) ap ON true
      LEFT JOIN call_analyses ca
        ON ca.call_id = c.id AND ca.organization_id = ${org} AND ca.status = 'DONE'
      WHERE c.organization_id = ${org}
        AND c.started_at >= (${r.from.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND c.started_at < (${r.to.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      GROUP BY 1
      ORDER BY 1`;
  }

  /** Outcome / intent / sentiment (analysed calls) and language (all calls) in one round-trip. */
  private dimensionRows(
    tx: Prisma.TransactionClient,
    org: string,
    r: ReportRange,
  ): Promise<DimRow[]> {
    const from = r.from.toISOString();
    const to = r.to.toISOString();
    return tx.$queryRaw<DimRow[]>`
      WITH c AS (
        SELECT c.id, c.language FROM calls c
        WHERE c.organization_id = ${org}
          AND c.started_at >= (${from}::timestamptz AT TIME ZONE 'UTC')
          AND c.started_at < (${to}::timestamptz AT TIME ZONE 'UTC')
      ), a AS (
        SELECT ca.outcome, ca.intent, ca.sentiment FROM call_analyses ca
        JOIN c ON c.id = ca.call_id
        WHERE ca.organization_id = ${org} AND ca.status = 'DONE'
      )
      SELECT 'outcome' AS dim, outcome::text AS key, count(*)::int AS n FROM a GROUP BY 2
      UNION ALL
      SELECT 'intent', intent::text, count(*)::int FROM a GROUP BY 2
      UNION ALL
      SELECT 'sentiment', sentiment::text, count(*)::int FROM a GROUP BY 2
      UNION ALL
      SELECT 'language', language::text, count(*)::int FROM c GROUP BY 2`;
  }

  /** Only called when `calls.channel` exists (added by the multi-channel work). */
  private channelRows(
    tx: Prisma.TransactionClient,
    org: string,
    r: ReportRange,
  ): Promise<Array<{ key: string | null; n: number }>> {
    return tx.$queryRaw<Array<{ key: string | null; n: number }>>`
      SELECT c.channel::text AS key, count(*)::int AS n FROM calls c
      WHERE c.organization_id = ${org}
        AND c.started_at >= (${r.from.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND c.started_at < (${r.to.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      GROUP BY 1`;
  }

  private heatmapRows(
    tx: Prisma.TransactionClient,
    org: string,
    r: ReportRange,
    tz: string,
  ): Promise<HeatmapRow[]> {
    return tx.$queryRaw<HeatmapRow[]>`
      SELECT extract(isodow FROM l)::int AS dow, extract(hour FROM l)::int AS hour, count(*)::int AS n
      FROM (
        SELECT (c.started_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz} AS l FROM calls c
        WHERE c.organization_id = ${org}
          AND c.started_at >= (${r.from.toISOString()}::timestamptz AT TIME ZONE 'UTC')
          AND c.started_at < (${r.to.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      ) x
      GROUP BY 1, 2`;
  }

  private async followUps(
    tx: Prisma.TransactionClient,
    org: string,
    r: ReportRange,
  ): Promise<ReportsOverviewResponse["followUps"]> {
    const rows = await tx.callAnalysis.findMany({
      where: {
        organizationId: org,
        status: "DONE",
        followUpNeeded: true,
        call: { organizationId: org, startedAt: { gte: r.from, lt: r.to } },
      },
      orderBy: { call: { startedAt: "desc" } },
      take: REPORTS_FOLLOW_UP_LIMIT,
      select: {
        customerName: true,
        followUpNote: true,
        sentiment: true,
        intent: true,
        outcome: true,
        qualityScore: true,
        call: { select: { id: true, startedAt: true, fromE164: true, language: true } },
      },
    });
    return rows.map((row) => ({
      callId: row.call.id,
      startedAt: row.call.startedAt.toISOString(),
      fromE164: row.call.fromE164,
      customerName: row.customerName,
      followUpNote: row.followUpNote,
      sentiment: row.sentiment,
      intent: row.intent,
      outcome: row.outcome,
      qualityScore: row.qualityScore,
      language: row.call.language,
    }));
  }

  /** Whether `calls.channel` exists yet (schema is evolving); cached briefly. */
  private async hasChannelColumn(): Promise<boolean> {
    const now = Date.now();
    if (this.channelProbe && now - this.channelProbe.at < CHANNEL_PROBE_TTL_MS) {
      return this.channelProbe.exists;
    }
    try {
      const rows = await this.prisma.base.$queryRaw<Array<{ exists: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'calls' AND column_name = 'channel'
        ) AS exists`;
      const exists = Boolean(rows[0]?.exists);
      this.channelProbe = { at: now, exists };
      return exists;
    } catch (error) {
      this.logger.debug(`channel column probe failed: ${String(error)}`);
      return false;
    }
  }
}
