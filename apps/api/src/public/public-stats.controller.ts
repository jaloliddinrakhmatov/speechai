import { Controller, Get, Header, UseGuards } from "@nestjs/common";
import type { PublicStatsResponse } from "@ovozai/contracts";
import { Public } from "../common/public.decorator";
import { PublicRateLimitGuard } from "./public-rate-limit.guard";
import { PublicStatsService } from "./public-stats.service";

/** Unauthenticated, aggregate-only endpoints for the marketing site. */
@Controller("public")
@Public()
@UseGuards(PublicRateLimitGuard)
export class PublicStatsController {
  constructor(private readonly stats: PublicStatsService) {}

  @Get("stats")
  @Header("Cache-Control", "public, max-age=300, stale-while-revalidate=600")
  get(): Promise<PublicStatsResponse> {
    return this.stats.stats();
  }
}
