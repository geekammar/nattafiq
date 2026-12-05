/**
 * B02R invitation cross-tab regression (Defect 3, cross-tab half — R3).
 *
 * Founder requirement: prove that an invitation created in ONE tab
 * appears in the InvitationList of ANOTHER tab WITHOUT a manual
 * reload, using the existing freshness / BroadcastChannel mechanism
 * (src/shared/freshness.ts, src/components/freshness.tsx,
 * InvitationCreator / InvitationList in
 * src/components/organizer-actions.tsx).
 *
 * Same-tab update (creator -> sibling list via onChanged) is already
 * covered by tests/e2e/b01-invitations.spec.ts ("newly created
 * invitation appears in the list without a reload"). That spec says
 * NOTHING about a second tab: the cross-tab path depends on a
 * different mechanism — InvitationCreator calls
 * notifyGroupChanged(slug) after create/revoke, which posts an
 * invalidation signal on BroadcastChannel "nattafiq-invalidate" (and
 * the "nattafiq:invalidate" window event), and InvitationList
 * subscribes to both and re-fetches when the signal matches this
 * group's slug. If either side of that wiring regresses (creator
 * stops emitting, list stops subscribing, slug mismatch), the
 * same-tab test still passes while a second organizer tab stays
 * stale — that is exactly the gap this spec closes.
 *
 * Rules for this file:
 * - NO page.reload() anywhere in the assertion paths — every
 *   assertion below must pass on the live page, driven only by the
 *   app's own freshness mechanisms (BroadcastChannel signal, with
 *   the 15s polling / focus revalidation as fallback).
 * - Two pages in the SAME browser context (same device, same
 *   browser — BroadcastChannel reaches it), mirroring the two-tab
 *   pattern of tests/e2e/b02r-freshness.spec.ts. A cross-CONTEXT
 *   variant is deliberately NOT included: BroadcastChannel does not
 *   cross contexts, and the invitation dashboard is an organizer-only
 *   view, so a second organizer context adds no signal coverage
 *   beyond what b02r-freshness.spec.ts already proves for polling.
 * - One private group per project run, created via the API as
 *   fixture-organizer (the group body mirrors
 *   b01-invitations.spec.ts). Rate-limit budget, assuming this spec
 *   joins the e2e-e job with the other b02r specs (see
 *   .github/workflows/ci.yml): e2e-e currently spends 4 group
 *   creations on fixture-organizer-3, 4 on fixture-organizer-4 and 2
 *   on fixture-admin (desktop + mobile combined, limit 5 per
 *   organizer per 24h). This spec spends 1 per project run = 2 on
 *   fixture-organizer, an organizer e2e-e otherwise never uses, so
 *   every organizer stays inside 5. It creates NO invitation redeem
 *   attempts (0 invite:ip budget). Do NOT move this spec to e2e-b
 *   without re-checking: b02r-freshness already spends 4 creations
 *   on fixture-organizer there, so adding 2 more would exceed 5.
 *
 * Local only (pnpm dev, local Postgres + seed-test-fixtures). Never
 * run against a live URL.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The local dev server compiles each route on first hit, so the long
// flow needs more than the default 30s test timeout.
test.describe.configure({ timeout: 120_000 });

const ORGANIZER = "fixture-organizer";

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

test.describe("B02R invitation list across tabs (same device)", () => {
  test("invitation created in one tab appears in the other tab's list, without reload", async ({
    page,
    request,
  }) => {
    // Long flow with cold route compilations on a throttled dev server.
    test.setTimeout(180_000);

    // One private group for this test, created + published via the
    // API (same body shape as b01-invitations.spec.ts).
    const groupTitle = uniqueTitle("مجموعة دعوات تبويبات");
    const created = await apiPost(
      request,
      "/api/v1/groups",
      ORGANIZER,
      {
        intent: "KNOWN_OFFER",
        visibility: "PRIVATE",
        paymentPolicy: "EXTERNAL_ORGANIZER",
        fulfillmentPolicy: "ORGANIZER",
        productKind: "PHYSICAL",
        minUnits: 1,
        maxUnits: 5,
        collectionDeadline: futureDeadline(),
        offer: {
          title: groupTitle,
          description: "عرض اختبار دعوات عبر التبويبات",
          unitLabel: "قطعة",
          pricingKind: "FINAL",
          currency: "EGP",
          unitPriceMinor: "30000",
          referencePriceMinor: "35000",
          extraPerUnitMinor: "0",
          extraPerParticipantMinor: "0",
          supplierName: "مورد اختبار",
          supplierAcceptanceSource: "رسالة واتساب من المورد بتأكيد السعر والكمية",
          deliveryTerms: "تسليم خلال أسبوع",
          cancellationTerms: "إلغاء قبل انتهاء التجميع",
        },
      },
    );
    const published = await apiPost(
      request,
      `/api/v1/groups/${created.group.id}/publish`,
      ORGANIZER,
      { expectedRevision: created.group.revision },
    );
    const groupId = published.id as string;

    // Tab B: the organizer dashboard, list genuinely empty.
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": ORGANIZER });
    await page.goto(`/my-groups/${groupId}`, { waitUntil: "domcontentloaded" });
    await waitHydrated(page);
    const listB = page.locator("section[aria-label='الدعوات الحالية']");
    await expect(listB.getByText("لا توجد دعوات بعد.")).toBeVisible({ timeout: 60000 });
    await expect(listB.locator('[data-testid="invitation-item"]')).toHaveCount(0);

    // Tab A: a second page in the SAME browser context (same device,
    // same browser — BroadcastChannel reaches it). Create via the UI.
    const tabA = await page.context().newPage();
    await tabA.goto(`/my-groups/${groupId}`, { waitUntil: "domcontentloaded" });
    await waitHydrated(tabA);
    const listA = tabA.locator("section[aria-label='الدعوات الحالية']");
    // Hydration proof before clicking: the client list only renders
    // its empty state after hydration + its own fetch.
    await expect(listA.getByText("لا توجد دعوات بعد.")).toBeVisible({ timeout: 60000 });
    await tabA.getByRole("button", { name: "إنشاء دعوة جديدة" }).click();
    await expect(tabA.getByText("تم إنشاء الدعوة — الرابط يظهر مرة واحدة فقط.")).toBeVisible({
      timeout: 60000,
    });
    // Same-tab sanity (Defect 3, already covered by
    // b01-invitations.spec.ts): Tab A's own list updates in place.
    await expect(listA.locator('[data-testid="invitation-item"]')).toHaveCount(1);
    await expect(listA.locator('[data-testid="invitation-item"]', { hasText: "نشطة" })).toHaveCount(1);

    // Tab B must follow WITHOUT any manual reload: the create
    // broadcast revalidates it within a second or two; the 60s bound
    // also covers the 15s polling fallback if the broadcast were
    // ever missed. bringToFront is focus, not a reload — it only
    // exercises the focus-revalidation path as well.
    await page.bringToFront();
    await expect(listB.locator('[data-testid="invitation-item"]')).toHaveCount(1, { timeout: 60000 });
    await expect(listB.locator('[data-testid="invitation-item"]', { hasText: "نشطة" })).toHaveCount(1);
    await expect(listB.getByText("لا توجد دعوات بعد.")).toHaveCount(0);

    // Revoke from Tab A's list: the same row must flip to revoked in
    // Tab B too, again with no reload — the revoke path emits the
    // same invalidation signal (InvitationList.revoke ->
    // notifyGroupChanged(slug)).
    await tabA.bringToFront();
    await listA.getByRole("button", { name: "إلغاء الدعوة", exact: true }).click();
    await expect(listA.locator('[data-testid="invitation-item"]', { hasText: "ملغاة" })).toHaveCount(1, {
      timeout: 60000,
    });
    await page.bringToFront();
    await expect(listB.locator('[data-testid="invitation-item"]', { hasText: "ملغاة" })).toHaveCount(1, {
      timeout: 60000,
    });
    await expect(listB.locator('[data-testid="invitation-item"]', { hasText: "نشطة" })).toHaveCount(0);

    await tabA.close();
  });
});
