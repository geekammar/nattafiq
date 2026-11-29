import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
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
    // Production build smoke. Requires a reachable DATABASE_URL (the
    // health endpoint fails closed in production without a database).
    // CI provides the disposable Postgres service below; locally, run
    // `pnpm db:migrate` against a local Postgres first.
    command: "pnpm build && pnpm start -p 3000",
    url: "http://localhost:3000/api/v1/healthz",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
