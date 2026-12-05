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
 * configured locally, so the auth sheet renders its "unavailable"
 * note + the full-page fallback link, and /sign-in renders its
 * "unavailable" state. What this suite verifies end-to-end is
 * everything around it: the guest preview (exact total incl. fees),
 * the auth sheet opening with the correct fallback redirect_url, the
 * intent surviving the navigation away and back (sessionStorage,
 * same tab) so the quantity is restored, the stale-intent notice
 * when the offer changed mid-auth, and the privacy-preserving funnel
 * events firing (group_viewed on load, join_intent + auth_started
 * on the CTA, auth_completed on the authenticated return). The Clerk
 * round-trip itself (passwordless email OTP as a sign-in method,
 * modal/bottom-sheet auth with real keys) is live-acceptance
 * verification on staging — see docs/B02C_AUTH_COMPLETION.md.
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

async function apiGet(request: APIRequestContext, path: string, fixture: string) {
  const res = await request.get(path, { headers: apiHeaders(fixture) });
  if (!res.ok()) {
    throw new Error(`GET ${path} -> ${res.status()} ${await res.text()}`);
  }
  return (await res.json()).data;
}

/** Funnel-event listener: records every funnel-event POST response
 * seen on this page, so assertions never miss an event that fired
 * before the assertion started (a cold dev server can take ~50s to
 * compile the group page, and the beacon fires on hydration — a
 * waitForResponse created before goto would burn its timeout on the
 * page load itself). Register once per test, before the first goto,
 * then assert with expect.poll. */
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
  await expect
    .poll(() => seen.includes(event), { timeout: 180_000 })
    .toBe(true);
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
  // networkidle is a heuristic, not a guarantee: under load it can
  // stall for minutes (HMR socket, freshness polling, slow chunks)
  // and eat the whole test timeout. Give it 60s, then proceed — the
  // funnel assertions below prove hydration far more reliably than
  // network quiet does.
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
let groupId = "";
let offerVersionId = "";

test.beforeAll(async ({ request }) => {
  const title = uniqueTitle("ضيف بلا تسجيل");
  const created = await createPublishedGroup(request, CREATOR, title);
  slug = created.group.slug as string;
  groupId = created.group.id as string;
  offerVersionId = created.offerVersionId;
  expect(slug).toBeTruthy();
  expect(groupId).toBeTruthy();
  expect(offerVersionId).toBeTruthy();
});

