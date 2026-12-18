import { Module } from "@nestjs/common";
import { PublicRateLimitGuard } from "./public-rate-limit.guard";
import { PublicStatsController } from "./public-stats.controller";
import { PublicStatsService } from "./public-stats.service";

@Module({
  controllers: [PublicStatsController],
  providers: [PublicStatsService, PublicRateLimitGuard],
})
export class PublicModule {}
