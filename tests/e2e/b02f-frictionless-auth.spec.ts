/**
 * B02 final closure — frictionless auth completion (e2e).
 *
 * Regression tests for the two live-acceptance defects that the
 * same-tab suite (b02r-frictionless-auth.spec.ts) could not catch:
 *
 *  (a) Guest picks qty 2, auth completes in a NEW TAB (fresh tab in
 *      the same browser context: empty sessionStorage, shared
 *      localStorage — exactly what a Clerk Google-OAuth popup / a
 *      mobile-browser handoff / an "open sign-in in new tab" looks
 *      like) → returns to the same group with qty 2 restored. A
 *      sessionStorage-only variant (wipe the session store, reload)
 *      proves the 30-minute localStorage fallback alone does it.
 *  (b) A user who already holds a qty-1 reservation and returns with
 *      a pending intent for qty 2 sees the explicit amend prompt
 *      ("لديك حجز بكمية 1 — هل تريد تعديله إلى 2؟") linking to the
 *      amendment flow — not a silent qty-1 outcome.
 *  (c) Stale/expired intents and exhausted capacity are handled with
 *      a clear message and NO silent reservation.
 *
 * Auth round-trip note: the real Clerk sign-in (Google / email code)
 * cannot run against the local dev server — no Clerk keys are
 * configured locally, so the auth sheet renders its "unavailable"
 * note + the full-page fallback link, and /sign-in renders its
 * "unavailable" state. What this suite verifies end-to-end is
 * everything around it: the guest terms visible BEFORE login, the
 * intent surviving the new-tab round-trip (localStorage fallback),
 * the amend prompt, the stale-notice paths, and the capacity failure
 * — with a fixture sign-in standing in for the Clerk step. The real
 * Clerk round-trip (Google-first + email OTP, new-tab OAuth) is live
 * acceptance on staging.
 *
 * Fixture budget: group creation is rate-limited (5/24h per
 * organizer), so the tests run in ONE serial worker per project
 * (`mode: "serial"`) sharing two `beforeAll` groups — one creation
 * each per project run. The creator is `fixture-organizer-2`, which
 * no other suite uses as an organizer. (pnpm dev, local Postgres +
 * seed-test-fixtures). Never run against staging or production.
 */
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { JOIN_INTENT_KEY, JOIN_INTENT_LOCAL_KEY } from "../../src/lib/join-intent";

const CREATOR = "fixture-organizer-2";
const BUYER = "fixture-buyer";
const BUYER2 = "fixture-buyer-2";
const RETURNER = "fixture-organizer-3";
const STALE_USER = "fixture-organizer-4";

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

function trackFunnelEvents(page: Page): string[] {
  const seen: string[] = [];
  page.on("response", (resp) => {
    if (!resp.url().includes("/funnel-event")) return;
    try {
      const event = resp.request().postDataJSON()?.event;
      if (typeof event === "string") seen.push(event);
    } catch {
      // Not a funnel POST body — ignore.
    }
  });
  return seen;
}

async function expectFunnelEvent(seen: string[], event: string) {
  await expect.poll(() => seen.includes(event), { timeout: 180_000 }).toBe(true);
}

function futureDeadline(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function createGroupBody(title: string, maxUnits: number) {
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
      extraPerUnitMinor: "500",
      extraPerParticipantMinor: "1000",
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
  maxUnits: number,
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

async function setFixture(context: BrowserContext, fixture: string) {
  await context.setExtraHTTPHeaders({ "x-dev-fixture": fixture });
}

function uniqueTitle(prefix: string) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

async function waitHydrated(page: Page) {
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
    }
  }
}

const egp = new Intl.NumberFormat("ar-EG", {
  style: "currency",
  currency: "EGP",
  maximumFractionDigits: 2,
});

let slug = "";
let groupId = "";
let offerVersionId = "";
let smallSlug = "";
let smallGroupId = "";
let smallOfferVersionId = "";

test.beforeAll(async ({ request }) => {
  const main = await createPublishedGroup(request, CREATOR, uniqueTitle("إكمال المصادقة"), 100);
  slug = main.group.slug as string;
  groupId = main.group.id as string;
  offerVersionId = main.offerVersionId;
  const small = await createPublishedGroup(request, CREATOR, uniqueTitle("سعة مكتملة"), 4);
  smallSlug = small.group.slug as string;
  smallGroupId = small.group.id as string;
  smallOfferVersionId = small.offerVersionId;
  expect(slug).toBeTruthy();
  expect(groupId).toBeTruthy();
  expect(smallSlug).toBeTruthy();
});

