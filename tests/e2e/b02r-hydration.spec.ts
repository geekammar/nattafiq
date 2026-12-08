/**
 * B02 closure (workstream 3) — hydration regression for /g/[slug].
 *
 * Root cause (confirmed live, 2026-12-08): ShareButtons rendered the
 * share URL as relative `/g/<slug>` during SSR (window undefined) and
 * as the absolute `http://<origin>/g/<slug>` during hydration, so React
 * 19 logged "Hydration failed because the server rendered text didn't
 * match the client" (ShareButtons subtree: visible link text + the
 * WhatsApp/Telegram hrefs) and regenerated the whole page tree on the
 * client. Fix: the first render (server AND hydration) always uses the
 * relative URL; the absolute origin is applied only in an effect after
 * hydration (src/components/share-buttons.tsx).
 *
 * This spec visits a seeded public group as a guest AND as a signed-in
 * fixture user and asserts ZERO hydration errors in the console /
 * pageerror stream, and that the share link upgrades to the absolute
 * URL after hydration (the effect ran) instead of staying relative.
 *
 * (pnpm dev, local Postgres + seed-test-fixtures). Never run against
 * staging or production. No Clerk keys locally: AuthHeader /
 * NotificationBell are not rendered in this environment, so the Clerk
 * <Show> branches are NOT covered here — they need staging (see the
 * report: NOT CONFIRMED, no candidate found in code).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const CREATOR_DESKTOP = "fixture-admin";
// Group creation is rate-limited (5/24h per organizer) and beforeAll
// runs once per project, so the mobile project uses a second organizer
// fixture with its own budget — same split the b01-refresh suite uses.
const CREATOR_MOBILE = "fixture-organizer-2";
const BUYER = "fixture-buyer";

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
      extraPerUnitMinor: "500",
      extraPerParticipantMinor: "1000",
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
  return { group: published };
}

async function waitHydrated(page: Page) {
  // networkidle never fires while the dev HMR websocket is open — bound
  // it and rely on React's hydration markers instead (proven pattern
  // from the b01/b02r specs).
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
    { timeout: 60_000 },
  );
}

function uniqueTitle(prefix: string) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

let slug = "";

test.beforeAll(async ({ request }, testInfo) => {
  const creator = testInfo.project.name === "mobile-390" ? CREATOR_MOBILE : CREATOR_DESKTOP;
  const created = await createPublishedGroup(request, creator, uniqueTitle("ترطيب"));
  slug = created.group.slug as string;
  expect(slug).toBeTruthy();
});

/** Collect console errors/warnings + pageerrors from page creation on. */
function trackErrors(page: Page): string[] {
  const seen: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") seen.push(`[console ${m.type()}] ${m.text()}`);
  });
  page.on("pageerror", (e) => seen.push(`[pageerror] ${String(e)}`));
  return seen;
}

test.describe.serial("hydration on /g/[slug]", () => {
  test("guest: no hydration errors; share link upgrades to the absolute URL", async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto(`/g/${slug}`, { waitUntil: "domcontentloaded" });
    await waitHydrated(page);
    // The share link upgrades to the absolute URL only after the
    // post-hydration effect runs — poll for it, then check errors.
    const shareText = page.locator("p[dir='ltr']", { hasText: "/g/" }).first();
    await expect(shareText).toHaveText(new RegExp(`^http://[^/]+/g/${slug}$`), { timeout: 30_000 });
    await page.waitForTimeout(1000);
    const hydrationErrors = errors.filter((m) => /hydrat/i.test(m));
    expect(hydrationErrors).toEqual([]);
  });

  test("signed-in: no hydration errors on the join-form branch", async ({ page }) => {
    const errors = trackErrors(page);
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER });
    await page.goto(`/g/${slug}`, { waitUntil: "domcontentloaded" });
    await waitHydrated(page);
    // Signed-in branch renders the join form (not the guest CTA).
    await expect(page.locator("#join-quantity")).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1000);
    const hydrationErrors = errors.filter((m) => /hydrat/i.test(m));
    expect(hydrationErrors).toEqual([]);
  });
});
