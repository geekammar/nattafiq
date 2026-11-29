/**
 * ShareButtons — Web Share API + WhatsApp/Telegram share links + copy-link.
 * Fires a fire-and-forget POST to /api/v1/groups/[id]/share-intent: it
 * never blocks the UI and its errors are never surfaced (analytics only —
 * a share intent is not proof of delivery).
 */
"use client";

import { useState } from "react";

type Channel = "WHATSAPP" | "TELEGRAM" | "COPY" | "SYSTEM_SHARE" | "OTHER";

export default function ShareButtons({
  groupId,
  slug,
  title,
}: {
  groupId: string;
  slug: string;
  title: string;
}) {
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(false);

  const url = typeof window === "undefined" ? `/g/${slug}` : `${window.location.origin}/g/${slug}`;
  const text = `${title} — نتفق: مع بعض، أرخص`;

  function recordIntent(channel: Channel) {
    // Fire-and-forget: no await, no UI on failure.
    void fetch(`/api/v1/groups/${groupId}/share-intent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel }),
    }).catch(() => undefined);
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Clipboard API may be unavailable — fall back to selecting via a
      // temporary textarea is overkill; the visible link stays copyable.
    }
    setCopied(true);
    recordIntent("COPY");
    window.setTimeout(() => setCopied(false), 3000);
  }

  async function systemShare() {
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: "نتفق", text, url });
        setShared(true);
        recordIntent("SYSTEM_SHARE");
        window.setTimeout(() => setShared(false), 3000);
        return;
      } catch {
        // User dismissed the share sheet — not an error.
        return;
      }
    }
    await copyLink();
  }

  const wa = `https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`;
  const tg = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;

  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="مشاركة المجموعة">
      <button type="button" className="btn-primary" onClick={systemShare}>
        مشاركة الرابط
      </button>
      <a
        className="btn-secondary"
        href={wa}
        target="_blank"
        rel="noreferrer"
        onClick={() => recordIntent("WHATSAPP")}
      >
        واتساب
      </a>
      <a
        className="btn-secondary"
        href={tg}
        target="_blank"
        rel="noreferrer"
        onClick={() => recordIntent("TELEGRAM")}
      >
        تليجرام
      </a>
      <button type="button" className="btn-secondary" onClick={copyLink}>
        {copied ? "تم النسخ ✓" : "نسخ الرابط"}
      </button>
      {shared ? (
        <p className="w-full text-sm text-success" role="status">
          تمت المشاركة.
        </p>
      ) : null}
      <p className="w-full text-sm break-all text-muted" dir="ltr">
        {url}
      </p>
    </div>
  );
}
