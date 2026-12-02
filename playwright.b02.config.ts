import { defineConfig, devices } from "@playwright/test";

/**
 * B02 e2e config — LOCAL dev server only, against a disposable
 * database. Run with the test env inline, e.g.:
 *
 *   DATABASE_URL='postgres://root:verify-only-local@127.0.0.1:5432/nattafiq_b02_b' \
 *   MIGRATION_DATABASE_URL='postgres://root:verify-only-local@127.0.0.1:5432/nattafiq_b02_b' \
 *   ALLOW_DEV_AUTH_FIXTURES=true \
 *   FEATURE_PRIVATE_EXTERNAL_PAYMENT=true \
 *   PAYMENT_INSTRUCTIONS_KEY_V1='<44-char base64 from 32 random bytes>' \
 *   pnpm playwright test --config playwright.b02.config.ts
 *
 * Port: PLAYWRIGHT_PORT (default 3102, workstream B's port). Each
 * workstream runs its own dev server + disposable DB on its own port
 * (D uses 3104 / nattafiq_b02_d). PLAYWRIGHT_BASE_URL overrides the
 * base URL directly. The webServer reuses an already-running server
 * on the same port, so start the dev server manually first when
 * verifying one spec alone.
 *
 * NOTE — no Clerk keys here, deliberately. With any Clerk publishable
 * key set, the Clerk middleware performs its dev-browser handshake on
 * every browser navigation (307 to https://<instance>.clerk.accounts.dev
 * /v1/client/handshake), which is unreachable from this sandbox (no
 * internet) — every page.goto fails before the app loads. Without keys
 * the middleware is a passthrough (src/middleware.ts) and the layout
 * renders without <ClerkProvider> (src/app/layout.tsx), while the
 * DevFixtureAdapter serves auth from the x-dev-fixture header
 * (src/infra/auth). That is the app's own key-less fallback, not a
 * test hack. CI e2e-c (internet) provides real Clerk keys instead.
 *
 * The spec also runs under the default config (CI e2e-c job) — it is
 * baseURL-agnostic and seeds its own data; only the server env above
 * must be provided by the runner.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  // All B02 specs (confirmation, payments, notifications, PWA) plus
  // the B02-repair specs (b02r-*): the repair specs are part of the
  // same family and share this config's 30s expect timeout, single
  // worker, and localhost proxy bypass. CI passes explicit file lists,
  // so widening the match changes no existing job's file set; a bare
  // local run of this config now includes the b02r specs too.
  testMatch: "**/b02*.spec.ts",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  expect: { timeout: 30000 },
  // 30s (not the 15s default): a router.refresh() round-trip against
  // the dev server under sandbox load can take well over 15s.
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report-b02" }]],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3102"}`,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    // This sandbox sets an egress HTTP(S)_PROXY; Chromium would route
    // even localhost through it (ERR_TUNNEL_CONNECTION_FAILED). The
    // e2e target is local-only, so bypass the proxy entirely here.
    // (The playwright run itself should also unset the proxy env vars;
    // see the header comment.)
    launchOptions: { args: ["--no-proxy-server"] },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "mobile-390", use: { ...devices["Pixel 5"], viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: `pnpm dev -p ${process.env.PLAYWRIGHT_PORT ?? "3102"}`,
    url: `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3102"}/api/v1/healthz`,
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
