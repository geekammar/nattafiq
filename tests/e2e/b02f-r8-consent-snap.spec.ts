/**
 * B02f Round 8 — consent-snap regression (the named round-7 trigger).
 *
 * Round-7 live panel evidence (staging 399e3429, 2026-12-11 16:51 EET):
 *   S2 signed-in typed qty 2 (panel state=2 dom=2 intent=2 draft-cache=2)
 *   -> "draft 2->1 typing" + "reset 2->1 typing" at 16:51:09.705
 *   -> "draft 1->1 blur" at 16:51:10.421 -> join booked qty 1.
 * The "typing" cause means the quantity input's onChange fired with
 * value "1": a native `input` event on the focused field.
 *
 * Local reproduction (round-8 probe, b02f-r8-probe.spec.ts — run
 * 2026-12-11 on round-7 code, deleted before the round-8 commit;
 * full record in docs/B02F-FINAL-CLOSURE.md §18):
 *   P3 ArrowDown on the focused number input REPRODUCED the exact
 *   signature: native input event value 1 -> onChange "typing" ->
 *   snap-log "draft 2->1 typing" + "reset 2->1 typing", input kept
 *   focus until the join click, booked qty 1. P1 (panel ticking),
 *   P2 (spinner click), P4 (coordinate checkbox click), P5 (Tab+Space),
 *   P6 (router.refresh in flight at the click), P7 (real 15s poll),
 *   P8 (withdraw-then-join) all PASS on round-7 code (book qty 2).
 * Mechanism: a native decrement of the focused number input
 * (ArrowDown keypress — pressed to scroll while the field has focus —
 * or the spinner down-arrow) decrements 2->1 through the ordinary
 * onChange path, overwriting state + draft cache + intent to 1; by
 * submit time every source agrees on 1, so no submit-time cross-check
 * can recover 2. The ~700ms gap between the live "typing" event and
 * the "blur" event proves the snap was NOT delivered by the checkbox
 * click or the blur-change vehicle — it preceded the click. The
 * "consent tick" correlation in the live narrative is a
 * misattribution: the snap happened while the field still had focus,
 * ~700ms before the checkbox click blurred it.
 *
 * Fix (round 8): the quantity value may only change by explicit digit
 * entry — the inputs are text + inputMode="numeric" (no native
 * stepping: no ArrowUp/ArrowDown step, no spinner), plus the
 * diagnosis §7 step-5 guards: peek-before-adopt with never-adopt-"1"
 * while a valid intent holds >1, DOM/state/intent cross-check in
 * openAuth() and submit(), and the same guard in the reconciler's
 * adoption path. The ?debug=qty panel stays in the build.
 *
 * R8-S2, R8-S2b and R8-S1 FAIL on round-7 code (ArrowDown books qty 1
 * / intent 1) and PASS on the fix. R8-mount is a guard for the S1
 * transient mount snap (passes on round-7 code: restore wins — it
 * locks in that the snap never survives and never poisons
 * intent/draft-cache).
 *
 * Local dev server + disposable Postgres only. Never staging/prod.
 * Fixture budget: ONE group per project (2 per full run), creator
 * split by project — desktop on fixture-organizer (4/5 -> 5/5),
 * mobile on fixture-organizer-3 (4/5 -> 5/5) — both AT the 5/24h
 * limit, not over. Joiners hold no reservation on the group.
 */
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { JOIN_INTENT_KEY, JOIN_INTENT_LOCAL_KEY } from "../../src/lib/join-intent";

// Creator split by project (see header budget): desktop uses
// fixture-organizer, mobile-390 uses fixture-organizer-3.
function creatorFor(projectName: string): string {
  return projectName === "mobile-390" ? "fixture-organizer-3" : "fixture-organizer";
}

const JOINER_S2 = "fixture-buyer";
const JOINER_S2B = "fixture-buyer-2";
const JOINER_MOUNT = "fixture-organizer-4";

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

