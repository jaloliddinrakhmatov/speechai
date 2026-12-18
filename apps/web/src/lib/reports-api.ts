import {
  API_ROUTES,
  reportsOverviewResponseSchema,
  type ReportsOverviewQuery,
  type ReportsOverviewResponse,
} from "@ovozai/contracts";
import { apiFetch } from "./api-client";

/** Build the `/reports/overview` URL with only the bounds that are set. */
export function reportsOverviewPath(query: ReportsOverviewQuery = {}): string {
  const params = new URLSearchParams();
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  const qs = params.toString();
  return qs ? `${API_ROUTES.reports.overview}?${qs}` : API_ROUTES.reports.overview;
}

/** `GET /reports/overview` — KPIs, series, distributions, heatmap, follow-ups (VIEWER+). */
export async function getReportsOverview(
  query: ReportsOverviewQuery = {},
  signal?: AbortSignal,
): Promise<ReportsOverviewResponse> {
  const data = await apiFetch(reportsOverviewPath(query), { signal });
  return reportsOverviewResponseSchema.parse(data);
}
