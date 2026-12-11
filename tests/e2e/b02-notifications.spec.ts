/**
 * B02 Workstream D e2e — Journey F: in-app notification delivery.
 *
 * Against the LOCAL dev server only (port 3104; sandbox Chromium
 * cannot reach the internet). Fixture auth via `x-dev-fixture` +
 * ALLOW_DEV_AUTH_FIXTURES=true. One private group per project run
 * (desktop + mobile share one database, so assertions are scoped to
 * this run's group slug — the notification copy is generic and carries
 * no group identifier in its text; the deep link is the scoping key).
 *
 * Rate-limit budget: 1 group create (organizer, 5/24h), 1 invitation
 * redeem per project run (invite:ip 10/10min, shared across suites).
 * Repeat runs on the same disposable DB exhaust the 5/24h organizer
 * budget — set B02_ORG_A / B02_ORG_B to fresh fixture organizers
 * (fixture-organizer-3 / fixture-organizer-4) for the second run.
 *
 * Web Push delivery is NOT verified here: no VAPID keys are configured
 * and no push service is reachable from the sandbox. What IS verified:
 * the opt-in UI exists, no permission prompt fires on page load
 * (Notification.permission stays "default"), and the pending state is
 * shown honestly. Push subscription storage is covered by the
 * integration suite.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

test.describe.configure({ timeout: 120_000 });

const ORG_A = process.env.B02_ORG_A ?? "fixture-organizer";
const ORG_B = process.env.B02_ORG_B ?? "fixture-organizer-2";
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

async function setFixture(page: Page, fixture: string) {
  await page.context().setExtraHTTPHeaders({ "x-dev-fixture": fixture });
}

function uniqueTitle(prefix: string) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

function futureDeadline(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function createGroupBody(title: string) {
  return {
    intent: "KNOWN_OFFER",
    visibility: "PRIVATE",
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
 * Drive the real flow once: private group → invitation → buyer redeems
 * via the UI → organizer approves via the dashboard UI. The approval
 * is the trigger; the notification must then exist for the buyer.
 * Parameterized by organizer/buyer so different tests can stay inside
 * their own rate-limit budgets (5 group creates / 24h per organizer).
 */
async function approveMember(
  page: Page,
  request: APIRequestContext,
  organizerFixture: string,
  buyerFixture: string,
) {
  const title = uniqueTitle("منتج إشعارات اختبار");
  const created = await apiPost(request, "/api/v1/groups", organizerFixture, createGroupBody(title));
  const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, organizerFixture, {
    expectedRevision: created.group.revision,
  });
  const invitation = await apiPost(request, `/api/v1/groups/${published.id}/invitations`, organizerFixture, {});
  expect(invitation.token).toBeTruthy();

  await setFixture(page, buyerFixture);
  await page.goto(`/invite/${invitation.token}`);
  await waitHydrated(page);
  await page.locator("#invite-quantity").fill("1");
  await page.getByRole("button", { name: "إرسال طلب الانضمام" }).click();
  await expect(page.getByText("طلبك قيد المراجعة.")).toBeVisible();

  await setFixture(page, organizerFixture);
  await page.goto(`/my-groups/${published.id}`);
  await waitHydrated(page);
  await page.getByRole("button", { name: "موافقة" }).first().click();
  await expect(page.getByText("يحتاج إجراءً الآن:")).toHaveCount(0, { timeout: 15000 });

  return { groupId: published.id as string, slug: published.slug as string, title };
}

// One shared approval per project run (desktop + mobile each run
// beforeAll once): 2 groups on ORG_A. The mark-read test does its own
// approval on ORG_B/BUYER so a retry never sees an already-read row.
let shared: { groupId: string; slug: string; title: string } | null = null;

