/**
 * B02 workstream C (PWA) e2e — Journey E against the LOCAL dev server
 * only (pnpm dev, local Postgres + seed-test-fixtures). Never run
 * against a live URL: sandbox Chromium cannot reach the internet.
 *
 * Service-worker tests REQUIRE the dev server to run with
 * NEXT_PUBLIC_PWA_DEV_SW=true (the PWA registration escape hatch —
 * the worker registers in production builds only, plus this flag for
 * local e2e). If the flag is missing, the SW tests fail loudly and
 * name the flag instead of passing vacuously. In CI the e2e-c job must
 * set NEXT_PUBLIC_PWA_DEV_SW=true in its env (integrator-owned job).
 *
 * Fixture auth: extraHTTPHeaders { "x-dev-fixture": ... } + env
 * ALLOW_DEV_AUTH_FIXTURES=true. Rate-limit budget (shared e2e-c
 * database with the other B02 specs): this file creates 2 groups per
 * project run (1 public, 1 private) and 1 invitation token, with 0
 * invite redeems (invite-page loads only). Group creation rotates
 * across fixture organizers when the 5-creations/24h/organizer budget
 * is exhausted (see createPublishedGroupWithFallback) instead of
 * failing the suite.
 *
 * The SW-update test is desktop-only and runs LAST: it deploys real
 * v2 service-worker content by rewriting public/sw.js on disk, then
 * restores the v1 content in a finally block (plus an afterAll
 * safety restore). Route interception cannot serve SW updates —
 * the browser fetches the worker script outside page routing
 * (verified by probe 2026-11-30).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

test.describe.configure({ timeout: 120_000 });

const ORG = "fixture-organizer-2";
const ADMIN = "fixture-admin";
const BUYER = "fixture-buyer";
const SW_PATH = path.join(process.cwd(), "public/sw.js");

function apiHeaders(fixture: string) {
  return { "x-dev-fixture": fixture, "Content-Type": "application/json" };
}

async function apiPost(request: APIRequestContext, path: string, fixture: string, body: unknown) {
  const res = await request.post(path, {
    headers: { ...apiHeaders(fixture), "Idempotency-Key": crypto.randomUUID() },
    data: body,
  });
  if (!res.ok()) {
    throw new Error(`POST ${path} -> ${res.status()} ${await res.text()}`);
  }
  return (await res.json()).data;
}

function isRateLimited(err: unknown): boolean {
  return err instanceof Error && err.message.includes("-> 429");
}

/**
 * Create + publish a group, rotating across fixture organizers when
 * the 5-creations/24h/organizer budget is exhausted. The e2e-c CI
 * database is shared with the other B02 specs, so a single hard-coded
 * organizer can already be spent by another spec; local re-runs hit
 * the same wall. The publish + invitation steps always use the same
 * fixture that created the group.
 */
async function createPublishedGroupWithFallback(
  request: APIRequestContext,
  title: string,
  visibility: "PUBLIC_LINK" | "PRIVATE",
  candidates: string[],
) {
  let lastError: unknown;
  for (const fixture of candidates) {
    try {
      const created = await apiPost(request, "/api/v1/groups", fixture, groupBody(title, visibility));
      const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, fixture, {
        expectedRevision: created.group.revision,
      });
      return { fixture, group: published };
    } catch (err) {
      lastError = err;
      if (!isRateLimited(err)) throw err;
    }
  }
  throw lastError;
}

