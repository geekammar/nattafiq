/**
 * B01 private-invitation repair e2e — against the LOCAL dev server only
 * (pnpm dev, local Postgres + seed-test-fixtures). Never run against a
 * live URL.
 *
 * Covers the invitation UX the repair mission owns:
 *  - signed-out visitor on /invite/:token is sent to sign-in WITH a
 *    return to the same invite page (redirect_url);
 *  - the organizer copy button copies the EXACT complete invite URL
 *    and reports success honestly ("تم نسخ رابط الدعوة");
 *  - the organizer can revoke the just-created invitation from the
 *    dashboard ("إلغاء هذه الدعوة");
 *  - a newly created invitation appears in the invitation list
 *    WITHOUT a manual reload (Defect 3 regression), and revoking
 *    from the list flips that row to revoked in place;
 *  - malformed tokens get the "copy the full link" message;
 *  - a token truncated to 40 chars (the Journey B failure mode)
 *    gets the same "copy the full link" message, not NOT_FOUND;
 *  - the exact value the copy button puts on the clipboard redeems
 *    for an independent account (multi-use is covered at the
 *    service level in tests/integration/b01-invitations.test.ts);
 *  - unknown, expired and revoked tokens all show the same neutral
 *    Arabic message and reveal NO group data.
 *
 * The valid-redeem happy path (redeem -> pending -> approve) is
 * already covered by tests/e2e/b01.spec.ts and is NOT repeated here.
 *
 * Rate-limit budget (shared with b01.spec.ts on one database):
 * group creation is 5/24h per account. This file creates ONE private
 * group per project run, as fixture-admin — an account b01.spec.ts
 * never uses — so the ORG_A/ORG_B budgets are untouched.
 * Invitation redeem attempts are 10/10min per IP (invite:ip) across
 * the whole suite: b01.spec.ts uses 1 per project run (valid redeem
 * only — its old invalid-token test was removed as redundant in the
 * B01 repair, its coverage lives here now), this file uses 4 per
 * project run (unknown, expired, revoked, plus the clipboard-value
 * redeem in the copy-button test; the malformed and truncated cases
 * fail schema validation BEFORE the limiter, so they cost 0),
 * b01-refresh.spec.ts uses 1 per project run (approval test).
 * Combined on one database: 10 per full run — exactly at the limit.
 * CI therefore splits e2e into two jobs on separate disposable
 * databases (see .github/workflows/ci.yml: e2e-a runs b01.spec.ts +
 * this file + smoke.spec.ts = 10 attempts, e2e-b runs
 * b01-refresh.spec.ts = 2). The limiter window is a rolling 10
 * minutes and the attempts are spread over a job that takes much
 * longer, so 10 total is sustainable — but there is ZERO margin:
 * do not add more redeem attempts to any file in e2e-a without
 * re-checking these budgets first, and a retried redeem test can
 * still trip the limiter. Repeated local runs on the same database
 * will hit the budgets and need a database reset.
 */
import { randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

test.describe.configure({ timeout: 120_000 });

const ADMIN = "fixture-admin";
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

/** POST endpoints that answer 204 (no body), e.g. revoke. */
async function apiPostNoContent(
  request: APIRequestContext,
  path: string,
  fixture: string,
  body: unknown,
) {
  const res = await request.post(path, {
    headers: { ...apiHeaders(fixture), "Idempotency-Key": crypto.randomUUID() },
    data: body,
  });
  if (res.status() !== 204) {
    throw new Error(`POST ${path} -> expected 204, got ${res.status()} ${await res.text()}`);
  }
}

function futureDeadline(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function uniqueTitle(prefix: string) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

/**
 * Pages render SSR HTML before React hydrates: interacting before
 * hydration silently loses the input. Wait for network idle after
 * every navigation and after every action that reloads the page.
 * Navigations use waitUntil "domcontentloaded" (not the default
 * "load"): on throttled CPUs the load event can stall past the test
 * timeout even though the SSR page already rendered — every test
 * still waits for the exact elements it asserts.
 */
async function waitForHydration(page: Page) {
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

test.describe.serial("B01 invitations — repair", () => {
  // Serial (one worker per project run): the shared private group below
  // is created ONCE per project in beforeAll. With fullyParallel the
  // file's tests shard across workers and beforeAll would run once per
  // worker — fixture-admin would blow the 5/24h group-creation budget.
  // One shared private group per project run (see the budget note).
  let groupId: string;
  let groupTitle: string;

  test.beforeAll(async ({ request }) => {
    // Cold dev server: group create + publish + list warm-up compile
    // several routes on first hit — on throttled CPUs a single route
    // compile has been observed above 100s, so the 30s default hook
    // timeout (and even 120s) is not enough. 300s is a ceiling only.
    test.setTimeout(300_000);
    groupTitle = uniqueTitle("مجموعة دعوات خاصة");
    const body = {
      intent: "KNOWN_OFFER",
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      productKind: "PHYSICAL",
      minUnits: 1,
      maxUnits: 5,
      collectionDeadline: futureDeadline(),
      offer: {
        title: groupTitle,
        description: "عرض اختبار دعوات",
        unitLabel: "قطعة",
        pricingKind: "FINAL",
        currency: "EGP",
        unitPriceMinor: "30000",
        referencePriceMinor: "35000",
        extraPerUnitMinor: "0",
        extraPerParticipantMinor: "0",
        supplierName: "مورد اختبار",
        supplierAcceptanceSource: "رسالة واتساب من المورد بتأكيد السعر والكمية",
        deliveryTerms: "تسليم خلال أسبوع",
        cancellationTerms: "إلغاء قبل انتهاء التجميع",
      },
    };
    const created = await apiPost(request, "/api/v1/groups", ADMIN, body);
    const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, ADMIN, {
      expectedRevision: created.group.revision,
    });
    groupId = published.id;

    // Warm the invitations list route: its first hit compiles the
    // route on the dev server, which on throttled CPUs can take
    // longer than the 15s expect timeout — without this, the first
    // test's list would still say "جارٍ التحميل…" when it asserts
    // the empty state.
    const warm = await request.get(`/api/v1/groups/${groupId}/invitations`, {
      headers: apiHeaders(ADMIN),
    });
    if (!warm.ok()) {
      throw new Error(`GET invitations warm-up -> ${warm.status()} ${await warm.text()}`);
    }

    // Warm the revoke route the same way, with a nonexistent id: it
    // fails the lookup before any write (nothing is revoked), but
    // the route is compiled so the UI revoke in the first test does
    // not eat the 15s expect timeout compiling it on first hit.
    const warmRevoke = await request.post(
      "/api/v1/invitations/00000000-0000-0000-0000-000000000000/revoke",
      {
        headers: { ...apiHeaders(ADMIN), "Idempotency-Key": crypto.randomUUID() },
        data: {},
      },
    );
    if (warmRevoke.status() === 204) {
      throw new Error("revoke warm-up unexpectedly succeeded for a nonexistent invitation");
    }
  });

  async function createInvitation(request: APIRequestContext, body: Record<string, unknown> = {}) {
    return apiPost(request, `/api/v1/groups/${groupId}/invitations`, ADMIN, body);
  }

  test("newly created invitation appears in the list without a reload, and list revoke refreshes in place", async ({
    page,
  }) => {
    // Defect 3 regression: right after the organizer creates an
    // invitation the list used to keep saying "لا توجد دعوات بعد"
    // until a manual reload. This test runs FIRST in the file so the
    // list starts genuinely empty (beforeAll creates only the group),
    // then creates via the dashboard UI and asserts the list updates
    // with no reload anywhere. One UI creation, zero redeem attempts.
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": ADMIN });
    await page.goto(`/my-groups/${groupId}`, { waitUntil: "domcontentloaded" });
    await waitForHydration(page);

    const list = page.locator("section[aria-label='الدعوات الحالية']");
    // Generous timeout: even warmed, the list fetch competes with
    // route compilation on the throttled dev server.
    await expect(list.getByText("لا توجد دعوات بعد.")).toBeVisible({ timeout: 60000 });
    await expect(list.locator('[data-testid="invitation-item"]')).toHaveCount(0);

    await page.getByRole("button", { name: "إنشاء دعوة جديدة" }).click();
    await expect(page.getByText("تم إنشاء الدعوة — الرابط يظهر مرة واحدة فقط.")).toBeVisible();

    // No reload: the new invitation is already in the list.
    await expect(list.locator('[data-testid="invitation-item"]')).toHaveCount(1);
    await expect(list.locator('[data-testid="invitation-item"]', { hasText: "نشطة" })).toHaveCount(1);
    await expect(list.getByText("لا توجد دعوات بعد.")).toHaveCount(0);

    // Revoke from the list itself: the same row flips to revoked in
    // place, with no reload either.
    await list.getByRole("button", { name: "إلغاء الدعوة", exact: true }).click();
    await expect(list.locator('[data-testid="invitation-item"]', { hasText: "ملغاة" })).toHaveCount(1, {
      timeout: 60000,
    });
    await expect(list.getByRole("button", { name: "إلغاء الدعوة", exact: true })).toHaveCount(0);
  });

  test("signed-out visitor returns to the same invite after sign-in", async ({ browser, request }) => {
    const invitation = await createInvitation(request);
    expect(invitation.token).toBeTruthy();

    // A fresh context carries no fixture header: a signed-out visitor.
    const ctx = await browser.newContext();
    const anonPage = await ctx.newPage();
    try {
      // Default waitUntil ("load") here, NOT domcontentloaded: the
      // invite page answers a signed-out visitor with a redirect, and
      // domcontentloaded turns that redirect into a net::ERR_ABORTED
      // goto failure. The URL assertion below auto-waits anyway.
      await anonPage.goto(`/invite/${invitation.token}`);
      // The invite page redirects to sign-in WITH the invite as the
      // post-sign-in destination.
      await expect(anonPage).toHaveURL(
        new RegExp(`/sign-in\\?redirect_url=%2Finvite%2F${invitation.token}$`),
      );
      await expect(anonPage.getByRole("heading", { name: "تسجيل الدخول" })).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("copy button copies the exact complete invite URL, and revoke works from the dashboard", async ({
    page,
    request,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": ADMIN });
    await page.goto(`/my-groups/${groupId}`, { waitUntil: "domcontentloaded" });
    await waitForHydration(page);
    // Hydration proof before clicking: networkidle alone does not
    // guarantee React hydrated — a pre-hydration click on the SSR
    // button is silently lost. The client list only renders items
    // after hydration + its own fetch, so the two invitations from
    // the earlier tests (one revoked, one active) prove it.
    const list = page.locator("section[aria-label='الدعوات الحالية']");
    await expect(list.locator('[data-testid="invitation-item"]')).toHaveCount(2, { timeout: 60000 });
    await page.getByRole("button", { name: "إنشاء دعوة جديدة" }).click();
    await expect(page.getByText("تم إنشاء الدعوة — الرابط يظهر مرة واحدة فقط.")).toBeVisible({
      timeout: 60000,
    });

    // The displayed URL is the complete absolute invite URL, rendered
    // as a REAL link (B02f round 2: plain text could not be opened
    // where paste is blocked, so Journey B was unverifiable). (The
    // dashboard also renders ShareButtons for the public group link,
    // so scope to the invitation card.)
    const inviteCard = page.locator(".card", { hasText: "تم إنشاء الدعوة — الرابط يظهر مرة واحدة فقط." });
    const urlText = await inviteCard.locator("a[dir='ltr']").first().textContent();
    expect(urlText).toMatch(/^http:\/\/localhost:\d+\/invite\/[A-Za-z0-9_-]{43}$/);

    // Clicking "open in new tab" opens the invite page with no paste
    // and no visual token reading (B02f round 2 regression). Loading
    // the page costs no redeem attempt (redeem is a POST on submit).
    const [invitePage] = await Promise.all([
      page.context().waitForEvent("page"),
      inviteCard.getByRole("link", { name: "فتح رابط الدعوة في تبويب جديد" }).click(),
    ]);
    await invitePage.waitForLoadState("domcontentloaded");
    await expect(invitePage.getByRole("heading", { name: "دعوة خاصة" })).toBeVisible({
      timeout: 15000,
    });
    await expect(invitePage).toHaveURL(new RegExp(`/invite/[A-Za-z0-9_-]{43}$`));
    await invitePage.close();

    await page.getByRole("button", { name: "نسخ رابط الدعوة" }).click();
    await expect(page.getByRole("button", { name: "تم نسخ رابط الدعوة" })).toBeVisible();
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe(urlText);

    // Journey B regression: the clipboard value itself must redeem.
    // Extract the token from the pasted URL (exactly what a redeemer
    // pastes) and redeem it as an independent account. Costs one
    // invite:ip attempt — see the budget note at the top of this file.
    // The page stays on the dashboard, so the one-time card (and its
    // revoke control below) stays mounted.
    const copiedToken = new URL(clipboard).pathname.split("/").pop()!;
    expect(copiedToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const redeemed = await apiPost(request, "/api/v1/invitations/redeem", BUYER, {
      token: copiedToken,
      quantity: 1,
    });
    expect(redeemed.state).toBe("PENDING_APPROVAL");

    // The dashboard revoke control for the just-created invitation.
    await page.getByRole("button", { name: "إلغاء هذه الدعوة" }).click();
    await expect(page.getByText("تم إلغاء الدعوة — الرابط لم يعد صالحًا.")).toBeVisible();

    // The revoked invitation is gone from the UI flow: creating a new
    // one is offered instead.
    await expect(page.getByRole("button", { name: "إنشاء دعوة أخرى" })).toBeVisible();
  });

  test("malformed token tells the user to copy the full link", async ({ page }) => {
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER });
    await page.goto("/invite/abc", { waitUntil: "domcontentloaded" });
    await waitForHydration(page);
    await expect(page.getByRole("heading", { name: "دعوة خاصة" })).toBeVisible();
    await page.getByRole("button", { name: "إرسال طلب الانضمام" }).click();
    await expect(
      page.getByText("رابط الدعوة غير مكتمل أو غير صحيح. تأكد من نسخ الرابط كاملًا من رسالة الدعوة، ثم حاول مجددًا."),
    ).toBeVisible({ timeout: 15000 });
    // Nothing about any group leaks onto the page.
    await expect(page.getByText(groupTitle)).toHaveCount(0);
  });

  test("truncated 40-char token tells the user to copy the full link", async ({ page, request }) => {
    // Journey B regression: a token truncated to 32–42 chars used to
    // pass validation and return the neutral NOT_FOUND, hiding the
    // real cause. It must now fail the schema (VALIDATION) and show
    // the "copy the full link" message. Costs no invite:ip attempt:
    // the schema fails before the limiter (see the budget note above).
    const invitation = await createInvitation(request);
    const truncated = invitation.token.slice(0, 40);
    expect(truncated).toHaveLength(40);
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER });
    await page.goto(`/invite/${truncated}`, { waitUntil: "domcontentloaded" });
    await waitForHydration(page);
    await expect(page.getByRole("heading", { name: "دعوة خاصة" })).toBeVisible();
    await page.getByRole("button", { name: "إرسال طلب الانضمام" }).click();
    await expect(
      page.getByText("رابط الدعوة غير مكتمل أو غير صحيح. تأكد من نسخ الرابط كاملًا من رسالة الدعوة، ثم حاول مجددًا."),
    ).toBeVisible({ timeout: 15000 });
    // Nothing about any group leaks onto the page.
    await expect(page.getByText(groupTitle)).toHaveCount(0);
  });

  test("unknown token shows the neutral message and no group data", async ({ page }) => {
    const unknownToken = randomBytes(32).toString("base64url");
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER });
    await page.goto(`/invite/${unknownToken}`, { waitUntil: "domcontentloaded" });
    await waitForHydration(page);
    await page.getByRole("button", { name: "إرسال طلب الانضمام" }).click();
    await expect(page.getByText("الدعوة غير صالحة أو منتهية.")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(groupTitle)).toHaveCount(0);
    await expect(page.getByText("مورد اختبار")).toHaveCount(0);
  });

  test("expired invitation shows the neutral message", async ({ page, request }) => {
    // Expires 20s from now; redeem after it lapses. The margin must be
    // generous: on this throttled dev server the first hit to the
    // invitations route compiles it, which alone can eat a 2s margin
    // before the server checks the expiry.
    const invitation = await createInvitation(request, {
      expiresAt: new Date(Date.now() + 20_000).toISOString(),
    });
    await page.waitForTimeout(21_000);
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER2 });
    await page.goto(`/invite/${invitation.token}`, { waitUntil: "domcontentloaded" });
    await waitForHydration(page);
    await page.getByRole("button", { name: "إرسال طلب الانضمام" }).click();
    await expect(page.getByText("الدعوة غير صالحة أو منتهية.")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(groupTitle)).toHaveCount(0);
  });

  test("revoked invitation shows the neutral message", async ({ page, request }) => {
    const invitation = await createInvitation(request);
    await apiPostNoContent(request, `/api/v1/invitations/${invitation.id}/revoke`, ADMIN, {});
    await page.context().setExtraHTTPHeaders({ "x-dev-fixture": BUYER });
    await page.goto(`/invite/${invitation.token}`, { waitUntil: "domcontentloaded" });
    await waitForHydration(page);
    await page.getByRole("button", { name: "إرسال طلب الانضمام" }).click();
    await expect(page.getByText("الدعوة غير صالحة أو منتهية.")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(groupTitle)).toHaveCount(0);
  });
});
