/**
 * PwaInstallPrompt — contextual install UI (PWA, B02 workstream C).
 *
 * NEVER shown on initial page load and NEVER blocking. It appears only
 * when a contextual moment asks for it:
 * - a `nattafiq:request-install` event (dispatched after a successful
 *   join, or by the install button on the account page), or
 * - the account-page install button (same event).
 *
 * Android (beforeinstallprompt available): show the native prompt on
 * user confirmation. iOS (Safari, no beforeinstallprompt): show the
 * Arabic "Add to Home Screen" steps. Anywhere else, or when already
 * installed, or when dismissed within 30 days: stay silent.
 * Dismissal is remembered in localStorage.
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  decideInstallSurface,
  isInstallDismissed,
  isIosDevice,
  isStandaloneDisplayMode,
  readInstallDismissedAt,
  writeInstallDismissedAt,
  type InstallSurface,
} from "@/lib/pwa-install";

export const INSTALL_REQUEST_EVENT = "nattafiq:request-install";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export default function PwaInstallPrompt() {
  const [surface, setSurface] = useState<InstallSurface>("none");
  const deferredRef = useRef<BeforeInstallPromptEvent | null>(null);
  const [choiceOutcome, setChoiceOutcome] = useState<string | null>(null);

  const evaluate = useCallback((hasPrompt: boolean) => {
    const dismissed = isInstallDismissed(readInstallDismissedAt(localStorage), Date.now());
    const standalone = isStandaloneDisplayMode(
      window.matchMedia("(display-mode: standalone)").matches,
      (window.navigator as Navigator & { standalone?: boolean }).standalone,
    );
    const ios = isIosDevice(window.navigator.userAgent, window.navigator.platform, window.navigator.maxTouchPoints);
    setSurface(decideInstallSurface({ isStandalone: standalone, dismissed, hasBeforeInstallPrompt: hasPrompt, isIos: ios }));
  }, []);

  useEffect(() => {
    const onBeforeInstallPrompt = (event: Event) => {
      // Hold the event for a contextual moment instead of letting the
      // browser prompt on its own schedule.
      event.preventDefault();
      deferredRef.current = event as BeforeInstallPromptEvent;
    };
    const onRequest = () => evaluate(deferredRef.current !== null);
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener(INSTALL_REQUEST_EVENT, onRequest);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener(INSTALL_REQUEST_EVENT, onRequest);
    };
  }, [evaluate]);

  function dismiss() {
    writeInstallDismissedAt(localStorage, Date.now());
    setSurface("none");
  }

  async function installAndroid() {
    const deferred = deferredRef.current;
    if (!deferred) {
      setSurface("none");
      return;
    }
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      setChoiceOutcome(choice.outcome);
    } catch {
      // Prompt failed or was unavailable — stay silent.
    } finally {
      deferredRef.current = null;
      setSurface("none");
    }
  }

  if (surface === "none") {
    return choiceOutcome === "accepted" ? (
      <p className="sr-only" role="status">
        تم تثبيت التطبيق.
      </p>
    ) : null;
  }

  if (surface === "android-prompt") {
    return (
      <div
        role="dialog"
        aria-label="تثبيت التطبيق"
        data-testid="pwa-install-prompt"
        className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md rounded-lg border border-border bg-card p-4 shadow-modal"
      >
        <p className="font-bold text-ink">ثبّت نتفق على جهازك</p>
        <p className="mt-1 text-sm text-muted">وصول أسرع من الشاشة الرئيسية، بدون تحميل أي تطبيق من المتجر. التثبيت اختياري — الروابط تعمل بدونه.</p>
        <div className="mt-3 flex gap-2">
          <button type="button" className="btn-primary flex-1" onClick={installAndroid}>
            تثبيت
          </button>
          <button type="button" className="btn-secondary flex-1" onClick={dismiss}>
            ليس الآن
          </button>
        </div>
      </div>
    );
  }

  // iOS guidance.
  return (
    <div
      role="dialog"
      aria-label="التثبيت على iOS"
      data-testid="pwa-ios-install-guide"
      className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md rounded-lg border border-border bg-card p-4 shadow-modal"
    >
      <p className="font-bold text-ink">أضف نتفق إلى الشاشة الرئيسية</p>
      <ol className="mt-2 list-decimal space-y-1 pe-4 text-sm text-text">
        <li>في سفاري، اضغط زر المشاركة أسفل الشاشة.</li>
        <li>اختر «إضافة إلى الشاشة الرئيسية».</li>
        <li>اضغط «إضافة» للتأكيد.</li>
      </ol>
      <p className="mt-2 text-sm text-muted">التثبيت اختياري — الروابط والمجموعات تعمل من المتصفح بدون تثبيت.</p>
      <div className="mt-3">
        <button type="button" className="btn-secondary w-full" onClick={dismiss}>
          فهمت
        </button>
      </div>
    </div>
  );
}
