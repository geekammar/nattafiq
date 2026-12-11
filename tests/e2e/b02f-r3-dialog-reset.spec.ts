/**
 * B02f Round 3 — dialog-open quantity reset + intent shadowing
 * (regression tests).
 *
 * Live defect (2026-12-08, staging afa273b, browser task 777eaac5):
 * a guest typed qty 2 while the JS bundle was still loading, so the
 * keystrokes changed the DOM only and React state stayed "1". The
 * click on "تسجيل الدخول للانضمام" then saved intent qty 1 and the
 * re-render snapped the input back to 1 — and the post-sign-in
 * restore, the reservation and the (never appearing) amend prompt
 * all faithfully used the wrong quantity. Round-2's peek fix could
 * not catch it: the intent saved at dialog-open was already qty 1.
 *
 * The discriminating test is the JS-delayed typing + SYNTHETIC
 * click (no blur): a real mouse click blurs the input first and
 * the blur handler commits the DOM value, which masked the defect
 * in every earlier test (all used fill() or real clicks after
 * hydration). These tests fail on the round-2 code and pass on
 * the round-3 fix (live-DOM read in openAuth/submit + mount
 * reconciliation in JoinForm; newest-wins intent load).
 *
 * Also covered: intent shadowing — an older session entry must not
 * shadow a newer local entry — and the malformed-invite message
 * appearing on page load (not only after submit).
 *
 * Local dev server + disposable Postgres only. Never staging/prod.
 * Fixture budget: ONE group on fixture-organizer (invite-cross-tab
 * already creates 2 on the same organizer in e2e-e; total 3/5).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { JOIN_INTENT_KEY, JOIN_INTENT_LOCAL_KEY } from "../../src/lib/join-intent";

const CREATOR = "fixture-organizer";
const RETURNER = "fixture-organizer-3";

function apiHeaders(fixture: string) {
  return { "x-dev-fixture": fixture, "Content-Type": "application/json" };
}

async function apiPost(request: APIRequestContext, path: string, fixture: string, body: unknown) {
  const res = await request.post(path, {
    headers: { ...apiHeaders(fixture), "Idempotency-Key": crypto.randomUUID() },
    data: body,
  });
  if (!res.ok()) throw new Error(`POST ${path} -> ${res.status()} ${await res.text()}`);
  return (await res.json()).data;
}

function futureDeadline(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

async function createPublishedGroup(request: APIRequestContext) {
  const created = await apiPost(request, "/api/v1/groups", CREATOR, {
    intent: "KNOWN_OFFER",
    visibility: "PUBLIC_LINK",
    paymentPolicy: "COD",
    fulfillmentPolicy: "SUPPLIER",
    productKind: "PHYSICAL",
    minUnits: 5,
    maxUnits: 100,
    collectionDeadline: futureDeadline(),
    offer: {
      title: `R3 dialog reset ${Date.now()}`,
      description: "عرض اختبار آلي",
      unitLabel: "قطعة",
      pricingKind: "FINAL",
      currency: "EGP",
      // 1000 EGP/unit, no extras: qty 2 -> 2000 EGP, qty 1 -> 1000 EGP
      // (same arithmetic as staging group Qn13s7qBs1dHdayKYCTaSQ).
      unitPriceMinor: "100000",
      referencePriceMinor: "150000",
      extraPerUnitMinor: "0",
      extraPerParticipantMinor: "0",
      supplierName: "مورد اختبار",
      supplierAcceptanceSource: "رسالة واتساب من المورد بتأكيد السعر والكمية",
      deliveryTerms: "تسليم خلال أسبوع",
      cancellationTerms: "إلغاء قبل انتهاء التجميع",
    },
  });
  const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, CREATOR, {
    expectedRevision: created.group.revision,
  });
  return {
    group: published,
    slug: published.slug as string,
    groupId: published.id as string,
    offerVersionId: published.currentOfferVersionId as string,
  };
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

/** Keyboard typing exactly like a browser agent: click, Ctrl+A, type. */
async function typeQtySelectAll(page: Page, value: string) {
  const input = page.locator("#join-quantity");
  await input.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(value, { delay: 60 });
}

async function readQtyState(page: Page) {
  return page.evaluate(
    ({ sessionKey, localKey }) => {
      const input = document.querySelector("#join-quantity") as HTMLInputElement | null;
      return {
        value: input ? input.value : null,
        session: window.sessionStorage.getItem(sessionKey),
        local: window.localStorage.getItem(localKey),
      };
    },
    { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY },
  );
}

