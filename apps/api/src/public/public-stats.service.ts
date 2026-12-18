import { Injectable, Logger } from "@nestjs/common";
import type { PublicStatsResponse } from "@ovozai/contracts";
import { PrismaService } from "../prisma/prisma.service";

/** How long computed totals are served from memory. */
export const PUBLIC_STATS_TTL_MS = 10 * 60_000;

interface TotalsRow {
  calls_handled: number;
  seconds_talked: number;
  languages: number;
  appointments: number;
}

/** Shape the raw aggregate row into the public response (pure; unit-tested). */
export function toPublicStats(row: Partial<TotalsRow> | undefined, now: Date): PublicStatsResponse {
  return {
    callsHandled: Number(row?.calls_handled ?? 0),
    minutesTalked: Math.round(Number(row?.seconds_talked ?? 0) / 60),
    appointmentsBooked: Number(row?.appointments ?? 0),
    languagesServed: Number(row?.languages ?? 0),
    generatedAt: now.toISOString(),
  };
}

/**
 * Platform-wide totals for the public landing page. Aggregate-only — counts and
 * sums across all organizations, never any tenant-identifying row data — so it
 * uses the unscoped base client. Computed at most once per
 * {@link PUBLIC_STATS_TTL_MS} per API instance (in-memory cache; concurrent
 * misses share one query).
 */
@Injectable()
export class PublicStatsService {
  private readonly logger = new Logger(PublicStatsService.name);
  private cached: { at: number; value: PublicStatsResponse } | null = null;
  private inFlight: Promise<PublicStatsResponse> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async stats(now = Date.now()): Promise<PublicStatsResponse> {
    if (this.cached && now - this.cached.at < PUBLIC_STATS_TTL_MS) {
      return this.cached.value;
    }
    if (!this.inFlight) {
      this.inFlight = this.compute()
        .then((value) => {
          this.cached = { at: Date.now(), value };
          return value;
        })
        .catch((error: unknown) => {
          this.logger.warn(`public stats query failed: ${String(error)}`);
          // Serve stale numbers rather than failing the landing page.
          if (this.cached) return this.cached.value;
          throw error;
        })
        .finally(() => {
          this.inFlight = null;
        });
    }
    return this.inFlight;
  }

  private async compute(): Promise<PublicStatsResponse> {
    const rows = await this.prisma.base.$queryRaw<TotalsRow[]>`
      SELECT
        (SELECT count(*) FROM calls
          WHERE status IN ('COMPLETED', 'TRANSFERRED'))::int AS calls_handled,
        (SELECT coalesce(sum(duration_sec), 0) FROM calls
          WHERE status IN ('COMPLETED', 'TRANSFERRED'))::float8 AS seconds_talked,
        (SELECT count(DISTINCT language) FROM calls
          WHERE status IN ('COMPLETED', 'TRANSFERRED'))::int AS languages,
        (SELECT count(*) FROM appointments
          WHERE call_id IS NOT NULL AND status <> 'CANCELED')::int AS appointments`;
    return toPublicStats(rows[0], new Date());
  }
}
