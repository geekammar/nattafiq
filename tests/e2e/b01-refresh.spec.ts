/**
 * B01 refresh regression — after every successful mutation the UI must
 * show authoritative server state WITHOUT a manual reload.
 *
 * This is the regression suite for the live-observed defect where the
 * public group page kept showing stale progress (0/10) after a
 * successful join until the user reloaded manually. The fix is
 * router.refresh() after each mutation (no window.location.reload(),
 * no optimistic counters as the source of truth).
 *
 * Rules for this file:
 * - NO page.reload() anywhere in the assertion paths — every
 *   assertion below must pass on the live page right after the
 *   mutation, driven only by the app's own refresh.
 * - Each test creates its own group via the API so tests stay
 *   independent. Rate-limit budget: group creation is 5/24h per
 *   account. This file creates 4 groups per project run, split
 *   across fixture-organizer-3 and fixture-organizer-4 (2 each) —
 *   dedicated organizers this file owns, so desktop + mobile runs
 *   combined stay within budget and never share b01.spec.ts's
 *   organizers. Invitation redeem attempts are 10/10min per IP
 *   (invite:ip) across the whole suite: this file uses 1 per project
 *   run (the approval test). On one database the whole suite sits
 *   exactly at 10 (b01.spec.ts 2 + b01-invitations.spec.ts 6 + this
 *   file 2); CI therefore splits e2e into two jobs on separate
 *   disposable databases (see .github/workflows/ci.yml: e2e-a runs
 *   b01.spec.ts + b01-invitations.spec.ts + smoke.spec.ts, e2e-b
 *   runs this file). Repeated local runs on the same database will
 *   hit the budgets and need a database reset.
 * - Fixture auth and helpers mirror b01.spec.ts (kept duplicated
 *   here on purpose: b01.spec.ts is owned by another workstream).
 *
 * Local only (pnpm dev, local Postgres + seed-test-fixtures). Never
 * run against a live URL.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The local dev server compiles each route on first hit, so the long
// flows need more than the default 30s test timeout.
test.describe.configure({ timeout: 120_000 });

const ORG_A = "fixture-organizer-3";
const ORG_B = "fixture-organizer-4";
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
 * Click a dashboard row action, retrying once if the click landed
 * before React hydrated the button: on slow mobile emulation a
 * pre-hydration click is silently lost (no error, no request). The
 * retry only fires while the expected change has not appeared, so a
 * successful first click is never double-submitted.
 */
async function clickUntilGone(page: Page, buttonName: string, goneText: string) {
  const button = page.getByRole("button", { name: buttonName }).first();
  await button.click();
  try {
    await expect(page.getByText(goneText)).toHaveCount(0, { timeout: 10000 });
  } catch {
    await button.click();
  }
  await expect(page.getByText(goneText)).toHaveCount(0, { timeout: 60000 });
}

