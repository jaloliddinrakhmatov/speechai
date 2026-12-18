import { describe, expect, it } from "vitest";
import { reportsOverviewPath } from "./reports-api";

describe("reportsOverviewPath", () => {
  it("adds only the bounds that are set", () => {
    expect(reportsOverviewPath()).toBe("/api/v1/reports/overview");
    expect(reportsOverviewPath({ from: "2026-12-01", to: "2026-12-07" })).toBe(
      "/api/v1/reports/overview?from=2026-12-01&to=2026-12-07",
    );
    expect(reportsOverviewPath({ from: "2026-12-01" })).toBe(
      "/api/v1/reports/overview?from=2026-12-01",
    );
  });
});
