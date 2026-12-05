/**
 * B02R freshness — cross-tab / cross-device group-page updates (Defect 2).
 *
 * Live acceptance found a group page open in another tab NEVER updated
 * on its own. The fix (src/components/freshness.tsx + src/shared/
 * freshness.ts) revalidates via BroadcastChannel signals, focus /
 * visibility / online revalidation, and adaptive polling (15s base).
 * Every trigger ends in router.refresh() — authoritative server data,
 * no manual reload, no optimistic counters.
 *
 * Rules for this file:
 * - NO page.reload() anywhere in the assertion paths — every assertion
 *   below must pass on the live page, driven only by the app's own
 *   freshness mechanisms.
 * - Each test creates its own group via the API so tests stay
 *   independent. Rate-limit budget: this file creates 2 groups per
 *   project run (1 per test), split across fixture-organizer and
 *   fixture-organizer-2 — organizers b01-refresh.spec.ts does NOT use
 *   on the e2e-b database, so the two files never share a budget there.
 *   A full desktop + mobile run spends 2 group creations per organizer.
 *   Repeated local runs on the same database will hit the budgets and
 *   need a database reset (same caveat as b01-refresh.spec.ts).
 * - Fixture auth and helpers mirror b01-refresh.spec.ts (kept
 *   duplicated here on purpose: that file is owned by the B01 repair
 *   stream and this workstream must not churn it).
 *
 * Local only (pnpm dev, local Postgres + seed-test-fixtures). Never
 * run against a live URL.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The local dev server compiles each route on first hit, so the long
// flows need more than the default 30s test timeout.
test.describe.configure({ timeout: 120_000 });

const ORG_A = "fixture-organizer";
const ORG_B = "fixture-organizer-2";
const BUYER = "fixture-buyer";
const BUYER2 = "fixture-buyer-2";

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

async function createPublishedGroup(request: APIRequestContext, organizer: string, title: string) {
  const created = await apiPost(request, "/api/v1/groups", organizer, createGroupBody(title));
  const published = await apiPost(
    request,
    `/api/v1/groups/${created.group.id}/publish`,
    organizer,
    { expectedRevision: created.group.revision },
  );
  return { group: published, offerVersionId: published.currentOfferVersionId as string };
}

async function setFixture(page: Page, fixture: string) {
  await page.context().setExtraHTTPHeaders({ "x-dev-fixture": fixture });
}

function uniqueTitle(prefix: string) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

/**
 * Pages render SSR HTML before React hydrates: interacting before
 * hydration silently loses the input. Wait for network idle after
 * every navigation before the next interaction. Text assertions
 * auto-wait, so they need no such guard.
 */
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
 * Fill the join quantity, retrying once if the fill landed before
 * React hydrated the input: on slow mobile emulation / throttled
 * dev servers a pre-hydration fill is silently reset to the initial
 * value (1) when hydration renders. The retry only fires while the
 * value is wrong, so a successful first fill is never double-filled.
 * (Same hazard as the clickUntilGone retry in b01-refresh.spec.ts.)
 */
async function fillQuantity(page: Page, value: string) {
  const input = page.locator("#join-quantity");
  await input.fill(value);
  try {
    await expect(input).toHaveValue(value, { timeout: 5000 });
  } catch {
    await input.fill(value);
    await expect(input).toHaveValue(value);
  }
}

/** Join qty 2 on the open group page via the UI (signed-in fixture). */
async function joinViaUi(page: Page) {
  await fillQuantity(page, "2");
  await page.getByLabel(/قرأت تفاصيل العرض/).check();
  await page.getByRole("button", { name: "انضم الآن" }).click();
  // Generous timeout: the first hit on the join route in the dev
  // server compiles it, which is slow on throttled sandbox CPUs
  // (same pattern as b01-refresh.spec.ts).
  await expect(page.getByText("تم تسجيل انضمامك بنجاح.")).toBeVisible({ timeout: 60000 });
}

test.describe("B02R freshness across tabs (same device)", () => {
  test("second tab updates after a join in the first tab, without reload", async ({
    page,
    request,
  }) => {
    const title = uniqueTitle("منتج تحديث تبويبات");
    const { group } = await createPublishedGroup(request, ORG_A, title);

    // Tab B: viewing the group before anyone joins.
    await setFixture(page, BUYER);
    await page.goto(`/g/${group.slug}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("0 من 100 وحدة")).toBeVisible();

    // Tab A: a second page in the SAME browser context (same device,
    // same browser — BroadcastChannel reaches it). Join via the UI.
    const tabA = await page.context().newPage();
    await tabA.goto(`/g/${group.slug}`);
    await waitHydrated(tabA);
    await joinViaUi(tabA);
    // Tab A itself already shows the new state (same-tab refresh).
    // Generous bound: the post-join RSC re-fetch is slow on a
    // throttled dev server.
    await expect(tabA.getByText("2 من 100 وحدة")).toBeVisible({ timeout: 60000 });

    // Tab B must follow WITHOUT any manual reload: the join broadcast
    // revalidates it within a second or two; the 60s bound also covers
    // the 15s polling fallback if the broadcast were ever missed.
    await expect(page.getByText("2 من 100 وحدة")).toBeVisible({ timeout: 60000 });
    await expect(page.getByText("1 مشارك حاجز")).toBeVisible();
    await expect(page.getByText("0 من 100 وحدة")).toHaveCount(0);
    await tabA.close();
  });
});

test.describe("B02R freshness across browser contexts (other participant)", () => {
  test("other context sees the join via polling/focus, without reload", async ({
    browser,
    request,
  }) => {
    // Long flow with cold route compilations on a throttled dev server.
    test.setTimeout(180_000);
    const title = uniqueTitle("منتج تحديث سياقات");
    const { group } = await createPublishedGroup(request, ORG_B, title);

    // Context 2 (a different participant): viewing the group.
    const ctx2 = await browser.newContext({
      extraHTTPHeaders: { "x-dev-fixture": BUYER2 },
    });
    const viewer = await ctx2.newPage();
    await viewer.goto(`/g/${group.slug}`);
    await waitHydrated(viewer);
    await expect(viewer.getByRole("heading", { name: title })).toBeVisible();
    await expect(viewer.getByText("0 من 100 وحدة")).toBeVisible();

    // Context 1 (the buyer): joins via the UI. BroadcastChannel does
    // NOT cross browser contexts, so the viewer can only learn about
    // the join through polling / focus revalidation — that is what
    // this test proves.
    const ctx1 = await browser.newContext({
      extraHTTPHeaders: { "x-dev-fixture": BUYER },
    });
    const joiner = await ctx1.newPage();
    await joiner.goto(`/g/${group.slug}`);
    await waitHydrated(joiner);
    await joinViaUi(joiner);
    await expect(joiner.getByText("2 من 100 وحدة")).toBeVisible({ timeout: 60000 });

    // Bring the viewer to the front (focus/visibility revalidation)
    // and assert the update with a bound that also covers the 15s
    // polling fallback. No reload anywhere in this path.
    await viewer.bringToFront();
    await expect(viewer.getByText("2 من 100 وحدة")).toBeVisible({ timeout: 60000 });
    await expect(viewer.getByText("1 مشارك حاجز")).toBeVisible();
    await expect(viewer.getByText("0 من 100 وحدة")).toHaveCount(0);

    await ctx1.close();
    await ctx2.close();
  });
});