function futureDeadline(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function uniqueTitle(prefix: string) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

function groupBody(title: string, visibility: "PUBLIC_LINK" | "PRIVATE") {
  return {
    intent: "KNOWN_OFFER",
    visibility,
    paymentPolicy: visibility === "PRIVATE" ? "EXTERNAL_ORGANIZER" : "COD",
    fulfillmentPolicy: visibility === "PRIVATE" ? "ORGANIZER" : "SUPPLIER",
    productKind: "PHYSICAL",
    minUnits: 2,
    maxUnits: 100,
    collectionDeadline: futureDeadline(),
    offer: {
      title,
      description: "عرض اختبار آلي (PWA)",
      unitLabel: "قطعة",
      pricingKind: "FINAL",
      currency: "EGP",
      unitPriceMinor: "15000",
      referencePriceMinor: "20000",
      extraPerUnitMinor: "0",
      extraPerParticipantMinor: "0",
      supplierName: "مورد اختبار",
      supplierAcceptanceSource: "رسالة واتساب من المورد بتأكيد السعر والكمية",
      deliveryTerms: "تسليم خلال أسبوع",
      cancellationTerms: "إلغاء قبل انتهاء التجميع",
    },
  };
}

async function setFixture(page: Page, fixture: string) {
  await page.context().setExtraHTTPHeaders({ "x-dev-fixture": fixture });
}

async function waitHydrated(page: Page) {
  // networkidle NEVER fires while the Next.js dev HMR websocket is open
  // (proven by a CI trace: ws://localhost:3000/_next/webpack-hmr stays
  // connected for the whole page lifetime, and Playwright counts it as
  // network activity) — so bound it and never fail on it. The real
  // hydration signal follows: React 19 marks mounted nodes with
  // __reactFiber$ / __reactProps$ keys (pattern proven in b02-payments).
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  await page.waitForFunction(
    () => {
      for (const el of [document.body, document.querySelector("main")]) {
        if (!el) continue;
        for (const k of Object.keys(el)) {
          if (k.startsWith("__reactFiber$") || k.startsWith("__reactProps$")) return true;
        }
      }
      return false;
    },
    { timeout: 30_000 },
  );
}

/**
 * Wait for the service worker to be active. Fails loudly naming the
 * NEXT_PUBLIC_PWA_DEV_SW flag when the dev server runs without it —
 * a missing registration is an environment failure, not a pass.
 */
async function waitForServiceWorker(page: Page) {
  const state = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return "unsupported";
    try {
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 15000)),
      ]);
      if (!reg) return "no-registration";
      return reg.active ? "active" : "registered-no-active";
    } catch {
      return "error";
    }
  });
  expect(state, "service worker not active — is the dev server running with NEXT_PUBLIC_PWA_DEV_SW=true?").toBe(
    "active",
  );
}

async function cacheNames(page: Page): Promise<string[]> {
  return page.evaluate(() => caches.keys());
}

/** Every cached request URL across all SW caches. */
async function cachedUrls(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) urls.push(req.url);
    }
    return urls;
  });
}

