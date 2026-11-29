/** Small shared presentational pieces for B01 pages (server-safe). */
import type { ReactNode } from "react";
import { lifecycleLabel, participationLabel } from "./format";

/** Explicit risk warning for private external transfer (B02 payment data
 *  is never shown in B01). Shown wherever a private group mentions
 *  external transfer — never show transfer instructions in B01. */
export function ExternalTransferWarning() {
  return (
    <div className="card border-s-4 border-warning bg-warning-soft" role="note">
      <p className="text-sm font-bold">تحذير: أي تحويل خارجي يكون على مسؤوليتك.</p>
      <p className="mt-1 text-sm">
        نتفق لا تحتفظ بأموالك ولا تضمن التحويلات الخارجية. لا تحوّل أي مبلغ
        قبل أن تتأكد من المنظم والمورد، واحتفظ بإثبات التحويل. بيانات
        التحويل نفسها لا تظهر هنا في هذه المرحلة.
      </p>
    </div>
  );
}

export function ErrorBox({ title, message }: { title: string; message?: string }) {
  return (
    <div className="card border-s-4 border-danger bg-danger-soft" role="alert">
      <p className="text-sm font-bold">{title}</p>
      {message ? <p className="mt-1 text-sm">{message}</p> : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="card text-center sm:p-8">
      <p className="text-4xl" aria-hidden="true">
        ○
      </p>
      <h2 className="mt-3 text-xl">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-muted">{description}</p>
      {action ? <div className="mt-5 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function LifecycleChip({ lifecycle, moderation }: { lifecycle: string; moderation?: string }) {
  const tone =
    lifecycle === "CANCELLED" || lifecycle === "EXPIRED"
      ? "bg-subtle text-muted"
      : lifecycle === "COMPLETED"
        ? "bg-success-soft text-success"
        : lifecycle === "COLLECTING"
          ? "bg-primary-soft text-primary"
          : "bg-warning-soft text-warning";
  return (
    <span className="flex flex-wrap gap-2">
      <span className={`chip ${tone}`}>{lifecycleLabel(lifecycle)}</span>
      {moderation === "SUSPENDED" ? (
        <span className="chip bg-danger-soft text-danger">موقوفة مؤقتًا</span>
      ) : null}
    </span>
  );
}

export function ParticipationChip({ state }: { state: string }) {
  const tone =
    state === "RESERVED" || state === "CONFIRMED"
      ? "bg-success-soft text-success"
      : state === "WAITLISTED" || state === "PENDING_APPROVAL"
        ? "bg-warning-soft text-warning"
        : state === "WITHDRAWN" || state === "REJECTED" || state === "CANCELLED"
          ? "bg-subtle text-muted"
          : "bg-primary-soft text-primary";
  return <span className={`chip ${tone}`}>{participationLabel(state)}</span>;
}

export function ProgressBar({ reserved, min, max }: { reserved: number; min: number; max: number | null }) {
  const target = max ?? min;
  const pct = target > 0 ? Math.min(100, Math.round((reserved / target) * 100)) : 0;
  return (
    <div>
      <div
        className="h-2 w-full overflow-hidden rounded-full bg-border"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`التقدم: ${reserved} من ${target} وحدة`}
      >
        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-sm text-muted">
        {reserved} من {target} وحدة
        {min > 0 && reserved < min ? ` — باقي ${min - reserved} وحدة للحد الأدنى` : ""}
        {min > 0 && reserved >= min ? " — اكتمل الحد الأدنى" : ""}
      </p>
    </div>
  );
}
