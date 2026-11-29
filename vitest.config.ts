import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts"],
    exclude: ["tests/e2e/**", "node_modules/**"],
    // Integration tests need a real Postgres DATABASE_URL; they skip
    // gracefully (with a visible message) when it is unset.
    // Integration files share ONE disposable database (global counts,
    // rate-limit buckets, fixture users), so they run sequentially —
    // see the --no-file-parallelism flag on the test:db script.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
