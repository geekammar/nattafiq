/**
 * B02 workstream A e2e — confirmation + execution against the LOCAL dev
 * server only (pnpm dev, local Postgres + seed-test-fixtures). Never run
 * against a live URL: sandbox Chromium cannot reach the internet.
 *
 * Journeys (B02 mission):
 *  A. Public create → publish → share → reserve → confirm → execute
 *     (through execution; COD fulfillment / receipt / completion is
 *     workstream B's spec — the journey crosses both, this file covers
 *     the confirmation/execution half).
 *  C. Demand aggregation → final offer → acceptance → confirmation →
 *     execution (SEEK_OFFER with an ESTIMATE offer first).
 *  D. Offer changes, stale confirmations, insufficient capacity,
 *     concurrent last-unit reservations, expiry, suspension,
 *     withdrawal, duplicate requests.
 *
 * Fixture auth: extraHTTPHeaders { "x-dev-fixture": ... } + env
 * ALLOW_DEV_AUTH_FIXTURES=true. Groups are created via the API; the
 * confirmation UI (organizer open/execute/reopen, participant confirm)
 * is exercised through the browser in Journey A.
 *
 * Rate-limit budget: group creation is 5/24h per account. The suite
 * creates 6 groups per project run, spread across four fixture
 * organizers (ORG_A 1, ORG_B 1, ORG_3 2, ORG_4 2), so desktop +
 * mobile runs combined stay within budget (max 4 per organizer).
 * Joins are 15/10min per account: each buyer joins at most 6 groups
 * per project run (12 combined) — inside the budget. No invitations
 * are used (all groups are public), so the invite budget is untouched.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The per-test cap is 300s, not Playwright's 30s default: on the
// throttled sandbox (several dev servers share 1.5 CPUs) a cold
// route compile alone can take 10-75s, and a journey makes ~15
// sequential server round-trips. CI finishes the same journeys far
// faster, so the cap is headroom only — it changes no assertion.
test.describe.configure({ timeout: 300_000 });

const ORG_A = "fixture-organizer";
const ORG_B = "fixture-organizer-2";
const ORG_3 = "fixture-organizer-3";
const ORG_4 = "fixture-organizer-4";
const BUYER = "fixture-buyer";
const BUYER2 = "fixture-buyer-2";
const ADMIN = "fixture-admin";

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

async function apiPostRaw(request: APIRequestContext, path: string, fixture: string, body: unknown, key?: string) {
  const res = await request.post(path, {
    headers: { ...apiHeaders(fixture), "Idempotency-Key": key ?? crypto.randomUUID() },
    data: body,
  });
  return { status: res.status(), body: (await res.json().catch(() => null)) as unknown };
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

function uniqueTitle(prefix: string) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

function localDateTime(date: Date): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function finalOfferBody(title: string, unitPriceMinor = "15000") {
  return {
    title,
    description: "عرض اختبار آلي",
    unitLabel: "قطعة",
    pricingKind: "FINAL",
    currency: "EGP",
    unitPriceMinor,
    referencePriceMinor: "20000",
    extraPerUnitMinor: "0",
    extraPerParticipantMinor: "0",
    supplierName: "مورد اختبار",
    supplierAcceptanceSource: "رسالة واتساب من المورد بتأكيد السعر والكمية",
    deliveryTerms: "تسليم خلال أسبوع",
    cancellationTerms: "إلغاء قبل انتهاء التجميع",
  };
}

function createGroupBody(title: string, overrides: Record<string, unknown> = {}) {
  return {
    intent: "KNOWN_OFFER",
    visibility: "PUBLIC_LINK",
    paymentPolicy: "COD",
    fulfillmentPolicy: "SUPPLIER",
    productKind: "PHYSICAL",
    minUnits: 2,
    maxUnits: 100,
    collectionDeadline: futureDeadline(),
    offer: finalOfferBody(title),
    ...overrides,
  };
}

async function createPublishedGroup(
  request: APIRequestContext,
  organizer: string,
  title: string,
  overrides: Record<string, unknown> = {},
) {
  const created = await apiPost(request, "/api/v1/groups", organizer, createGroupBody(title, overrides));
  const published = await apiPost(
    request,
    `/api/v1/groups/${created.group.id}/publish`,
    organizer,
    { expectedRevision: created.group.revision },
  );
  return { group: published, offerVersionId: published.currentOfferVersionId as string };
}

async function joinAs(request: APIRequestContext, groupId: string, offerVersionId: string, buyer: string, quantity: number) {
  return apiPost(request, `/api/v1/groups/${groupId}/join`, buyer, {
    quantity,
    offerVersionId,
    acceptedTerms: true,
  });
}

async function openRound(
  request: APIRequestContext,
  groupId: string,
  offerVersionId: string,
  organizer: string,
  deadlineIso: string,
) {
  const detail = await apiGet(request, `/api/v1/groups/${groupId}`, organizer);
  return apiPost(request, `/api/v1/groups/${groupId}/confirmation-rounds`, organizer, {
    expectedRevision: detail.revision,
    offerVersionId,
    deadline: deadlineIso,
  });
}

async function confirmAs(
  request: APIRequestContext,
  participationId: string,
  roundId: string,
  offerVersionId: string,
  buyer: string,
  quantity: number,
) {
  return apiPost(request, `/api/v1/participations/${participationId}/confirm`, buyer, {
    roundId,
    offerVersionId,
    quantity,
    acceptedTerms: true,
  });
}

async function setFixture(page: Page, fixture: string) {
  await page.context().setExtraHTTPHeaders({ "x-dev-fixture": fixture });
}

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

/**
 * Fill an input until the value sticks. On this throttled box React
 * hydration can lag networkidle by seconds; a fill that lands before
 * React attaches is wiped when it hydrates (the input is controlled,
 * so the DOM value resets to the component state). Polling fill +
 * read until the value reads back makes the interaction robust
 * without waiting on an arbitrary sleep.
 */
