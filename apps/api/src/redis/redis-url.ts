import { Logger } from "@nestjs/common";

export const DEFAULT_REDIS_URL = "redis://localhost:6379";
const logger = new Logger("RedisUrl");
let warned = false;

/**
 * The configured REDIS_URL, or the local default when it is unset or not a
 * parseable `redis://` / `rediss://` URL. ioredis throws synchronously on an
 * unparseable URL, which would crash the whole API at boot — but the API must
 * boot without Redis (everything Redis-backed fails open), so a bad value is
 * logged once (never echoed: it may hold a password) and treated as "no Redis".
 */
export function resolveRedisUrl(raw: string | undefined): string {
  const value = raw?.trim();
  if (!value) return DEFAULT_REDIS_URL;
  try {
    const url = new URL(value);
    if (url.protocol === "redis:" || url.protocol === "rediss:") return value;
  } catch {
    // fall through
  }
  if (!warned) {
    warned = true;
    logger.error(
      "REDIS_URL is not a redis:// or rediss:// URL (expected rediss://default:<password>@<host>:6379) — running without Redis.",
    );
  }
  return DEFAULT_REDIS_URL;
}
