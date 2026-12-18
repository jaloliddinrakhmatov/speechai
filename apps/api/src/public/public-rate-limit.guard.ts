import { Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Response } from "express";
import { Problems } from "../common/problem.exception";
import type { RequestWithContext } from "../common/principal.types";
import { RedisService } from "../redis/redis.service";

/**
 * Per-IP fixed-window limiter for unauthenticated public endpoints (same
 * Redis-backed, fail-open mechanism as the auth limiter). Defaults to 60
 * requests/minute; tune with PUBLIC_RATE_LIMIT_MAX / _WINDOW_SECONDS.
 */
@Injectable()
export class PublicRateLimitGuard implements CanActivate {
  constructor(
    private readonly config: ConfigService,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithContext>();
    const response = context.switchToHttp().getResponse<Response>();
    const max = Number(this.config.get("PUBLIC_RATE_LIMIT_MAX") ?? 60);
    const windowSeconds = Number(this.config.get("PUBLIC_RATE_LIMIT_WINDOW_SECONDS") ?? 60);

    const result = await this.redis.hitRateLimit(
      `public:ip:${request.ip ?? "unknown"}:${request.path}`,
      max,
      windowSeconds,
    );
    response.setHeader("RateLimit-Limit", String(max));
    response.setHeader("RateLimit-Remaining", String(result.remaining));
    response.setHeader("RateLimit-Reset", String(result.resetSeconds));
    if (!result.allowed) {
      response.setHeader("Retry-After", String(result.resetSeconds));
      throw Problems.rateLimited("Too many requests; please retry later.");
    }
    return true;
  }
}
