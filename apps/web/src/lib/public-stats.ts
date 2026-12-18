import {
  API_ROUTES,
  publicStatsResponseSchema,
  shouldShowPublicStats,
  type PublicStatsResponse,
} from "@ovozai/contracts";
import { getApiBaseUrl } from "./api";

/** Revalidate the landing page's live numbers at most every 10 minutes. */
export const PUBLIC_STATS_REVALIDATE_SECONDS = 600;

/**
 * Server-side fetch of the platform totals for the landing page. Returns `null`
 * (and the strip is simply not rendered) when the API is down/slow, the body is
 * malformed, or the totals are below the display threshold.
 */
export async function fetchPublicStats(
  fetcher: typeof fetch = fetch,
): Promise<PublicStatsResponse | null> {
  try {
    const response = await fetcher(`${getApiBaseUrl()}${API_ROUTES.public.stats}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(2500),
      next: { revalidate: PUBLIC_STATS_REVALIDATE_SECONDS },
    } as RequestInit);
    if (!response.ok) return null;
    const parsed = publicStatsResponseSchema.safeParse(await response.json());
    if (!parsed.success || !shouldShowPublicStats(parsed.data)) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en-US");

/** 950 → "950", 12_400 → "12.4K". */
export function formatStat(value: number): string {
  return value >= 10_000 ? compact.format(value) : whole.format(value);
}
