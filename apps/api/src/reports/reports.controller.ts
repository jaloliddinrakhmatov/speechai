import { Controller, Get, Query } from "@nestjs/common";
import {
  reportsOverviewQuerySchema,
  type ReportsOverviewQuery,
  type ReportsOverviewResponse,
} from "@ovozai/contracts";
import { CurrentPrincipal } from "../common/current-principal.decorator";
import type { UserPrincipal } from "../common/principal.types";
import { Roles } from "../common/roles.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ReportsService } from "./reports.service";

@Controller("reports")
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** KPIs, daily series, distributions, heatmap and follow-ups for a period (VIEWER+). */
  @Get("overview")
  @Roles("VIEWER")
  overview(
    @CurrentPrincipal() principal: UserPrincipal,
    @Query(new ZodValidationPipe(reportsOverviewQuerySchema)) query: ReportsOverviewQuery,
  ): Promise<ReportsOverviewResponse> {
    return this.reports.overview(principal.organizationId as string, query);
  }
}
