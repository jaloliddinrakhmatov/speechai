import { describe, expect, it } from "vitest";
import { createWebhookEndpointRequestSchema, webhookUrlSchema } from "./webhook";
import { createOrganizationRequestSchema, isReservedSlug, slugSchema } from "./organization";

describe("webhookUrlSchema", () => {
  it("accepts https URLs and http://localhost", () => {
    expect(webhookUrlSchema.safeParse("https://hooks.example.uz/ovozai").success).toBe(true);
    expect(webhookUrlSchema.safeParse("http://localhost:4000/hook").success).toBe(true);
  });
  it("rejects non-https schemes and plain http to remote hosts", () => {
    for (const url of [
      "http://hooks.example.uz/x",
      "ftp://example.com/x",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@example.com/x",
    ]) {
      expect(webhookUrlSchema.safeParse(url).success, url).toBe(false);
    }
  });
  it("is used by the create request", () => {
    expect(
      createWebhookEndpointRequestSchema.safeParse({
        url: "gopher://x",
        events: ["call.completed"],
      }).success,
    ).toBe(false);
  });
});

describe("slugSchema", () => {
  it("rejects reserved slugs", () => {
    for (const slug of ["demo", "admin", "api", "www", "internal"]) {
      expect(slugSchema.safeParse(slug).success, slug).toBe(false);
      expect(isReservedSlug(slug)).toBe(true);
    }
    expect(createOrganizationRequestSchema.safeParse({ name: "X", slug: "demo" }).success).toBe(
      false,
    );
  });
  it("accepts ordinary slugs", () => {
    expect(slugSchema.safeParse("luxe-salon").success).toBe(true);
    expect(slugSchema.safeParse("demo-clinic").success).toBe(true);
  });
});
