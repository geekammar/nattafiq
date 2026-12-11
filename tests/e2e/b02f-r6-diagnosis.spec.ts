/**
 * B02f Round 6 — diagnosis variants, KEPT as a regression guard.
 *
 * Written as diagnosis for live round 5 (2026-12-09, staging ec53ed07,
 * browser task 6cee5f2b), which FAILED the decisive typed-quantity
 * checks AGAIN on the round-5 fix code (a90cc27):
 *   S1 guest: typed qty 2 (total 200 EGP, terms visible) -> qty 1
 *      behind the open dialog; intent qty 1; no reservation.
 *   S2 signed-in: typed qty 2 (total 200 EGP) -> consent-checkbox
 *      click snapped qty back to 1 (100 EGP); join booked qty 1.
 *   S3 amend via reservation page: typed qty 3 -> PASS (300 EGP).
 *
 * DIAGNOSIS OUTCOME (2026-12-09 ~18:40 EET, local dev + disposable
 * Postgres, desktop): all 4 variants PASS on round-5 code. Real
 * Playwright clicks DO fire pointerdown (log shows it before
 * change/blur), the capture works, a forced router.refresh() does
 * not snap a real-typed 2, and the dialog opens with qty 2 +
 * intent 2/2 (key-less fallback — no Clerk keys in this sandbox).
 * No variant remounts the input (node identity stable throughout).
 * So H1/H2 are refuted locally, H3 (Clerk-specific dialog snap)
 * cannot be tested locally and cannot explain S2 anyway, and H4
 * (initial-state asymmetry) is unproven as a cause. NO local variant
 * reproduces the live snap — the trigger is staging-only (loaded
 * Clerk / production build / live browser). The spec stays as a
 * GUARD: it locks in the live path (real typing + real clicks) so a
 * future refactor cannot silently break it.
 *
 * The total is STATE-derived, so a visible 20.00 EGP total (fixture
 * unit 10 EGP x2) means React state WAS 2 before the click. Rounds
 * 3-5 all modelled the defect as a DOM-only desync (state "1",
 * DOM "2") — but that model cannot produce a 20.00 EGP total.
 * Something resets state 2 -> 1 AT the click / dialog-open, and the
 * round-5 capture (pointerdown / onChange / live-DOM reads) does not
 * stop it live. The R4/R5 specs never exercised the live path: R5
 * used SYNTHETIC JS clicks only (btn.click()/cb.click() — no
 * pointerdown, no mousedown, no blur), and every variant used a
 * DOM-only native-setter write instead of REAL keystrokes.
 *
 * These variants close exactly that gap: REAL typing
 * (keyboard.type, real input events -> state 2) + REAL Playwright
 * clicks (pointerdown/mousedown/blur/mouseup/click) + a full event
 * log (event type, target, input value, total text, input-node
 * identity for remount detection, intent stores) sampled at every
 * step, plus forced router.refresh() (freshness-poll simulation)
 * between typing and clicking.
 *
 * Local dev server + disposable Postgres only. Never staging/prod.
 * Fixture budget: ONE group per project (2 per full run) on
 * fixture-buyer-2, shared by V1–V8 — as in R5, which creates its
 * own one group per project on the same account (job total 4/5).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { JOIN_INTENT_KEY, JOIN_INTENT_LOCAL_KEY } from "../../src/lib/join-intent";

const CREATOR = "fixture-buyer-2";
const BUYER = "fixture-buyer";
const BUYER2 = "fixture-buyer-2";

// V5–V8 run on the SAME group as V1–V4 (one group per project).
// BUYER/BUYER2 already hold reservations on it (V1/V2), so the join
// form would not render for them — V5/V6/V8 join as fixtures who
// hold no reservation on this group instead. Any verified,
// non-suspended fixture works; organizer-3/4 and organizer never
// join any other group in this job.
const JOINER_V5 = "fixture-organizer-3";
const JOINER_V6 = "fixture-organizer-4";
const JOINER_V8 = "fixture-organizer";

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
    minUnits: 1,
    maxUnits: 100,
    collectionDeadline: futureDeadline(),
    offer: {
      title: `R6 diagnosis ${Date.now()}`,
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
  const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, CREATOR, {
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

type Snapshot = {
  inputValue: string | null;
  totalText: string | null;
  sessionQty: number | null;
  localQty: number | null;
  sameNode: boolean | null;
  dialogVisible: boolean;
};

/** Install the event log + node marker. Call once per page load,
 *  BEFORE any typing. Returns nothing; read with readLog(). */
