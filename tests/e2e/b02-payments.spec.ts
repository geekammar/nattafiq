/**
 * B02 workstream B e2e — Journey B against the LOCAL dev server only.
 * Never run against a live URL: sandbox Chromium cannot reach the
 * internet.
 *
 * Private invite → approval → reserve → confirm → execute → encrypted
 * instructions → payment report → acknowledgment → fulfillment →
 * receipt, with the dispute/resolve and issue paths covered too.
 *
 * Confirmation + execution are workstream A's endpoints, which do not
 * exist in this worktree yet: the ORDERED state (confirmation round,
 * fulfillment order, items) is seeded directly in SQL in the spec
 * setup — test setup only. Everything that IS workstream B (payment
 * instructions form, instructions view, payment reporting,
 * acknowledge/dispute/resolve, start-fulfillment, delivery reporting,
 * receipt, issue reporting/resolution) is exercised through the UI,
 * except where the setup itself needs the API.
 *
 * Fixture auth: extraHTTPHeaders { "x-dev-fixture": ... } + env
 * ALLOW_DEV_AUTH_FIXTURES=true (see playwright.b02.config.ts).
 *
 * Rate-limit budget (per project run, desktop + mobile share one DB):
 *  - group creation 5/organizer/24h: this file creates 2 groups per
 *    project run, split across fixture-organizer and
 *    fixture-organizer-2 — 2 per organizer across both projects.
 *    The confirmation spec already spends 4 of the 5 creations on
 *    fixture-organizer-3 / fixture-organizer-4, so this file must NOT
 *    use them (6 > 5 would 429 the second project run). With this
 *    split the e2e-c1 job stays inside budget: organizer 2 (confirm)
 *    + 2 (payments) = 4, organizer-2 2 + 2 = 4, organizer-3 4,
 *    organizer-4 4.
 *  - invitation redeem 10/10min/IP: 3 valid redeems per project run
 *    (buyer + buyer-2 in Journey B, buyer in the issue test) — 6
 *    across both projects. Do not add redeems without re-checking.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { Pool } from "pg";

test.describe.configure({ timeout: 300_000 });
// 300s, not 120s: the journey does ~10 page loads against the dev
// server, and under sandbox load a single compile+hydrate can take
// 10–20s. CI (faster runners) still finishes well inside this.

const ORG_JOURNEY = "fixture-organizer";
const ORG_ISSUE = "fixture-organizer-2";
const BUYER = "fixture-buyer";
const BUYER2 = "fixture-buyer-2";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error("b02-payments.spec.ts requires DATABASE_URL (disposable test database)");
}
const pool = new Pool({ connectionString: DATABASE_URL, max: 2 });

test.afterAll(async () => {
  await pool.end();
});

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

async function apiPut(request: APIRequestContext, path: string, fixture: string, body: unknown) {
  const res = await request.put(path, {
    headers: { ...apiHeaders(fixture), "Idempotency-Key": crypto.randomUUID() },
    data: body,
  });
  if (!res.ok()) {
    throw new Error(`PUT ${path} -> ${res.status()} ${await res.text()}`);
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

async function setFixture(page: Page, fixture: string) {
  await page.context().setExtraHTTPHeaders({ "x-dev-fixture": fixture });
}

/** Pages render SSR HTML before React hydrates: interacting before
 *  hydration silently loses the input. */