test.describe("B02f frictionless auth completion — new-tab intent, amend prompt, stale/capacity", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  test("existing reservation: intent qty 2 shows the amend prompt, old qty-1 stays untouched", async ({
    page,
    request,
  }) => {
    // BUYER already holds a qty-1 reservation on this group (the
    // live-acceptance setup: guest chose 2, signed in, saw qty 1).
    await apiPost(request, `/api/v1/groups/${groupId}/join`, BUYER, {
      quantity: 1,
      offerVersionId,
      acceptedTerms: true,
    });
    const before = await apiGet(request, `/api/v1/groups/${groupId}`, BUYER);
    const participationId = before.myParticipation.id as string;
    expect(before.myParticipation.quantity).toBe(1);

    // Guest terms are visible BEFORE login (same server-provided
    // text the signed-in form confirms against — no invented terms).
    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
    const terms = page.getByLabel("شروط التسليم والإلغاء");
    await expect(terms).toContainText("تسليم خلال أسبوع");
    await expect(terms).toContainText("إلغاء قبل انتهاء التجميع");

    // Guest picks qty 2 and starts auth: the intent lands in BOTH
    // stores (session primary + local fallback).
    await fillQuantity(page, "2");
    await expect(page.getByText("الإجمالي:", { exact: false })).toContainText(egp.format(320));
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();
    const stored = await page.evaluate(
      ({ sessionKey, localKey }) => ({
        session: window.sessionStorage.getItem(sessionKey),
        local: window.localStorage.getItem(localKey),
      }),
      { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY },
    );
    expect(JSON.parse(stored.session ?? "{}").quantity).toBe(2);
    expect(JSON.parse(stored.local ?? "{}").quantity).toBe(2);

    // Auth completes in a NEW TAB (fresh tab: empty sessionStorage,
    // shared localStorage) as BUYER — the amend prompt appears, and
    // the old reservation is NOT silently changed.
    await setFixture(page.context(), BUYER);
    const tab = await page.context().newPage();
    await tab.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(tab);
    await expect(
      tab.getByText("لديك حجز بكمية 1 — هل تريد تعديله إلى 2؟"),
    ).toBeVisible({ timeout: 120_000 });
    await expect(tab.getByRole("link", { name: "تعديل حجزك إلى 2" })).toHaveAttribute(
      "href",
      `/my-reservations/${participationId}`,
    );
    await expect(tab.locator('[aria-label="حجزك الحالي"]')).toContainText("1 وحدة");
    const after = await apiGet(request, `/api/v1/groups/${groupId}`, BUYER);
    expect(after.myParticipation.quantity).toBe(1);

    // The prompt links to the real amendment flow.
    await tab.getByRole("link", { name: "تعديل حجزك إلى 2" }).click();
    await expect(tab).toHaveURL(new RegExp(`/my-reservations/${participationId}`), {
      timeout: 120_000,
    });
    await tab.close();
  });

  test("new tab + session wiped: qty 2 restored from the local fallback, explicit confirm only", async ({
    page,
    request,
  }) => {
    // BUYER2 holds no reservation on this group, so the join form
    // renders for them.
    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
    await fillQuantity(page, "2");
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();

    // No reservation was created by returning — the intent is only a
    // prefill, and the fixture sign-in stands in for the Clerk step.
    const before = await apiGet(request, `/api/v1/groups/${groupId}`, BUYER2);
    expect(before.myParticipation).toBeNull();

    // Simulate the new-tab loss precisely: wipe ONLY sessionStorage,
    // then reload as BUYER2. If qty 2 comes back, it came from the
    // localStorage fallback — sessionStorage had nothing to give.
    await page.evaluate((key) => window.sessionStorage.removeItem(key), JOIN_INTENT_KEY);
    await setFixture(page.context(), BUYER2);
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "auth_completed");
    await expect(page.locator("#join-quantity")).toHaveValue("2");

    // Explicit confirmation against the current server terms — the
    // return alone reserved nothing (myParticipation was null above).
    await page.getByLabel(/قرأت تفاصيل العرض/).check();
    await page.getByRole("button", { name: "انضم الآن" }).click();
    await expect(page.getByText("تم تسجيل انضمامك بنجاح.")).toBeVisible();
    await expect(page.getByText("الكمية: 2 وحدة")).toBeVisible();
  });

  test("true new tab: a fresh tab restores qty 2 via the shared local intent", async ({
    page,
  }) => {
    // RETURNER holds no reservation on this group. A brand-new tab in
    // the same context starts with EMPTY sessionStorage by
    // construction — a qty-2 restore there proves the local fallback.
    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
    await fillQuantity(page, "2");
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();

    await setFixture(page.context(), RETURNER);
    const tab = await page.context().newPage();
    const tabFunnel = trackFunnelEvents(tab);
    await tab.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(tab);
    await expectFunnelEvent(tabFunnel, "auth_completed");
    await expect(tab.locator("#join-quantity")).toHaveValue("2");
    // No auto-reserve on return: the success card is absent and the
    // join form is still waiting for an explicit confirmation.
    await expect(tab.getByText("تم تسجيل انضمامك بنجاح.")).toHaveCount(0);
    await expect(tab.getByRole("button", { name: "انضم الآن" })).toBeVisible();
    await tab.close();
  });

  test("expired intent: stale notice, qty 1, no silent reservation", async ({ page, request }) => {
    // STALE_USER holds no reservation on this group. Inject intents
    // that expired while "signing in" — local 31 min old (30m TTL),
    // session 25h old (24h TTL) — then reload.
    await setFixture(page.context(), STALE_USER);
    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
    await page.evaluate(
      ({ sessionKey, localKey, groupId: gid, offerVersionId: oid }) => {
        const staleLocal = { groupId: gid, offerVersionId: oid, quantity: 2, savedAt: Date.now() - 31 * 60 * 1000 };
        const staleSession = { groupId: gid, offerVersionId: oid, quantity: 2, savedAt: Date.now() - 25 * 60 * 60 * 1000 };
        window.localStorage.setItem(localKey, JSON.stringify(staleLocal));
        window.sessionStorage.setItem(sessionKey, JSON.stringify(staleSession));
      },
      { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY, groupId, offerVersionId },
    );
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    await expect(page.locator("#join-quantity")).toHaveValue("1");
    await expect(page.getByText("تغيّر العرض أو انتهت صلاحية اختيارك السابق")).toBeVisible({
      timeout: 120_000,
    });
    const after = await apiGet(request, `/api/v1/groups/${groupId}`, STALE_USER);
    expect(after.myParticipation).toBeNull();
  });


  test("round 2 — dialog open does not reset qty, and a guest reload restores qty 2", async ({
    page,
  }) => {
    // Live defect (2026-12-08, real Clerk same-tab modal): the form
    // behind the sign-in dialog IMMEDIATELY reset to qty 1 when the
    // dialog opened. Locally there are no Clerk keys, so the dialog
    // itself cannot remount the form — the discriminating part is the
    // reload: any remount while the dialog/intent is pending must
    // keep qty 2 (old code: guest branch never restored → qty 1).
    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
    await fillQuantity(page, "2");
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();
    await expect(page.locator("#join-quantity")).toHaveValue("2");
    // Remount as a guest (reload): the stored intent must prefill
    // qty 2 again — the dialog is gone, the choice is not.
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    await expect(page.locator("#join-quantity")).toHaveValue("2");
  });

  test("round 2 — qty 2 survives TWO remounts after sign-in, then confirms as qty 2", async ({
    page,
    request,
  }) => {
    // Live defect: one-shot consume cleared the intent on the first
    // post-auth mount; the remount (real Clerk soft navigation +
    // RSC re-fetch) found nothing and reset to qty 1. RETURNER holds
    // no reservation, so the join form renders for them.
    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
    await fillQuantity(page, "2");
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();

    await setFixture(page.context(), RETURNER);
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    await expect(page.locator("#join-quantity")).toHaveValue("2");
    // Second remount — the old one-shot intent is already gone here.
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    await expect(page.locator("#join-quantity")).toHaveValue("2");

    // And the quantity that survives is the one that is booked:
    // checking consent and submitting must create a qty-2
    // reservation, not a qty-1 one (live: the consent click reset
    // it to 1 and booked qty 1 / 30 EGP on P2).
    await page.getByLabel(/قرأت تفاصيل العرض/).check();
    await expect(page.locator("#join-quantity")).toHaveValue("2");
    await page.getByRole("button", { name: "انضم الآن" }).click();
    await expect(page.getByText("تم تسجيل انضمامك بنجاح.")).toBeVisible();
    await expect(page.getByText("الكمية: 2 وحدة")).toBeVisible();
    const after = await apiGet(request, `/api/v1/groups/${groupId}`, RETURNER);
    expect(after.myParticipation.quantity).toBe(2);
  });

  test("round 2 — amend prompt survives two remounts for an existing qty-1 reservation", async ({
    page,
  }) => {
    // BUYER holds the qty-1 reservation from the first test in this
    // file. Live: the prompt never appeared at all (intent consumed
    // on the first post-auth mount, remount found nothing).
    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
    await fillQuantity(page, "2");
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();

    await setFixture(page.context(), BUYER);
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    await expect(
      page.getByText("لديك حجز بكمية 1 — هل تريد تعديله إلى 2؟"),
    ).toBeVisible({ timeout: 120_000 });
    // Second remount — the old one-shot intent is already gone here.
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    await expect(
      page.getByText("لديك حجز بكمية 1 — هل تريد تعديله إلى 2؟"),
    ).toBeVisible({ timeout: 120_000 });
  });

  test("round 2 — amend input: Backspace then type 2 sticks (no revert to 1)", async ({
    page,
    request,
  }) => {
    // Live caveat: typing "2" into the reservation-page quantity
    // field reverted to 1 (the old `Number("") || 1` coercion snapped
    // the empty mid-edit value back to 1). Keyboard typing — not
    // fill() — is what exercises the empty-intermediate path.
    // BUYER holds the qty-1 reservation from the first test.
    const before = await apiGet(request, `/api/v1/groups/${groupId}`, BUYER);
    const participationId = before.myParticipation.id as string;
    expect(before.myParticipation.quantity).toBe(1);

    await setFixture(page.context(), BUYER);
    await page.goto(`/my-reservations/${participationId}`, { timeout: 180_000 });
    await waitHydrated(page);
    const input = page.locator("#res-quantity");
    await expect(input).toHaveValue("1");
    await input.click();
    await input.press("Backspace");
    await input.pressSequentially("2");
    await expect(input).toHaveValue("2");

    // The amended quantity is what gets saved — and the page shows
    // it without a manual reload (server-confirmed display +
    // self-healing revalidation, not only the fire-and-forget
    // router.refresh()).
    await page.getByLabel(/أوافق على الكمية المعدَّلة/).check();
    await page.getByRole("button", { name: "حفظ الكمية" }).click();
    const amendForm = page.locator('form[aria-label="تغيير الكمية"]');
    await expect(amendForm.locator("dd").first()).toContainText("2 وحدة", { timeout: 60_000 });
    const summary = page.locator('section[aria-labelledby="res-summary"]');
    await expect(summary.locator("dd").first()).toContainText("2 وحدة", { timeout: 120_000 });
    const after = await apiGet(request, `/api/v1/groups/${groupId}`, BUYER);
    expect(after.myParticipation.quantity).toBe(2);
  });

  test("exhausted capacity: restored qty 2, clear message, no reservation", async ({
    page,
    request,
  }) => {
    // Fill the small group to its max (4 units) before the guest
    // returns: BUYER 2 + BUYER2 2.
    await apiPost(request, `/api/v1/groups/${smallGroupId}/join`, BUYER, {
      quantity: 2,
      offerVersionId: smallOfferVersionId,
      acceptedTerms: true,
    });
    await apiPost(request, `/api/v1/groups/${smallGroupId}/join`, BUYER2, {
      quantity: 2,
      offerVersionId: smallOfferVersionId,
      acceptedTerms: true,
    });

    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${smallSlug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
    await fillQuantity(page, "2");
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();

    // Auth completes in a new tab as RETURNER: qty 2 is restored…
    await setFixture(page.context(), RETURNER);
    const tab = await page.context().newPage();
    await tab.goto(`/g/${smallSlug}`, { timeout: 180_000 });
    await waitHydrated(tab);
    await expect(tab.locator("#join-quantity")).toHaveValue("2");
    // …but the join is refused with a clear message, and nothing is
    // reserved (no waitlist opt-in was given). Scope the alert to the
    // join form: getByRole("alert") also matches Next's
    // #__next-route-announcer__ (an empty live region).
    await tab.getByLabel(/قرأت تفاصيل العرض/).check();
    await tab.getByRole("button", { name: "انضم الآن" }).click();
    await expect(
      tab.locator('form[aria-label="الانضمام إلى المجموعة"] [role="alert"]'),
    ).toContainText("اكتملت سعة المجموعة", { timeout: 60_000 });
    await expect(tab.getByText("تم تسجيل انضمامك بنجاح.")).toHaveCount(0);
    const after = await apiGet(request, `/api/v1/groups/${smallGroupId}`, RETURNER);
    expect(after.myParticipation).toBeNull();
    await tab.close();
  });
});
