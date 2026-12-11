/**
 * B02f Round 4 — refresh-snap quantity reset (regression tests).
 *
 * Live defect (2026-12-09, staging 98909e1, browser task dadc1cf8):
 * a guest TYPED qty 2 (form showed 2 / 200 EGP), clicked
 * "تسجيل الدخول للانضمام", and the quantity BEHIND the open Clerk
 * dialog was 1 / 100 EGP with the saved intent qty 1. The
 * stepper/ArrowUp path passed. Round 3's root cause (pre-hydration
 * typing, state stays "1") did NOT explain it: the total is
 * state-derived, so a visible 200 EGP means state WAS 2 — and the
 * round-3 fix (readLiveQuantity() at openAuth/submit) reads the DOM
 * at click time.
 *
 * Proven live trigger (diagnosis variants K/L, reproduced locally):
 * the guest's keystrokes never reach React state (a DOM-only write —
 * automation / autofill / pre-hydration typing that sets the field
 * without a React-visible input event), so state stays "1" while the
 * field shows "2". Then an intervening router.refresh() — the
 * freshness poll every 15s, a Clerk-load refresh, a cross-tab
 * invalidation — re-renders the CONTROLLED input with state "1" and
 * overwrites the DOM value back to "1" BEFORE the guest clicks.
 * openAuth() then faithfully reads 1 and saves intent qty 1. The
 * stepper never hit this: ArrowUp fires real input events, so state
 * was already 2 and the refresh preserved it.
 *
 * Fix: JoinForm (and the amend form, same latent pattern) reconciles
 * the live DOM value into React state on a 500ms interval, so a
 * DOM-only quantity is adopted within half a second — long before
 * any refresh can snap the field back — and the total preview
 * corrects itself too.
 *
 * These tests FAIL on the round-3 code (f667bca9) and PASS on the
 * round-4 fix. The forced-refresh variant is deterministic; the
 * natural-poll variant proves the real 15s poll path.
 *
 * Local dev server + disposable Postgres only. Never staging/prod.
 * Fixture budget: ONE group per project (two per full run) on
 * fixture-admin (b02r-frictionless-auth already creates 2 + hydration
 * creates 1 on desktop on the same organizer in e2e-e; total 5/5 —
 * AT the limit, do not add another admin group without re-checking).
 * The amend test reuses that group (joins as fixture-buyer through
 * the API), so no second group is created.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { JOIN_INTENT_KEY, JOIN_INTENT_LOCAL_KEY } from "../../src/lib/join-intent";

const CREATOR = "fixture-admin";
const BUYER = "fixture-buyer";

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
      title: `R4 refresh-snap ${Date.now()}`,
      description: "عرض اختبار آلي",
      unitLabel: "قطعة",
      pricingKind: "FINAL",
      currency: "EGP",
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
    slug: published.slug as string,
    title: created.group.title as string,
    groupId: created.group.id as string,
    offerVersionId: published.currentOfferVersionId as string,
  };
}

async function waitHydrated(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);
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

/** Pure DOM write: native setter, NO event — React is never notified.
 *  This is the desync the live browser agent's typing produced. */
async function jsSetQuantity(page: Page, selector: string, value: string) {
  await page.evaluate(
    ({ selector, value }: { selector: string; value: string }) => {
      const el = document.querySelector(selector) as HTMLInputElement | null;
      if (!el) throw new Error(`no ${selector}`);
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(el, value);
    },
    { selector, value },
  );
}

async function readJoinState(page: Page) {
  return await page.evaluate(
    ({ sessionKey, localKey }) => {
      const input = document.querySelector("#join-quantity") as HTMLInputElement | null;
      const card = input ? (input.closest(".card") as HTMLElement | null) : null;
      const dialog = document.querySelector('[role="dialog"]');
      return {
        inputValue: input ? input.value : null,
        totalText: card ? (card.innerText.match(/الإجمالي:[^\n]*/)?.[0] ?? null) : null,
        dialogVisible: !!dialog,
        session: window.sessionStorage.getItem(sessionKey),
        local: window.localStorage.getItem(localKey),
      };
    },
    { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY },
  );
}

async function forceRefresh(page: Page) {
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("nattafiq:invalidate", { detail: { scope: "all" } }));
  });
}