function storedQuantity(raw: string | null): number | null {
  if (!raw) return null;
  try {
    return (JSON.parse(raw) as { quantity: number }).quantity;
  } catch {
    return null;
  }
}

/** Delay every JS bundle 6s, so typing happens before React attaches. */
async function delayJs(page: Page) {
  await page.route("**/*.js", async (route) => {
    await new Promise((r) => setTimeout(r, 6000));
    await route.continue().catch(() => undefined);
  });
}

async function syntheticJoinClick(page: Page) {
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("تسجيل الدخول للانضمام"),
    );
    (btn as HTMLButtonElement | undefined)?.click();
  });
  await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();
}

let slug = "";
let groupId = "";
let offerVersionId = "";

test.beforeAll(async ({ request }) => {
  const main = await createPublishedGroup(request);
  slug = main.slug;
  groupId = main.groupId;
  offerVersionId = main.offerVersionId;
  expect(slug).toBeTruthy();
});

test.describe("B02f R3 — pre-hydration typing must survive dialog open", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  test("JS-delayed typing + synthetic click (no blur) keeps qty 2 and saves intent qty 2", async ({ page }) => {
    // The live defect: typing while the bundle loads leaves React
    // state at "1" while the DOM shows "2"; a click that does not
    // blur the input first (synthetic / assistive click) used to
    // save intent qty 1 and snap the input to 1 on re-render.
    await delayJs(page);
    await page.goto(`/g/${slug}`, { waitUntil: "commit", timeout: 180_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await typeQtySelectAll(page, "2");
    expect((await readQtyState(page)).value).toBe("2");
    await waitHydrated(page);
    await syntheticJoinClick(page);
    const after = await readQtyState(page);
    expect(after.value).toBe("2");
    expect(storedQuantity(after.session)).toBe(2);
    expect(storedQuantity(after.local)).toBe(2);
    await page.waitForTimeout(2000);
    expect((await readQtyState(page)).value).toBe("2");
  });

  test("JS-delayed typing + real mouse click keeps qty 2 (blur rescues the desync)", async ({ page }) => {
    await delayJs(page);
    await page.goto(`/g/${slug}`, { waitUntil: "commit", timeout: 180_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await typeQtySelectAll(page, "2");
    await waitHydrated(page);
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible();
    expect((await readQtyState(page)).value).toBe("2");
    expect(storedQuantity((await readQtyState(page)).session)).toBe(2);
  });

  test("older session intent does not shadow a newer local intent (other group)", async ({ page }) => {
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await page.evaluate(
      ({ sessionKey, localKey, gid, oid }) => {
        const staleSession = {
          groupId: "00000000-0000-4000-8000-000000000099",
          offerVersionId: "00000000-0000-4000-8000-000000000098",
          quantity: 1,
          savedAt: Date.now() - 60_000,
        };
        const freshLocal = { groupId: gid, offerVersionId: oid, quantity: 2, savedAt: Date.now() };
        window.sessionStorage.setItem(sessionKey, JSON.stringify(staleSession));
        window.localStorage.setItem(localKey, JSON.stringify(freshLocal));
      },
      { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY, gid: groupId, oid: offerVersionId },
    );
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    expect(await page.locator("#join-quantity").inputValue()).toBe("2");
  });

  test("older session qty-1 does not shadow a newer local qty-2 (same group)", async ({ page }) => {
    await page.goto(`/g/${slug}`, { timeout: 180_000 });
    await waitHydrated(page);
    await page.evaluate(
      ({ sessionKey, localKey, gid, oid }) => {
        const oldSession = { groupId: gid, offerVersionId: oid, quantity: 1, savedAt: Date.now() - 60_000 };
        const freshLocal = { groupId: gid, offerVersionId: oid, quantity: 2, savedAt: Date.now() };
        window.sessionStorage.setItem(sessionKey, JSON.stringify(oldSession));
        window.localStorage.setItem(localKey, JSON.stringify(freshLocal));
      },
      { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY, gid: groupId, oid: offerVersionId },
    );
    await page.reload({ timeout: 180_000 });
    await waitHydrated(page);
    expect(await page.locator("#join-quantity").inputValue()).toBe("2");
  });

  test("malformed invite token shows the copy-full-link message on load", async ({ page }) => {
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": RETURNER });
    await page.goto("/invite/abc123", { timeout: 180_000 });
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: "دعوة خاصة" })).toBeVisible();
    await expect(
      page.locator('form[aria-label="استخدام دعوة خاصة"] [role="alert"]'),
    ).toContainText("رابط الدعوة غير مكتمل أو غير صحيح");
  });
});
