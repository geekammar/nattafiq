/**
 * B01 e2e — product UI/UX flows against the LOCAL dev server only
 * (pnpm dev, local Postgres + seed-test-fixtures). Never run against a
 * live URL: sandbox Chromium cannot reach the internet.
 *
 * Fixture auth: extraHTTPHeaders { "x-dev-fixture": ... } + env
 * ALLOW_DEV_AUTH_FIXTURES=true. Each test creates its own group via the
 * API so tests are independent; the wizard flow is exercised end-to-end
 * through the UI once, and the remaining flows drive the same API
 * routes the UI calls.
 *
 * Rate-limit budget: group creation is 5/24h per account. The suite
 * creates 5 groups per project run, split across three fixture
 * organizers (ORG_A 2, ORG_B 2, ORG_D 1 — the B02r member-access
 * CONFIRMING test uses fixture-organizer-4, which b01-refresh.spec.ts
 * also uses on its own disposable database in CI), so desktop + mobile
 * runs combined stay within budget. Reservations are located by their
 * unique group title, never by list position, because both projects
 * share one database and one set of fixture users.
 *
 * B02 repair workstream 4 (member access) extends this file without
 * adding invitation redeems: the private-invite test below reuses its
 * single redeem to prove pending-minimal -> approved-member /g/ views,
 * and the CONFIRMING test opens its round via the API (no redeem).
 *
 * Invitation attempts: this suite uses 1 valid redeem per project run
 * (the private-invite test). Invalid/expired/revoked token messaging
 * is covered by tests/e2e/b01-invitations.spec.ts (which owns the
 * unknown/expired/revoked/malformed cases); the old invalid-token
 * test that used to live here was removed as redundant in the B01
 * repair (2026-11-29) to keep the suite-wide invite:ip budget
 * (10/10min, shared across all e2e files on one database) inside
 * its limit. CI splits e2e into two jobs on separate disposable
 * databases (see .github/workflows/ci.yml: e2e-a runs this file +
 * b01-invitations.spec.ts + smoke.spec.ts, e2e-b runs
 * b01-refresh.spec.ts).
 *
 * NOTE: these tests need DATABASE_URL + ALLOW_DEV_AUTH_FIXTURES=true on
 * the dev server. Without a database they fail at the first API call —
 * that is an environment precondition, not a UI failure.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The local dev server compiles each route on first hit, so the long
// flows need more than the default 30s test timeout.
test.describe.configure({ timeout: 120_000 });

const ORG_A = "fixture-organizer";
const ORG_B = "fixture-organizer-2";
const ORG_D = "fixture-organizer-4";
const BUYER = "fixture-buyer";
const BUYER2 = "fixture-buyer-2";
const SUSPENDED = "fixture-suspended-buyer";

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
 * hydration silently loses the input (a native check/fill is wiped when
 * React attaches). Wait for network idle after every navigation and
 * after every action that reloads the page, before the next interaction.
 * Text assertions auto-wait, so they need no such guard.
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

test.describe("B01 landing", () => {
  test("landing CTAs are functional and honest", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /نتفق — مع بعض، أرخص/ })).toBeVisible();
    // Scoped to #main: the B02 mobile bottom nav has its own
    // "مجموعاتي" / "حجوزاتي" links, so the unscoped role query matches
    // two elements on mobile (strict-mode violation).
    const hero = page.locator("#main");
    await expect(hero.getByRole("link", { name: "أنشئ مجموعة" })).toBeVisible();
    await expect(hero.getByRole("link", { name: "مجموعاتي" })).toBeVisible();
    await expect(hero.getByRole("link", { name: "حجوزاتي" })).toBeVisible();
    // No invented listings anywhere on the landing page.
    await expect(page.getByText("لا توجد قائمة عامة للمجموعات")).toBeVisible();
    // The CTA honestly points at /groups/new, but a guest is redirected
    // to /sign-in by that page (server redirect — creating a group
    // requires a signed-in verified account). Asserting /groups/new was
    // racy: after hydration the URL is /groups/new only transiently
    // during client navigation, while before hydration the server 302
    // goes straight to /sign-in — that is why this failed on slow and
    // mobile runs. The deterministic guest outcome is /sign-in.
    await expect(hero.getByRole("link", { name: "أنشئ مجموعة" })).toHaveAttribute("href", "/groups/new");
    await waitHydrated(page);
    await hero.getByRole("link", { name: "أنشئ مجموعة" }).click();
    await expect(page).toHaveURL(/\/sign-in/);
  });

  test("no horizontal overflow on desktop and mobile", async ({ page }) => {
    await page.goto("/");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});

test.describe("B01 create wizard", () => {
  test("wizard: details -> offer -> review -> publish -> share sheet", async ({ page }) => {
    const title = uniqueTitle("قهوة مختصة — مجموعة اختبار");
    await setFixture(page, ORG_A);
    await page.goto("/groups/new");
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: "إنشاء مجموعة جديدة" })).toBeVisible();

    // Step 1: details.
    await page.locator("#w-min").fill("3");
    const deadline = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const local = new Date(deadline.getTime() - deadline.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    await page.locator("#w-deadline").fill(local);
    await page.getByRole("button", { name: "التالي" }).click();

    // Step 2: offer.
    await expect(page.locator("#w-offer-title")).toBeVisible();
    await page.locator("#w-offer-title").fill(title);
    await page.locator("#w-offer-unitPrice").fill("250");
    await page.locator("#w-offer-supplierName").fill("مورد اختبار");
    await page.locator("#w-offer-acceptance").fill("رسالة واتساب من المورد بتأكيد السعر والكمية");
    await page.getByRole("button", { name: "التالي" }).click();

    // Step 3: review + publish.
    await expect(page.getByText("راجع قبل النشر")).toBeVisible();
    await expect(page.getByText(title)).toBeVisible();
    await page.getByRole("button", { name: "نشر المجموعة" }).click();

    // Share sheet after publish.
    await expect(page.getByText("مجموعتك جاهزة للمشاركة")).toBeVisible();
    await expect(page.getByRole("button", { name: "مشاركة الرابط" })).toBeVisible();
    await expect(page.getByRole("button", { name: "نسخ الرابط" })).toBeVisible();
    const viewLink = page.getByRole("link", { name: "عرض صفحة المجموعة" });
    await expect(viewLink).toBeVisible();
    await viewLink.click();
    await expect(page).toHaveURL(/\/g\//);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  });
});

test.describe("B01 public group + join", () => {
  test("public group page renders DTO, join + quantity + accept + withdraw + cancel state", async ({
    page,
    request,
  }) => {
    const title = uniqueTitle("منتج اختبار");
    const { group, offerVersionId } = await createPublishedGroup(request, ORG_B, title);
    expect(offerVersionId).toBeTruthy();

    // Public page: title, group price, progress, no join while signed out.
    // B02 closure §8 (frictionless auth): the guest CTA is now a button
    // that opens the auth sheet (intent-preserving) instead of a plain
    // link to /sign-in — a guest still cannot join before signing in.
    await page.goto(`/g/${group.slug}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("الدفع عند الاستلام")).toBeVisible();
    await expect(page.getByRole("button", { name: "تسجيل الدخول للانضمام" })).toBeVisible();

    // Join as buyer.
    await setFixture(page, BUYER);
    await page.goto(`/g/${group.slug}`);
    await waitHydrated(page);
    await page.locator("#join-quantity").fill("2");
    await page.getByLabel(/قرأت تفاصيل العرض/).check();
    await page.getByRole("button", { name: "انضم الآن" }).click();
    await expect(page.getByText("تم تسجيل انضمامك بنجاح.")).toBeVisible();

    // Reservation detail (located by the unique group title).
    await page.goto("/my-reservations");
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: "حجوزاتي" })).toBeVisible();
    await page.locator("li", { hasText: title }).getByRole("link", { name: "التفاصيل" }).click();
    await expect(page).toHaveURL(/\/my-reservations\//);
    await expect(page.getByText("ملخص الحجز")).toBeVisible();
    await waitHydrated(page);
    // Joining a FINAL offer with accepted terms already records the
    // acceptance server-side, so the offer shows as accepted here.
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible();

    // Quantity amendment (ADR-004): one explicit step — the form
    // shows the current quantity, unit price and new total, and the
    // save button stays disabled until the amendment consent is
    // checked. With consent the acceptance is PRESERVED at the new
    // quantity (no re-accept step) and the total is server-recalculated.
    await waitHydrated(page);
    await page.locator("#res-quantity").fill("3");
    // The "٤٥٠" total appears twice (total line + consent label) — scope to the total line.
    await expect(
      page.locator("form[aria-label='تغيير الكمية'] p", { hasText: /الإجمالي الجديد: / }),
    ).toContainText("٤٥٠");
    await expect(page.getByRole("button", { name: "حفظ الكمية" })).toBeDisabled();
    await page.getByLabel(/أوافق على الكمية المعدَّلة/).check();
    await page.getByRole("button", { name: "حفظ الكمية" }).click();
    // Acceptance preserved — no "not accepted yet" banner, no re-accept form.
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible({ timeout: 15000 });
    await expect(page.locator("#res-quantity")).toHaveValue("3");
    await expect(page.getByRole("button", { name: "أقبل العرض الحالي" })).toHaveCount(0);
    await waitHydrated(page);

    // Withdraw.
    await page.getByRole("button", { name: "انسحب من المجموعة" }).click();
    await expect(page.getByText("منسحب")).toBeVisible();

    // Organizer cancels the group. B02 repair (workstream 4): a
    // cancelled public group still opens and displays its status
    // instead of becoming a misleading dead link; joining stays closed.
    const detail = await apiGet(request, `/api/v1/groups/${group.id}`, ORG_B);
    await apiPost(request, `/api/v1/groups/${group.id}/cancel`, ORG_B, {
      expectedRevision: detail.revision,
      reason: "اختبار إلغاء",
    });
    await page.goto(`/g/${group.slug}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("أُلغيت هذه المجموعة.")).toBeVisible();
    await expect(page.getByRole("button", { name: "انضم الآن" })).toHaveCount(0);
  });

  test("unknown slug renders a neutral not-found state", async ({ page }) => {
    await page.goto("/g/does-not-exist-slug");
    await waitHydrated(page);
    await expect(page.getByText("المجموعة غير موجودة")).toBeVisible();
    await expect(page.getByText("الدفع عند الاستلام")).toHaveCount(0);
  });
});

test.describe("B01 private invite", () => {
  test("invite redeem -> pending, organizer approves", async ({ page, request }) => {
    // Private group.
    const title = uniqueTitle("منتج خاص اختبار");
    const body = createGroupBody(title);
    body.visibility = "PRIVATE";
    const created = await apiPost(request, "/api/v1/groups", ORG_A, body);
    const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, ORG_A, {
      expectedRevision: created.group.revision,
    });
    const invitation = await apiPost(request, `/api/v1/groups/${published.id}/invitations`, ORG_A, {});
    expect(invitation.token).toBeTruthy();

    // Neutral invite page reveals nothing about the group.
    await setFixture(page, BUYER2);
    await page.goto(`/invite/${invitation.token}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: "دعوة خاصة" })).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
    await expect(page.getByText("مورد اختبار")).toHaveCount(0);
    await page.locator("#invite-quantity").fill("1");
    await page.getByRole("button", { name: "إرسال طلب الانضمام" }).click();
    await expect(page.getByText("طلبك قيد المراجعة.")).toBeVisible();

    // B02 repair (workstream 4): a pending applicant opening /g/ sees
    // ONLY their minimal status — no title, no offer, no member data.
    await page.goto(`/g/${published.slug}`);
    await waitHydrated(page);
    await expect(page.getByText("طلبك بانتظار موافقة المنظم")).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
    await expect(page.getByText("مورد اختبار")).toHaveCount(0);

    // Organizer dashboard shows the pending approval and approves it.
    await setFixture(page, ORG_A);
    await page.goto(`/my-groups/${published.id}`);
    await waitHydrated(page);
    await expect(page.getByText("يحتاج إجراءً الآن:")).toBeVisible();
    await expect(page.getByText("بانتظار موافقتك: 1 طلب انضمام")).toBeVisible();
    await page.getByRole("button", { name: "موافقة" }).first().click();
    await expect(page.getByText("يحتاج إجراءً الآن:")).toHaveCount(0, { timeout: 15000 });

    // B02 repair (workstream 4): the approved member now opens /g/ —
    // the Defect 4 case — with their reservation card, including on a
    // fresh load. Private metadata stays neutral (page title).
    await setFixture(page, BUYER2);
    await page.goto(`/g/${published.slug}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("حجزك الحالي")).toBeVisible();
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible();
    expect(await page.title()).toBe("نتفق — مع بعض، أرخص");
    await page.goto(`/g/${published.slug}`);
    await expect(page.getByText("حجزك الحالي")).toBeVisible();

    // A stranger still gets the same neutral 404 — no existence leak.
    await setFixture(page, BUYER);
    await page.goto(`/g/${published.slug}`);
    await waitHydrated(page);
    await expect(page.getByText("المجموعة غير موجودة")).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
    await expect(page.getByText("الدفع عند الاستلام")).toHaveCount(0);
    expect(await page.title()).toBe("نتفق — مع بعض، أرخص");

    // A suspended account is denied member access the same way.
    await setFixture(page, SUSPENDED);
    await page.goto(`/g/${published.slug}`);
    await expect(page.getByText("المجموعة غير موجودة")).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);

    // The in-app links that point members at /g/ resolve too: the
    // my-groups list, the my-reservations list, and the reservation
    // detail actions (participation-actions.tsx).
    await setFixture(page, BUYER2);
    await page.goto("/my-groups");
    await waitHydrated(page);
    await page.locator("li", { hasText: title }).getByRole("link", { name: "عرض المجموعة" }).click();
    await expect(page).toHaveURL(/\/g\//);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await page.goto("/my-reservations");
    await waitHydrated(page);
    await page.locator("li", { hasText: title }).getByRole("link", { name: "صفحة المجموعة" }).click();
    await expect(page).toHaveURL(/\/g\//);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await page.goto("/my-reservations");
    await waitHydrated(page);
    await page.locator("li", { hasText: title }).getByRole("link", { name: "التفاصيل" }).click();
    await expect(page).toHaveURL(/\/my-reservations\//);
    await page.getByRole("link", { name: "عرض صفحة المجموعة" }).click();
    await expect(page).toHaveURL(/\/g\//);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  });

});

test.describe("B02r member access — public CONFIRMING group", () => {
  test("public CONFIRMING group still opens; member card on fresh load; suspended viewer sees public only", async ({
    page,
    request,
  }) => {
    const title = uniqueTitle("منتج تأكيد اختبار");
    const { group, offerVersionId } = await createPublishedGroup(request, ORG_D, title);
    // Buyer joins qty 2 (minUnits 2) to reach the minimum, then the
    // organizer opens a confirmation round -> CONFIRMING.
    await apiPost(request, `/api/v1/groups/${group.id}/join`, BUYER, {
      quantity: 2,
      offerVersionId,
      acceptedTerms: true,
    });
    const detail = await apiGet(request, `/api/v1/groups/${group.id}`, ORG_D);
    await apiPost(request, `/api/v1/groups/${group.id}/confirmation-rounds`, ORG_D, {
      expectedRevision: detail.revision,
      offerVersionId,
      deadline: futureDeadline(2),
    });

    // Guest: the group still opens, its status is shown, joining is closed.
    await page.goto(`/g/${group.slug}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("بانتظار التأكيد", { exact: true })).toBeVisible();
    await expect(page.getByText("المجموعة في مرحلة التأكيد — الانضمام مغلق حاليًا.")).toBeVisible();
    await expect(page.getByRole("button", { name: "انضم الآن" })).toHaveCount(0);

    // Approved member: reservation card, including on a fresh load.
    await setFixture(page, BUYER);
    await page.goto(`/g/${group.slug}`);
    await waitHydrated(page);
    await expect(page.getByText("حجزك الحالي")).toBeVisible();
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible();
    await page.goto(`/g/${group.slug}`);
    await expect(page.getByText("حجزك الحالي")).toBeVisible();

    // Suspended viewer: the public projection only — no member treatment.
    await setFixture(page, SUSPENDED);
    await page.goto(`/g/${group.slug}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("حجزك الحالي")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "انضم الآن" })).toHaveCount(0);
  });
});

test.describe("B01 waitlist + offer re-acceptance", () => {
  test("waitlist promote + new offer requires re-acceptance", async ({ page, request }) => {
    // Small group: min 1, max 1 — second joiner waitlists.
    const title = uniqueTitle("منتج سعة محدودة");
    const body = createGroupBody(title);
    body.minUnits = 1;
    body.maxUnits = 1;
    const created = await apiPost(request, "/api/v1/groups", ORG_B, body);
    const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, ORG_B, {
      expectedRevision: created.group.revision,
    });
    const offerVersionId = published.currentOfferVersionId as string;

    // Buyer 1 takes the only unit, then withdraws to free capacity.
    const join1 = await apiPost(request, `/api/v1/groups/${published.id}/join`, BUYER, {
      quantity: 1,
      offerVersionId,
      acceptedTerms: true,
    });
    expect(join1.state).toBe("RESERVED");
    // Buyer 2 joins while full -> waitlisted.
    const join2 = await apiPost(request, `/api/v1/groups/${published.id}/join`, BUYER2, {
      quantity: 1,
      offerVersionId,
      acceptedTerms: true,
      waitlistIfFull: true,
    });
    expect(join2.state).toBe("WAITLISTED");
    await apiPost(request, `/api/v1/participations/${join1.participationId}/withdraw`, BUYER, {});

    // Organizer promotes from the dashboard.
    await setFixture(page, ORG_B);
    await page.goto(`/my-groups/${published.id}`);
    await waitHydrated(page);
    await expect(page.getByText("في قائمة الانتظار: 1 مشارك")).toBeVisible();
    await page.getByRole("button", { name: "ترقية من الانتظار" }).first().click();
    // Generous timeout: the promote POST + page reload compile the
    // route on first hit in the dev server (slow on throttled CPUs).
    await expect(page.getByText("في قائمة الانتظار: 1 مشارك")).toHaveCount(0, { timeout: 15000 });

    // Buyer 2 accepts the original offer, then organizer publishes a new
    // offer version — buyer 2 must re-accept explicitly.
    await apiPost(request, `/api/v1/participations/${join2.participationId}/accept-offer`, BUYER2, {
      offerVersionId,
      acceptedTerms: true,
    });
    const detail = await apiGet(request, `/api/v1/groups/${published.id}`, ORG_B);
    const newTitle = `عرض جديد ${Date.now()}`;
    const newOffer = { ...createGroupBody(title).offer, title: newTitle, unitPriceMinor: "12000" };
    await apiPost(request, `/api/v1/groups/${published.id}/offers`, ORG_B, {
      expectedRevision: detail.revision,
      offer: newOffer,
    });

    await setFixture(page, BUYER2);
    await page.goto("/my-reservations");
    await waitHydrated(page);
    // The list shows the CURRENT offer title, which is now the new offer.
    await page.locator("li", { hasText: newTitle }).getByRole("link", { name: "التفاصيل" }).click();
    await expect(page.getByText("لم تقبل العرض الحالي بعد")).toBeVisible();
    await expect(page.getByRole("button", { name: "أقبل العرض الحالي" })).toBeVisible();
  });
});