test.describe("B02r frictionless auth — guest quantity + intent", () => {
  // Serial: one worker, one shared beforeAll group (see the header
  // comment — group creation is rate-limited per organizer).
  // Timeout 600s (not the 30s default): a cold dev server on a
  // throttled, shared box can take ~2min to compile the group page
  // alone, and this test navigates three times (group -> sign-in ->
  // group). The sign-in navigation alone carries a 120s expect
  // timeout, and the funnel polls carry 180s each.
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  test("guest picks a quantity, sees the preview, signs in and returns with it preserved", async ({
    page,
  }) => {
    // 1. Guest opens the public group without authentication and sees
    // the full offer (acceptance test 1) — and the group_viewed
    // funnel event fires. The 180s goto timeout is deliberate: a
    // cold dev server can take ~50s to compile the group page.
    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
    await expect(page.getByRole("heading", { name: "ضيف بلا تسجيل" })).toBeVisible();

    // 2. Guest selects a quantity and views the cost preview
    // (acceptance test 2): 3 * (150 + 5) + 10 = 475 EGP.
    await fillQuantity(page, "3");
    await expect(page.getByText("الإجمالي:", { exact: false })).toContainText(egp.format(475));
    await expect(page.getByText("رسوم لكل وحدة:")).toContainText(egp.format(5));
    await expect(page.getByText("رسوم لكل مشارك:")).toContainText(egp.format(10));

    // 3. Guest initiates joining: the lightweight auth sheet opens
    // (acceptance tests 3-4, presentation half) and the join_intent
    // + auth_started funnel events fire. The sheet's full-page
    // fallback link returns to THIS group.
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "فتح صفحة تسجيل الدخول الكاملة" }),
    ).toHaveAttribute("href", `/sign-in?redirect_url=%2Fg%2F${slug}`);
    await expectFunnelEvent(funnelSeen, "join_intent");
    await expectFunnelEvent(funnelSeen, "auth_started");

    // 3b. The reliable redirect fallback: the full sign-in page
    // carries redirect_url back to this exact group. The generous
    // timeout is deliberate: under load, compiling + loading the
    // Clerk sign-in route can take well over the 15s default.
    await page.getByRole("link", { name: "فتح صفحة تسجيل الدخول الكاملة" }).click();
    await expect(page).toHaveURL(new RegExp(`/sign-in\\?redirect_url=%2Fg%2F${slug}`), {
      timeout: 120000,
    });

    // 4. Authenticated return (fixture sign-in stands in for the
    // Clerk round-trip, which needs staging keys): same tab, so the
    // saved intent is restored and the quantity is back to 3, and
    // the auth_completed funnel event fires.
    await setFixture(page, BUYER);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    // The funnel event fires in the same effects pass that restores
    // the quantity, so waiting for it first proves hydration before
    // the quantity assertion reads client state.
    await expectFunnelEvent(funnelSeen, "auth_completed");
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
    // Wait for the first page to finish hydrating BEFORE injecting
    // the foreign intent: the JoinForm effect is one-shot and clears
    // whatever it finds in storage. If hydration is still pending
    // (this page has a hydration mismatch that forces a slow client
    // re-render), the effect can run during the reload navigation —
    // after the evaluate set the intent — and consume it before the
    // reloaded page ever sees it. The group_viewed beacon fires in
    // the same post-hydration effects pass, so seeing it proves the
    // JoinForm effect has already run and the coast is clear.
    const funnelSeen = trackFunnelEvents(page);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expectFunnelEvent(funnelSeen, "group_viewed");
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
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    await expect(page.locator("#join-quantity")).toHaveValue("1");
    // The discard is surfaced, not silent: the guest is told their
    // earlier choice no longer applies. The 120s timeout is
    // deliberate: the notice is client state, so it only appears
    // after hydration — and this page has a hydration mismatch
    // (server/client text, pre-existing) that forces a slow full
    // client re-render under load.
    await expect(page.getByText("تغيّر العرض أو انتهت صلاحية اختيارك السابق")).toBeVisible({
      timeout: 120_000,
    });
  });

  test("an offer published while the guest signs in discards the intent with a notice", async ({
    page,
    request,
  }) => {
    // BUYER2 holds no reservation on this group, so the join form
    // renders for them. Runs LAST: publishing a new offer version
    // changes the group's current offer for any later test.
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await fillQuantity(page, "3");
    await expect(page.locator("#join-quantity")).toHaveValue("3");
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();

    // While the guest is signing in, the organizer publishes a new
    // offer version — the saved intent now names a stale offer.
    const detail = await apiGet(request, `/api/v1/groups/${groupId}`, CREATOR);
    const newOffer = {
      ...createGroupBody("ضيف بلا تسجيل").offer,
      title: `عرض جديد ${Date.now()}`,
      unitPriceMinor: "16000",
    };
    await apiPost(request, `/api/v1/groups/${groupId}/offers`, CREATOR, {
      expectedRevision: detail.revision,
      offer: newOffer,
    });

    // Authenticated return: the intent is discarded (quantity back
    // to 1) and the user is told why — never a silent booking
    // against changed terms (acceptance test 6).
    await setFixture(page, BUYER2);
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await expect(page.locator("#join-quantity")).toHaveValue("1");
    await expect(page.getByText("تغيّر العرض أو انتهت صلاحية اختيارك السابق")).toBeVisible({
      timeout: 120_000,
    });
  });
});
