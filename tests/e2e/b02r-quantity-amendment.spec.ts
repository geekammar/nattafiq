/**
 * B02R e2e — explicit quantity amendment (ADR-004), against the LOCAL
 * dev server only (pnpm dev, local Postgres + seed-test-fixtures).
 * Never run against a live URL: sandbox Chromium cannot reach the
 * internet.
 *
 * Fixture auth: extraHTTPHeaders { "x-dev-fixture": ... } + env
 * ALLOW_DEV_AUTH_FIXTURES=true. Each test creates its own group via
 * the API so tests are independent.
 *
 * Rate-limit budget: group creation is 5/24h per account (DB-backed
 * buckets). This suite creates 1 group per test, on DEDICATED fixture
 * organizers (organizer-3 / organizer-4) that b01.spec.ts does not
 * use, so it never shares a budget with the B01 suite. Both projects
 * (desktop + mobile) share one database, so a full run creates 2
 * groups per organizer. Re-run on a FRESH disposable database (the
 * buckets reset with the DB) — e.g. nattafiq_b02r_qty_e2e, port 3106.
 *
 * NOTE: these tests need DATABASE_URL + ALLOW_DEV_AUTH_FIXTURES=true
 * on the dev server, with NO Clerk keys set (the Clerk middleware
 * handshake is unreachable from this sandbox). Without a database
 * they fail at the first API call — that is an environment
 * precondition, not a UI failure.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The local dev server compiles each route on first hit, and the
// shared cell runs several workstreams' dev servers at once, so the
// long flows need more than the default 30s test timeout (the sibling
// B02R auth suite uses --timeout=300000 for the same reason).
// Navigation uses domcontentloaded: the dev server can take tens of
// seconds to finish the full "load" event under cell load, while the
// page itself is usable once parsed + hydrated (waitHydrated below).
test.describe.configure({ timeout: 300_000 });

const ORG_C = "fixture-organizer-3";
const ORG_D = "fixture-organizer-4";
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

async function apiGet(request: APIRequestContext, path: string, fixture: string) {
  const res = await request.get(path, { headers: apiHeaders(fixture) });
  if (!res.ok()) {
    throw new Error(`GET ${path} -> ${res.status()} ${await res.text()}`);
  }
  return (await res.json()).data;
}

function futureDeadline(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function createGroupBody(title: string, maxUnits = 100) {
  return {
    intent: "KNOWN_OFFER",
    visibility: "PUBLIC_LINK",
    paymentPolicy: "COD",
    fulfillmentPolicy: "SUPPLIER",
    productKind: "PHYSICAL",
    minUnits: 2,
    maxUnits,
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

async function createPublishedGroup(
  request: APIRequestContext,
  organizer: string,
  title: string,
  maxUnits = 100,
) {
  const created = await apiPost(request, "/api/v1/groups", organizer, createGroupBody(title, maxUnits));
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

/** Join qty 2 through the public page UI, then open the reservation detail. */
async function joinAndOpenReservation(
  page: Page,
  request: APIRequestContext,
  title: string,
  groupSlug: string,
) {
  await setFixture(page, BUYER);
  await page.goto(`/g/${groupSlug}`, { waitUntil: "domcontentloaded" });
  await waitHydrated(page);
  // Check the terms box FIRST: it proves React has hydrated the form.
  // Filling the quantity before hydration is silently clobbered — the
  // hydration render resets the input to its default (1) and the join
  // then submits qty 1 (observed on mobile-390).
  await page.getByLabel(/قرأت تفاصيل العرض/).check();
  await page.locator("#join-quantity").fill("2");
  await expect(page.locator("#join-quantity")).toHaveValue("2");
  await page.getByRole("button", { name: "انضم الآن" }).click();
  await expect(page.getByText("تم تسجيل انضمامك بنجاح.")).toBeVisible({ timeout: 30000 });

  await page.goto("/my-reservations", { waitUntil: "domcontentloaded" });
  await waitHydrated(page);
  await page.locator("li", { hasText: title }).getByRole("link", { name: "التفاصيل" }).click();
  await expect(page).toHaveURL(/\/my-reservations\//);
  await expect(page.getByText("ملخص الحجز")).toBeVisible({ timeout: 30000 });
  await waitHydrated(page);
  await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible({ timeout: 30000 });
}

test.describe("B02R quantity amendment", () => {
  test("explicit amendment: totals shown, consent required, acceptance preserved", async ({
    page,
    request,
  }) => {
    const title = uniqueTitle("تعديل كمية اختبار");
    const { group, offerVersionId } = await createPublishedGroup(request, ORG_C, title);
    expect(offerVersionId).toBeTruthy();

    await joinAndOpenReservation(page, request, title, group.slug);

    const form = page.locator("form[aria-label='تغيير الكمية']");
    await expect(form).toBeVisible();
    // The form shows the existing quantity, the unit price, and the
    // current total for the joined quantity (2 × 150 = 300). The
    // quantity/total strings also appear in the consent label, so the
    // quantity is scoped to the definition list and the total to its line.
    await expect(form.getByText("الكمية الحالية")).toBeVisible();
    await expect(form.locator("dl").getByText("2 وحدة", { exact: true })).toBeVisible();
    await expect(form.getByText("سعر الوحدة")).toBeVisible();
    // The ar-EG currency string carries invisible bidi marks (U+200F)
    // AND a non-breaking space (U+00A0) between amount and currency,
    // so match with \s; scope to the unit-price dd (the same price
    // also appears in the new-total line and the consent label).
    await expect(
      form.locator("dl").locator("dd", { hasText: "قطعة" }),
    ).toContainText(/١٥٠٫٠٠\sج\.م\./);
    await expect(form.locator("p", { hasText: /الإجمالي الجديد: / })).toContainText("٣٠٠");

    // New quantity 3 → client-side total preview updates to 450.
    await waitHydrated(page);
    await page.locator("#res-quantity").fill("3");
    await expect(form.locator("p", { hasText: /الإجمالي الجديد: / })).toContainText("٤٥٠");
    // The save button stays disabled until the explicit amendment
    // consent is checked.
    await expect(page.getByRole("button", { name: "حفظ الكمية" })).toBeDisabled();
    await page.getByLabel(/أوافق على الكمية المعدَّلة/).check();
    await expect(page.getByRole("button", { name: "حفظ الكمية" })).toBeEnabled();
    await page.getByRole("button", { name: "حفظ الكمية" }).click();

    // ADR-004: acceptance is PRESERVED at the amended quantity — no
    // "not accepted yet" banner, no re-accept form — and the server
    // total (450) is shown in the summary.
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible({ timeout: 30000 });
    await expect(form.locator("dl").getByText("3 وحدة", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "أقبل العرض الحالي" })).toHaveCount(0);
    const detail = await apiGet(
      request,
      `/api/v1/me/participations/${page.url().split("/").pop()}`,
      BUYER,
    );
    expect(detail.quantity).toBe(3);
    expect(detail.acceptedOfferVersionId).toBe(offerVersionId);
    expect(detail.totalMinor).toBe("45000");
  });

  test("failed amendment leaves the old reservation untouched", async ({ page, request }) => {
    const title = uniqueTitle("تعديل فاشل اختبار");
    const { group, offerVersionId } = await createPublishedGroup(request, ORG_D, title, 3);
    expect(offerVersionId).toBeTruthy();

    // Buyer joins qty 2; a second buyer fills the last unit (3/3).
    await joinAndOpenReservation(page, request, title, group.slug);
    const participationId = page.url().split("/").pop() as string;
    await apiPost(request, `/api/v1/groups/${group.id}/join`, BUYER2, {
      quantity: 1,
      offerVersionId,
      acceptedTerms: true,
    });

    // Amending 2 → 3 exceeds capacity: the server refuses, the UI
    // shows the failure, and the old reservation is untouched.
    await waitHydrated(page);
    await page.locator("#res-quantity").fill("3");
    await page.getByLabel(/أوافق على الكمية المعدَّلة/).check();
    await page.getByRole("button", { name: "حفظ الكمية" }).click();
    // getByRole("alert") is ambiguous: Next's route announcer is also
    // role=alert, so match the error text itself (single element).
    await expect(page.getByText("Not enough capacity")).toBeVisible({ timeout: 30000 });
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible({ timeout: 30000 });
    const form = page.locator("form[aria-label='تغيير الكمية']");
    await expect(form.locator("dl").getByText("2 وحدة", { exact: true })).toBeVisible();
    let detail = await apiGet(request, `/api/v1/me/participations/${participationId}`, BUYER);
    expect(detail.quantity).toBe(2);
    expect(detail.acceptedOfferVersionId).toBe(offerVersionId);
    expect(detail.totalMinor).toBe("30000");

    // A PATCH without amendmentConsent is refused by the server (400)
    // and also leaves the reservation untouched.
    const res = await request.patch(`/api/v1/participations/${participationId}/quantity`, {
      headers: { ...apiHeaders(BUYER), "Idempotency-Key": crypto.randomUUID() },
      data: { quantity: 3, offerVersionId },
    });
    expect(res.status()).toBe(400);
    detail = await apiGet(request, `/api/v1/me/participations/${participationId}`, BUYER);
    expect(detail.quantity).toBe(2);
    expect(detail.acceptedOfferVersionId).toBe(offerVersionId);
  });
});
