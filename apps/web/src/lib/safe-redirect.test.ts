import { describe, expect, it } from "vitest";
import { safeNextPath } from "./safe-redirect";

const ORIGIN = "https://app.example.com";

describe("safeNextPath", () => {
  it("keeps same-origin paths with query and hash", () => {
    expect(safeNextPath("/dashboard/calls?page=2#top", ORIGIN)).toBe("/dashboard/calls?page=2#top");
  });

  it.each([null, "", "dashboard", "https://evil.com", "//evil.com", "/\\evil.com", "/\\/evil.com"])(
    "falls back to /dashboard for %s",
    (next) => {
      expect(safeNextPath(next, ORIGIN)).toBe("/dashboard");
    },
  );
});
