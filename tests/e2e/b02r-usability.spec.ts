/**
 * B02 repair (usability, workstream 5) e2e — against the LOCAL dev server
 * only (pnpm dev, local Postgres + seed-test-fixtures). Never run against
 * a live URL.
 *
 * Covers the three usability repairs:
 *  1. Typed deadline input: a value TYPED character-by-character into
 *     #w-deadline (mobile viewport) is accepted; an invalid value and a
 *     past value are rejected with a clear Arabic message; a full
 *     wizard publish with a typed space-separated deadline works.
 *  2. /dashboard redirect: guest -> sign-in with redirect_url, admin ->
 *     /admin/console, organizer -> /my-groups, participant ->
 *     /my-reservations, signed-in with neither -> /my-groups.
 *  3. Navigation audit: every link destination in the nav, bottom nav,
 *     landing, and notification deep links returns non-404 (guest and
 *     signed-in), plus a bottom-nav click-through on mobile.
 *  4. Abuse-report double-submit over HTTP: two POSTs with different
 *     idempotency keys return the SAME report id (server dedup).
 *
 * Rate-limit budget (own disposable database — do NOT run this file on
 * the same database as the other e2e files without re-checking):
 * group creation is 5/24h per account (b01.spec.ts header) — this file
 * creates two groups per project run (one in beforeAll, one wizard
 * publish), both as that project's organizer
 * (fixture-organizer-3 on desktop, fixture-organizer-4 on mobile), so
 * 2 creations per organizer per run, inside the budget. No invitation
 * is created (see the NOTE below). Two abuse-report POSTs per project
 * run (5/hour per account — fixture-buyer is only used for reports
 * here, 4 total per full run across both projects).
 *
 * NOTE: the /invite/:token audit below uses an UNKNOWN but
 * syntactically valid token (43-char base64url): invitations exist
 * only for private groups, and the valid-token invite behaviour is
 * already owned by tests/e2e/b01-invitations.spec.ts (12 tests). The
 * unknown token still proves the route renders instead of 404ing.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

test.describe.configure({ timeout: 120_000 });

const ORG_DESKTOP = "fixture-organizer-3";
const ORG_MOBILE = "fixture-organizer-4";
const BUYER = "fixture-buyer";
const ADMIN = "fixture-admin";

/** Unknown but syntactically valid invite token (43-char base64url). */
const UNKNOWN_INVITE_TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function organizerForProject(projectName: string): string {
  return projectName === "mobile-390" ? ORG_MOBILE : ORG_DESKTOP;
}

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