async function createPublishedGroup(request: APIRequestContext, creator: string) {
  const created = await apiPost(request, "/api/v1/groups", creator, {
    intent: "KNOWN_OFFER",
    visibility: "PUBLIC_LINK",
    paymentPolicy: "COD",
    fulfillmentPolicy: "SUPPLIER",
    productKind: "PHYSICAL",
    minUnits: 1,
    maxUnits: 100,
    collectionDeadline: futureDeadline(),
    offer: {
      title: `R8 consent snap ${Date.now()}`,
      description: "عرض اختبار آلي",
      unitLabel: "قطعة",
      pricingKind: "FINAL",
      currency: "EGP",
      unitPriceMinor: "1000",
      referencePriceMinor: "1500",
      extraPerUnitMinor: "0",
      extraPerParticipantMinor: "0",
      supplierName: "مورد اختبار",
      supplierAcceptanceSource: "رسالة واتساب من المورد بتأكيد السعر والكمية",
      deliveryTerms: "تسليم خلال أسبوع",
      cancellationTerms: "إلغاء قبل انتهاء التجميع",
    },
  });
  const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, creator, {
    expectedRevision: created.group.revision,
  });
  return {
    slug: published.slug as string,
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

type QtyLogEvent = {
  t: number;
  kind: string;
  scope: string;
  qtyFrom: number | null;
  qtyTo: number | null;
  cause: string;
  detail?: string;
};

async function getQtyLog(page: Page): Promise<QtyLogEvent[] | null> {
  return await page.evaluate(() => {
    const fn = (window as unknown as { __nattafiqQtyLog?: () => QtyLogEvent[] }).__nattafiqQtyLog;
    return typeof fn === "function" ? fn() : null;
  });
}

async function readIntent(page: Page) {
  return await page.evaluate(({ sessionKey, localKey }) => {
    const session = window.sessionStorage.getItem(sessionKey);
    const local = window.localStorage.getItem(localKey);
    return {
      value: (document.querySelector("#join-quantity") as HTMLInputElement | null)?.value ?? null,
      total: document.body.innerText.match(/الإجمالي:[^\n]*/)?.[0] ?? null,
      sessionQty: session ? (JSON.parse(session) as { quantity: number }).quantity : null,
      localQty: local ? (JSON.parse(local) as { quantity: number }).quantity : null,
      dialogVisible: !!document.querySelector('[role="dialog"]'),
    };
  }, { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY });
}

async function realTypeQty(page: Page, selector: string, value: string) {
  await page.locator(selector).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(value, { delay: 60 });
}

async function clearIntents(page: Page) {
  await page.evaluate(
    ({ sessionKey, localKey }) => {
      window.sessionStorage.removeItem(sessionKey);
      window.localStorage.removeItem(localKey);
    },
    { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY },
  );
}

async function openGroup(page: Page, slug: string, fixture: string | null) {
  if (fixture) await page.context().setExtraHTTPHeaders({ "x-dev-fixture": fixture });
  await page.goto(`/g/${slug}`, { timeout: 120_000 });
  await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
  await waitHydrated(page);
  await clearIntents(page);
  await page.waitForTimeout(1000);
}

async function bookQty(page: Page): Promise<string | null> {
  await page.getByRole("button", { name: "انضم الآن" }).click();
  await expect(page.getByText("تم تسجيل انضمامك بنجاح")).toBeVisible({ timeout: 30_000 });
  return await page.evaluate(() => document.body.innerText.match(/الكمية: \d+ وحدة/)?.[0] ?? null);
}

async function checkboxLocator(page: Page) {
  return page.locator('form[aria-label="الانضمام إلى المجموعة"] input[type="checkbox"]').first();
}

let slug = "";

test.describe("B02f R8 — consent-snap regression: ArrowDown must not reset typed 2", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  // Scoped to THIS describe (not file-level): see the r6 spec's note —
  // a file-level beforeAll re-runs before a second describe and
  // reassigns the shared group. One group per project, creator split
  // by project (header budget).
  test.beforeAll(async ({ request }: { request: APIRequestContext }, testInfo: TestInfo) => {
    const creator = creatorFor(testInfo.project.name);
    const main = await createPublishedGroup(request, creator);
    slug = main.slug;
    expect(slug).toBeTruthy();
  });

  test("R8-S2: signed-in typed 2 + ArrowDown + consent + join books qty 2", async ({ page }) => {
    await openGroup(page, slug, JOINER_S2);
    await realTypeQty(page, "#join-quantity", "2");
    await expect
      .poll(async () => (await readIntent(page)).total, { timeout: 10_000 })
      .toContain("٢٠٫٠٠");
    // The live S2 trigger, reproduced in probe P3: ArrowDown while
    // the quantity field has focus (pressed to scroll down toward
    // the checkbox). On round-7 code this native-decrements 2 -> 1
    // and books qty 1; on the fix it is a no-op (digit entry only).
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(700);
    const afterKey = await readIntent(page);
    console.log("R8-S2 after ArrowDown:", JSON.stringify(afterKey));
    expect(afterKey.value).toBe("2");
    expect(afterKey.total).toContain("٢٠٫٠٠");
    // NO re-type: like the live flow, checkbox + join straight after.
    await (await checkboxLocator(page)).click();
    await page.waitForTimeout(500);
    const afterCheckbox = await readIntent(page);
    console.log("R8-S2 after checkbox click:", JSON.stringify(afterCheckbox));
    expect(afterCheckbox.value).toBe("2");
    const done = await bookQty(page);
    console.log("R8-S2 booked:", done);
    expect(done).toBe("الكمية: 2 وحدة");
    // The snap must not have poisoned any durable source: no
    // "reset" event anywhere in the log, intent stayed 2.
    const log = await getQtyLog(page);
    const resets = (log ?? []).filter((e) => e.kind === "reset");
    console.log("R8-S2 resets:", JSON.stringify(resets));
    expect(resets).toEqual([]);
    expect(afterCheckbox.sessionQty).toBe(2);
    expect(afterCheckbox.localQty).toBe(2);
  });

  test("R8-S2b: ArrowUp also does not step the typed quantity", async ({ page }) => {
    await openGroup(page, slug, JOINER_S2B);
    await realTypeQty(page, "#join-quantity", "2");
    await expect
      .poll(async () => (await readIntent(page)).total, { timeout: 10_000 })
      .toContain("٢٠٫٠٠");
    // Symmetric guard: on round-7 code ArrowUp increments 2 -> 3
    // and books qty 3; on the fix it is a no-op.
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(700);
    const afterKey = await readIntent(page);
    console.log("R8-S2b after ArrowUp:", JSON.stringify(afterKey));
    expect(afterKey.value).toBe("2");
    await (await checkboxLocator(page)).click();
    await page.waitForTimeout(500);
    const done = await bookQty(page);
    console.log("R8-S2b booked:", done);
    expect(done).toBe("الكمية: 2 وحدة");
  });

  test("R8-S1: guest typed 2 + ArrowDown + dialog keeps qty 2 + intent 2", async ({ page }) => {
    // Guest: no fixture header, no sign-in.
    await openGroup(page, slug, null);
    await realTypeQty(page, "#join-quantity", "2");
    await expect
      .poll(async () => (await readIntent(page)).total, { timeout: 10_000 })
      .toContain("٢٠٫٠٠");
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(700);
    const afterKey = await readIntent(page);
    console.log("R8-S1 after ArrowDown:", JSON.stringify(afterKey));
    expect(afterKey.value).toBe("2");
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible({ timeout: 30_000 });
    const behind = await readIntent(page);
    console.log("R8-S1 behind dialog:", JSON.stringify(behind));
    expect(behind.dialogVisible).toBe(true);
    expect(behind.value).toBe("2");
    expect(behind.sessionQty).toBe(2);
    expect(behind.localQty).toBe(2);
  });

  test("R8-mount: typed 2 survives a full reload — restore wins, no reset, intent stays 2", async ({ page }) => {
    await openGroup(page, slug, JOINER_MOUNT);
    await realTypeQty(page, "#join-quantity", "2");
    await expect
      .poll(async () => (await readIntent(page)).total, { timeout: 10_000 })
      .toContain("٢٠٫٠٠");
    // Full reload: the form mounts with the default draft "1" and
    // the layout effect restores the saved intent (round-7 live:
    // mount -->1 at 16:49:17.062, corrected by "restore-layout"
    // 1ms later). The snap must never survive and never poison
    // intent/draft-cache: no "reset" event, intent stays 2.
    await page.reload({ timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await page.waitForTimeout(1500);
    const afterReload = await readIntent(page);
    console.log("R8-mount after reload:", JSON.stringify(afterReload));
    expect(afterReload.value).toBe("2");
    expect(afterReload.total).toContain("٢٠٫٠٠");
    expect(afterReload.sessionQty).toBe(2);
    expect(afterReload.localQty).toBe(2);
    const log = await getQtyLog(page);
    const resets = (log ?? []).filter((e) => e.kind === "reset");
    const restores = (log ?? []).filter((e) => e.cause === "restore-layout");
    console.log("R8-mount resets:", JSON.stringify(resets), "restores:", JSON.stringify(restores));
    expect(resets).toEqual([]);
    expect(restores.length).toBeGreaterThan(0);
  });
});