async function installEventLog(page: Page, inputId: string) {
  await page.evaluate(
    ({ inputId, sessionKey, localKey }) => {
      const w = window as unknown as Record<string, unknown>;
      const log: Array<Record<string, unknown>> = [];
      w.__r6log = log;
      const input = document.querySelector(`#${inputId}`) as HTMLInputElement | null;
      if (input) (input as unknown as Record<string, unknown>).__r6mark = true;
      const snap = () => {
        const el = document.querySelector(`#${inputId}`) as HTMLInputElement | null;
        const session = window.sessionStorage.getItem(sessionKey);
        const local = window.localStorage.getItem(localKey);
        const total = document.body.innerText.match(/الإجمالي:[^\n]*/)?.[0] ?? null;
        return {
          inputValue: el ? el.value : null,
          totalText: total,
          sessionQty: session ? (JSON.parse(session) as { quantity: number }).quantity : null,
          localQty: local ? (JSON.parse(local) as { quantity: number }).quantity : null,
          sameNode: el ? (el as unknown as Record<string, unknown>).__r6mark === true : null,
          dialogVisible: !!document.querySelector('[role="dialog"]'),
        };
      };
      w.__r6snap = snap;
      const types = ["pointerdown", "mousedown", "focus", "blur", "focusin", "focusout", "input", "change", "click"];
      for (const type of types) {
        document.addEventListener(
          type,
          (e) => {
            const t = e.target as HTMLElement | null;
            log.push({
              t: Date.now(),
              type,
              target: t ? `${t.tagName.toLowerCase()}#${t.id || ""}.${(t.className as string)?.toString().slice(0, 20) ?? ""}` : "?",
              ...snap(),
            });
          },
          true,
        );
      }
    },
    { inputId, sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY },
  );
}

async function readLog(page: Page): Promise<Array<Record<string, unknown>>> {
  return (await page.evaluate(() => (window as unknown as Record<string, unknown>).__r6log as Array<Record<string, unknown>>)) ?? [];
}

async function snapshot(page: Page): Promise<Snapshot> {
  return await page.evaluate(() => {
    const snap = (window as unknown as Record<string, unknown>).__r6snap as () => Snapshot;
    return snap();
  });
}

/** Real typing: focus, select-all, type — real input events, so
 *  React state follows the keystrokes (unlike a DOM-only write). */
async function realTypeQty(page: Page, selector: string, value: string) {
  await page.locator(selector).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(value, { delay: 60 });
}

async function domWriteQty(page: Page, sel: string, value: string) {
  await page.evaluate(
    ({ sel, value }) => {
      const el = document.querySelector(sel) as HTMLInputElement | null;
      if (!el) throw new Error(`no ${sel}`);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(el, value);
    },
    { sel, value },
  );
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

async function forceRefresh(page: Page) {
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("nattafiq:invalidate", { detail: { scope: "all" } }));
  });
}

function printLog(label: string, log: Array<Record<string, unknown>>) {
  console.log(`--- R6 log: ${label} (${log.length} events) ---`);
  for (const e of log) {
    console.log(
      `${String(e.type).padEnd(11)} ${String(e.target).padEnd(28)} value=${e.inputValue} total=${e.totalText} sess=${e.sessionQty} local=${e.localQty} sameNode=${e.sameNode} dialog=${e.dialogVisible}`,
    );
  }
}

let slug = "";
let groupId = "";
let offerVersionId = "";

