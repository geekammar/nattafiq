import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  // Suite-wide expect timeout: the dev server compiles each route on
  // first hit, which is slow on throttled CI/sandbox CPUs — the
  // 5s default flakes on whichever project hits a route first.
  // (The per-assertion 15s timeouts in b01.spec.ts are the same value.)
  expect: { timeout: 15000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "mobile-390", use: { ...devices["Pixel 5"], viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    // DEV server, not the production build — deliberate. The B01
    // journeys authenticate via the dev-fixture header, which is
    // dev-only by design: loadEnv() throws in production when
    // ALLOW_DEV_AUTH_FIXTURES=true (so healthz would 503 forever and
    // this wait would time out), and getAuthAdapter() returns the
    // Clerk adapter in production anyway. The production build itself
    // is verified separately by the CI `build` job and `pnpm build`.
    // Requires a reachable DATABASE_URL (the health endpoint fails
    // closed in production without a database); locally, run
    // `pnpm db:migrate` + `pnpm seed:test-fixtures` against a local
    // Postgres first, with ALLOW_DEV_AUTH_FIXTURES=true.
    command: "pnpm dev -p 3000",
    url: "http://localhost:3000/api/v1/healthz",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