test.describe("B02 Journey F — in-app notifications", () => {
  test.beforeAll(async ({ browser, request }) => {
    // The full approval flow compiles several routes on first hit
    // (~10s each on throttled sandbox CPUs) — well over the 30s
    // default hook timeout.
    test.setTimeout(180_000);
    const page = await browser.newPage();
    try {
      shared = await approveMember(page, request, ORG_A, BUYER2);
    } finally {
      await page.close();
    }
  });

  test("approval notification appears, deduped; mark read clears it", async ({ page, request }) => {
    const { slug } = await approveMember(page, request, ORG_B, BUYER);

    // The buyer sees the approval notification for THIS group.
    await setFixture(page, BUYER);
    await page.goto("/notifications");
    await waitHydrated(page);
    await expect(page.getByTestId("notifications-unread-badge")).toBeVisible();
    const item = page.locator('[data-testid="notification-item"]', {
      has: page.locator(`a[href="/g/${slug}"]`),
    });
    await expect(item).toHaveCount(1); // dedup: one approval → one row
    await expect(item.getByText("تمت الموافقة على عضويتك")).toBeVisible();
    await expect(item).toHaveAttribute("data-read", "false");

    // Mark it read: the row flips to read. Generous timeout: on the
    // throttled sandbox the read POST itself can take ~30s while the
    // dev server compiles sibling routes.
    await item.getByRole("button", { name: "تعليم كمقروء" }).click();
    await expect(item).toHaveAttribute("data-read", "true", { timeout: 45000 });
  });

  test("authorization: the organizer never sees the member's notification", async ({ page }) => {
    const { slug } = shared as { groupId: string; slug: string };

    await setFixture(page, ORG_A);
    await page.goto("/notifications");
    await waitHydrated(page);
    // No notification row links to the member's approval deep link for
    // the organizer, and the approval title never appears for them.
    await expect(page.locator(`a[href="/g/${slug}"]`)).toHaveCount(0);
    await expect(page.getByText("تمت الموافقة على عضويتك")).toHaveCount(0);
  });

  test("deep link lands on the right group", async ({ page }) => {
    const { slug, title } = shared as { groupId: string; slug: string; title: string };

    await setFixture(page, BUYER2);
    await page.goto("/notifications");
    await waitHydrated(page);
    const item = page.locator('[data-testid="notification-item"]', {
      has: page.locator(`a[href="/g/${slug}"]`),
    });
    await expect(item).toHaveCount(1);
    await item.locator(`a[href="/g/${slug}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/g/${slug}$`));
    // B02 repair (workstream 4): the member deep link must resolve to
    // the group itself — not the neutral not-found state (Defect 4).
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("حجزك الحالي")).toBeVisible();
  });

  test("preferences: no prompt on load; push pending is shown honestly", async ({ page }) => {
    // Spy on requestPermission BEFORE the page loads: the requirement
    // is that nothing prompts on load. (This sandbox's Chromium
    // reports Notification.permission as "denied" by default on a
    // fresh context, so the permission value alone cannot prove no
    // prompt fired — the call count is the direct evidence.)
    await page.addInitScript(() => {
      (window as unknown as { __requestPermissionCalls?: number }).__requestPermissionCalls = 0;
      const original = Notification.requestPermission.bind(Notification);
      Notification.requestPermission = (...args: Parameters<typeof Notification.requestPermission>) => {
        (window as unknown as { __requestPermissionCalls: number }).__requestPermissionCalls += 1;
        return original(...args);
      };
    });
    await setFixture(page, BUYER2);
    await page.goto("/notifications");
    await waitHydrated(page);
    const calls = await page.evaluate(
      () => (window as unknown as { __requestPermissionCalls?: number }).__requestPermissionCalls ?? -1,
    );
    expect(calls).toBe(0);
    // The opt-in section exists and reports push as not yet available.
    await expect(page.getByTestId("push-pending-note")).toBeVisible();
    await expect(page.getByRole("button", { name: "تفعيل الإشعارات الفورية" })).toBeDisabled();
  });
});
