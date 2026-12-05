/**
 * NotificationBell — client-side bell with an unread badge.
 *
 * Fetches GET /api/v1/notifications?limit=1 and reads page.unreadCount;
 * it never shows another user's count (the API is user-scoped
 * server-side). It never requests push permission and never prompts on
 * page load — push opt-in lives in PushPreferences, behind an explicit
 * user click. The coordinator mounts this component in the layout; this
 * file only defines it.
 */
"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

export default function NotificationBell() {
  const [unread, setUnread] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/notifications?limit=1", { credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: unknown) => {
        if (cancelled || !json || typeof json !== "object") return;
        const page = (json as { page?: { unreadCount?: unknown } }).page;
        if (page && typeof page.unreadCount === "number") setUnread(page.unreadCount);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Link
      href="/notifications"
      className="relative inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border px-3 py-2 text-sm font-medium"
      aria-label={unread ? `الإشعارات (${unread} غير مقروءة)` : "الإشعارات"}
    >
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      <span className="sr-only">الإشعارات</span>
      {unread !== null && unread > 0 ? (
        <span
          className="absolute -top-1 -end-1 flex min-h-[20px] min-w-[20px] items-center justify-center rounded-full bg-danger px-1 text-xs font-bold text-white"
          data-testid="notification-unread-badge"
        >
          {unread > 99 ? "99+" : unread}
        </span>
      ) : null}
    </Link>
  );
}