async function fillStable(page: Page, selector: string, value: string) {
  await expect
    .poll(
      async () => {
        await page.locator(selector).fill(value);
        return page.locator(selector).inputValue();
      },
      { timeout: 30000 },
    )
    .toBe(value);
}

/**
 * Same idea for a terms checkbox: check until it reads back checked.
 * A check wiped by a late hydration leaves the submit button
 * disabled forever, which otherwise fails as a confusing timeout.
 */
async function checkStable(page: Page, label: RegExp) {
  await expect
    .poll(
      async () => {
        const box = page.getByLabel(label);
        if (!(await box.isChecked())) await box.check();
        return box.isChecked();
      },
      { timeout: 30000 },
    )
    .toBe(true);
}

test.describe("B02 Journey A — public group: reserve, confirm, execute", () => {
  test("organizer opens a round in the UI, buyers confirm, organizer executes", async ({
    page,
    request,
  }) => {
    const title = uniqueTitle("زيت زيتون — رحلة أ");
    const { group, offerVersionId } = await createPublishedGroup(request, ORG_A, title);
    const join1 = await joinAs(request, group.id, offerVersionId, BUYER, 2);
    const join2 = await joinAs(request, group.id, offerVersionId, BUYER2, 2);
    expect(join1.state).toBe("RESERVED");
    expect(join2.state).toBe("RESERVED");

    // Organizer opens the confirmation round from the dashboard.
    await setFixture(page, ORG_A);
    await page.goto(`/my-groups/${group.id}`);
    await waitHydrated(page);
    await expect(page.getByRole("heading", { name: "التأكيد والتنفيذ" })).toBeVisible();
    await expect(page.getByText(/محجوز:.*4 وحدة/)).toBeVisible();
    await fillStable(page, "#confirm-deadline", localDateTime(new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)));
    await page.getByRole("button", { name: "فتح جولة التأكيد" }).click();
    // The first POST to the confirmation-rounds route compiles it on
    // this throttled box (~10s+); 15s flakes. The success notice and
    // the refreshed status line both contain "جولة التأكيد مفتوحة", so
    // match the status line specifically (the persistent end state
    // after router.refresh()); the notice races with the refresh.
    await expect(page.getByText(/جولة التأكيد مفتوحة — تنتهي/)).toBeVisible({ timeout: 60000 });
    await waitHydrated(page);
    await expect(page.getByText(/مؤكد:.*0 وحدة/)).toBeVisible();
    // The round id rides on the confirmation section as data-round-id;
    // capture it here, before navigating away from the dashboard.
    const roundId = (await page
      .locator('section[aria-labelledby="confirmation-heading"]')
      .getAttribute("data-round-id")) as string;
    expect(roundId).toBeTruthy();

    // Buyer 1 confirms through the reservation page.
    await setFixture(page, BUYER);
    await page.goto("/my-reservations");
    await waitHydrated(page);
    await page.locator("li", { hasText: title }).getByRole("link", { name: "التفاصيل" }).click();
    await expect(page.getByText("ملخص الحجز")).toBeVisible();
    await waitHydrated(page);
    await expect(page.getByRole("button", { name: "أكّد مشاركتي" })).toBeVisible();
    await expect(page.getByText("الإجمالي المؤكد:")).toBeVisible();
    await checkStable(page, /قرأت العرض الحالي وأوافق على شروطه، وأؤكد الكمية/);
    await page.getByRole("button", { name: "أكّد مشاركتي" }).click();
    await expect(page.getByText(/أكّدتَ مشاركتك في جولة التأكيد/)).toBeVisible({ timeout: 60000 });

    // Buyer 2 confirms via the API (same endpoint the UI calls).
    const detail = await apiGet(request, `/api/v1/groups/${group.id}`, ORG_A);
    expect(detail.lifecycle).toBe("CONFIRMING");
    const confirmed2 = await confirmAs(request, join2.participationId, roundId, offerVersionId, BUYER2, 2);
    expect(confirmed2.totalMinor).toBe("30000");

    // Organizer dashboard now shows confirmed 4 / reserved 4, and executes.
    await setFixture(page, ORG_A);
    await page.goto(`/my-groups/${group.id}`);
    await waitHydrated(page);
    await expect(page.getByText(/مؤكد:.*4 وحدة/)).toBeVisible();
    await expect(page.getByText(/محجوز:.*4 وحدة/)).toBeVisible();
    await fillStable(page, "#execute-reference", "SUP-A-1");
    await page.getByRole("button", { name: "تسجيل الطلب" }).click();
    // The substring "تم تسجيل الطلب" matches two elements right after
    // execute (the transient success notice AND the persistent ORDERED
    // status line) — a strict-mode flake in CI run #73. Assert the
    // persistent status line directly; it also waits for execute to
    // finish.
    await expect(page.getByText(/تم تسجيل الطلب الخارجي في/)).toBeVisible({ timeout: 60000 });
    await waitHydrated(page);
    // The reference is shown twice on this page (the confirmation
    // section's <dd> and the fulfillment order-summary paragraph, which
    // also carries it as "المرجع الخارجي: SUP-A-1"), so match exactly.
    await expect(page.getByText("SUP-A-1", { exact: true })).toBeVisible();

    // The group is ORDERED; a second execute is refused.
    const after = await apiGet(request, `/api/v1/groups/${group.id}`, ORG_A);
    expect(after.lifecycle).toBe("ORDERED");
    const again = await apiPostRaw(request, `/api/v1/groups/${group.id}/execute`, ORG_A, {
      expectedRevision: after.revision,
      roundId,
      offerVersionId,
    });
    expect(again.status).toBe(409);
  });
});

