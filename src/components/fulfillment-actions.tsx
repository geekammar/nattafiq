/**
 * FulfillmentActions — B02 workstream B client components.
 *
 * Organizer: start fulfillment, report delivery of an item (a report
 * is NOT proof of receipt).
 * Participant: confirm their OWN receipt, report an issue on their own
 * item, record their own outcome (RECEIVED / FAILED — no forced
 * receipt). Organizers and admins can never confirm receipt on behalf
 * of a buyer; the server enforces this, and no such button exists here.
 *
 * After every successful mutation the page refreshes via
 * router.refresh() — no full page reload.
 */
"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import { notifyGroupChanged } from "./freshness";
import {
  formatMoneyMinor,
  fulfillmentItemStateLabel,
} from "./format";
import type { z } from "zod";
import { fulfillmentItemDtoSchema } from "@/modules/fulfillment/dtos";

type FulfillmentItem = z.infer<typeof fulfillmentItemDtoSchema>;

function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const router = useRouter();
  async function run(id: string, fn: () => Promise<void>, doneMessage?: string) {
    setError(null);
    setDone(null);
    setBusy(id);
    try {
      await fn();
      if (doneMessage) setDone(doneMessage);
      router.refresh();
      notifyGroupChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر تنفيذ الإجراء. حاول مجددًا.");
    } finally {
      setBusy(null);
    }
  }
  return { busy, error, done, run };
}

export function StartFulfillmentButton({
  orderId,
  lifecycle,
}: {
  orderId: string;
  lifecycle: string;
}) {
  const { busy, error, run } = useAction();
  if (lifecycle !== "ORDERED") return null;
  return (
    <div className="mt-3">
      <button
        type="button"
        className="btn-primary min-h-[44px] px-4 py-2 text-sm"
        data-testid="start-fulfillment-button"
        disabled={busy !== null}
        onClick={() =>
          run("start-fulfillment", () =>
            apiFetch(`/api/v1/orders/${orderId}/start-fulfillment`, {
              method: "POST",
              body: {},
            }),
          )
        }
      >
        {busy === "start-fulfillment" ? "جارٍ…" : "بدء التوصيل"}
      </button>
      {error ? <p className="mt-1 text-sm font-bold text-danger" role="alert">{error}</p> : null}
    </div>
  );
}