function futureDeadline(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function uniqueTitle(prefix: string, projectName: string) {
  return `${prefix} ${projectName} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

function createGroupBody(title: string) {
  return {
    intent: "KNOWN_OFFER",
    visibility: "PUBLIC_LINK",
    paymentPolicy: "COD",
    fulfillmentPolicy: "SUPPLIER",
    productKind: "PHYSICAL",
    minUnits: 2,
    maxUnits: 100,
    collectionDeadline: futureDeadline(),
    offer: {
      title,
      description: "عرض اختبار آلي",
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

/** One published group + one buyer reservation, per project run. */
let shared: { groupId: string; slug: string; participationId: string };

test.beforeAll(async ({ request }, testInfo) => {
  // The hook's default 30s timeout is too short on a cold dev server:
  // the first API call compiles the route (slow on throttled CPUs).
  test.setTimeout(120_000);
  // Guard: this hook was observed running TWICE per invocation (once
  // per top-level describe boundary under fullyParallel) — a second
  // run would create a second group and burn the 5/24h per-organizer
  // creation budget. The shared setup is per worker, so a re-run in
  // the same worker reuses it; a genuinely new worker starts unset.
  if (shared) return;
  const org = organizerForProject(testInfo.project.name);
  const title = uniqueTitle("مجموعة تدقيق تنقّل", testInfo.project.name);
  const created = await apiPost(request, "/api/v1/groups", org, createGroupBody(title));
  const published = await apiPost(
    request,
    `/api/v1/groups/${created.group.id}/publish`,
    org,
    { expectedRevision: created.group.revision },
  );
  const joined = await apiPost(
    request,
    `/api/v1/groups/${published.id}/join`,
    BUYER,
    { quantity: 1, offerVersionId: published.currentOfferVersionId, acceptedTerms: true },
  );
  shared = {
    groupId: published.id,
    slug: published.slug,
    participationId: joined.participationId as string,
  };
});

test.describe("B02r typed deadline input", () => {
  test("typed space-separated deadline is accepted and advances the wizard", async ({ page }, testInfo) => {
    await setFixture(page, organizerForProject(testInfo.project.name));
    await page.goto("/groups/new");
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: "إنشاء مجموعة جديدة" })).toBeVisible();

    // Type the value character by character, the way the live
    // acceptance tried to — datetime-local never accepted this.
    const d = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const typed = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} 23:59`;
    await page.locator("#w-deadline").pressSequentially(typed, { delay: 5 });
    // The wizard shows the parsed value before "التالي" is pressed.
    await expect(page.getByText(/سيُحفظ كـ:/)).toBeVisible();
    await page.getByRole("button", { name: "التالي" }).click();
    await expect(page.locator("#w-offer-title")).toBeVisible();
  });

  test("invalid deadline is rejected with a clear message and the wizard stays put", async ({ page }, testInfo) => {
    await setFixture(page, organizerForProject(testInfo.project.name));
    await page.goto("/groups/new");
    await waitHydrated(page);
    await page.locator("#w-deadline").pressSequentially("not-a-date", { delay: 5 });
    await expect(page.getByText(/صيغة التاريخ غير صحيحة/)).toBeVisible();
    await page.getByRole("button", { name: "التالي" }).click();
    // p[role="alert"]: the wizard's error is a <p>; Next's
    // #__next-route-announcer__ is a <div role="alert">, so the bare
    // getByRole("alert") is ambiguous (strict-mode violation).
    await expect(page.locator("p[role='alert']")).toContainText("صيغة التاريخ غير صحيحة");
    await expect(page.locator("#w-offer-title")).toHaveCount(0);
  });

  test("past deadline is rejected with a clear message", async ({ page }, testInfo) => {
    await setFixture(page, organizerForProject(testInfo.project.name));
    await page.goto("/groups/new");
    await waitHydrated(page);
    const d = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const typed = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} 23:59`;
    await page.locator("#w-deadline").pressSequentially(typed, { delay: 5 });
    await page.getByRole("button", { name: "التالي" }).click();
    // p[role="alert"]: see the invalid-deadline test above — the bare
    // getByRole("alert") also matches Next's route announcer.
    await expect(page.locator("p[role='alert']")).toContainText("موعد الانتهاء يجب أن يكون في المستقبل.");
    await expect(page.locator("#w-offer-title")).toHaveCount(0);
  });

  test("full wizard publish with a typed deadline", async ({ page }, testInfo) => {
    const title = uniqueTitle("قهوة — موعد مكتوب", testInfo.project.name);
    await setFixture(page, organizerForProject(testInfo.project.name));
    await page.goto("/groups/new");
    await waitHydrated(page);
    const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const typed = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} 23:59`;
    await page.locator("#w-deadline").pressSequentially(typed, { delay: 5 });
    await page.getByRole("button", { name: "التالي" }).click();
    await expect(page.locator("#w-offer-title")).toBeVisible();
    await page.locator("#w-offer-title").fill(title);
    await page.locator("#w-offer-unitPrice").fill("250");
    await page.locator("#w-offer-supplierName").fill("مورد اختبار");
    await page.locator("#w-offer-acceptance").fill("رسالة واتساب من المورد بتأكيد السعر والكمية");
    await page.getByRole("button", { name: "التالي" }).click();
    await expect(page.getByText("راجع قبل النشر")).toBeVisible();
    await expect(page.getByText(title)).toBeVisible();
    await page.getByRole("button", { name: "نشر المجموعة" }).click();
    await expect(page.getByText("مجموعتك جاهزة للمشاركة")).toBeVisible();
  });
});

