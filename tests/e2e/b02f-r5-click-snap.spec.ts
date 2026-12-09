/**
 * B02f Round 5 — click-time quantity snap (regression tests).
 *
 * Proven live defect (2026-12-09, staging 9682c821, browser task
 * bed4e4b2): a guest / signed-in user TYPED qty 2, the form showed
 * 2 / 200 EGP, the quantity stayed 2 while idle ~20s — but on
 * CLICKING the action the quantity was 1 behind the dialog, the
 * signed-in join booked qty 1, and the amend form reverted to 1 on
 * the consent click. Rounds 3–4 had already fixed the idle-time
 * paths (pre-hydration desync, refresh snap via the 500ms
 * reconciler) and the blur path (blur commits the DOM value — proven
 * by event logging in round-5 diagnosis: mousedown -> blur ->
 * total flips to the typed value before the click handler runs).
 *
 * Proven trigger (round-5 diagnosis variants G1/G2, reproduced
 * locally on the dev server): a DOM-only quantity (keystrokes that
 * never reached React state, so state stays "1") is snapped back
 * to 1 by the FIRST re-render — and a consent-checkbox click IS a
 * re-render: its setState re-renders the controlled input from
 * state "1" before the submit reads it. The 500ms reconciler cannot
 * help inside that window (the click lands before its next tick),
 * the blur-commit cannot help when the input never had focus (no
 * blur fires), and the amend submit reads React state only — so it
 * amends to the OLD quantity even when the field still shows the
 * new one. G1 booked qty 1 from a typed qty 2; G2's amend field
 * reverted 3 -> 1 on the consent click.
 *
 * Fix: every control whose click can re-render the form captures
 * the live DOM quantity BEFORE the re-render — the action buttons
 * on pointerdown (fires before blur and before the click's
 * re-render), the consent checkboxes in onChange before setting
 * their own state — and the amend submit reads the live DOM value
 * like the join submit already does.
 *
 * These tests FAIL on the round-4 code (3a5627e) and PASS on the
 * fix. The synthetic (JS) clicks are deliberate: they are the
 * no-blur path — a real mouse click blurs the input first and the
 * blur-commit rescues it, so only the no-blur click exposes the
 * snap. The guest guard test documents that the guest dialog path
 * (which reads the live DOM in openAuth) already survived it.
 *
 * Local dev server + disposable Postgres only. Never staging/prod.
 * Fixture budget: ONE group per project (two per full run) on
 * fixture-buyer-2 — the job-e organizer accounts are exhausted
 * (organizer 4, organizer-2 5, organizer-3 4, organizer-4 4,
 * fixture-admin 5; limit 5 per account per 24h), and buyer-2 has
 * zero group creations in job e. The amend test reuses the join
 * test's participation (API re-join to qty 1 first), so no second
 * group is created.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { JOIN_INTENT_KEY, JOIN_INTENT_LOCAL_KEY } from "../../src/lib/join-intent";

const CREATOR = "fixture-buyer-2";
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
    minUnits: 1,
    maxUnits: 100,
    collectionDeadline: futureDeadline(),
    offer: {
      title: `R5 click-snap ${Date.now()}`,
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

/** Native-setter write: sets the DOM value WITHOUT any event, so
 *  React state stays "1" — the DOM-only desync the live guest had. */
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

async function syntheticClick(page: Page, label: string) {
  await page.evaluate((label) => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(label),
    ) as HTMLButtonElement | undefined;
    if (!btn) throw new Error(`no button ${label}`);
    btn.click();
  }, label);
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

test.describe("B02f R5 — click-time quantity snap", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  test("guest guard: DOM-only qty 2 + immediate click keeps 2 behind the dialog", async ({ page }) => {
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await page.evaluate(
      ({ sessionKey, localKey }) => {
        window.sessionStorage.removeItem(sessionKey);
        window.localStorage.removeItem(localKey);
      },
      { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY },
    );
    await page.waitForTimeout(1000);
    await domWriteQty(page, "#join-quantity", "2");
    await syntheticClick(page, "تسجيل الدخول للانضمام");
    await expect(page.getByRole("dialog", { name: "تسجيل الدخول" })).toBeVisible({ timeout: 30_000 });
    const behind = await page.evaluate(
      ({ sessionKey, localKey }) => {
        const input = document.querySelector("#join-quantity") as HTMLInputElement | null;
        const session = window.sessionStorage.getItem(sessionKey);
        const local = window.localStorage.getItem(localKey);
        return {
          inputValue: input ? input.value : null,
          sessionQty: session ? (JSON.parse(session) as { quantity: number }).quantity : null,
          localQty: local ? (JSON.parse(local) as { quantity: number }).quantity : null,
        };
      },
      { sessionKey: JOIN_INTENT_KEY, localKey: JOIN_INTENT_LOCAL_KEY },
    );
    expect(behind.inputValue).toBe("2");
    expect(behind.sessionQty).toBe(2);
    expect(behind.localQty).toBe(2);
  });

  test("signed-in join books the typed qty 2 when the consent click does not blur the field", async ({ page }) => {
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER });
    await page.goto(`/g/${slug}`, { timeout: 120_000 });
    await page.locator("#join-quantity").waitFor({ state: "attached", timeout: 30_000 });
    await waitHydrated(page);
    await page.waitForTimeout(1000);
    await domWriteQty(page, "#join-quantity", "2");
    // Synthetic consent click: no mousedown, no blur — the re-render
    // it causes must preserve the typed value, not snap it to 1.
    await page.evaluate(() => {
      const cb = [...document.querySelectorAll('form[aria-label="الانضمام إلى المجموعة"] input[type="checkbox"]')][0] as HTMLInputElement | undefined;
      if (!cb) throw new Error("no consent checkbox");
      cb.click();
    });
    await page.waitForTimeout(500);
    const afterCheckbox = await page.evaluate(() => {
      const el = document.querySelector("#join-quantity") as HTMLInputElement | null;
      return { value: el?.value ?? null };
    });
    expect(afterCheckbox.value).toBe("2");
    await syntheticClick(page, "انضم الآن");
    await expect(page.getByText("تم تسجيل انضمامك بنجاح")).toBeVisible({ timeout: 30_000 });
    const done = await page.evaluate(() => document.body.innerText.match(/الكمية: \d+ وحدة/)?.[0] ?? null);
    expect(done).toBe("الكمية: 2 وحدة");
  });

  test("amend keeps the typed qty 3 when the consent click does not blur the field", async ({ page, request }) => {
    // Reset the buyer's participation to qty 1 (the join test above
    // booked qty 2 for the same buyer on this group).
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
    await page.waitForTimeout(1000);
    await domWriteQty(page, "#res-quantity", "3");
    await page.evaluate(() => {
      const cb = document.querySelector('form[aria-label="تغيير الكمية"] input[type="checkbox"]') as HTMLInputElement | null;
      if (!cb) throw new Error("no amend consent checkbox");
      cb.click();
    });
    await page.waitForTimeout(500);
    const afterCheckbox = await page.evaluate(() => {
      const el = document.querySelector("#res-quantity") as HTMLInputElement | null;
      return { value: el?.value ?? null };
    });
    expect(afterCheckbox.value).toBe("3");
    await syntheticClick(page, "حفظ الكمية");
    await page.waitForTimeout(2000);
    const current = await page.evaluate(() => {
      const dt = [...document.querySelectorAll("dt")].find((d) => d.textContent?.includes("الكمية الحالية"));
      const dd = dt?.nextElementSibling as HTMLElement | null;
      return dd?.innerText ?? null;
    });
    expect(current).toContain("3 وحدة");
  });
});
