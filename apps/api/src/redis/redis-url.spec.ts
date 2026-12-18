import { describe, expect, it } from "vitest";
import { DEFAULT_REDIS_URL, resolveRedisUrl } from "./redis-url";

describe("resolveRedisUrl", () => {
  it("passes redis:// and rediss:// URLs through", () => {
    expect(resolveRedisUrl("rediss://default:pw@x.upstash.io:6379")).toBe(
      "rediss://default:pw@x.upstash.io:6379",
    );
    expect(resolveRedisUrl(" redis://localhost:6380 ")).toBe("redis://localhost:6380");
  });

  it("falls back instead of crashing on unset or malformed values", () => {
    expect(resolveRedisUrl(undefined)).toBe(DEFAULT_REDIS_URL);
    expect(resolveRedisUrl("redis-cli --tls -u redis://default:pw@x:6379")).toBe(DEFAULT_REDIS_URL);
    expect(resolveRedisUrl("https://x.upstash.io")).toBe(DEFAULT_REDIS_URL);
    expect(resolveRedisUrl("AbCdEf123token")).toBe(DEFAULT_REDIS_URL);
  });
});