/**
 * Pages render SSR HTML before React hydrates: interacting before
 * hydration silently loses the input. Wait for network idle after
 * every navigation and after every action that reloads the page,
 * before the next interaction. Text assertions auto-wait, so they
 * need no such guard.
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

test.describe("B01 refresh after join", () => {
  test("join updates progress and participant count without reload", async ({ page, request }) => {
    const title = uniqueTitle("منتج تحديث تلقائي");
    const { group } = await createPublishedGroup(request, ORG_B, title);

    await setFixture(page, BUYER);
    await page.goto(`/g/${group.slug}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    // Stale-state baseline: nothing reserved yet.
    await expect(page.getByText("0 من 100 وحدة")).toBeVisible();
    await expect(page.getByText("0 مشارك حاجز")).toBeVisible();

    await page.locator("#join-quantity").fill("2");
    await page.getByLabel(/قرأت تفاصيل العرض/).check();
    await page.getByRole("button", { name: "انضم الآن" }).click();
    await expect(page.getByText("تم تسجيل انضمامك بنجاح.")).toBeVisible();

    // No reload: the server-rendered progress must already show the
    // new reservation. (Before the fix this still showed 0/100 until
    // a manual reload.)
    await expect(page.getByText("2 من 100 وحدة")).toBeVisible();
    await expect(page.getByText("1 مشارك حاجز")).toBeVisible();
    await expect(page.getByText("0 من 100 وحدة")).toHaveCount(0);
  });
});

test.describe("B01 refresh after quantity / accept / withdraw / cancel", () => {
  test("quantity change (acceptance preserved), withdrawal and cancellation update without reload", async ({
    page,
    request,
  }) => {
    // Long flow with several cold route compilations on a throttled
    // dev server — needs more than the suite default.
    test.setTimeout(180_000);
    const title = uniqueTitle("منتج تحديث الحجز");
    const { group, offerVersionId } = await createPublishedGroup(request, ORG_A, title);
    const join = await apiPost(request, `/api/v1/groups/${group.id}/join`, BUYER, {
      quantity: 2,
      offerVersionId,
      acceptedTerms: true,
    });
    expect(join.state).toBe("RESERVED");

    // Quantity change (ADR-004, B02 repair workstream 1): one explicit
    // step — the form shows the new total and the save button stays
    // disabled until the amendment consent is checked. With consent
    // the acceptance is PRESERVED at the new quantity (no re-accept
    // step) and the total is server-recalculated. Server state, no
    // reload: the summary shows the new quantity and the input keeps
    // its value across the refresh (no full remount).
    await setFixture(page, BUYER);
    await page.goto("/my-reservations");
    await waitHydrated(page);
    await page.locator("li", { hasText: title }).getByRole("link", { name: "التفاصيل" }).click();
    await expect(page.getByText("ملخص الحجز")).toBeVisible();
    await waitHydrated(page);
    await page.locator("#res-quantity").fill("3");
    // The "٤٥٠" total appears twice (total line + consent label) — scope to the total line.
    await expect(
      page.locator("form[aria-label='تغيير الكمية'] p", { hasText: /الإجمالي الجديد: / }),
    ).toContainText("٤٥٠");
    await expect(page.getByRole("button", { name: "حفظ الكمية" })).toBeDisabled();
    await page.getByLabel(/أوافق على الكمية المعدَّلة/).check();
    await page.getByRole("button", { name: "حفظ الكمية" }).click();
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("لم تقبل العرض الحالي بعد")).toHaveCount(0);
    await expect(page.locator("#res-quantity")).toHaveValue("3");
    await expect(page.locator("dl dd").first()).toContainText("3 وحدة");
    await expect(page.getByRole("button", { name: "أقبل العرض الحالي" })).toHaveCount(0);

    // Withdrawal.
    await page.getByRole("button", { name: "انسحب من المجموعة" }).click();
    await expect(page.getByText("منسحب")).toBeVisible({ timeout: 60000 });
    await expect(page.getByRole("button", { name: "انسحب من المجموعة" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "حفظ الكمية" })).toHaveCount(0);

    // Organizer cancels the same group; the dashboard must show the
    // cancelled lifecycle without a reload.
    await setFixture(page, ORG_A);
    await page.goto(`/my-groups/${group.id}`);
    await waitHydrated(page);
    await expect(page.getByRole("button", { name: "إلغاء المجموعة" })).toBeVisible();
    // The open click can be lost pre-hydration (see clickUntilGone):
    // retry once if the form did not open.
    const cancelButton = page.getByRole("button", { name: "إلغاء المجموعة" });
    await cancelButton.click();
    try {
      await expect(page.locator("#cancel-reason")).toBeVisible({ timeout: 10000 });
    } catch {
      await cancelButton.click();
    }
    await page.locator("#cancel-reason").fill("اختبار إلغاء");
    await page.getByRole("button", { name: "تأكيد الإلغاء" }).click();
    await expect(page.getByText("ملغاة")).toBeVisible({ timeout: 60000 });
    await expect(page.getByRole("button", { name: "إلغاء المجموعة" })).toHaveCount(0);
    await expect(page.getByText("تجمع مشاركين")).toHaveCount(0);

    // The public page now renders the cancelled status (B02 repair,
    // workstream 4) instead of the old neutral not-found state:
    // title + status, joining closed.
    await page.goto(`/g/${group.slug}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("أُلغيت هذه المجموعة.")).toBeVisible();
    await expect(page.getByText("المجموعة غير موجودة")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "انضم الآن" })).toHaveCount(0);
  });
});

test.describe("B01 refresh after private approval", () => {
  test("organizer approval updates the dashboard without reload", async ({ page, request }) => {
    const title = uniqueTitle("منتج خاص تحديث");
    const body = createGroupBody(title);
    body.visibility = "PRIVATE";
    const created = await apiPost(request, "/api/v1/groups", ORG_A, body);
    const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, ORG_A, {
      expectedRevision: created.group.revision,
    });
    const invitation = await apiPost(request, `/api/v1/groups/${published.id}/invitations`, ORG_A, {});
    expect(invitation.token).toBeTruthy();

    await setFixture(page, BUYER2);
    await page.goto(`/invite/${invitation.token}`);
    await waitHydrated(page);
    await page.locator("#invite-quantity").fill("1");
    await page.getByRole("button", { name: "إرسال طلب الانضمام" }).click();
    // Generous timeout: the first hit on the redeem route in the dev
    // server compiles it, which is slow on throttled sandbox CPUs.
    await expect(page.getByText("طلبك قيد المراجعة.")).toBeVisible({ timeout: 60000 });

    await setFixture(page, ORG_A);
    await page.goto(`/my-groups/${published.id}`);
    await waitHydrated(page);
    await expect(page.getByText("بانتظار موافقتك: 1 طلب انضمام")).toBeVisible();
    await clickUntilGone(page, "موافقة", "بانتظار موافقتك: 1 طلب انضمام");
    // No reload: the pending banner and the pending chip must be gone
    // and the member must show as reserved.
    await expect(page.getByText("يحتاج إجراءً الآن:")).toHaveCount(0);
    await expect(page.getByText("بانتظار موافقة المنظم")).toHaveCount(0);
    // Generous timeout: the first hit on the approve route in the dev
    // server compiles it, which is slow on throttled sandbox CPUs.
    await expect(page.getByText("محجوز", { exact: true })).toBeVisible({ timeout: 60000 });
  });
});

test.describe("B01 refresh after waitlist promotion and offer change", () => {
  test("promotion, new offer and re-acceptance update without reload", async ({ page, request }) => {
    // Long flow with several cold route compilations on a throttled
    // dev server — needs more than the suite default.
    test.setTimeout(180_000);
    // Small group: min 1, max 1 — second joiner waitlists.
    const title = uniqueTitle("منتج سعة محدودة تحديث");
    const body = createGroupBody(title);
    body.minUnits = 1;
    body.maxUnits = 1;
    const created = await apiPost(request, "/api/v1/groups", ORG_B, body);
    const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, ORG_B, {
      expectedRevision: created.group.revision,
    });
    const offerVersionId = published.currentOfferVersionId as string;

    const join1 = await apiPost(request, `/api/v1/groups/${published.id}/join`, BUYER, {
      quantity: 1,
      offerVersionId,
      acceptedTerms: true,
    });
    expect(join1.state).toBe("RESERVED");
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
    await clickUntilGone(page, "ترقية من الانتظار", "في قائمة الانتظار: 1 مشارك");
    // Generous timeout: the first hit on the promote route in the dev
    // server compiles it, which is slow on throttled sandbox CPUs.
    await expect(page.getByText("محجوز", { exact: true })).toBeVisible({ timeout: 60000 });

    // Buyer 2 accepts the original offer via the UI.
    await setFixture(page, BUYER2);
    await page.goto("/my-reservations");
    await waitHydrated(page);
    await page.locator("li", { hasText: title }).getByRole("link", { name: "التفاصيل" }).click();
    await expect(page.getByText("ملخص الحجز")).toBeVisible();
    await waitHydrated(page);
    // Joining with acceptedTerms already recorded the acceptance
    // against the original offer (even while waitlisted), so after
    // promotion the offer already shows as accepted — no separate
    // accept step is needed here.
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible({ timeout: 60000 });

    // Organizer publishes a new offer version via the UI.
    const newTitle = `عرض جديد ${Date.now()}`;
    await setFixture(page, ORG_B);
    await page.goto(`/my-groups/${published.id}`);
    await waitHydrated(page);
    await page.getByRole("button", { name: "نشر عرض جديد" }).click();
    // The open click can be lost pre-hydration (see clickUntilGone):
    // retry once if the form did not open.
    try {
      await expect(page.locator("#new-offer-title")).toBeVisible({ timeout: 10000 });
    } catch {
      await page.getByRole("button", { name: "نشر عرض جديد" }).click();
    }
    await page.locator("#new-offer-title").fill(newTitle);
    await page.locator("#new-offer-unitPrice").fill("120");
    await page.locator("#new-offer-supplierName").fill("مورد اختبار");
    await page.locator("#new-offer-acceptance").fill("رسالة واتساب من المورد بتأكيد السعر والكمية");
    await page.getByRole("button", { name: "نشر العرض الجديد" }).click();
    // No reload: the dashboard must already show the new offer and
    // its version, and the form must have closed. Generous timeout:
    // the first hit on the offers route compiles it in the dev server.
    await expect(page.getByText(newTitle)).toBeVisible({ timeout: 60000 });
    await expect(page.getByText("الإصدار 2")).toBeVisible();
    await expect(page.getByRole("button", { name: "نشر عرض جديد" })).toBeVisible();

    // Buyer 2 must re-accept the new offer explicitly, via the UI.
    await setFixture(page, BUYER2);
    await page.goto("/my-reservations");
    await waitHydrated(page);
    await page.locator("li", { hasText: newTitle }).getByRole("link", { name: "التفاصيل" }).click();
    await expect(page.getByText("ملخص الحجز")).toBeVisible();
    await waitHydrated(page);
    // The new offer title appears twice on this page (page heading
    // and current-offer title — the offer title IS the group title),
    // so assert on the heading role to avoid a strict-mode violation.
    await expect(page.getByRole("heading", { name: newTitle })).toBeVisible();
    await expect(page.getByText("لم تقبل العرض الحالي بعد")).toBeVisible();
    await page.getByLabel(/قرأت العرض الحالي/).check();
    await page.getByRole("button", { name: "أقبل العرض الحالي" }).click();
    // Generous timeout: the first hit on the accept-offer route in
    // the dev server compiles it (this is the test's first accept).
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible({ timeout: 60000 });
  });
});