test.describe("B02 Journey C — demand aggregation to execution", () => {
  test("SEEK_OFFER estimate -> FINAL offer -> acceptance -> confirmation -> execution", async ({
    page,
    request,
  }) => {
    const title = uniqueTitle("أرز بسمتي — رحلة ج");
    // Demand aggregation: SEEK_OFFER with an ESTIMATE offer (no price).
    const created = await apiPost(request, "/api/v1/groups", ORG_B, {
      intent: "SEEK_OFFER",
      visibility: "PUBLIC_LINK",
      paymentPolicy: "COD",
      fulfillmentPolicy: "SUPPLIER",
      productKind: "PHYSICAL",
      minUnits: 2,
      maxUnits: 100,
      collectionDeadline: futureDeadline(),
      offer: {
        title,
        description: "عرض اختبار آلي — تجميع طلب",
        unitLabel: "كيس",
        pricingKind: "ESTIMATE",
        currency: "EGP",
        extraPerUnitMinor: "0",
        extraPerParticipantMinor: "0",
        supplierName: "مورد اختبار",
        supplierAcceptanceSource: "رسالة واتساب من المورد بتأكيد السعر والكمية",
      },
    });
    const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, ORG_B, {
      expectedRevision: created.group.revision,
    });
    const estimateOfferId = published.currentOfferVersionId as string;

    // Interest only: no price, no reservation.
    const join1 = await joinAs(request, published.id, estimateOfferId, BUYER, 2);
    const join2 = await joinAs(request, published.id, estimateOfferId, BUYER2, 2);
    expect(join1.state).toBe("INTERESTED");
    expect(join2.state).toBe("INTERESTED");

    // The organizer publishes the FINAL offer; both must re-accept.
    const detail = await apiGet(request, `/api/v1/groups/${published.id}`, ORG_B);
    const finalOffer = await apiPost(request, `/api/v1/groups/${published.id}/offers`, ORG_B, {
      expectedRevision: detail.revision,
      offer: finalOfferBody(`${title} — نهائي`, "12000"),
    });
    const finalOfferId = finalOffer.id as string;

    await setFixture(page, BUYER);
    await page.goto("/my-reservations");
    await waitHydrated(page);
    await page.locator("li", { hasText: `${title} — نهائي` }).getByRole("link", { name: "التفاصيل" }).click();
    // Wait for hydration AFTER this navigation: checking the terms
    // checkbox before React attaches is silently wiped on hydrate
    // (the button then stays disabled forever).
    await waitHydrated(page);
    await expect(page.getByText("لم تقبل العرض الحالي بعد")).toBeVisible();
    await checkStable(page, /قرأت العرض الحالي/);
    await page.getByRole("button", { name: "أقبل العرض الحالي" }).click();
    await expect(page.getByText("قبلتَ العرض الحالي.")).toBeVisible({ timeout: 60000 });

    await apiPost(request, `/api/v1/participations/${join2.participationId}/accept-offer`, BUYER2, {
      offerVersionId: finalOfferId,
      acceptedTerms: true,
    });

    // Confirm + execute via the API.
    const round = await openRound(request, published.id, finalOfferId, ORG_B, futureDeadline(2));
    const c1 = await confirmAs(request, join1.participationId, round.id, finalOfferId, BUYER, 2);
    const c2 = await confirmAs(request, join2.participationId, round.id, finalOfferId, BUYER2, 2);
    expect(c1.totalMinor).toBe("24000");
    expect(c2.totalMinor).toBe("24000");
    const execDetail = await apiGet(request, `/api/v1/groups/${published.id}`, ORG_B);
    const order = await apiPost(request, `/api/v1/groups/${published.id}/execute`, ORG_B, {
      expectedRevision: execDetail.revision,
      roundId: round.id,
      offerVersionId: finalOfferId,
    });
    expect(order.quantityTotal).toBe(4);
    expect(order.totalMinor).toBe("48000");
    expect(order.itemCount).toBe(2);
    const after = await apiGet(request, `/api/v1/groups/${published.id}`, ORG_B);
    expect(after.lifecycle).toBe("ORDERED");
  });
});