async function openDialog(page: Page) {
  await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
  await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible({ timeout: 30_000 });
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

test.describe("B02f R4 — DOM-only quantity must survive a refresh before dialog open", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  test("DOM-only qty 2 survives a forced refresh, dialog shows 2, intent is 2", async ({
    page,
  }) => {
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await page.waitForTimeout(1000);
    await jsSetQuantity(page, "#join-quantity", "2");
    // The reconciler adopts the DOM value into React state within
    // 500ms: the total preview must correct itself to 2000 EGP.
    await expect
      .poll(async () => (await readJoinState(page)).totalText, { timeout: 10_000 })
      .toContain("٢٬٠٠٠");
    const before = await readJoinState(page);
    expect(before.inputValue).toBe("2");
    // A refresh must no longer snap the field back to 1.
    await forceRefresh(page);
    await page.waitForTimeout(3000);
    const afterRefresh = await readJoinState(page);
    expect(afterRefresh.inputValue).toBe("2");
    expect(afterRefresh.totalText).toContain("٢٬٠٠٠");
    await openDialog(page);
    await page.waitForTimeout(2000);
    const after = await readJoinState(page);
    expect(after.dialogVisible).toBe(true);
    expect(after.inputValue).toBe("2");
    expect(after.totalText).toContain("٢٬٠٠٠");
    expect(after.session).toContain('"quantity":2');
    expect(after.local).toContain('"quantity":2');
  });

  test("DOM-only qty 2 survives the natural 15s poll tick, dialog shows 2", async ({
    page,
  }) => {
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await page.waitForTimeout(1000);
    await jsSetQuantity(page, "#join-quantity", "2");
    // Wait out a full poll interval (15s base) so a real
    // router.refresh() fires while the guest is still deciding.
    await page.waitForTimeout(20000);
    const before = await readJoinState(page);
    expect(before.inputValue).toBe("2");
    expect(before.totalText).toContain("٢٬٠٠٠");
    await openDialog(page);
    await page.waitForTimeout(2000);
    const after = await readJoinState(page);
    expect(after.dialogVisible).toBe(true);
    expect(after.inputValue).toBe("2");
    expect(after.session).toContain('"quantity":2');
    expect(after.local).toContain('"quantity":2');
  });

  test("amend form: DOM-only qty 3 survives a refresh and submits qty 3", async ({
    page,
    request,
  }) => {
    // Join qty 1 as the buyer via the API (the UI join path is covered
    // by b02r-quantity-amendment); the response carries the
    // participation id, so the test navigates straight to it instead
    // of picking from a list that accumulates across runs.
    const joined = await apiPost(request, `/api/v1/groups/${groupId}/join`, BUYER, {
      quantity: 1,
      offerVersionId,
      acceptedTerms: true,
      waitlistIfFull: false,
    });
    const participationId = joined.participationId as string;
    expect(participationId).toBeTruthy();
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER });
    await page.goto(`/my-reservations/${participationId}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("ملخص الحجز")).toBeVisible({ timeout: 30_000 });
    await waitHydrated(page);
    // DOM-only edit of the amend quantity (no React event).
    await jsSetQuantity(page, "#res-quantity", "3");
    // The reconciler adopts it into state within 500ms: the new total
    // must correct itself to 3000 EGP.
    await expect
      .poll(
        async () =>
          await page.evaluate(() => {
            const el = document.querySelector("#res-quantity") as HTMLInputElement | null;
            return el ? el.value : null;
          }),
        { timeout: 10_000 },
      )
      .toBe("3");
    await expect(page.getByText("الإجمالي الجديد:")).toContainText("٣٬٠٠٠");
    // A refresh must not snap the amend field back to 1.
    await forceRefresh(page);
    await page.waitForTimeout(3000);
    await expect(page.locator("#res-quantity")).toHaveValue("3");
    // Consent + submit: the server must record qty 3.
    await page.getByLabel(/أوافق على الكمية المعدَّلة/).check();
    await page.getByRole("button", { name: "حفظ الكمية" }).click();
    await expect(
      page.getByRole("form", { name: "تغيير الكمية" }).locator("dl"),
    ).toContainText("3 وحدة");
  });
});