test.describe("B02f R6 — diagnosis: real typing + real clicks", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  // Scoped to THIS describe (not file-level): a file-level beforeAll
  // re-ran before the second describe in the fix round (2026-12-09:
  // 3 groups created for 2 beforeAlls, and the re-run reassigned the
  // shared groupId — V7 then amended the wrong group). Scoping it
  // here makes it run exactly once per project, and the fix describe
  // REUSES this same group (no second beforeAll — group B was
  // deleted 2026-12-11: it pushed fixture-buyer-2 to 6 group
  // creations per full e2e-e run, over the 5/24h limit, and mobile
  // V5 setup hit HTTP 429 on 2026-12-10). CI budget: 1 creation per
  // project (2 per full run).
  test.beforeAll(async ({ request }) => {
    const main = await createPublishedGroup(request);
    slug = main.slug;
    groupId = main.groupId;
    offerVersionId = main.offerVersionId;
    expect(slug).toBeTruthy();
    // Deliberately NO pre-join for BUYER: live S2 ran with the
    // Participant holding NO reservation on Olive Oil (the qty-1
    // reservation came from S2 itself). A pre-joined buyer gets the
    // member view (MyReservationCard + AmendPrompt, NO JoinForm), so
    // #join-quantity would never attach — that is what killed the
    // first run of this spec (V1 timed out waiting for it).
  });

  test("V1 S2-analog: REAL typing 2 + REAL checkbox click + REAL join (signed-in, no prior reservation)", async ({ page }) => {
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER });
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await clearIntents(page);
    await installEventLog(page, "join-quantity");
    await page.waitForTimeout(1000);
    await realTypeQty(page, "#join-quantity", "2");
    const afterType = await snapshot(page);
    console.log("V1 after real typing:", JSON.stringify(afterType));
    expect(afterType.inputValue).toBe("2");
    // Total is state-derived: 20.00 EGP (10x2, fixture unit 10 EGP) proves state == 2.
    expect(afterType.totalText).toContain("٢٠٫٠٠");
    // REAL checkbox click (Playwright: pointerdown/mousedown/blur/click).
    await page.locator('form[aria-label="الانضمام إلى المجموعة"] input[type="checkbox"]').first().click();
    await page.waitForTimeout(500);
    const afterCheckbox = await snapshot(page);
    console.log("V1 after REAL checkbox click:", JSON.stringify(afterCheckbox));
    printLog("V1", await readLog(page));
    expect(afterCheckbox.inputValue).toBe("2");
    expect(afterCheckbox.totalText).toContain("٢٠٫٠٠");
    // REAL join click.
    await page.getByRole("button", { name: "انضم الآن" }).click();
    await expect(page.getByText("تم تسجيل انضمامك بنجاح")).toBeVisible({ timeout: 30_000 });
    const done = await page.evaluate(() => document.body.innerText.match(/الكمية: \d+ وحدة/)?.[0] ?? null);
    expect(done).toBe("الكمية: 2 وحدة");
  });

  test("V2 DOM-only write 2 + REAL checkbox click + REAL join (signed-in, no prior reservation)", async ({ page }) => {
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER2 });
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await clearIntents(page);
    await installEventLog(page, "join-quantity");
    await page.waitForTimeout(1000);
    await domWriteQty(page, "#join-quantity", "2");
    // Reconciler adopts within 500ms: total must correct to 200.
    await expect
      .poll(async () => (await snapshot(page)).totalText, { timeout: 10_000 })
      .toContain("٢٠٫٠٠");
    const afterAdopt = await snapshot(page);
    console.log("V2 after reconciler adopt:", JSON.stringify(afterAdopt));
    await page.locator('form[aria-label="الانضمام إلى المجموعة"] input[type="checkbox"]').first().click();
    await page.waitForTimeout(500);
    const afterCheckbox = await snapshot(page);
    console.log("V2 after REAL checkbox click:", JSON.stringify(afterCheckbox));
    printLog("V2", await readLog(page));
    expect(afterCheckbox.inputValue).toBe("2");
    expect(afterCheckbox.totalText).toContain("٢٠٫٠٠");
    await page.getByRole("button", { name: "انضم الآن" }).click();
    await expect(page.getByText("تم تسجيل انضمامك بنجاح")).toBeVisible({ timeout: 30_000 });
    const done = await page.evaluate(() => document.body.innerText.match(/الكمية: \d+ وحدة/)?.[0] ?? null);
    expect(done).toBe("الكمية: 2 وحدة");
  });

  test("V3 H2-analog: REAL typing 2, forced refresh, then REAL dialog-button click (guest)", async ({ page }) => {
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await clearIntents(page);
    await installEventLog(page, "join-quantity");
    await page.waitForTimeout(1000);
    await realTypeQty(page, "#join-quantity", "2");
    const afterType = await snapshot(page);
    console.log("V3 after real typing:", JSON.stringify(afterType));
    expect(afterType.totalText).toContain("٢٠٫٠٠");
    // Freshness-poll simulation: a router.refresh() between typing
    // and clicking (H2: the snap already happened before the click).
    await forceRefresh(page);
    await page.waitForTimeout(3000);
    const afterRefresh = await snapshot(page);
    console.log("V3 after forced refresh:", JSON.stringify(afterRefresh));
    expect(afterRefresh.inputValue).toBe("2");
    expect(afterRefresh.totalText).toContain("٢٠٫٠٠");
    await page.getByRole("button", { name: "تسجيل الدخول للانضمام" }).click();
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1000);
    const behind = await snapshot(page);
    console.log("V3 behind dialog:", JSON.stringify(behind));
    printLog("V3", await readLog(page));
    expect(behind.inputValue).toBe("2");
    expect(behind.sessionQty).toBe(2);
    expect(behind.localQty).toBe(2);
  });

  test("V4 S3-analog: amend form, REAL typing 3 + REAL checkbox click + REAL save", async ({ page, request }) => {
    // Reset BUYER's participation to qty 1 (V1 booked qty 2).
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
    await installEventLog(page, "res-quantity");
    await page.waitForTimeout(1000);
    await realTypeQty(page, "#res-quantity", "3");
    const afterType = await snapshot(page);
    console.log("V4 after real typing:", JSON.stringify(afterType));
    expect(afterType.inputValue).toBe("3");
    await page.locator('form[aria-label="تغيير الكمية"] input[type="checkbox"]').click();
    await page.waitForTimeout(500);
    const afterCheckbox = await snapshot(page);
    console.log("V4 after REAL checkbox click:", JSON.stringify(afterCheckbox));
    printLog("V4", await readLog(page));
    expect(afterCheckbox.inputValue).toBe("3");
    await page.getByRole("button", { name: "حفظ الكمية" }).click();
    // Poll (not a fixed wait): on a cold dev server the PATCH route
    // compiles on first use (~2s), so a fixed 2s wait can read the
    // summary before the save resolves — that flaked V4 in the fix
    // round (DB already qty 3, page still showing 1 at read time).
    await expect
      .poll(
        async () => {
          return await page.evaluate(() => {
            const dt = [...document.querySelectorAll("dt")].find((d) => d.textContent?.includes("الكمية الحالية"));
            const dd = dt?.nextElementSibling as HTMLElement | null;
            return dd?.innerText ?? null;
          });
        },
        { timeout: 30_000 },
      )
      .toContain("3 وحدة");
  });
});

