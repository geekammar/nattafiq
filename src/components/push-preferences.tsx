/**
 * PushPreferences — Web Push opt-in, explicit user action only.
 *
 * This component NEVER requests notification permission on page load:
 * permission is requested only when the user clicks "تفعيل الإشعارات
 * الفورية", and only when push delivery is actually configured.
 *
 * Current state (honest): no VAPID keys are configured in any
 * environment and no service worker is registered by this worktree, so
 * delivery is PENDING. The toggle therefore shows the pending state
 * and explains it; it does not fake a subscription. Subscription
 * storage (POST /push-subscriptions) and revocation (DELETE) work via
 * the API and are listed here when subscriptions exist.
 */
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiClientError, apiFetch } from "./api";
import type { PushSubscriptionDto } from "@/modules/notifications/service";

interface PushDeliveryStatus {
  configured: boolean;
  reason: string;
}

interface PushListResponse {
  subscriptions: PushSubscriptionDto[];
  pushDelivery: PushDeliveryStatus;
  vapidPublicKey: string | null;
}

function base64UrlToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob(base64.replace(/-/g, "+").replace(/_/g, "/") + padding);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export default function PushPreferences() {
  const router = useRouter();
  const [loaded, setLoaded] = useState(false);
  const [subscriptions, setSubscriptions] = useState<PushSubscriptionDto[]>([]);
  const [delivery, setDelivery] = useState<PushDeliveryStatus | null>(null);
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [permission, setPermission] = useState<string>("default");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    // Reading Notification.permission never prompts — it only reports
    // the current state.
    if (typeof Notification !== "undefined") setPermission(Notification.permission);
    let cancelled = false;
    fetch("/api/v1/push-subscriptions", { credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: unknown) => {
        if (cancelled || !json || typeof json !== "object") return;
        const data = (json as { data?: PushListResponse }).data;
        if (!data) return;
        setSubscriptions(data.subscriptions);
        setDelivery(data.pushDelivery);
        setVapidPublicKey(data.vapidPublicKey);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function enable() {
    setError(null);
    setNote(null);
    // Explicit user click is the only path that may touch permission.
    if (!delivery?.configured || !vapidPublicKey) {
      setNote("الإشعارات الفورية غير متاحة بعد — لم تُضبط مفاتيح الإرسال على هذه البيئة. ستصلك التحديثات داخل التطبيق.");
      return;
    }
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      setNote("متصفحك لا يدعم الإشعارات الفورية. ستصلك التحديثات داخل التطبيق.");
      return;
    }
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const permissionResult = await Notification.requestPermission();
      setPermission(permissionResult);
      if (permissionResult !== "granted") {
        setNote("لم تمنح إذن الإشعارات. يمكنك تفعيلها لاحقًا من إعدادات المتصفح.");
        return;
      }
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(vapidPublicKey) as BufferSource,
      });
      const keys = sub.toJSON().keys;
      if (!keys?.p256dh || !keys?.auth) throw new Error("missing keys");
      await apiFetch("/api/v1/push-subscriptions", {
        method: "POST",
        body: { endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth },
      });
      setNote("تم تفعيل الإشعارات الفورية على هذا الجهاز.");
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر تفعيل الإشعارات الفورية.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setError(null);
    setBusy(true);
    try {
      // apiFetch sends the Idempotency-Key the DELETE route requires
      // (manifest) and handles the 204 no-body response.
      await apiFetch<void>(`/api/v1/push-subscriptions/${id}`, { method: "DELETE" });
      setSubscriptions((prev) => prev.filter((s) => s.id !== id));
      setNote("تم إلغاء الاشتراك في الإشعارات الفورية على هذا الجهاز.");
      router.refresh();
    } catch {
      setError("تعذّر إلغاء الاشتراك. حاول مجددًا.");
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) {
    return (
      <section className="card mt-6" aria-label="إعدادات الإشعارات الفورية">
        <h2 className="text-xl">الإشعارات الفورية</h2>
        <p className="mt-2 text-sm text-muted">جارٍ التحميل…</p>
      </section>
    );
  }

  return (
    <section className="card mt-6" aria-label="إعدادات الإشعارات الفورية">
      <h2 className="text-xl">الإشعارات الفورية</h2>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        الإشعارات الفورية اختيارية. عند تفعيلها، تصلك تنبيهات عامة فقط
        (مثل «تحديث على مجموعتك») دون أي مبالغ أو أسماء على شاشة القفل.
        التحديثات داخل التطبيق تعمل دائمًا دون تفعيل.
      </p>
      <p className="mt-2 text-sm">
        <span className="font-bold">حالة الإذن في المتصفح: </span>
        {permission === "granted" ? "ممنوح" : permission === "denied" ? "مرفوض" : "لم يُطلب بعد"}
      </p>
      {delivery && !delivery.configured ? (
        <p className="mt-2 text-sm text-muted" data-testid="push-pending-note">
          الإشعارات الفورية غير متاحة بعد على هذه البيئة — لم تُضبط مفاتيح
          الإرسال. ستصلك كل التحديثات داخل التطبيق.
        </p>
      ) : null}
      <div className="mt-4">
        <button
          type="button"
          className="btn-primary"
          disabled={busy || (delivery !== null && !delivery.configured)}
          onClick={enable}
        >
          {busy ? "جارٍ…" : "تفعيل الإشعارات الفورية"}
        </button>
      </div>
      {note ? (
        <p className="mt-3 text-sm" role="status">
          {note}
        </p>
      ) : null}
      {error ? (
        <p className="mt-3 text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}
      {subscriptions.length > 0 ? (
        <div className="mt-4">
          <h3 className="font-bold">الأجهزة المشتركة</h3>
          <ul className="mt-2 space-y-2">
            {subscriptions.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="break-all" dir="ltr">
                  {s.endpoint.slice(0, 48)}…
                </span>
                <button
                  type="button"
                  className="btn-secondary shrink-0 px-3 py-2 text-sm"
                  disabled={busy}
                  onClick={() => revoke(s.id)}
                >
                  إلغاء الاشتراك
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
