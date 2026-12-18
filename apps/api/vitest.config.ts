import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// SWC transforms NestJS decorators and emits the design-type metadata that the
// DI container relies on.
export default defineConfig({
  plugins: [
    swc.vite({
      module: { type: "es6" },
      jsc: {
        target: "es2022",
        parser: { syntax: "typescript", decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        keepClassNames: true,
      },
    }),
  ],
  test: {
    // Per-package transform cache: turbo runs package test suites in parallel,
    // and the shared default (<workspace>/node_modules/.vitest-cache) races
    // (ENOTEMPTY on rmdir). Resolved relative to this package's root.
    fsModuleCachePath: "node_modules/.vitest-cache",
    globals: true,
    environment: "node",
    include: ["src/**/*.spec.ts"],
  },
});
