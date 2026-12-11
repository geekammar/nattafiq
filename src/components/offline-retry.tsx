/**
 * OfflineRetry — the retry action on the branded offline fallback page.
 *
 * A plain reload is the correct mechanism here (re-request the page the
 * user asked for once connectivity returns). This is the ONE place in
 * src/ where window.location.reload() is used, and it is deliberate:
 * the B01 "no reload after mutations" rule is about staying on the
 * current page after a successful mutation, not about retrying a
 * failed navigation while offline.
 */
"use client";

export default function OfflineRetry() {
  return (
    <button
      type="button"
      className="btn-primary"
      data-testid="offline-retry"
      onClick={() => window.location.reload()}
    >
      إعادة المحاولة
    </button>
  );
}
