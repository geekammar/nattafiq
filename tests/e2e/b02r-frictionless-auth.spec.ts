/**
 * B02 repair §6 — frictionless auth, focused slice (e2e).
 *
 * Guest quantity selection + cost preview on the public group page,
 * intent preservation through sign-in, and return directly to the
 * group with the quantity restored — desktop + mobile viewports
 * (the playwright projects run this file twice).
 *
 * Auth round-trip note: the real Clerk sign-in (Google / email code)
 * cannot run against the local dev server — no Clerk keys are
 * configured locally, so /sign-in renders its "unavailable" state.
 * What this suite verifies end-to-end is everything around it: the
 * guest preview, the sign-in link carrying redirect_url back to this
 * exact group, and the intent surviving the navigation away and back
 * (sessionStorage, same tab) so the quantity is restored. The Clerk
 * round-trip itself (passwordless email OTP as a sign-in method,
 * modal/bottom-sheet auth) is B03 verification, on staging with
 * real Clerk keys.
 *
 * Fixture budget: group creation is rate-limited (5/24h per organizer),
 * so the tests in this file run in ONE serial worker per project
 * (`mode: "serial"`) sharing a single `beforeAll` group — one creation
 * per project run, two per full run. The creator is `fixture-admin`,
 * which no other suite uses as an organizer, so the file never shares
 * another suite's creation budget. (An earlier revision used
 * `fixture-buyer-2` with per-test groups; repeated interrupted runs
 * under VM-wide load exhausted its 5/24h budget, so the creator was
 * moved and the tests serialised.) The joiner is fixture-buyer (a
 * different user; creators cannot join their own group the way the
 * other suites split creator/joiner).
 *
 * (pnpm dev, local Postgres + seed-test-fixtures). Never run against
 * staging or production.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { JOIN_INTENT_KEY } from "../../src/lib/join-intent";

const CREATOR = "fixture-admin";
const BUYER = "fixture-buyer";
// Second buyer: holds no reservation on this spec's group (the first
// test joins as BUYER), so the join form renders for them.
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
  return { group: published, offerVersionId: published.currentOfferVersionId as string };
}

async function setFixture(page: Page, fixture: string) {
  await page.context().setExtraHTTPHeaders({ "x-dev-fixture": fixture });
}

function uniqueTitle(prefix: string) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

async function waitHydrated(page: Page) {
  await page.waitForLoadState("networkidle");
}

/**
 * Fill the quantity resiliently: under load, React hydration can land
 * AFTER networkidle and wipe a native fill back to the component's
 * state (1) without firing onChange — the same race the B01 specs warn
 * about. Re-fill until the value sticks (or the deadline passes).
 */
async function fillQuantity(page: Page, value: string) {
  const input = page.locator("#join-quantity");
  const deadline = Date.now() + 60_000;
  for (;;) {
    await input.fill(value);
    try {
      await expect(input).toHaveValue(value, { timeout: 5000 });
      return;
    } catch {
      if (Date.now() > deadline) {
        throw new Error(`quantity did not stick at ${value} after repeated fills`);
      }
      // Late hydration wiped the native fill; fill again.
    }
  }
}

// Same formatter as src/components/format.ts (ar-EG, EGP).
const egp = new Intl.NumberFormat("ar-EG", {
  style: "currency",
  currency: "EGP",
  maximumFractionDigits: 2,
});

let slug = "";
let offerVersionId = "";

test.beforeAll(async ({ request }) => {
  const title = uniqueTitle("ضيف بلا تسجيل");
  const created = await createPublishedGroup(request, CREATOR, title);
  slug = created.group.slug as string;
  offerVersionId = created.offerVersionId;
  expect(slug).toBeTruthy();
  expect(offerVersionId).toBeTruthy();
});

test.describe("B02r frictionless auth — guest quantity + intent", () => {
  // Serial: one worker, one shared beforeAll group (see the header
  // comment — group creation is rate-limited per organizer).
  test.describe.configure({ mode: "serial" });

  test("guest picks a quantity, sees the preview, signs in and returns with it preserved", async ({
    page,
  }) => {
    // 1. Guest opens the public group without authentication and sees
    // the full offer (acceptance test 1).
    await page.goto(`/g/${slug}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: "ضيف بلا تسجيل" })).toBeVisible();

    // 2. Guest selects a quantity and views the cost preview
    // (acceptance test 2): 3 * (150 + 5) + 10 = 475 EGP.
    await fillQuantity(page, "3");
    await expect(page.getByText("الإجمالي:", { exact: false })).toContainText(egp.format(475));
    await expect(page.getByText("رسوم لكل وحدة:")).toContainText(egp.format(5));
    await expect(page.getByText("رسوم لكل مشارك:")).toContainText(egp.format(10));

    // 3. Guest initiates joining: the sign-in link returns to THIS
    // group (acceptance tests 3-4, redirect half). The generous
    // timeout is deliberate: under load, compiling + loading the
    // Clerk sign-in route can take well over the 15s default.
    await page.getByRole("link", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page).toHaveURL(new RegExp(`/sign-in\\?redirect_url=%2Fg%2F${slug}`), {
      timeout: 120000,
    });

    // 4. Authenticated return (fixture sign-in stands in for the
    // Clerk round-trip, which needs staging keys): same tab, so the
    // saved intent is restored and the quantity is back to 3.
    await setFixture(page, BUYER);
    await page.goto(`/g/${slug}`);
    await waitHydrated(page);
    await expect(page.locator("#join-quantity")).toHaveValue("3");

    // 5. Explicit confirmation against current server terms, then a
    // successful reservation (acceptance test 5).
    await page.getByLabel(/قرأت تفاصيل العرض/).check();
    await page.getByRole("button", { name: "انضم الآن" }).click();
    await expect(page.getByText("تم تسجيل انضمامك بنجاح.")).toBeVisible();
    await expect(page.getByText("الكمية: 3 وحدة")).toBeVisible();
  });

  test("an intent naming another group or offer is ignored, not applied", async ({ page }) => {
    // BUYER2, not BUYER: the previous test joined as BUYER, and the
    // membership-aware group page (workstream 4) hides the join form
    // for a viewer who already holds an active reservation, showing
    // their reservation card instead. The intent-ignored assertion
    // needs a viewer the form renders for; BUYER2 holds no
    // reservation on this group.
    await setFixture(page, BUYER2);
    await page.goto(`/g/${slug}`);
    await waitHydrated(page);
    await page.evaluate(
      ({ key, savedAt }) => {
        window.sessionStorage.setItem(
          key,
          JSON.stringify({
            groupId: "some-other-group",
            offerVersionId: "some-other-offer",
            quantity: 5,
            savedAt,
          }),
        );
      },
      { key: JOIN_INTENT_KEY, savedAt: Date.now() },
    );
    await page.reload();
    await waitHydrated(page);
    await expect(page.locator("#join-quantity")).toHaveValue("1");
  });
});