/**
 * Round 6 FIX variants — remount-proof draft + snap instrumentation.
 *
 * V5–V8 FAIL on round-5 code (there is no `window.__nattafiqQtyLog`
 * at all, and a soft remount resets the draft to its initial value)
 * and PASS on the fix. They share this file's V1–V4 group — NO
 * second group: group B was deleted 2026-12-11 (it pushed
 * fixture-buyer-2 to 6 group creations per full e2e-e run, over the
 * 5/24h limit — mobile V5 setup hit HTTP 429 on 2026-12-10). V5/V6
 * join as fixture-organizer-3/4 and V8 types as fixture-organizer:
 * none of them holds a reservation on the shared group (BUYER and
 * BUYER2 already joined it in V1/V2), so the join form still
 * renders. CI e2e-e budget after the merge: buyer-2 at 4/5 for the
 * whole job (r5 2 + r6 2).
 */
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

function mountEvents(log: QtyLogEvent[], scope: string): QtyLogEvent[] {
  return log.filter((e) => (e.kind === "mount" || e.kind === "remount") && e.scope === scope);
}

function resetEvents(log: QtyLogEvent[]): QtyLogEvent[] {
  return log.filter((e) => e.kind === "reset");
}

/** Read the visible total line directly (no __r6snap dependency —
 *  a full reload wipes the installed helpers). */
