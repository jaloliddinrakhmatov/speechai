import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Per-package transform cache: turbo runs package test suites in parallel,
    // and the shared default (<workspace>/node_modules/.vitest-cache) races
    // (ENOTEMPTY on rmdir). Resolved relative to this package's root.
    fsModuleCachePath: "node_modules/.vitest-cache",
    environment: "node",
    include: ["src/**/*.{test,spec}.ts"],
  },
});