test.describe.serial("B02 PWA — Journey E", () => {
  let publicSlug: string;
  let publicTitle: string;
  let publicGroupId: string;
  let inviteToken: string;
  let swOriginal: string;

  test.beforeAll(async ({ request }) => {
    // Hook timeout: group creation compiles API routes on a cold dev
    // server and can exceed Playwright's 30s default hook timeout.
    test.setTimeout(120_000);
    swOriginal = readFileSync(SW_PATH, "utf-8");
    expect(swOriginal).toContain('CACHE_VERSION = "v1"');

    publicTitle = uniqueTitle("منتج PWA");
    const pub = await createPublishedGroupWithFallback(request, publicTitle, "PUBLIC_LINK", [
      ORG,
      "fixture-organizer-3",
      "fixture-organizer-4",
      "fixture-organizer",
    ]);
    publicGroupId = pub.group.id;
    publicSlug = pub.group.slug;
    expect(publicSlug).toBeTruthy();

    const privateTitle = uniqueTitle("مجموعة PWA خاصة");
    const priv = await createPublishedGroupWithFallback(request, privateTitle, "PRIVATE", [
      ADMIN,
      "fixture-organizer-3",
      "fixture-organizer-4",
    ]);
    const invitation = await apiPost(
      request,
      `/api/v1/groups/${priv.group.id}/invitations`,
      priv.fixture,
      {},
    );
    inviteToken = invitation.token;
    expect(inviteToken).toBeTruthy();
  });

  test.afterAll(async () => {
    // Safety restore: the update test rewrites public/sw.js; if it
    // died mid-test the file must return to v1.
    try {
      const current = readFileSync(SW_PATH, "utf-8");
      if (swOriginal && current !== swOriginal) writeFileSync(SW_PATH, swOriginal);
    } catch {
      // Nothing to restore (or nothing was changed).
    }
  });

  test("manifest is served with the right content-type and linked from the layout", async ({ page, request }) => {
    const res = await request.get("/manifest.webmanifest");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"] ?? "").toContain("application/manifest+json");
    const manifest = await res.json();
    expect(manifest.name).toContain("نتفق");
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/");

    await page.goto("/");
    await waitHydrated(page);
    const manifestLink = page.locator('link[rel="manifest"]');
    await expect(manifestLink).toHaveAttribute("href", "/manifest.webmanifest");
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#0B5ED7");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
      "href",
      "/icons/apple-touch-icon-180.png",
    );
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  });

  test("bottom navigation is present on mobile and navigates (hidden on desktop)", async ({ page }, testInfo) => {
    const isMobile = testInfo.project.name === "mobile-390";
    await setFixture(page, BUYER);
    await page.goto("/");
    await waitHydrated(page);
    const nav = page.getByTestId("bottom-nav");
    if (isMobile) {
      await expect(nav).toBeVisible();
      // 44px minimum touch targets.
      const box = await page.getByTestId("nav-home").boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      await expect(page.getByTestId("nav-home")).toHaveAttribute("aria-current", "page");

      await page.getByTestId("nav-my-groups").click();
      await expect(page).toHaveURL(/\/my-groups/);
      await expect(page.getByRole("heading", { name: "مجموعاتي" }).first()).toBeVisible();
      await expect(page.getByTestId("nav-my-groups")).toHaveAttribute("aria-current", "page");

      await page.getByTestId("nav-my-reservations").click();
      await expect(page).toHaveURL(/\/my-reservations/);
      await expect(page.getByRole("heading", { name: "حجوزاتي" }).first()).toBeVisible();

      // Keyboard-activate the account link (focus + Enter): in dev the
      // Next.js dev-overlay indicator sits over the bottom corner where
      // the account item lives (leftmost in RTL) and intercepts pointer
      // events at that point, so a mouse click retries forever. The
      // overlay does not exist in production builds. Keyboard
      // activation is also the accessibility path this nav must support.
      await page.getByTestId("nav-account").focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/account/);
      await expect(page.getByRole("heading", { name: "حسابي" }).first()).toBeVisible();

      // No horizontal overflow with the fixed bar in place.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow).toBe(false);
    } else {
      await expect(nav).toBeHidden();
      // The header nav still works on desktop.
      await expect(page.getByRole("link", { name: "أنشئ مجموعة" }).first()).toBeVisible();
    }
  });

  test("no install prompt appears on initial page load", async ({ page }) => {
    await page.goto("/");
    await waitHydrated(page);
    await expect(page.getByTestId("pwa-install-prompt")).toHaveCount(0);
    await expect(page.getByTestId("pwa-ios-install-guide")).toHaveCount(0);
  });

  test("group page shows Web Share (system share + fallbacks)", async ({ page }) => {
    await setFixture(page, BUYER);
    await page.goto(`/g/${publicSlug}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: publicTitle })).toBeVisible();
    await expect(page.getByRole("button", { name: "مشاركة الرابط" })).toBeVisible();
    await expect(page.getByRole("button", { name: "نسخ الرابط" })).toBeVisible();
  });

  test("offline safety: group page falls back to the branded offline page, static assets still load", async ({
    page,
    context,
  }) => {
    await setFixture(page, BUYER);
    await page.goto(`/g/${publicSlug}`);
    await waitHydrated(page);
    await waitForServiceWorker(page);
    // Only the static cache exists (a v1/v2 name depending on which
    // worker this browser registered — never a commercial cache).
    const names = await cacheNames(page);
    expect(names.some((n) => /^nattafiq-static-v\d+$/.test(n))).toBe(true);

    await context.setOffline(true);
    try {
      // Static brand asset still loads from cache while offline.
      const assetStatus = await page.evaluate(async () => {
        try {
          const res = await fetch("/brand/logo-icon.svg");
          return res.status;
        } catch {
          return 0;
        }
      });
      expect(assetStatus).toBe(200);
      // The reservation API is never served from cache.
      const apiOk = await page.evaluate(async (groupId) => {
        try {
          const res = await fetch(`/api/v1/groups/${groupId}`);
          return res.ok;
        } catch {
          return false;
        }
      }, publicGroupId);
      expect(apiOk).toBe(false);

      // Reloading the group page offline shows the branded fallback —
      // never a stale group page, never stale commercial information.
      await page.reload();
      await expect(page.getByRole("heading", { name: "أنت غير متصل بالإنترنت" })).toBeVisible();
      await expect(page.getByText("لم يتم تنفيذ أي عملية أثناء انقطاع الاتصال")).toBeVisible();
      await expect(page.getByText(publicTitle)).toHaveCount(0);
      await expect(page.getByTestId("offline-retry")).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
    // Back online the real group page returns.
    await page.reload();
    await expect(page.getByRole("heading", { name: publicTitle })).toBeVisible();
  });

  test("logout isolation: sign-out clears every SW cache, worker stays registered", async ({ page }) => {
    await page.goto("/");
    await waitHydrated(page);
    await waitForServiceWorker(page);
    expect((await cacheNames(page)).length).toBeGreaterThan(0);

    // B02f round 2 — the cleaner now hard-reloads the landing page
    // after clearing the caches (live caveat: after sign-out the URL
    // changed to "/" but the previous page's content stayed rendered,
    // because Clerk skips cache invalidation for sign-out on Next 15).
    // The reload re-fetches the public shell through the SW, so the
    // cache is NOT empty afterwards — and polling cacheNames() across
    // the reload throws "execution context was destroyed". What
    // matters is the security invariant: no authenticated/private
    // content survives in any cache. The SW only ever stores approved
    // static assets (see public/sw.js NEVER_CACHE_PREFIXES), so assert
    // on the cached URLs after the reload settles, not on emptiness.
    await page.evaluate(() => {
      (window as unknown as { __b02fSignoutReloadMarker?: number }).__b02fSignoutReloadMarker = 1;
    });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("nattafiq:signed-out")));
    // The reload destroys this execution context: wait until the marker
    // is gone (new page) instead of evaluating across the navigation.
    await page.waitForFunction(
      () => (window as unknown as { __b02fSignoutReloadMarker?: number }).__b02fSignoutReloadMarker === undefined,
      { timeout: 10000 },
    );
    await waitHydrated(page);
    // The worker itself is NOT unregistered — the offline shell stays.
    const hasRegistration = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return reg !== undefined;
    });
    expect(hasRegistration).toBe(true);
    // Every cached entry must be a public static asset — never a
    // private/authenticated URL.
    await expect
      .poll(async () => (await cachedUrls(page)).length, { timeout: 10000 })
      .toBeGreaterThan(0);
    const urls = await cachedUrls(page);
    const privatePrefixes = [
      "/api/",
      "/account",
      "/admin",
      "/g/",
      "/invite/",
      "/my-groups",
      "/my-reservations",
      "/groups",
      "/sign-in",
      "/sign-up",
      "/_next/data",
    ];
    for (const url of urls) {
      const pathname = new URL(url).pathname;
      expect(
        privatePrefixes.some((p) => pathname === p || pathname.startsWith(p)),
        `cached URL must not be private: ${url}`,
      ).toBe(false);
    }
  });

  test("invite deep link renders in the app (standalone mode needs a real device)", async ({ page }) => {
    // Deep-link behaviour that IS verifiable here: the invite URL opens
    // the redeem UI (no sign-in redirect loop, no group-data leak
    // before approval) and the manifest is linked. Genuine standalone
    // display-mode could NOT be emulated in this environment — verified
    // 2026-11-30: page.emulateMedia display-mode, CDP
    // Emulation.setEmulatedMedia, and a headed --app window under Xvfb
    // all leave matchMedia("(display-mode: standalone)") false in
    // headless/headed Chromium 1.65. The manifest asserts
    // display: standalone (unit-tested) and the standalone-detection
    // helper is unit-tested; a real installed PWA on a device is still
    // required for true standalone acceptance.
    await setFixture(page, BUYER);
    await page.goto(`/invite/${inviteToken}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: "دعوة خاصة" })).toBeVisible();
    await expect(page.getByRole("button", { name: "إرسال طلب الانضمام" })).toBeVisible();
    // No group details leak before approval, and the manifest is linked.
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
  });

  test("iOS install guidance in WebKit (iPhone 15 emulation)", async ({ browser }, testInfo) => {
    // WebKit-only: Safari never fires beforeinstallprompt, so the iOS
    // guidance branch is reachable there. In Chromium the (real)
    // beforeinstallprompt event fires for this installable app and the
    // Android prompt wins instead — a Chromium + iPhone-UA context
    // therefore cannot reach this branch (verified 2026-11-30). The
    // branch decision itself is unit-tested (decideInstallSurface);
    // this test verifies the guidance UI renders and dismisses in a
    // real WebKit engine. Skipped in CI's Chromium projects; run
    // locally with a webkit-iphone project. Emulation only — not
    // real-device acceptance.
    test.skip(
      testInfo.project.name !== "webkit-iphone",
      "iOS guidance needs WebKit (Safari never fires beforeinstallprompt)",
    );
    const iosCtx = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      extraHTTPHeaders: { "x-dev-fixture": BUYER },
    });
    const iosPage = await iosCtx.newPage();
    try {
      await iosPage.goto("/account");
      await waitHydrated(iosPage);
      await expect(iosPage.getByRole("heading", { name: "حسابي" }).first()).toBeVisible();
      await iosPage.getByTestId("install-button").click();
      await expect(iosPage.getByTestId("pwa-ios-install-guide")).toBeVisible();
      await expect(iosPage.getByText("إضافة إلى الشاشة الرئيسية")).toBeVisible();
      // Dismissible.
      await iosPage.getByRole("button", { name: "فهمت" }).click();
      await expect(iosPage.getByTestId("pwa-ios-install-guide")).toHaveCount(0);
    } finally {
      await iosCtx.close();
    }
  });

  test("SW update: no forced reload while a form is dirty; prompt appears once clean", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "desktop",
      "SW file swap is desktop-only (both projects share public/sw.js)",
    );
    await setFixture(page, BUYER);
    // Deploy real v2 content on disk (restored in finally + afterAll).
    const v2 = swOriginal.replace('CACHE_VERSION = "v1"', 'CACHE_VERSION = "v2"');
    expect(v2).not.toBe(swOriginal);
    await page.goto("/groups/new");
    await waitHydrated(page);
    await waitForServiceWorker(page);
    // The active worker must be v1 BEFORE the swap: if v2 were already
    // on disk at registration time, the page would register v2 and the
    // later update() would find identical bytes (no new worker).
    expect(await cacheNames(page)).toContain("nattafiq-static-v1");
    await page.evaluate(() => {
      (window as unknown as { __pwaTestMarker?: string }).__pwaTestMarker = "present";
    });
    // Dirty the form (unsaved input).
    await page.locator("#w-min").fill("3");
    await expect(page.locator("#w-min")).toHaveValue("3");

    // NOW deploy v2 and trigger the update check: v2 installs and waits.
    writeFileSync(SW_PATH, v2);
    try {
      await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        await reg?.update();
      });
      const waitingState = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg) return "no-registration";
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
          if (reg.waiting) return `waiting:${reg.waiting.state}`;
          if (reg.installing) {
            // Surface install progress for diagnosis (a precache
            // failure leaves the worker stuck in "installing").
            await new Promise((r) => setTimeout(r, 500));
            continue;
          }
          await new Promise((r) => setTimeout(r, 500));
        }
        const regNow = await navigator.serviceWorker.getRegistration();
        return `timeout installing=${regNow?.installing?.state ?? "none"} waiting=${!!regNow?.waiting} active=${!!regNow?.active}`;
      });
      expect(
        waitingState.startsWith("waiting:"),
        `expected a waiting v2 worker, got: ${waitingState}`,
      ).toBe(true);

      // While the form is dirty: NO prompt and NO reload.
      await page.waitForTimeout(1500);
      await expect(page.getByTestId("pwa-update-prompt")).toHaveCount(0);
      expect(
        await page.evaluate(() => (window as unknown as { __pwaTestMarker?: string }).__pwaTestMarker),
      ).toBe("present");
      await expect(page.locator("#w-min")).toHaveValue("3");

      // Discard the unsaved input by restoring the wizard's pristine
      // value (minUnits starts at 5): the deferred prompt appears.
      await page.locator("#w-min").fill("5");
      await expect(page.getByTestId("pwa-update-prompt")).toBeVisible();
      await expect(page.getByText("يوجد تحديث جديد لنتفق.")).toBeVisible();

      // Dismissing is non-destructive: still no reload, form state kept.
      await page.getByRole("button", { name: "لاحقًا" }).click();
      await expect(page.getByTestId("pwa-update-prompt")).toHaveCount(0);
      expect(
        await page.evaluate(() => (window as unknown as { __pwaTestMarker?: string }).__pwaTestMarker),
      ).toBe("present");
    } finally {
      writeFileSync(SW_PATH, swOriginal);
    }
  });
});