async function readTotalText(page: Page): Promise<string | null> {
  return await page.evaluate(() => document.body.innerText.match(/الإجمالي:[^\n]*/)?.[0] ?? null);
}

async function softNavAwayAndBack(page: Page, slug: string): Promise<void> {
  await page.getByRole("link", { name: "نتفق — الصفحة الرئيسية" }).click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 30_000 });
  await page.goBack();
  await page.waitForURL((url) => url.pathname === `/g/${slug}`, { timeout: 30_000 });
  await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
}

test.describe("B02f R6 — fix: remount-proof draft + snap instrumentation", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  // No beforeAll here: this describe reuses the V1–V4 describe's
  // group (slug/groupId/offerVersionId above, set by its scoped
  // beforeAll, which runs first — describes run in declaration
  // order). See the JOINER_V5/V6/V8 note at the top of the file.

  test("V5 join soft-remount: typed 2 survives logo-link away + back (signed-in as fixture-organizer-3, no prior reservation)", async ({ page }) => {
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": JOINER_V5 });
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await clearIntents(page);
    await realTypeQty(page, "#join-quantity", "2");
    expect(await readTotalText(page)).toContain("٢٠٫٠٠");
    const logBefore = await getQtyLog(page);
    expect(logBefore, "snap log must exist (round-6 instrumentation)").not.toBeNull();
    expect(
      logBefore!.some((e) => e.kind === "draft" && e.qtyTo === 2 && e.cause === "typing"),
      `log after typing: ${JSON.stringify(logBefore)}`,
    ).toBe(true);
    // Soft navigation away and back: same JS context, so the form
    // REMOUNTS and must initialise from the cached draft — never
    // paint "1" first. The log's mount event carries the initial
    // draft: 2 on the fix, 1 on round-5 code.
    await softNavAwayAndBack(page, slug);
    await waitHydrated(page);
    const value = await page.locator("#join-quantity").inputValue();
    expect(value).toBe("2");
    expect(await readTotalText(page)).toContain("٢٠٫٠٠");
    const log = await getQtyLog(page);
    expect(log).not.toBeNull();
    const scope = `join:${groupId}:${offerVersionId}`;
    const mounts = mountEvents(log!, scope);
    expect(mounts.length, `mount events: ${JSON.stringify(log)}`).toBeGreaterThan(0);
    expect(mounts[mounts.length - 1]?.qtyTo).toBe(2);
    expect(resetEvents(log!), `no snap may be recorded: ${JSON.stringify(log)}`).toEqual([]);
    // End-to-end proof: the surviving draft books qty 2.
    await page.locator('form[aria-label="الانضمام إلى المجموعة"] input[type="checkbox"]').first().click();
    await page.getByRole("button", { name: "انضم الآن" }).click();
    await expect(page.getByText("تم تسجيل انضمامك بنجاح")).toBeVisible({ timeout: 30_000 });
    const done = await page.evaluate(() => document.body.innerText.match(/الكمية: \d+ وحدة/)?.[0] ?? null);
    expect(done).toBe("الكمية: 2 وحدة");
  });

  test("V6 join reload: typed 2 survives a full page reload via the pre-paint restore (signed-in as fixture-organizer-4, no prior reservation)", async ({ page }) => {
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": JOINER_V6 });
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await clearIntents(page);
    await realTypeQty(page, "#join-quantity", "2");
    expect(await readTotalText(page)).toContain("٢٠٫٠٠");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    expect(await page.locator("#join-quantity").inputValue()).toBe("2");
    expect(await readTotalText(page)).toContain("٢٠٫٠٠");
    const log = await getQtyLog(page);
    expect(log).not.toBeNull();
    expect(
      log!.some((e) => e.kind === "draft" && e.qtyTo === 2 && e.cause === "restore-layout"),
      `log after reload: ${JSON.stringify(log)}`,
    ).toBe(true);
    expect(resetEvents(log!), `no snap may be recorded: ${JSON.stringify(log)}`).toEqual([]);
  });

  test("V7 amend soft-remount: typed 3 survives logo-link away + back (signed-in, reservation qty 2)", async ({ page, request }) => {
    // BUYER2 holds the V2 reservation (qty 2) on group A; re-join
    // with the same quantity to recover its participation id.
    const joined = await apiPost(request, `/api/v1/groups/${groupId}/join`, BUYER2, {
      quantity: 2,
      offerVersionId,
      acceptedTerms: true,
      waitlistIfFull: false,
    });
    const participationId = joined.participationId as string;
    expect(participationId).toBeTruthy();
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER2 });
    await page.goto(`/my-reservations/${participationId}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("ملخص الحجز")).toBeVisible({ timeout: 30_000 });
    await waitHydrated(page);
    await realTypeQty(page, "#res-quantity", "3");
    expect(await page.locator("#res-quantity").inputValue()).toBe("3");
    const logBefore = await getQtyLog(page);
    expect(logBefore).not.toBeNull();
    expect(
      logBefore!.some((e) => e.kind === "draft" && e.qtyTo === 3 && e.cause === "typing"),
      `log after typing: ${JSON.stringify(logBefore)}`,
    ).toBe(true);
    // Soft navigation away and back within the reservation page.
    await page.getByRole("link", { name: "نتفق — الصفحة الرئيسية" }).click();
    await page.waitForURL((url) => url.pathname === "/", { timeout: 30_000 });
    await page.goBack();
    await page.waitForURL((url) => url.pathname === `/my-reservations/${participationId}`, { timeout: 30_000 });
    await page.locator("#res-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    expect(await page.locator("#res-quantity").inputValue()).toBe("3");
    const log = await getQtyLog(page);
    expect(log).not.toBeNull();
    const mounts = mountEvents(log!, `amend:${participationId}`);
    expect(mounts.length, `mount events: ${JSON.stringify(log)}`).toBeGreaterThan(0);
    expect(mounts[mounts.length - 1]?.qtyTo).toBe(3);
    expect(resetEvents(log!), `no snap may be recorded: ${JSON.stringify(log)}`).toEqual([]);
    // End-to-end proof: the surviving draft saves qty 3. Poll (not
    // a fixed wait) — see the V4 comment: a cold dev server compiles
    // the PATCH route on first use and a fixed wait can read before
    // the save resolves.
    await page.locator('form[aria-label="تغيير الكمية"] input[type="checkbox"]').click();
    await page.getByRole("button", { name: "حفظ الكمية" }).click();
    await expect
      .poll(
        async () => {
          return await page.evaluate(() => {
            const dt = [...document.querySelectorAll("dt")].find((d) => d.textContent?.includes("الكمية الحالية"));
            const dd = dt?.nextElementSibling as HTMLElement | null;
            return dd?.innerText ?? null;
          });
        },
        { timeout: 30_000 },
      )
      .toContain("3 وحدة");
  });

  test("V8 instrumentation: typing is logged and a freshness refresh is logged", async ({ page }) => {
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": JOINER_V8 });
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await clearIntents(page);
    await realTypeQty(page, "#join-quantity", "2");
    let log = await getQtyLog(page);
    expect(log).not.toBeNull();
    expect(
      log!.some((e) => e.kind === "draft" && e.qtyTo === 2 && e.cause === "typing"),
      `log after typing: ${JSON.stringify(log)}`,
    ).toBe(true);
    // A freshness invalidation must reach the log as a refresh event.
    await forceRefresh(page);
    await page.waitForTimeout(1500);
    log = await getQtyLog(page);
    expect(log).not.toBeNull();
    expect(
      log!.some((e) => e.kind === "refresh"),
      `log after invalidate: ${JSON.stringify(log)}`,
    ).toBe(true);
    expect(resetEvents(log!), `no snap may be recorded: ${JSON.stringify(log)}`).toEqual([]);
  });
});