test.describe("B02 Journey D — edge cases", () => {
  test("offer change supersedes the round and stale confirmations are rejected", async ({
    page,
    request,
  }) => {
    const title = uniqueTitle("سكر — تغيير عرض");
    const { group, offerVersionId } = await createPublishedGroup(request, ORG_3, title);
    const join1 = await joinAs(request, group.id, offerVersionId, BUYER, 2);
    const join2 = await joinAs(request, group.id, offerVersionId, BUYER2, 2);
    const round = await openRound(request, group.id, offerVersionId, ORG_3, futureDeadline(2));
    await confirmAs(request, join1.participationId, round.id, offerVersionId, BUYER, 2);

    // A new offer version supersedes the round.
    const detail = await apiGet(request, `/api/v1/groups/${group.id}`, ORG_3);
    await apiPost(request, `/api/v1/groups/${group.id}/offers`, ORG_3, {
      expectedRevision: detail.revision,
      offer: finalOfferBody(`${title} — جديد`, "10000"),
    });
    const afterOffer = await apiGet(request, `/api/v1/groups/${group.id}`, ORG_3);
    expect(afterOffer.lifecycle).toBe("COLLECTING");

    // The old round can no longer confirm anyone.
    const stale = await apiPostRaw(
      request,
      `/api/v1/participations/${join2.participationId}/confirm`,
      BUYER2,
      { roundId: round.id, offerVersionId, quantity: 2, acceptedTerms: true },
    );
    expect(stale.status).toBe(409);
    // The previously confirmed buyer is back to INTERESTED.
    const p1 = await apiGet(request, `/api/v1/me/participations/${join1.participationId}`, BUYER);
    expect(p1.state).toBe("INTERESTED");
    void page;
  });

  test("round expiry returns the group to collecting and invalidates confirmations", async ({
    page,
    request,
  }) => {
    const title = uniqueTitle("شاي — انتهاء جولة");
    const { group, offerVersionId } = await createPublishedGroup(request, ORG_4, title);
    const join1 = await joinAs(request, group.id, offerVersionId, BUYER, 2);
    const join2 = await joinAs(request, group.id, offerVersionId, BUYER2, 2);
    const round = await openRound(
      request,
      group.id,
      offerVersionId,
      ORG_4,
      // 90s, not 45s: on the throttled sandbox the confirm POST
      // itself can take tens of seconds to land, and a 45s deadline
      // expired before the first confirm arrived (desktop run).
      new Date(Date.now() + 90 * 1000).toISOString(),
    );
    await confirmAs(request, join1.participationId, round.id, offerVersionId, BUYER, 2);
    // Wait for the round deadline to pass, then any confirm attempt
    // settles the round first: the group is collecting again.
    await page.waitForTimeout(95_000);
    const late = await apiPostRaw(
      request,
      `/api/v1/participations/${join2.participationId}/confirm`,
      BUYER2,
      { roundId: round.id, offerVersionId, quantity: 2, acceptedTerms: true },
    );
    expect(late.status).toBe(409);
    const after = await apiGet(request, `/api/v1/groups/${group.id}`, ORG_4);
    expect(after.lifecycle).toBe("COLLECTING");
    const p1 = await apiGet(request, `/api/v1/me/participations/${join1.participationId}`, BUYER);
    expect(p1.state).toBe("RESERVED");
  });

  test("suspension blocks confirmation and execution until resumed", async ({ request }) => {
    const title = uniqueTitle("قهوة — إيقاف");
    const { group, offerVersionId } = await createPublishedGroup(request, ORG_3, title);
    const join1 = await joinAs(request, group.id, offerVersionId, BUYER, 2);
    const join2 = await joinAs(request, group.id, offerVersionId, BUYER2, 2);
    const round = await openRound(request, group.id, offerVersionId, ORG_3, futureDeadline(2));

    await apiPost(request, `/api/v1/admin/groups/${group.id}/suspend`, ADMIN, {
      reason: "اختبار إيقاف",
    });
    const blocked = await apiPostRaw(
      request,
      `/api/v1/participations/${join1.participationId}/confirm`,
      BUYER,
      { roundId: round.id, offerVersionId, quantity: 2, acceptedTerms: true },
    );
    expect(blocked.status).toBe(403);
    await apiPost(request, `/api/v1/admin/groups/${group.id}/resume`, ADMIN, {
      reason: "اختبار استئناف",
    });
    const ok = await confirmAs(request, join1.participationId, round.id, offerVersionId, BUYER, 2);
    expect(ok.totalMinor).toBe("30000");
    await confirmAs(request, join2.participationId, round.id, offerVersionId, BUYER2, 2);
    const detail = await apiGet(request, `/api/v1/groups/${group.id}`, ORG_3);
    const order = await apiPost(request, `/api/v1/groups/${group.id}/execute`, ORG_3, {
      expectedRevision: detail.revision,
      roundId: round.id,
      offerVersionId,
    });
    expect(order.quantityTotal).toBe(4);
  });

  test("last-unit race, withdrawal, insufficient capacity, reopen, duplicate requests", async ({
    request,
  }) => {
    const title = uniqueTitle("عسل — سعة محدودة");
    const body = createGroupBody(title);
    body.minUnits = 1;
    body.maxUnits = 1;
    const created = await apiPost(request, "/api/v1/groups", ORG_4, body);
    const published = await apiPost(request, `/api/v1/groups/${created.group.id}/publish`, ORG_4, {
      expectedRevision: created.group.revision,
    });
    const offerVersionId = published.currentOfferVersionId as string;

    // Last unit: buyer 1 reserves, buyer 2 is full.
    const join1 = await joinAs(request, published.id, offerVersionId, BUYER, 1);
    expect(join1.state).toBe("RESERVED");
    const full = await apiPostRaw(request, `/api/v1/groups/${published.id}/join`, BUYER2, {
      quantity: 1,
      offerVersionId,
      acceptedTerms: true,
    });
    expect(full.status).toBe(409);

    // Buyer 1 withdraws, freeing the unit; buyer 2 joins.
    await apiPost(request, `/api/v1/participations/${join1.participationId}/withdraw`, BUYER, {});
    const join2 = await joinAs(request, published.id, offerVersionId, BUYER2, 1);
    expect(join2.state).toBe("RESERVED");

    // Open the round; buyer 2 confirms twice with the SAME key — one
    // confirmation, returned twice.
    const round = await openRound(request, published.id, offerVersionId, ORG_4, futureDeadline(2));
    const dupKey = crypto.randomUUID();
    const first = await apiPostRaw(
      request,
      `/api/v1/participations/${join2.participationId}/confirm`,
      BUYER2,
      { roundId: round.id, offerVersionId, quantity: 1, acceptedTerms: true },
      dupKey,
    );
    const second = await apiPostRaw(
      request,
      `/api/v1/participations/${join2.participationId}/confirm`,
      BUYER2,
      { roundId: round.id, offerVersionId, quantity: 1, acceptedTerms: true },
      dupKey,
    );
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((first.body as { data: { id: string } }).data.id).toBe(
      (second.body as { data: { id: string } }).data.id,
    );

    // Withdrawal during confirmation drops the confirmed count below
    // the minimum, so execution is refused.
    await apiPost(request, `/api/v1/participations/${join2.participationId}/withdraw`, BUYER2, {});
    const detail = await apiGet(request, `/api/v1/groups/${published.id}`, ORG_4);
    const refused = await apiPostRaw(request, `/api/v1/groups/${published.id}/execute`, ORG_4, {
      expectedRevision: detail.revision,
      roundId: round.id,
      offerVersionId,
    });
    expect(refused.status).toBe(409);

    // The organizer reopens collection; the round is cancelled.
    const reopened = await apiPost(request, `/api/v1/groups/${published.id}/reopen`, ORG_4, {
      expectedRevision: detail.revision,
    });
    expect(reopened.lifecycle).toBe("COLLECTING");
  });
});