test.describe("B02r /dashboard redirect", () => {
  test("guest -> sign-in with a safe return URL", async ({ request }) => {
    const res = await request.get("/dashboard", { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    expect(res.headers()["location"]).toBe("/sign-in?redirect_url=%2Fdashboard");
  });

  test("admin -> /admin/console", async ({ request }) => {
    const res = await request.get("/dashboard", {
      headers: apiHeaders(ADMIN),
      maxRedirects: 0,
    });
    expect(res.status()).toBe(307);
    expect(res.headers()["location"]).toBe("/admin/console");
  });

  test("organizer -> /my-groups", async ({ request }, testInfo) => {
    const res = await request.get("/dashboard", {
      headers: apiHeaders(organizerForProject(testInfo.project.name)),
      maxRedirects: 0,
    });
    expect(res.status()).toBe(307);
    expect(res.headers()["location"]).toBe("/my-groups");
  });

  test("participant with a reservation -> /my-reservations", async ({ request }) => {
    const res = await request.get("/dashboard", {
      headers: apiHeaders(BUYER),
      maxRedirects: 0,
    });
    expect(res.status()).toBe(307);
    expect(res.headers()["location"]).toBe("/my-reservations");
  });

  // Signed-in without a reservation -> the hub. Integrator fix: the
  // fixture must hold no reservation in ANY spec sharing this job's
  // database. fixture-buyer-2 was the original choice, but the
  // quantity-amendment spec (same e2e-e job/DB) joins as buyer-2, so
  // buyer-2 lands on /my-reservations there — correctly, per this
  // page's own rule. fixture-organizer-2 never holds a reservation in
  // any e2e-e spec (it only creates groups in the freshness spec),
  // and owners without reservations land on /my-groups either way, so
  // this assertion is stable on a pristine DB and in the shared job.
  test("signed-in without a reservation -> /my-groups (hub)", async ({ request }) => {
    const res = await request.get("/dashboard", {
      headers: apiHeaders("fixture-organizer-2"),
      maxRedirects: 0,
    });
    expect(res.status()).toBe(307);
    expect(res.headers()["location"]).toBe("/my-groups");
  });

  test("organizer lands on /my-groups in the browser", async ({ page }, testInfo) => {
    await setFixture(page, organizerForProject(testInfo.project.name));
    await page.goto("/dashboard");
    await waitHydrated(page);
    await expect(page).toHaveURL(/\/my-groups$/);
    await expect(page.getByRole("heading", { name: "مجموعاتي" })).toBeVisible();
  });
});

test.describe("B02r navigation audit — no destination 404s", () => {
  test("guest destinations", async ({ request }) => {
    // 16 first-hit route compilations on a cold dev server can exceed
    // the 120s describe timeout under load; the signed-in loop below
    // took 1.3m warm. The audit is a link check, not a speed check.
    test.setTimeout(300_000);
    // 200 directly, or a redirect to sign-in (307) — never a 404.
    // The final URL after following redirects must not be a 404 page.
    for (const path of [
      "/",
      "/privacy",
      "/terms",
      "/sign-in",
      "/sign-up",
      "/offline",
      "/groups/new",
      "/my-groups",
      "/my-reservations",
      "/account",
      "/notifications",
      "/admin",
      "/admin/reports",
      "/admin/console",
      "/dashboard",
      `/invite/${UNKNOWN_INVITE_TOKEN}`,
    ]) {
      const res = await request.get(path);
      expect(res.status(), `GET ${path} as guest`).not.toBe(404);
    }
  });

  test("signed-in destinations (organizer + participant)", async ({ request }, testInfo) => {
    // Same cold-compile allowance as the guest loop above.
    test.setTimeout(300_000);
    const org = organizerForProject(testInfo.project.name);
    for (const [fixture, path] of [
      [org, "/my-groups"],
      [org, "/my-reservations"],
      [org, "/account"],
      [org, "/notifications"],
      [org, "/groups/new"],
      [org, `/g/${shared.slug}`],
      [org, `/my-groups/${shared.groupId}`],
      [org, "/admin"],
      [org, "/admin/reports"],
      [org, "/admin/console"],
      [BUYER, `/my-reservations/${shared.participationId}`],
      [BUYER, `/g/${shared.slug}`],
      [BUYER, `/invite/${UNKNOWN_INVITE_TOKEN}`],
    ] as const) {
      const res = await request.get(path, { headers: apiHeaders(fixture) });
      expect(res.status(), `GET ${path} as ${fixture}`).not.toBe(404);
    }
  });

  test("bottom nav click-through on mobile", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-390", "bottom nav is mobile-only");
    await setFixture(page, organizerForProject(testInfo.project.name));
    await page.goto("/");
    await waitHydrated(page);
    // Dev-only chrome: Next.js dev mode floats its round devtools
    // button (inside <nextjs-portal>) over the bottom-LEFT corner of
    // a 390px viewport — exactly on top of the "حسابي" nav item — so
    // a real tap there hits the devtools, not the link. Production
    // builds have no such button. Hide the portal for this test so
    // the real pointer path is exercised for all four items.
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    // 60s per hop: on a cold dev server the first browser visit to a
    // route waits for its RSC payload to compile, which can take
    // well past the default 15s under VM load (observed: the
    // /my-reservations navigation committed after the 15s assertion
    // had already failed).
    await page.getByTestId("nav-my-groups").click();
    await expect(page).toHaveURL(/\/my-groups$/, { timeout: 60_000 });
    await page.getByTestId("nav-my-reservations").click();
    await expect(page).toHaveURL(/\/my-reservations$/, { timeout: 60_000 });
    await page.getByTestId("nav-account").click();
    await expect(page).toHaveURL(/\/account$/, { timeout: 60_000 });
    await page.getByTestId("nav-home").click();
    await expect(page).toHaveURL(/\/$/, { timeout: 60_000 });
  });

  test("landing anchors exist", async ({ page }) => {
    await page.goto("/");
    await waitHydrated(page);
    await expect(page.locator("#how")).toHaveCount(1);
    await expect(page.locator("#trust")).toHaveCount(1);
  });
});

test.describe("B02r abuse-report double-submit over HTTP", () => {
  test("two POSTs with different keys return the same report id", async ({ request }) => {
    const path = `/api/v1/groups/${shared.groupId}/reports`;
    const first = await request.post(path, {
      headers: { ...apiHeaders(BUYER), "Idempotency-Key": crypto.randomUUID() },
      data: { reasonCode: "SPAM" },
    });
    expect(first.status()).toBe(201);
    const firstId = (await first.json()).data.reportId as string;
    expect(firstId).toBeTruthy();

    // A second, separately-keyed submission of the same report (the
    // double-click shape) must dedupe to the first row, not create one.
    const second = await request.post(path, {
      headers: { ...apiHeaders(BUYER), "Idempotency-Key": crypto.randomUUID() },
      data: { reasonCode: "SPAM" },
    });
    expect(second.status()).toBe(201);
    const secondId = (await second.json()).data.reportId as string;
    expect(secondId).toBe(firstId);
  });
});
