/**
 * NotificationList — client-side list for /notifications: mark one as
 * read, mark all as read. Every mutation sends an Idempotency-Key
 * (apiFetch does it automatically) and calls router.refresh() so the
 * server-rendered unread state wins — no full page reload.
 */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import type { NotificationDto } from "@/modules/notifications/service";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("ar-EG", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export default function NotificationList({
  initial,
}: {
  initial: NotificationDto[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readIds, setReadIds] = useState<Set<string>>(new Set());

  async function markRead(id: string) {
    setError(null);
    setBusy(id);
    try {
      await apiFetch(`/api/v1/notifications/${id}/read`, { method: "POST", body: {} });
      setReadIds((prev) => new Set(prev).add(id));
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر تعليم الإشعار كمقروء.");
    } finally {
      setBusy(null);
    }
  }

  async function markAllRead() {
    setError(null);
    setBusy("all");
    try {
      await apiFetch("/api/v1/notifications/read-all", { method: "POST", body: {} });
      setReadIds(new Set(initial.map((n) => n.id)));
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر تعليم الكل كمقروء.");
    } finally {
      setBusy(null);
    }
  }

  if (initial.length === 0) {
    return (
      <div className="card mt-6">
        <p className="text-sm text-muted">لا توجد إشعارات بعد. ستظهر هنا تحديثات مجموعاتك.</p>
      </div>
    );
  }

  const unreadCount = initial.filter((n) => !n.readAt && !readIds.has(n.id)).length;

  return (
    <div className="mt-6 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted" data-testid="notification-unread-count">
          {unreadCount > 0 ? `${unreadCount} غير مقروءة` : "كل الإشعارات مقروءة"}
        </p>
        {unreadCount > 0 ? (
          <button
            type="button"
            className="btn-secondary"
            disabled={busy !== null}
            onClick={markAllRead}
          >
            {busy === "all" ? "جارٍ…" : "تعليم الكل كمقروء"}
          </button>
        ) : null}
      </div>
      {error ? (
        <p className="text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="space-y-3">
        {initial.map((n) => {
          const isRead = Boolean(n.readAt) || readIds.has(n.id);
          return (
            <li
              key={n.id}
              data-testid="notification-item"
              data-read={isRead ? "true" : "false"}
              className={`card ${isRead ? "" : "border-s-4 border-primary"}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-bold">{n.title}</p>
                  <p className="mt-1 text-sm leading-relaxed">{n.body}</p>
                  <p className="mt-2 text-xs text-muted">{formatDate(n.createdAt)}</p>
                </div>
                {!isRead ? (
                  <span className="shrink-0 rounded-full bg-primary px-2 py-1 text-xs font-bold text-white">
                    جديد
                  </span>
                ) : null}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {n.deepLink ? (
                  <Link href={n.deepLink} className="btn-primary px-4 py-2 text-sm">
                    عرض المجموعة
                  </Link>
                ) : null}
                {!isRead ? (
                  <button
                    type="button"
                    className="btn-secondary px-4 py-2 text-sm"
                    disabled={busy !== null}
                    onClick={() => markRead(n.id)}
                  >
                    {busy === n.id ? "جارٍ…" : "تعليم كمقروء"}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