export function OrganizerItemRow({ item }: { item: FulfillmentItem }) {
  const { busy, error, run } = useAction();
  return (
    <li className="card" data-testid={`fulfillment-item-${item.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-bold">
          الكمية: {item.quantity} وحدة — {formatMoneyMinor(item.totalMinor)}
        </p>
        <span className="chip bg-primary-soft text-primary">{fulfillmentItemStateLabel(item.state)}</span>
      </div>
      {item.issueCode ? (
        <p className="mt-1 text-sm text-muted" dir="auto">المشكلة: {item.issueCode}</p>
      ) : null}
      {item.state === "PENDING" ? (
        <div className="mt-3">
          <button
            type="button"
            className="btn-primary min-h-[44px] px-4 py-2 text-sm"
            data-testid={`report-delivery-${item.id}`}
            disabled={busy !== null}
            onClick={() =>
              run(`deliver-${item.id}`, () =>
                apiFetch(`/api/v1/items/${item.id}/report-delivery`, {
                  method: "POST",
                  body: {},
                }),
              )
            }
          >
            {busy === `deliver-${item.id}` ? "جارٍ…" : "الإبلاغ عن التسليم"}
          </button>
          <p className="mt-2 text-sm text-muted">
            الإبلاغ عن التسليم ليس إثبات استلام — الاستلام يؤكده المشتري نفسه فقط.
          </p>
        </div>
      ) : null}
      {error ? <p className="mt-1 text-sm font-bold text-danger" role="alert">{error}</p> : null}
    </li>
  );
}

export function ParticipantFulfillmentSection({ item }: { item: FulfillmentItem }) {
  const { busy, error, done, run } = useAction();
  const [issueCode, setIssueCode] = useState("");
  const [details, setDetails] = useState("");
  const [outcome, setOutcome] = useState("RECEIVED");
  const [reason, setReason] = useState("");

  const canReceive = item.state === "PENDING" || item.state === "REPORTED_DELIVERED";
  const canReportIssue = item.state === "PENDING" || item.state === "REPORTED_DELIVERED";
  const canResolveIssue = item.state === "ISSUE_OPEN";

  return (
    <section className="card mt-4" aria-labelledby="fulfill-heading" data-testid="fulfillment-section">
      <h2 id="fulfill-heading" className="text-xl">التوصيل والاستلام</h2>
      <p className="mt-2 text-sm">
        الحالة: <span className="font-bold">{fulfillmentItemStateLabel(item.state)}</span>
        {" — "}الكمية: {item.quantity} وحدة — {formatMoneyMinor(item.totalMinor)}
      </p>
      {item.issueCode ? (
        <p className="mt-1 text-sm text-muted" dir="auto">المشكلة المُبلَّغ عنها: {item.issueCode}</p>
      ) : null}

      {canReceive ? (
        <div className="mt-4">
          <button
            type="button"
            className="btn-primary min-h-[44px] w-full"
            data-testid="receive-button"
            disabled={busy !== null}
            onClick={() =>
              run(
                "receive",
                () =>
                  apiFetch(`/api/v1/items/${item.id}/receive`, {
                    method: "POST",
                    body: {},
                  }),
                "تم تأكيد استلامك. شكرًا.",
              )
            }
          >
            {busy === "receive" ? "جارٍ…" : "تأكيد استلامي"}
          </button>
          <p className="mt-2 text-sm text-muted">
            أكّد فقط إذا استلمت طلبك فعلًا. لا يؤكد أحد الاستلام نيابةً عنك.
          </p>
        </div>
      ) : null}

      {canReportIssue ? (
        <form
          className="mt-4 space-y-2 border-t pt-4"
          data-testid="report-issue-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(`issue-${item.id}`, () =>
              apiFetch(`/api/v1/items/${item.id}/report-issue`, {
                method: "POST",
                body: {
                  issueCode,
                  details: details.trim() === "" ? undefined : details.trim(),
                },
              }),
            );
          }}
        >
          <label htmlFor="issue-code" className="text-sm font-bold">الإبلاغ عن مشكلة في طلبي</label>
          <input
            id="issue-code"
            className="input w-full"
            value={issueCode}
            maxLength={200}
            onChange={(e) => setIssueCode(e.target.value)}
            disabled={busy !== null}
            placeholder="مثال: المنتج تالف"
          />
          <input
            className="input w-full"
            value={details}
            maxLength={1000}
            onChange={(e) => setDetails(e.target.value)}
            disabled={busy !== null}
            placeholder="تفاصيل اختيارية"
            aria-label="تفاصيل المشكلة"
          />
          <button
            type="submit"
            className="btn-secondary min-h-[44px] px-4 py-2 text-sm"
            data-testid="report-issue-button"
            disabled={busy !== null || issueCode.trim().length === 0}
          >
            {busy === `issue-${item.id}` ? "جارٍ…" : "إرسال المشكلة"}
          </button>
        </form>
      ) : null}

      {canResolveIssue ? (
        <form
          className="mt-4 space-y-2 border-t pt-4"
          data-testid="resolve-issue-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(`resolve-issue-${item.id}`, () =>
              apiFetch(`/api/v1/items/${item.id}/resolve-issue`, {
                method: "POST",
                body: {
                  outcome,
                  reason: reason.trim() === "" ? undefined : reason.trim(),
                },
              }),
            );
          }}
        >
          <p className="text-sm font-bold">تسجيل نتيجة مشكلتي — القرار لك وحدك، ولا يُفرض عليك الاستلام.</p>
          <label htmlFor="issue-outcome" className="text-sm font-bold">النتيجة</label>
          <select
            id="issue-outcome"
            className="input w-full"
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
            disabled={busy !== null}
          >
            <option value="RECEIVED">استلمت — تم حل المشكلة</option>
            <option value="FAILED">لم يصلني — فشل التسليم</option>
          </select>
          <input
            className="input w-full"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            disabled={busy !== null}
            placeholder="سبب اختياري"
            aria-label="سبب النتيجة"
          />
          <button
            type="submit"
            className="btn-primary min-h-[44px] px-4 py-2 text-sm"
            data-testid="resolve-issue-button"
            disabled={busy !== null}
          >
            {busy === `resolve-issue-${item.id}` ? "جارٍ…" : "تسجيل النتيجة"}
          </button>
        </form>
      ) : null}

      {item.state === "RECEIVED" || item.state === "FAILED" ? (
        <p className="mt-4 text-sm font-bold" role="status">
          {item.state === "RECEIVED" ? "تم تسجيل استلامك." : "تم تسجيل فشل التسليم."}
        </p>
      ) : null}
      {error ? <p className="mt-2 text-sm font-bold text-danger" role="alert">{error}</p> : null}
      {done ? <p className="mt-2 text-sm font-bold text-success" role="status">{done}</p> : null}
    </section>
  );
}