async function waitForHydration(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  // networkidle does NOT mean React has hydrated: the server-rendered
  // HTML is visible (and Playwright can fill/click it) before the
  // client bundle attaches handlers. Fills and clicks issued before
  // hydration are silently lost — controlled inputs reset to "" and
  // buttons have no listener (the acknowledge click once vanished this
  // way with no request ever reaching the server). React 19 marks
  // mounted nodes with __reactFiber$ / __reactProps$ keys — wait for
  // those before interacting.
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
 * Fill an input and verify the value sticks. A controlled input filled
 * before React hydration attaches is reset to "" when hydration lands
 * (networkidle does not guarantee hydration — the dev server under load
 * makes this race real, and it already bit the instructions form once:
 * the first fill was lost while the second survived). Retry the fill
 * until the value is observed.
 */
async function fillStable(locator: Locator, value: string) {
  await expect(locator).toBeVisible();
  for (let attempt = 0; attempt < 5; attempt++) {
    await locator.fill(value);
    try {
      await expect(locator).toHaveValue(value, { timeout: 3000 });
      return;
    } catch {
      // Value was reset by a late hydration — fill again.
    }
  }
  await expect(locator).toHaveValue(value);
}

function futureDeadline(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function uniqueTitle(prefix: string) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

function privateGroupBody(title: string, minUnits: number) {
  return {
    intent: "KNOWN_OFFER",
    visibility: "PRIVATE",
    paymentPolicy: "EXTERNAL_ORGANIZER",
    fulfillmentPolicy: "ORGANIZER",
    productKind: "PHYSICAL",
    minUnits,
    maxUnits: 100,
    collectionDeadline: futureDeadline(),
    offer: {
      title,
      description: "عرض اختبار آلي — مدفوعات وتنفيذ",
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

async function createPublishedPrivateGroup(
  request: APIRequestContext,
  organizer: string,
  title: string,
  minUnits: number,
) {
  const created = await apiPost(request, "/api/v1/groups", organizer, privateGroupBody(title, minUnits));
  const published = await apiPost(
    request,
    `/api/v1/groups/${created.group.id}/publish`,
    organizer,
    { expectedRevision: created.group.revision },
  );
  return { group: published, offerVersionId: published.currentOfferVersionId as string };
}

async function groupRevision(request: APIRequestContext, organizer: string, groupId: string) {
  const detail = await apiGet(request, `/api/v1/groups/${groupId}`, organizer);
  return detail.revision as number;
}

/** Invite a buyer, redeem, approve. Returns the participation id. */
async function inviteAndApprove(
  request: APIRequestContext,
  organizer: string,
  groupId: string,
  buyerFixture: string,
) {
  const invitation = await apiPost(request, `/api/v1/groups/${groupId}/invitations`, organizer, {});
  const redeemed = await apiPost(request, "/api/v1/invitations/redeem", buyerFixture, {
    token: invitation.token,
    quantity: 1,
  });
  const revision = await groupRevision(request, organizer, groupId);
  await apiPost(request, `/api/v1/participations/${redeemed.participationId}/approve`, organizer, {
    expectedRevision: revision,
  });
  return redeemed.participationId as string;
}

/**
 * Seed the ORDERED state (workstream A stand-in): executed round,
 * fulfillment order, participations ORDERED, group ORDERED, one
 * PENDING item per participation. Returns order + item ids.
 */
async function seedExecution(
  groupId: string,
  offerVersionId: string,
  ownerId: string,
  participationIds: string[],
) {
  const roundId = randomUUID();
  await pool.query(
    `INSERT INTO confirmation_rounds (id, group_id, offer_version_id, status, deadline, opened_by, closed_at)
     VALUES ($1, $2, $3, 'EXECUTED', now() + interval '1 day', $4, now())`,
    [roundId, groupId, offerVersionId, ownerId],
  );
  const orderId = randomUUID();
  await pool.query(
    `INSERT INTO fulfillment_orders
       (id, group_id, offer_version_id, round_id, executed_by, external_reference,
        quantity_total, total_minor, currency, supplier_snapshot, terms_snapshot, executed_at)
     VALUES ($1, $2, $3, $4, $5, 'EXT-E2E-1', $6, $7, 'EGP', '{}'::jsonb, '{}'::jsonb, now())`,
    [orderId, groupId, offerVersionId, roundId, ownerId, participationIds.length, 15000 * participationIds.length],
  );
  const itemIds: string[] = [];
  for (const partId of participationIds) {
    const itemId = randomUUID();
    await pool.query(
      `INSERT INTO fulfillment_items (id, group_id, order_id, participation_id, quantity, total_minor, state)
       VALUES ($1, $2, $3, $4, 1, 15000, 'PENDING')`,
      [itemId, groupId, orderId, partId],
    );
    itemIds.push(itemId);
  }
  await pool.query(
    `UPDATE participations SET state = 'ORDERED', updated_at = now() WHERE id = ANY($1::uuid[])`,
    [participationIds],
  );
  await pool.query(
    `UPDATE groups SET lifecycle = 'ORDERED', updated_at = now() WHERE id = $1`,
    [groupId],
  );
  return { orderId, itemIds };
}

async function groupLifecycle(request: APIRequestContext, organizer: string, groupId: string) {
  const detail = await apiGet(request, `/api/v1/groups/${groupId}`, organizer);
  return detail.lifecycle as string;
}

const FIXTURE_USER_IDS: Record<string, string> = {
  "fixture-organizer": "00000000-0000-4000-8000-000000000001",
  "fixture-organizer-2": "00000000-0000-4000-8000-000000000005",
};

test.describe.serial("B02 payments + fulfillment — Journey B", () => {
  test("private invite → approval → execute → encrypted instructions → report → acknowledge → fulfillment → receipt", async ({
    page,
    request,
  }) => {
    const title = uniqueTitle("رحلة الدفع والتوصيل");
    const { group, offerVersionId } = await createPublishedPrivateGroup(
      request,
      ORG_JOURNEY,
      title,
      2,
    );
    const groupId = group.id as string;

    // Organizer sets the payment instructions THROUGH THE UI, before
    // confirmation. The form must be visible on the dashboard.
    await setFixture(page, ORG_JOURNEY);
    await page.goto(`/my-groups/${groupId}`);
    await waitForHydration(page);
    await expect(page.getByTestId("payment-instructions-form")).toBeVisible();
    await fillStable(page.getByLabel("المستلم (حتى 200 حرف)"), "أحمد محمد — بنك تجريبي");
    await fillStable(page.getByLabel("تعليمات التحويل (حتى 1000 حرف)"), "حساب: 123456789 — اكتب اسمك في ملاحظة التحويل");
    await page.getByRole("button", { name: "حفظ بيانات الدفع مشفّرة" }).click();
    await expect(page.getByTestId("payment-instructions-set")).toBeVisible();
    await expect(page.getByText("لتغيير بيانات الدفع يجب نشر إصدار عرض جديد أولًا.")).toBeVisible();

    // Two buyers join via invitation and are approved.
    const partBuyer = await inviteAndApprove(request, ORG_JOURNEY, groupId, BUYER);
    const partBuyer2 = await inviteAndApprove(request, ORG_JOURNEY, groupId, BUYER2);

    // Execution (workstream A stand-in, seeded in SQL).
    const { orderId } = await seedExecution(
      groupId,
      offerVersionId,
      FIXTURE_USER_IDS[ORG_JOURNEY],
      [partBuyer, partBuyer2],
    );
    expect(orderId).toBeTruthy();
    expect(await groupLifecycle(request, ORG_JOURNEY, groupId)).toBe("ORDERED");

    // Participant view: decrypted instructions + disclosure, then the
    // payment report THROUGH THE UI.
    await setFixture(page, BUYER);
    await page.goto(`/my-reservations/${partBuyer}`);
    await waitForHydration(page);
    await expect(page.getByTestId("payment-instructions-view")).toBeVisible();
    await expect(page.getByText("أحمد محمد — بنك تجريبي")).toBeVisible();
    await expect(page.getByText("غير محميّ")).toBeVisible();
    await expect(page.getByTestId("payment-report-form")).toBeVisible();
    await fillStable(page.getByLabel("المبلغ المحوَّل (جنيه)"), "150");
    await page.getByRole("button", { name: "إرسال بلاغ الدفع" }).click();
    await expect(page.getByText("تم تسجيل بلاغ الدفع. بانتظار إقرار المنظم.")).toBeVisible();
    await expect(page.getByText("مُبلَّغ عنه — بانتظار إقرار المنظم")).toBeVisible();
    await expect(page.getByText("الإقرار ليس تحققًا من البنك أو المورد")).toBeVisible();

    // Organizer acknowledges THROUGH THE UI. Acknowledgment is never
    // bank verification — the copy says so on the page.
    await setFixture(page, ORG_JOURNEY);
    await page.goto(`/my-groups/${groupId}`);
    await waitForHydration(page);
    await page.getByRole("button", { name: "إقرار برؤية البلاغ" }).click();
    await expect(page.getByText("أقرّ به المنظم (ليس تحققًا بنكيًا)")).toBeVisible();

    // Buyer reports a second payment and disputes it THROUGH THE UI;
    // the organizer resolves it VOIDED THROUGH THE UI.
    await setFixture(page, BUYER);
    await page.goto(`/my-reservations/${partBuyer}`);
    await waitForHydration(page);
    await fillStable(page.getByLabel("المبلغ المحوَّل (جنيه)"), "150");
    await page.getByRole("button", { name: "إرسال بلاغ الدفع" }).click();
    await expect(page.getByText("مُبلَّغ عنه — بانتظار إقرار المنظم")).toHaveCount(1);
    await fillStable(page.getByPlaceholder("مثال: لم يصل المبلغ إلى المنظم"), "لم يصل المبلغ إلى المنظم");
    await page.getByRole("button", { name: "إرسال الاعتراض" }).click();
    await expect(page.getByText("متنازَع عليه")).toBeVisible();

    await setFixture(page, ORG_JOURNEY);
    await page.goto(`/my-groups/${groupId}`);
    await waitForHydration(page);
    await page.getByLabel("القرار").selectOption("VOIDED");
    await fillStable(page.getByPlaceholder("اكتب سبب القرار"), "تبيّن عدم وصول المبلغ");
    await page.getByRole("button", { name: "تأكيد القرار" }).click();
    await expect(page.getByText("ملغى")).toBeVisible();

    // Fulfillment THROUGH THE UI: start, report delivery, receipt.
    await expect(page.getByTestId("start-fulfillment-button")).toBeVisible();
    await page.getByTestId("start-fulfillment-button").click();
    await expect(page.getByTestId("start-fulfillment-button")).toHaveCount(0);
    await page.getByRole("button", { name: "الإبلاغ عن التسليم" }).first().click();
    await expect(page.getByText("أبلغ المنظم بالتسليم — بانتظار تأكيدك")).toBeVisible();

    await setFixture(page, BUYER);
    await page.goto(`/my-reservations/${partBuyer}`);
    await waitForHydration(page);
    await expect(page.getByTestId("fulfillment-section")).toBeVisible();
    await page.getByTestId("receive-button").click();
    await expect(page.getByText("تم تأكيد استلامك. شكرًا.")).toBeVisible();

    await setFixture(page, BUYER2);
    await page.goto(`/my-reservations/${partBuyer2}`);
    await waitForHydration(page);
    await page.getByTestId("receive-button").click();
    await expect(page.getByText("تم تأكيد استلامك. شكرًا.")).toBeVisible();

    // Both items RECEIVED → the group completes.
    expect(await groupLifecycle(request, ORG_JOURNEY, groupId)).toBe("COMPLETED");
    await setFixture(page, ORG_JOURNEY);
    await page.goto(`/my-groups/${groupId}`);
    await waitForHydration(page);
    await expect(page.getByText("مكتملة")).toBeVisible();
  });

  test("issue → resolve FAILED closes the group with issues", async ({ page, request }) => {
    const title = uniqueTitle("مسار مشكلة توصيل");
    const { group, offerVersionId } = await createPublishedPrivateGroup(
      request,
      ORG_ISSUE,
      title,
      1,
    );
    const groupId = group.id as string;

    // Instructions via the API here (the UI form is covered by the
    // journey test); the issue path below is all UI.
    const revision = await groupRevision(request, ORG_ISSUE, groupId);
    await apiPut(request, `/api/v1/groups/${groupId}/payment-instructions`, ORG_ISSUE, {
      expectedRevision: revision,
      method: "WALLET_TRANSFER",
      recipient: "محفظة تجريبية 01000000000",
      instructions: "حوّل على رقم المحفظة واكتب اسمك",
    });

    const partBuyer = await inviteAndApprove(request, ORG_ISSUE, groupId, BUYER);
    const { orderId, itemIds } = await seedExecution(
      groupId,
      offerVersionId,
      FIXTURE_USER_IDS[ORG_ISSUE],
      [partBuyer],
    );
    await apiPost(request, `/api/v1/orders/${orderId}/start-fulfillment`, ORG_ISSUE, {});
    await apiPost(request, `/api/v1/items/${itemIds[0]}/report-delivery`, ORG_ISSUE, {});

    await setFixture(page, BUYER);
    await page.goto(`/my-reservations/${partBuyer}`);
    await waitForHydration(page);
    await expect(page.getByTestId("fulfillment-section")).toBeVisible();
    await expect(page.getByText("أبلغ المنظم بالتسليم — بانتظار تأكيدك")).toBeVisible();
    await fillStable(page.getByLabel("الإبلاغ عن مشكلة في طلبي"), "المنتج تالف");
    await page.getByTestId("report-issue-button").click();
    await expect(page.getByText("مشكلة مفتوحة")).toBeVisible();
    await page.getByLabel("النتيجة", { exact: true }).selectOption("FAILED");
    await page.getByTestId("resolve-issue-button").click();
    await expect(page.getByText("تم تسجيل فشل التسليم.")).toBeVisible();

    expect(await groupLifecycle(request, ORG_ISSUE, groupId)).toBe("CLOSED_WITH_ISSUES");
  });
});
